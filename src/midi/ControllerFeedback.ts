import { ledAddress, type MidiControllerManager } from './MidiControllerManager';
import { FLX10_COLOR_FX_BUTTONS, FLX10_PAD_COLOR } from './profiles';
import type { ControllerProfile, MidiBinding, PadMode } from './types';

/**
 * Everything the controller's LEDs, meters and jog displays show, as plain
 * data. ControllerFeedback turns it into MIDI-OUT messages; the functions are
 * pure so they can be tested without Web MIDI or an AudioContext.
 */
export interface FeedbackDeck {
  loaded: boolean;
  playing: boolean;
  /** Paused exactly on the cue point (CUE lit steady), vs elsewhere (CUE blinks). */
  atCue: boolean;
  synced: boolean;
  isMaster: boolean;
  keyLock: boolean;
  loopActive: boolean;
  loopInPending: boolean;
  /** Active loop length in beats, if any. */
  loopBeats: number | null;
  slip: boolean;
  quantize: boolean;
  tempoReset: boolean;
  keySynced: boolean;
  mixPointLink: boolean;
  stemGroups: [boolean, boolean, boolean]; // vocals, drums, inst
  hasStems: boolean;
  padMode: PadMode;
  hotCuePage: 0 | 1;
  /** Hot cue colours (hex) or null, 16 slots. */
  hotCues: (string | null)[];
  heldPad: number | null;
  /** This deck's 8 sampler slots: loaded / playing. */
  samplerLoaded: boolean[];
  samplerPlaying: boolean[];
  headphoneCue: boolean;
  vinyl: boolean;
  /** Pre-fader channel level in dBFS. */
  meterDb: number;
  // jog display
  position: number;
  duration: number;
  cuePoint: number;
  bpm: number;
  /** Tempo change in percent (e.g. +2.5). */
  tempoPercent: number;
  /** Key the deck plays in (Mixxx numbering) or null. */
  key: number | null;
  keyShift: number;
}

export interface FeedbackState {
  decks: FeedbackDeck[];
  beatFxOn: boolean;
  smartCfx: boolean;
  smartFader: boolean;
  colorFx: string;
  /** 0 vocal, 1 drums, 2 inst, null = none. */
  fxPart: number | null;
  samplerCue: boolean;
  /** Milliseconds, drives blinking. */
  time: number;
}

export interface OutMessage {
  status: number;
  data1: number;
  value: number;
}

const ON = 0x7f;
const OFF = 0x00;
const BLINK_MS = 250;
const BEAT_LOOP_SIZES = [1 / 4, 1 / 2, 1, 2, 4, 8, 16, 32];

const blink = (time: number) => Math.floor(time / BLINK_MS) % 2 === 0;

/** Nearest FLX10 palette colour for a hex colour (by hue). */
export function flx10PadColor(hex: string): number {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) return FLX10_PAD_COLOR.white;
  const [r, g, b] = [m[1], m[2], m[3]].map((v) => parseInt(v!, 16) / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  if (max - min < 0.08) return FLX10_PAD_COLOR.white;
  let hue: number;
  if (max === r) hue = ((g - b) / (max - min)) * 60;
  else if (max === g) hue = (2 + (b - r) / (max - min)) * 60;
  else hue = (4 + (r - g) / (max - min)) * 60;
  hue = (hue + 360) % 360;
  const wheel: [number, number][] = [
    [0, FLX10_PAD_COLOR.red],
    [30, FLX10_PAD_COLOR.orange],
    [55, FLX10_PAD_COLOR.yellow],
    [120, FLX10_PAD_COLOR.green],
    [185, FLX10_PAD_COLOR.cyan],
    [210, FLX10_PAD_COLOR.azure],
    [235, FLX10_PAD_COLOR.blue],
    [275, FLX10_PAD_COLOR.purple],
    [320, FLX10_PAD_COLOR.pink],
    [360, FLX10_PAD_COLOR.red],
  ];
  let best = wheel[0]!;
  for (const entry of wheel) if (Math.abs(entry[0] - hue) < Math.abs(best[0] - hue)) best = entry;
  return best[1];
}

/** Mode colours for the FLX10's RGB pads. */
const MODE_COLOR: Record<PadMode, number> = {
  hotCue: FLX10_PAD_COLOR.white,
  hotCue2: FLX10_PAD_COLOR.white,
  padFx: FLX10_PAD_COLOR.purple,
  padFx2: FLX10_PAD_COLOR.pink,
  beatJump: FLX10_PAD_COLOR.green,
  sampler: FLX10_PAD_COLOR.azure,
  keyboard: FLX10_PAD_COLOR.cyan,
  keyShift: FLX10_PAD_COLOR.orange,
  beatLoop: FLX10_PAD_COLOR.orange,
  loopRoll: FLX10_PAD_COLOR.yellow,
};

function padValue(profile: ControllerProfile, deck: FeedbackDeck, binding: MidiBinding, time: number): number | null {
  const mode = binding.padMode!;
  // Only the bank of the active mode drives the physical pads (the SHIFT bank mirrors it).
  if (mode !== deck.padMode) return null;
  const i = binding.index ?? 0;
  const rgb = profile.outputs.padLeds === 'rgb';
  const held = deck.heldPad === i;
  switch (mode) {
    case 'hotCue':
    case 'hotCue2': {
      const color = deck.hotCues[(mode === 'hotCue2' ? 8 : 0) + i];
      if (!color) return OFF;
      return rgb ? flx10PadColor(color) : ON;
    }
    case 'sampler': {
      if (!deck.samplerLoaded[i]) return OFF;
      if (deck.samplerPlaying[i]) return blink(time) ? (rgb ? MODE_COLOR.sampler : ON) : OFF;
      return rgb ? MODE_COLOR.sampler : ON;
    }
    case 'beatLoop': {
      const active = deck.loopActive && deck.loopBeats !== null && Math.abs(deck.loopBeats - BEAT_LOOP_SIZES[i]!) < 1e-3;
      if (rgb) return active ? FLX10_PAD_COLOR.white : MODE_COLOR.beatLoop;
      return active ? ON : OFF;
    }
    default:
      if (rgb) return held ? FLX10_PAD_COLOR.white : MODE_COLOR[mode];
      return held ? OFF : ON;
  }
}

/** LED value for one binding, or null if the binding has no state to show. */
export function ledValue(profile: ControllerProfile, binding: MidiBinding, state: FeedbackState): number | null {
  const deck = binding.deck !== undefined ? state.decks[binding.deck] : undefined;
  const on = (v: boolean | undefined) => (v ? ON : OFF);
  switch (binding.control) {
    case 'play':
      if (!deck) return null;
      // Pioneer: lit while playing, blinking when paused with a track loaded.
      return deck.playing ? ON : deck.loaded ? on(blink(state.time)) : OFF;
    case 'cue':
      if (!deck) return null;
      return !deck.loaded || deck.playing ? OFF : deck.atCue ? ON : on(blink(state.time));
    case 'sync':
    case 'tempoRange':
      return on(deck?.synced);
    case 'master':
      return on(deck?.isMaster);
    case 'keyLock':
      return on(deck?.keyLock);
    case 'loopIn':
    case 'loopOut':
      if (!deck) return null;
      return deck.loopInPending ? on(blink(state.time)) : on(deck.loopActive);
    case 'reloopExit':
      return on(deck?.loopActive);
    case 'slip':
      return on(deck?.slip);
    case 'quantize':
      return on(deck?.quantize);
    case 'tempoReset':
      return on(deck?.tempoReset);
    case 'keySync':
      return on(deck?.keySynced);
    case 'mixPointLink':
      return on(deck?.mixPointLink);
    case 'pageBack':
      return on(deck?.hotCuePage === 1);
    case 'pageForward':
      return on(deck?.hotCuePage === 0);
    case 'headphoneCue':
      return on(deck?.headphoneCue);
    case 'stemGroup':
      return deck ? on(deck.hasStems && deck.stemGroups[binding.index ?? 0]) : null;
    case 'padMode':
      if (!deck) return null;
      // Page-2 hot cues still light the HOT CUE button.
      return on(deck.padMode === binding.padMode || (binding.padMode === 'hotCue' && deck.padMode === 'hotCue2'));
    case 'pad':
      return deck ? padValue(profile, deck, binding, state.time) : null;
    case 'beatFxOn':
      return on(state.beatFxOn);
    case 'smartCfx':
      return on(state.smartCfx);
    case 'smartFader':
      return on(state.smartFader);
    case 'colorFxSelect':
      return on(state.colorFx === FLX10_COLOR_FX_BUTTONS[binding.index ?? 0] && state.colorFx !== 'filter');
    case 'fxPartSelect':
      return on(state.fxPart === binding.index);
    case 'samplerCue':
      return on(state.samplerCue);
    default:
      return null;
  }
}

export function computeLedOutputs(profile: ControllerProfile, bindings: readonly MidiBinding[], state: FeedbackState): OutMessage[] {
  const out: OutMessage[] = [];
  for (const binding of bindings) {
    const addr = ledAddress(binding);
    if (!addr) continue;
    const value = ledValue(profile, binding, state);
    if (value === null) continue;
    out.push({ status: (addr.kind === 'note' ? 0x90 : 0xb0) | addr.channel, data1: addr.number, value });
  }
  return out;
}

/**
 * FLX4 CH LEVEL METER bands (vendor list): green 0x26–0x40, 0x41–0x56,
 * orange 0x57–0x64, 0x65–0x76, red 0x77–0x7F. Mapped from dBFS so the LEDs
 * read like the on-screen meter.
 */
const METER_POINTS: [number, number][] = [
  [-36, 0x00],
  [-30, 0x26],
  [-18, 0x41],
  [-12, 0x57],
  [-6, 0x65],
  [-1, 0x77],
  [0, 0x7f],
];

export function meterValue(db: number): number {
  if (db <= METER_POINTS[0]![0]) return 0;
  for (let i = 1; i < METER_POINTS.length; i++) {
    const [d1, v1] = METER_POINTS[i]!;
    const [d0, v0] = METER_POINTS[i - 1]!;
    if (db <= d1) return Math.round(v0 + ((db - d0) / (d1 - d0)) * (v1 - v0));
  }
  return 0x7f;
}

export function computeMeterOutputs(profile: ControllerProfile, state: FeedbackState): OutMessage[] {
  const meter = profile.outputs.levelMeter;
  if (!meter) return [];
  return state.decks.slice(0, profile.decks).map((d, i) => ({ status: 0xb0 | i, data1: meter.cc, value: meterValue(d.meterDb) }));
}

export function computeIlluminationOutputs(profile: ControllerProfile, state: FeedbackState): OutMessage[] {
  const out: OutMessage[] = [];
  const loaded = profile.outputs.trackLoaded;
  if (loaded) {
    loaded.notes.forEach((note, i) => out.push({ status: 0x90 | loaded.channel, data1: note, value: state.decks[i]?.loaded ? ON : OFF }));
  }
  const vinyl = profile.outputs.vinylMode;
  if (vinyl) {
    state.decks.slice(0, profile.decks).forEach((d, i) => out.push({ status: 0x90 | i, data1: vinyl.note, value: d.vinyl ? ON : OFF }));
  }
  return out;
}

// --------------------------------------------------------------- jog display
const JOG_CHANNEL = 15;
const RPS_33 = 100 / 3 / 60;

/** Position on a 33⅓ RPM platter in degrees (0..359). */
export function platterDegrees(seconds: number): number {
  const turns = Math.max(0, seconds) * RPS_33;
  return Math.floor((turns - Math.floor(turns)) * 360) % 360;
}

/**
 * FLX10 jog-display key number: majors in semitone order, each followed by
 * its relative minor (1 C, 2 Am, 3 Db, 4 Bbm, …), 0 = none. Input uses the
 * Mixxx numbering (1..12 major, 13..24 minor).
 */
export function jogDisplayKey(key: number | null): number {
  if (!key) return 0;
  if (key <= 12) return (key - 1) * 2 + 1;
  return ((key - 13 + 3) % 12) * 2 + 2;
}

const cc14 = (channel: number, msb: number, value: number): OutMessage[] => {
  const v = Math.max(0, Math.min(16383, Math.round(value)));
  return [
    { status: 0xb0 | channel, data1: msb, value: (v >> 7) & 0x7f },
    { status: 0xb0 | channel, data1: msb + 0x20, value: v & 0x7f },
  ];
};

/** Messages that switch the FLX10 jog screens to MIDI-driven data. */
export function jogDisplayInit(): OutMessage[] {
  const out: OutMessage[] = [];
  for (let i = 0; i < 4; i++) {
    out.push({ status: 0x90 | JOG_CHANNEL, data1: 0x5d + i, value: 0x00 });
    out.push({ status: 0xb0 | JOG_CHANNEL, data1: 0x09 + i, value: 0x01 });
  }
  return out;
}

export function computeJogDisplayOutputs(profile: ControllerProfile, state: FeedbackState): OutMessage[] {
  if (!profile.outputs.jogDisplay) return [];
  const out: OutMessage[] = [];
  state.decks.slice(0, 4).forEach((d, i) => {
    const remaining = Math.max(0, d.duration - d.position);
    out.push(...cc14(JOG_CHANNEL, 0x10 + i, d.loaded ? platterDegrees(d.position) : 0));
    out.push(...cc14(JOG_CHANNEL, 0x1c + i, d.loaded ? platterDegrees(d.cuePoint) : 0x3fff));
    out.push(...cc14(JOG_CHANNEL, 0x14 + i, d.loaded ? Math.min(9999, Math.round(d.bpm * 10)) : 0));
    out.push(...cc14(JOG_CHANNEL, 0x18 + i, Math.round((Math.max(-100, Math.min(100, d.tempoPercent)) + 100) * 10)));
    out.push({ status: 0xb0 | JOG_CHANNEL, data1: 0x42 + 2 * i, value: Math.min(99, Math.floor((d.loaded ? remaining : 0) / 60)) });
    out.push({ status: 0xb0 | JOG_CHANNEL, data1: 0x43 + 2 * i, value: Math.floor(d.loaded ? remaining : 0) % 60 });
    out.push({ status: 0x90 | JOG_CHANNEL, data1: 0x14 + i, value: ON }); // time shown as remaining
    out.push({ status: 0xb0 | i, data1: 0x49, value: d.loaded ? jogDisplayKey(d.key) : 0 });
    out.push({ status: 0xb0 | i, data1: 0x4a, value: 0x0d + Math.max(-12, Math.min(12, d.keyShift)) });
    out.push({ status: 0x90 | JOG_CHANNEL, data1: 0x20 + i, value: d.keyLock ? ON : OFF });
    out.push({ status: 0x90 | JOG_CHANNEL, data1: 0x18 + i, value: d.isMaster ? ON : OFF });
    out.push({ status: 0x90 | JOG_CHANNEL, data1: 0x1c + i, value: d.synced ? ON : OFF });
  });
  return out;
}

/** Everything to send for one frame of state (the manager drops unchanged values). */
export function computeAllOutputs(profile: ControllerProfile, bindings: readonly MidiBinding[], state: FeedbackState): OutMessage[] {
  return [
    ...computeLedOutputs(profile, bindings, state),
    ...computeMeterOutputs(profile, state),
    ...computeIlluminationOutputs(profile, state),
    ...computeJogDisplayOutputs(profile, state),
  ];
}

/**
 * Runs the feedback loop: ~30 Hz for LEDs, meters and jog displays. Only
 * changed values reach the wire (MidiControllerManager de-duplicates).
 */
export class ControllerFeedback {
  private timer: ReturnType<typeof setInterval> | null = null;
  private initializedFor: string | null = null;

  constructor(
    private readonly midi: MidiControllerManager,
    private readonly readState: () => FeedbackState,
    private readonly intervalMs = 33,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.flush(), this.intervalMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Sends the current state now (also used right after a controller attaches). */
  flush(): void {
    const connection = this.midi.current;
    if (!connection?.output) {
      this.initializedFor = null;
      return;
    }
    const { profile } = connection;
    if (this.initializedFor !== connection.input.id) {
      this.initializedFor = connection.input.id;
      this.midi.invalidateOutputs();
      if (profile.outputs.jogDisplay) for (const m of jogDisplayInit()) this.sendRaw(m, true);
    }
    for (const m of computeAllOutputs(profile, this.midi.bindings, this.readState())) this.sendRaw(m);
  }

  private sendRaw(m: OutMessage, force = false): void {
    const channel = m.status & 0x0f;
    if ((m.status & 0xf0) === 0x90) this.midi.sendNote(channel, m.data1, m.value, force);
    else this.midi.sendCC(channel, m.data1, m.value, force);
  }
}
