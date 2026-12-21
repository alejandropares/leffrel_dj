/**
 * Hardware keyboard input over Web MIDI (USB, and Bluetooth LE MIDI once
 * the OS has paired it): device and channel routing, velocity curves, and
 * the performance controllers a pianist uses: sustain pedal (CC 64), mod
 * wheel (CC 1), expression (CC 11), pitch bend, plus All Notes Off.
 * Pioneer DDJ controllers are excluded (they belong to the DJ MIDI manager).
 */

export type VelocityCurve = 'soft' | 'linear' | 'hard' | 'fixed';
export type TimingMode = 'direct' | 'stable';

export type KeyboardEvent_ =
  | { type: 'note'; pitch: number; velocity: number; on: boolean; channel: number }
  | { type: 'sustain'; down: boolean; value: number; channel: number }
  | { type: 'mod'; value: number; channel: number }
  | { type: 'expression'; value: number; channel: number }
  | { type: 'bend'; value: number; channel: number }
  | { type: 'allNotesOff'; channel: number };

/** Parses one MIDI message. Note-on velocity 0 is a note-off; CC 64 ≥ 64 is pedal down. */
export function parseKeyboardMessage(data: ArrayLike<number>): KeyboardEvent_ | null {
  if (data.length < 2) return null;
  const status = data[0]! & 0xf0;
  const channel = data[0]! & 0x0f;
  const d1 = data[1]!;
  const d2 = data[2] ?? 0;
  switch (status) {
    case 0x90:
      return { type: 'note', pitch: d1, velocity: d2, on: d2 > 0, channel };
    case 0x80:
      return { type: 'note', pitch: d1, velocity: 0, on: false, channel };
    case 0xe0: {
      const raw = (d2 << 7) | d1; // 14-bit, centre 8192
      return { type: 'bend', value: raw >= 8192 ? (raw - 8192) / 8191 : (raw - 8192) / 8192, channel };
    }
    case 0xb0:
      if (d1 === 64) return { type: 'sustain', down: d2 >= 64, value: d2 / 127, channel };
      if (d1 === 1) return { type: 'mod', value: d2 / 127, channel };
      if (d1 === 11) return { type: 'expression', value: d2 / 127, channel };
      if (d1 === 123 || d1 === 120) return { type: 'allNotesOff', channel };
      return null;
    default:
      return null;
  }
}

/** Velocity after the curve. Soft lifts quiet playing, hard asks for more force, fixed ignores it. */
export function applyVelocityCurve(velocity: number, curve: VelocityCurve, fixed = 100): number {
  if (velocity <= 0) return 0;
  if (curve === 'fixed') return Math.max(1, Math.min(127, Math.round(fixed)));
  const v = Math.min(1, velocity / 127);
  const shaped = curve === 'soft' ? Math.pow(v, 0.55) : curve === 'hard' ? Math.pow(v, 1.7) : v;
  return Math.max(1, Math.min(127, Math.round(shaped * 127)));
}

/**
 * "Stable" timing: every MIDI event is scheduled at its hardware timestamp
 * plus one constant latency, so the jitter of message delivery and audio
 * callbacks disappears (at the cost of a few ms). The latency adapts upward
 * at once when an event would land in the past, and relaxes slowly.
 */
export class JitterBuffer {
  private latency = 0.006;

  constructor(private readonly margin = 0.003) {}

  /** `mapped`: the event's timestamp on the audio clock; `now`: ctx.currentTime. */
  schedule(mapped: number, now: number): number {
    const needed = now - mapped + this.margin;
    if (needed > this.latency) this.latency = needed;
    else this.latency = Math.max(needed, this.latency - 0.0002);
    return Math.max(now, mapped + this.latency);
  }

  get current(): number {
    return this.latency;
  }
}

export interface KeyboardSettings {
  /** 'all' or a port id. */
  device: string;
  /** −1 = omni, else 0..15. */
  channel: number;
  curve: VelocityCurve;
  fixedVelocity: number;
  timing: TimingMode;
}

export interface MidiPortSummary {
  id: string;
  name: string;
  manufacturer: string;
  state: string;
}

export interface ControllerState {
  sustain: boolean;
  mod: number;
  expression: number;
  bend: number;
}

const STORAGE_KEY = 'leffrel.keyboardInput';
const DEFAULTS: KeyboardSettings = { device: 'all', channel: -1, curve: 'linear', fixedVelocity: 100, timing: 'direct' };
const isController = (name: string) => /DDJ-FLX/i.test(name);

function loadSettings(): KeyboardSettings {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(STORAGE_KEY) : null;
    return raw ? { ...DEFAULTS, ...(JSON.parse(raw) as Partial<KeyboardSettings>) } : { ...DEFAULTS };
  } catch {
    return { ...DEFAULTS };
  }
}

export type KeyboardListener = (event: KeyboardEvent_, timestamp: number) => void;

class KeyboardInputImpl {
  settings: KeyboardSettings = loadSettings();
  ports: MidiPortSummary[] = [];
  controllers: ControllerState = { sustain: false, mod: 0, expression: 1, bend: 0 };
  /** Increments on every accepted message (activity LED). */
  activity = 0;
  lastDevice = '';
  status: 'idle' | 'requesting' | 'ready' | 'unsupported' | 'denied' = 'idle';
  private access: MIDIAccess | null = null;
  private readonly listeners = new Set<KeyboardListener>();
  private readonly stateListeners = new Set<() => void>();

  /** Requests MIDI access once and keeps the port list current (hot-plug). */
  async start(): Promise<void> {
    if (this.access || this.status === 'requesting') return;
    if (typeof navigator === 'undefined' || !navigator.requestMIDIAccess) {
      this.status = 'unsupported';
      this.emitState();
      return;
    }
    this.status = 'requesting';
    try {
      this.access = await navigator.requestMIDIAccess({ sysex: false });
    } catch {
      this.status = 'denied';
      this.emitState();
      return;
    }
    this.status = 'ready';
    this.bind();
    this.access.addEventListener('statechange', () => this.bind());
  }

  private bind(): void {
    const ports: MidiPortSummary[] = [];
    this.access?.inputs.forEach((input) => {
      input.removeEventListener('midimessage', this.onMessage);
      if (isController(input.name ?? '')) return;
      if (input.state === 'connected') input.addEventListener('midimessage', this.onMessage);
      ports.push({ id: input.id, name: input.name ?? input.id, manufacturer: input.manufacturer ?? '', state: input.state });
    });
    this.ports = ports;
    this.emitState();
  }

  private readonly onMessage = (e: Event) => {
    const event = e as MIDIMessageEvent;
    const port = event.target as MIDIInput;
    if (!event.data) return;
    if (this.settings.device !== 'all' && port.id !== this.settings.device) return;
    const parsed = parseKeyboardMessage(event.data);
    if (!parsed) return;
    if (this.settings.channel >= 0 && parsed.channel !== this.settings.channel) return;
    this.lastDevice = port.name ?? port.id;
    this.activity++;
    let out: KeyboardEvent_ = parsed;
    if (parsed.type === 'note' && parsed.on) out = { ...parsed, velocity: applyVelocityCurve(parsed.velocity, this.settings.curve, this.settings.fixedVelocity) };
    else if (parsed.type === 'sustain') this.controllers = { ...this.controllers, sustain: parsed.down };
    else if (parsed.type === 'mod') this.controllers = { ...this.controllers, mod: parsed.value };
    else if (parsed.type === 'expression') this.controllers = { ...this.controllers, expression: parsed.value };
    else if (parsed.type === 'bend') this.controllers = { ...this.controllers, bend: parsed.value };
    this.dispatch(out, event.timeStamp || performance.now());
  };

  /** Sends an event as if it came from hardware (on-screen pedal, tests). */
  dispatch(event: KeyboardEvent_, timestamp = performance.now()): void {
    if (event.type === 'sustain') this.controllers = { ...this.controllers, sustain: event.down };
    this.listeners.forEach((l) => l(event, timestamp));
    if (event.type !== 'note') this.emitState();
  }

  /** Panic: All Notes Off to every listener and controllers back to rest. */
  panic(): void {
    this.controllers = { sustain: false, mod: 0, expression: 1, bend: 0 };
    this.dispatch({ type: 'allNotesOff', channel: -1 });
    this.emitState();
  }

  update(patch: Partial<KeyboardSettings>): void {
    this.settings = { ...this.settings, ...patch };
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.settings));
    } catch {
      // storage unavailable (private mode)
    }
    this.emitState();
  }

  subscribe(listener: KeyboardListener): () => void {
    this.listeners.add(listener);
    void this.start();
    return () => this.listeners.delete(listener);
  }

  onState(listener: () => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  private emitState(): void {
    this.stateListeners.forEach((l) => l());
  }
}

export const keyboardInput = new KeyboardInputImpl();
