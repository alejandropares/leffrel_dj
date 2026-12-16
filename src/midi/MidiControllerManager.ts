import { CONTROLLER_PROFILES } from './profiles';
import type { ControlEvent, ControllerProfile, MidiBinding, MidiPortInfo } from './types';

const OVERRIDES_KEY = 'leffrel.midi.overrides.v1';
const NOTE_ON = 0x90;
const NOTE_OFF = 0x80;
const CONTROL_CHANGE = 0xb0;

type BindingKey = string;
const keyOf = (kind: 'note' | 'cc', channel: number, number: number): BindingKey => `${kind}:${channel}:${number}`;

/** A learned replacement address for one binding of a profile. */
export interface BindingOverride {
  bindingId: string;
  kind: 'note' | 'cc';
  channel: number;
  number: number;
  lsb?: number;
}

/** Stable id for a binding, independent of its MIDI address. */
export function bindingId(binding: MidiBinding): string {
  return [binding.control, binding.deck ?? '-', binding.index ?? '-', binding.shift ? 's' : ''].join('/');
}

export interface MidiConnection {
  profile: ControllerProfile;
  input: MIDIInput;
  output: MIDIOutput | null;
}

type ControlListener = (event: ControlEvent) => void;
type DevicesListener = (inputs: MidiPortInfo[], connection: MidiConnection | null) => void;

/**
 * Web MIDI controller manager: discovers ports, auto-attaches DDJ-FLX4 /
 * FLX10 profiles by port name, decodes 7/14-bit absolute and relative
 * messages into ControlEvents, sends LED feedback, and supports MIDI learn
 * with persistent overrides.
 */
export class MidiControllerManager {
  private access: MIDIAccess | null = null;
  private connection: MidiConnection | null = null;
  private lookup = new Map<BindingKey, MidiBinding[]>();
  /** 14-bit MSB values waiting for their LSB, keyed by binding id. */
  private readonly msb = new Map<string, number>();
  private readonly controlListeners = new Set<ControlListener>();
  private readonly deviceListeners = new Set<DevicesListener>();
  private readonly ledState = new Map<string, number>();
  private overrides: Record<string, BindingOverride[]> = {};
  private learnTarget: { profileId: string; binding: MidiBinding; resolve: (o: BindingOverride) => void } | null = null;
  private preferredProfileId: ControllerProfile['id'] | null = null;
  lastError: string | null = null;

  constructor() {
    try {
      this.overrides = JSON.parse(localStorage.getItem(OVERRIDES_KEY) ?? '{}') as Record<string, BindingOverride[]>;
    } catch {
      this.overrides = {};
    }
  }

  get supported(): boolean {
    return typeof navigator !== 'undefined' && typeof navigator.requestMIDIAccess === 'function';
  }

  get current(): MidiConnection | null {
    return this.connection;
  }

  async init(): Promise<void> {
    if (this.access || !this.supported) return;
    try {
      this.access = await navigator.requestMIDIAccess({ sysex: false });
      this.access.onstatechange = () => this.refresh();
      this.refresh();
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      this.emitDevices();
    }
  }

  inputs(): MidiPortInfo[] {
    if (!this.access) return [];
    return [...this.access.inputs.values()].map((p) => ({
      id: p.id,
      name: p.name ?? 'Unknown MIDI device',
      manufacturer: p.manufacturer ?? '',
      state: p.state,
    }));
  }

  /** Called when the user picks a controller model in the UI; attaches if that hardware is plugged in. */
  setPreferredProfile(profileId: ControllerProfile['id']): void {
    this.preferredProfileId = profileId;
    this.refresh();
  }

  /** Re-scans ports and attaches the best matching controller. */
  refresh(): void {
    if (!this.access) return;
    const inputs = [...this.access.inputs.values()].filter((p) => p.state === 'connected');
    const candidates = CONTROLLER_PROFILES.flatMap((profile) =>
      inputs.filter((input) => profile.portNamePattern.test(input.name ?? '')).map((input) => ({ profile, input })),
    );
    const match =
      candidates.find((c) => c.profile.id === this.preferredProfileId) ?? candidates[0] ?? null;

    if (match && (this.connection?.input.id !== match.input.id || this.connection.profile.id !== match.profile.id)) {
      this.attach(match.profile, match.input);
    } else if (!match && this.connection) {
      this.detach();
    }
    this.emitDevices();
  }

  /** Attaches a profile to a specific input (also used for manual selection of generic ports). */
  attach(profile: ControllerProfile, input: MIDIInput): void {
    this.detach();
    const output = this.findOutputFor(input);
    this.connection = { profile, input, output };
    this.buildLookup(profile);
    input.onmidimessage = (event) => this.handleMessage(event);
    this.ledState.clear();
    this.emitDevices();
  }

  detach(): void {
    if (this.connection) this.connection.input.onmidimessage = null;
    this.connection = null;
    this.lookup.clear();
    this.msb.clear();
    this.emitDevices();
  }

  private findOutputFor(input: MIDIInput): MIDIOutput | null {
    if (!this.access) return null;
    const outputs = [...this.access.outputs.values()];
    const base = (input.name ?? '').replace(/\s*(in|input)\s*\d*$/i, '').trim();
    return outputs.find((o) => o.name === input.name) ?? outputs.find((o) => (o.name ?? '').includes(base)) ?? null;
  }

  /** The profile's bindings with any learned overrides applied. */
  effectiveBindings(profile: ControllerProfile): MidiBinding[] {
    const overrides = new Map((this.overrides[profile.id] ?? []).map((o) => [o.bindingId, o]));
    return profile.bindings.map((b) => {
      const o = overrides.get(bindingId(b));
      if (!o) return b;
      return { ...b, kind: o.kind, channel: o.channel, number: o.number, lsb: o.lsb ?? b.lsb, verified: true };
    });
  }

  private buildLookup(profile: ControllerProfile): void {
    this.lookup.clear();
    for (const binding of this.effectiveBindings(profile)) {
      const add = (key: BindingKey) => {
        const list = this.lookup.get(key) ?? [];
        list.push(binding);
        this.lookup.set(key, list);
      };
      add(keyOf(binding.kind, binding.channel, binding.number));
      if (binding.encoding === 'absolute14' && binding.lsb !== undefined) add(keyOf('cc', binding.channel, binding.lsb));
    }
  }

  private handleMessage(event: MIDIMessageEvent): void {
    const data = event.data;
    if (!data || data.length < 3) return;
    const status = data[0]! & 0xf0;
    const channel = data[0]! & 0x0f;
    const number = data[1]!;
    const value = data[2]!;
    let kind: 'note' | 'cc';
    let normalizedValue = value;
    if (status === NOTE_ON || status === NOTE_OFF) {
      kind = 'note';
      if (status === NOTE_OFF) normalizedValue = 0;
    } else if (status === CONTROL_CHANGE) {
      kind = 'cc';
    } else {
      return;
    }

    if (this.learnTarget && (kind === 'cc' || normalizedValue > 0)) {
      this.completeLearn(kind, channel, number);
      return;
    }

    const bindings = this.lookup.get(keyOf(kind, channel, number));
    if (!bindings) return;
    const time = event.timeStamp || performance.now();
    for (const binding of bindings) {
      const decoded = this.decode(binding, kind, number, normalizedValue);
      if (decoded === null) continue;
      const controlEvent: ControlEvent = {
        control: binding.control,
        deck: binding.deck,
        index: binding.index,
        value: decoded,
        shift: binding.shift,
        source: 'midi',
        time,
      };
      this.controlListeners.forEach((listener) => listener(controlEvent));
    }
  }

  private decode(binding: MidiBinding, kind: 'note' | 'cc', number: number, value: number): number | null {
    switch (binding.encoding) {
      case 'button':
        return value > 0 ? 1 : 0;
      case 'absolute7':
        return value / 127;
      case 'absolute14': {
        const id = bindingId(binding);
        if (kind === 'cc' && number === binding.number) {
          // MSB arrives first; emit a coarse value now so slow moves still respond.
          this.msb.set(id, value);
          return (value << 7) / 16383;
        }
        const msb = this.msb.get(id) ?? 0;
        return ((msb << 7) | value) / 16383;
      }
      case 'relative64':
        return value - 64;
      case 'relativeSigned':
        return value < 64 ? value : value - 128;
    }
  }

  // ----------------------------------------------------------------- output
  /**
   * Sets an LED. `value` 0..127 (most Pioneer LEDs: 0 off, 127 on; pads take
   * colour/brightness values). Redundant writes are skipped.
   */
  sendLed(binding: MidiBinding, value: number): void {
    const output = this.connection?.output;
    if (!output || !binding.led) return;
    const key = `${binding.kind}:${binding.channel}:${binding.number}`;
    const v = Math.max(0, Math.min(127, Math.round(value)));
    if (this.ledState.get(key) === v) return;
    this.ledState.set(key, v);
    const status = (binding.kind === 'note' ? NOTE_ON : CONTROL_CHANGE) | binding.channel;
    output.send([status, binding.number, v]);
  }

  /** Bindings (with overrides) of the attached controller that match a control. */
  bindingsFor(control: ControlEvent['control'], deck?: number, index?: number): MidiBinding[] {
    if (!this.connection) return [];
    const result: MidiBinding[] = [];
    for (const list of this.lookup.values()) {
      for (const b of list) {
        if (b.control !== control) continue;
        if (deck !== undefined && b.deck !== deck) continue;
        if (index !== undefined && b.index !== index) continue;
        if (!result.includes(b)) result.push(b);
      }
    }
    return result;
  }

  /** Forces every LED to be re-sent (e.g. after reconnecting). */
  invalidateLeds(): void {
    this.ledState.clear();
  }

  // ------------------------------------------------------------------ learn
  /** Waits for the next incoming note/CC and stores it as the binding's new address. */
  learn(profile: ControllerProfile, binding: MidiBinding): Promise<BindingOverride> {
    this.cancelLearn();
    return new Promise((resolve) => {
      this.learnTarget = { profileId: profile.id, binding, resolve };
    });
  }

  cancelLearn(): void {
    this.learnTarget = null;
  }

  private completeLearn(kind: 'note' | 'cc', channel: number, number: number): void {
    const target = this.learnTarget!;
    this.learnTarget = null;
    const override: BindingOverride = {
      bindingId: bindingId(target.binding),
      kind,
      channel,
      number,
      lsb: target.binding.encoding === 'absolute14' ? number + 0x20 : undefined,
    };
    const list = (this.overrides[target.profileId] ?? []).filter((o) => o.bindingId !== override.bindingId);
    list.push(override);
    this.overrides[target.profileId] = list;
    localStorage.setItem(OVERRIDES_KEY, JSON.stringify(this.overrides));
    if (this.connection?.profile.id === target.profileId) this.buildLookup(this.connection.profile);
    target.resolve(override);
  }

  resetOverrides(profileId: ControllerProfile['id']): void {
    delete this.overrides[profileId];
    localStorage.setItem(OVERRIDES_KEY, JSON.stringify(this.overrides));
    if (this.connection?.profile.id === profileId) this.buildLookup(this.connection.profile);
  }

  // -------------------------------------------------------------- listeners
  onControl(listener: ControlListener): () => void {
    this.controlListeners.add(listener);
    return () => this.controlListeners.delete(listener);
  }

  onDevices(listener: DevicesListener): () => void {
    this.deviceListeners.add(listener);
    listener(this.inputs(), this.connection);
    return () => this.deviceListeners.delete(listener);
  }

  private emitDevices(): void {
    const inputs = this.inputs();
    this.deviceListeners.forEach((listener) => listener(inputs, this.connection));
  }
}
