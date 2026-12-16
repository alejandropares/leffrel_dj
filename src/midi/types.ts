/**
 * Hardware-independent control vocabulary. The on-screen controller UI and
 * physical MIDI hardware both emit ControlEvents, which the ControlRouter
 * applies to the audio engine. That single path is what makes the virtual
 * and physical controllers stay in sync.
 */

export type DeckControl =
  | 'play'
  | 'cue'
  | 'sync'
  | 'master'
  | 'keyLock'
  | 'tempo'
  | 'tempoRange'
  | 'jogTouch'
  | 'jogScratch'
  | 'jogBend'
  | 'jogSearch'
  | 'shift'
  | 'loopIn'
  | 'loopOut'
  | 'reloopExit'
  | 'loopHalve'
  | 'loopDouble'
  | 'autoLoop'
  | 'beatJumpBack'
  | 'beatJumpForward'
  | 'padMode'
  | 'pad'
  | 'load'
  | 'stemGroup'
  | 'trim'
  | 'eqHigh'
  | 'eqMid'
  | 'eqLow'
  | 'colorFx'
  | 'fader'
  | 'headphoneCue'
  | 'crossfaderAssign';

export type GlobalControl =
  | 'crossfader'
  | 'masterLevel'
  | 'headphoneMix'
  | 'headphoneLevel'
  | 'browse'
  | 'browsePush'
  | 'beatFxOn'
  | 'beatFxLevel'
  | 'beatFxSelect'
  | 'beatFxBeatDown'
  | 'beatFxBeatUp'
  | 'beatFxChannel'
  | 'colorFxSelect'
  | 'smartCfx'
  | 'smartFader'
  | 'deckLayer';

export type ControlId = DeckControl | GlobalControl;

/** Performance pad modes on the FLX4 / FLX10. */
export type PadMode = 'hotCue' | 'padFx' | 'beatJump' | 'sampler' | 'beatLoop' | 'keyboard';
export const PAD_MODES: readonly PadMode[] = ['hotCue', 'padFx', 'beatJump', 'sampler', 'beatLoop', 'keyboard'];

export interface ControlEvent {
  control: ControlId;
  /** Deck 0..3 for deck/channel controls. */
  deck?: number;
  /** Pad index 0..7, pad mode, stem group index, beat FX channel, etc. */
  index?: number;
  /**
   * Buttons: 1 pressed / 0 released. Knobs & faders: 0..1.
   * Relative encoders (jog, browse): signed tick delta.
   */
  value: number;
  /** True when SHIFT was held (hardware sends a separate message for shifted controls). */
  shift?: boolean;
  /** Where the event came from; LED feedback is not echoed to its own source. */
  source: 'ui' | 'midi';
  /** Event time (performance.now()), used for jog velocity. */
  time: number;
}

export type MidiMessageKind = 'note' | 'cc';

/** How a raw MIDI value turns into a ControlEvent value. */
export type ValueEncoding =
  /** Note on/off or CC 0/127 → 1/0. */
  | 'button'
  /** 7-bit absolute → 0..1. */
  | 'absolute7'
  /** 14-bit absolute: MSB on `number`, LSB on `lsb` → 0..1. */
  | 'absolute14'
  /** Two's-complement-ish around 64 (64 = 0, 65 = +1, 63 = −1). */
  | 'relative64'
  /** 1..63 = +n, 127..65 = −(128−n). */
  | 'relativeSigned';

export interface MidiBinding {
  control: ControlId;
  kind: MidiMessageKind;
  /** MIDI channel 0..15. */
  channel: number;
  /** Note or CC number (MSB for 14-bit). */
  number: number;
  /** LSB CC number for 14-bit controls. */
  lsb?: number;
  encoding: ValueEncoding;
  deck?: number;
  index?: number;
  shift?: boolean;
  /** Whether the controller has an LED on this address that accepts feedback. */
  led?: boolean;
  /**
   * Whether this address has been checked against Pioneer's published MIDI
   * message list. Unverified bindings still work and can be re-learned.
   */
  verified: boolean;
}

export interface ControllerProfile {
  id: 'DDJ-FLX4' | 'DDJ-FLX10';
  name: string;
  /** Matched against Web MIDI port names for auto-detection. */
  portNamePattern: RegExp;
  decks: 2 | 4;
  /** Jog wheel resolution, used to convert ticks to platter speed. */
  jogTicksPerRevolution: number;
  /** EQ kill depth in dB for this mixer. */
  eqKillDb: number;
  bindings: MidiBinding[];
}

export interface MidiPortInfo {
  id: string;
  name: string;
  manufacturer: string;
  state: MIDIPortDeviceState;
}
