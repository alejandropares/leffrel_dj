import { CONTROLLER_PROFILES } from './profiles';
import type { ControlEvent, ControllerProfile, MidiBinding, MidiPortInfo } from './types';

const OVERRIDES_KEY = 'leffrel.midi.overrides.v2';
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
  return [binding.control, binding.deck ?? '-', binding.index ?? '-', binding.padMode ?? '-', binding.shift ? 's' : ''].join('/');
}

/** Resolved output address of a binding's LED. */
export function ledAddress(binding: MidiBinding): { kind: 'note' | 'cc'; channel: number; number: number } | null {
  if (!binding.led) return null;
  return { kind: binding.kind, channel: binding.led.channel ?? binding.channel, number: binding.led.number ?? binding.number };
}

export interface MidiConnection {
  profile: ControllerProfile;
  input: MIDIInput;
  output: MIDIOutput | null;
}

/** Raw (undecoded) inbound message, for the MIDI monitor and layer tracking. */
export interface RawMidiMessage {
  status: number;
  data1: number;
  data2: number;
  time: number;
  matched: boolean;
}

type ControlListener = (event: ControlEvent) => void;
type DevicesListener = (inputs: MidiPortInfo[], connection: MidiConnection | null) => void;
type RawListener = (message: RawMidiMessage) => void;

/**
 * Web MIDI controller manager: discovers ports, auto-attaches DDJ-FLX4 /
 * FLX10 profiles by port name, decodes 7/14-bit absolute and relative
 * messages into ControlEvents, and owns the output side (notes, CCs and
 * 14-bit CC pairs, de-duplicated so a 30 Hz feedback loop only sends
 * changes). Supports MIDI learn with persistent per-profile overrides.
 */
export class MidiControllerManager {
  private access: MIDIAccess | null = null;
  private connection: MidiConnection | null = null;
  private lookup = new Map<BindingKey, MidiBinding[]>();
  private effective: MidiBinding[] = [];
  /** 14-bit MSB values waiting for their LSB, keyed by binding id. */
  private readonly msb = new Map<string, number>();
  private readonly controlListeners = new Set<ControlListener>();
  private readonly deviceListeners = new Set<DevicesListener>();
  private readonly rawListeners = new Set<RawListener>();
  /** Last value sent per output address (status:data1). */
  private readonly sent = new Map<number, number>();
  private overrides: Record<string, BindingOverride[]> = {};
  private learnTarget: { profileId: string; binding: MidiBinding; resolve: (o: BindingOverride) => void } | null = null;
  private preferredProfileId: ControllerProfile['id'] | null = null;
  lastError: string | null = null;

  constructor() {
    try {
      this.overrides = JSON.parse(globalThis.localStorage?.getItem(OVERRIDES_KEY) ?? '{}') as Record<string, BindingOverride[]>;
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
    // Longest pattern match first, so "DDJ-FLX10" never matches the FLX4 (or vice versa).
    const candidates = CONTROLLER_PROFILES.flatMap((profile) =>
      inputs.filter((input) => profile.portNamePattern.test(input.name ?? '')).map((input) => ({ profile, input })),
    );
    const match = candidates.find((c) => c.profile.id === this.preferredProfileId) ?? candidates[0] ?? null;

    if (match && (this.connection?.input.id !== match.input.id || this.connection.profile.id !== match.profile.id)) {
      this.attach(match.profile, match.input);
    } else if (!match && this.connection) {
      this.detach();
    }
    this.emitDevices();
  }

  /** Attaches a profile to a specific input. */
  attach(profile: ControllerProfile, input: MIDIInput, output: MIDIOutput | null = this.findOutputFor(input)): void {
    this.detach();
    this.connection = { profile, input, output };
    this.buildLookup(profile);
    input.onmidimessage = (event) => this.handleMessage(event);
    this.sent.clear();
    this.emitDevices();
  }

  detach(): void {
    if (this.connection) {
      this.allOff();
      this.connection.input.onmidimessage = null;
    }
    this.connection = null;
    this.lookup.clear();
    this.effective = [];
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
      // A learned input address also moves the LED unless the profile gives a separate LED address.
      const led = b.led && b.led.number === undefined && b.led.channel === undefined ? { ...b.led, channel: o.channel, number: o.number } : b.led;
      return { ...b, kind: o.kind, channel: o.channel, number: o.number, lsb: o.lsb ?? b.lsb, source: 'learned' as const, led };
    });
  }

  /** Bindings of the attached controller (with overrides). */
  get bindings(): readonly MidiBinding[] {
    return this.effective;
  }

  private buildLookup(profile: ControllerProfile): void {
    this.lookup.clear();
    this.effective = this.effectiveBindings(profile);
    for (const binding of this.effective) {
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
    const time = event.timeStamp || performance.now();

    if (this.learnTarget && (kind === 'cc' || normalizedValue > 0)) {
      this.completeLearn(kind, channel, number);
      return;
    }

    const bindings = this.lookup.get(keyOf(kind, channel, number));
    this.rawListeners.forEach((l) => l({ status: data[0]!, data1: number, data2: value, time, matched: Boolean(bindings) }));
    if (!bindings) return;
    for (const binding of bindings) {
      const decoded = this.decode(binding, kind, number, normalizedValue);
      if (decoded === null) continue;
      const controlEvent: ControlEvent = {
        control: binding.control,
        deck: binding.deck,
        index: binding.index,
        padMode: binding.padMode,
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
  private send(status: number, data1: number, data2: number, force = false): void {
    const output = this.connection?.output;
    if (!output) return;
    const v = Math.max(0, Math.min(127, Math.round(data2)));
    const addr = (status << 8) | data1;
    if (!force && this.sent.get(addr) === v) return;
    this.sent.set(addr, v);
    output.send([status, data1, v]);
  }

  sendNote(channel: number, note: number, velocity: number, force = false): void {
    this.send(NOTE_ON | channel, note, velocity, force);
  }

  sendCC(channel: number, cc: number, value: number, force = false): void {
    this.send(CONTROL_CHANGE | channel, cc, value, force);
  }

  /** 14-bit value as MSB on `msb` and LSB on `msb + 0x20`. */
  sendCC14(channel: number, msb: number, value: number): void {
    const v = Math.max(0, Math.min(16383, Math.round(value)));
    this.send(CONTROL_CHANGE | channel, msb, (v >> 7) & 0x7f);
    this.send(CONTROL_CHANGE | channel, msb + 0x20, v & 0x7f);
  }

  /** Sets a binding's LED (0..127; RGB pads take a colour number). */
  sendLed(binding: MidiBinding, value: number): void {
    const addr = ledAddress(binding);
    if (!addr) return;
    if (addr.kind === 'note') this.sendNote(addr.channel, addr.number, value);
    else this.sendCC(addr.channel, addr.number, value);
  }

  /** Bindings (with overrides) of the attached controller that match a control. */
  bindingsFor(control: ControlEvent['control'], deck?: number, index?: number): MidiBinding[] {
    return this.effective.filter(
      (b) => b.control === control && (deck === undefined || b.deck === deck) && (index === undefined || b.index === index),
    );
  }

  /** Forces every output to be re-sent on the next feedback pass (e.g. after reconnecting). */
  invalidateOutputs(): void {
    this.sent.clear();
  }

  /** Turns every LED that was lit back off (on detach / app exit). */
  allOff(): void {
    const output = this.connection?.output;
    if (!output) return;
    for (const [addr, value] of this.sent) {
      if (value === 0) continue;
      output.send([addr >> 8, addr & 0xff, 0]);
    }
    this.sent.clear();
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
    globalThis.localStorage?.setItem(OVERRIDES_KEY, JSON.stringify(this.overrides));
    if (this.connection?.profile.id === target.profileId) this.buildLookup(this.connection.profile);
    target.resolve(override);
  }

  resetOverrides(profileId: ControllerProfile['id']): void {
    delete this.overrides[profileId];
    globalThis.localStorage?.setItem(OVERRIDES_KEY, JSON.stringify(this.overrides));
    if (this.connection?.profile.id === profileId) this.buildLookup(this.connection.profile);
  }

  // -------------------------------------------------------------- listeners
  onControl(listener: ControlListener): () => void {
    this.controlListeners.add(listener);
    return () => this.controlListeners.delete(listener);
  }

  onRaw(listener: RawListener): () => void {
    this.rawListeners.add(listener);
    return () => this.rawListeners.delete(listener);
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
