/**
 * Hardware-independent control vocabulary. The on-screen controller UI and
 * physical MIDI hardware both emit ControlEvents, which the ControlRouter
 * applies to the audio engine. That single path is what keeps the virtual
 * and physical controllers in sync.
 *
 * Pioneer controllers implement SHIFT in firmware: a shifted control sends
 * a different note/CC (or, for pads, a different MIDI channel). Bindings for
 * those messages carry `shift: true`; the router gives them their shifted
 * meaning.
 */

export type DeckControl =
  | 'play'
  | 'cue'
  | 'sync'
  | 'syncLongPress'
  | 'master'
  | 'keyLock'
  | 'tempo'
  | 'tempoRange'
  | 'tempoReset'
  | 'keySync'
  | 'keySyncLongPress'
  | 'quantize'
  | 'slip'
  | 'slipReverse'
  | 'jogTouch'
  | 'jogScratch'
  | 'jogBend'
  | 'jogSearch'
  | 'shift'
  | 'deckSelect'
  | 'loopIn'
  | 'loopOut'
  | 'reloopExit'
  | 'loopHalve'
  | 'loopDouble'
  | 'cueLoopCallBack'
  | 'cueLoopCallForward'
  | 'autoLoop'
  | 'beatJumpBack'
  | 'beatJumpForward'
  | 'beatJumpBackLong'
  | 'beatJumpForwardLong'
  | 'mixPointSelectBack'
  | 'mixPointSelectForward'
  | 'mixPointLink'
  | 'padMode'
  | 'pad'
  | 'pageBack'
  | 'pageForward'
  | 'load'
  | 'stemGroup'
  | 'trim'
  | 'eqHigh'
  | 'eqMid'
  | 'eqLow'
  | 'colorFx'
  | 'fader'
  | 'faderStart'
  | 'headphoneCue'
  | 'crossfaderAssign'
  | 'inputSelect';

export type GlobalControl =
  | 'crossfader'
  | 'crossfaderStart'
  | 'masterLevel'
  | 'masterCue'
  | 'boothLevel'
  | 'headphoneMix'
  | 'headphoneLevel'
  | 'micLevel'
  | 'micEqHigh'
  | 'micEqLow'
  | 'micSwitch'
  | 'samplerVolume'
  | 'samplerCue'
  | 'browse'
  | 'browsePush'
  | 'back'
  | 'view'
  | 'viewLongPress'
  | 'beatFxOn'
  | 'beatFxRelease'
  | 'beatFxLevel'
  | 'beatFxSelect'
  | 'beatFxSelectPosition'
  | 'beatFxBeatDown'
  | 'beatFxBeatUp'
  | 'beatFxChannel'
  | 'fxChannelSwitch'
  | 'fxPartSelect'
  | 'colorFxSelect'
  | 'smartCfx'
  | 'smartFader'
  | 'deckLayer'
  | 'monoStereo';

export type ControlId = DeckControl | GlobalControl;

/** Performance pad modes on the FLX4 / FLX10 (+ FLX10 page-2 hot cues and loop roll). */
export type PadMode = 'hotCue' | 'padFx' | 'beatJump' | 'sampler' | 'keyboard' | 'padFx2' | 'beatLoop' | 'keyShift' | 'hotCue2' | 'loopRoll';
export const PAD_MODES: readonly PadMode[] = ['hotCue', 'padFx', 'beatJump', 'sampler', 'keyboard', 'padFx2', 'beatLoop', 'keyShift', 'hotCue2', 'loopRoll'];

export interface ControlEvent {
  control: ControlId;
  /** Deck 0..3 for deck/channel controls. */
  deck?: number;
  /** Pad index 0..7, stem group, FX channel/type position, fader-start kind, etc. */
  index?: number;
  /** Pad layer the hardware reported (hardware pads encode their mode in the note number). */
  padMode?: PadMode;
  /**
   * Buttons: 1 pressed / 0 released. Knobs & faders: 0..1.
   * Relative encoders (jog, browse): signed tick delta.
   */
  value: number;
  /** True when this message is the controller's SHIFT variant of the control. */
  shift?: boolean;
  /** Where the event came from; LED feedback is not echoed to its own source. */
  source: 'ui' | 'midi';
  /** Event time (performance.now()), used for jog velocity and tap tempo. */
  time: number;
}

export type MidiMessageKind = 'note' | 'cc';

/** How a raw MIDI value turns into a ControlEvent value. */
export type ValueEncoding =
  /** Note on/off (note-on velocity 0 = release) → 1/0. */
  | 'button'
  /** 7-bit absolute → 0..1. */
  | 'absolute7'
  /** 14-bit absolute: MSB on `number`, LSB on `lsb` → 0..1. */
  | 'absolute14'
  /** Pioneer jog: 0x41.. clockwise, ..0x3F counter-clockwise (64 = no movement). */
  | 'relative64'
  /** Pioneer browse: 0x01.. clockwise, 0x7F.. counter-clockwise. */
  | 'relativeSigned';

/**
 * Where an address comes from.
 * - `vendor-pdf`: read from the manufacturer's MIDI message list PDF itself.
 * - `list-hw`: from the official list (independent transcriptions agree) and
 *   also used by a mapping tested on the physical controller.
 * - `list`: from the official list, two transcriptions agree.
 * - `list-single`: from the official list, one transcription only.
 * - `learned`: overridden by the user with MIDI learn.
 */
export type MappingSource = 'vendor-pdf' | 'list-hw' | 'list' | 'list-single' | 'learned';

export interface LedSpec {
  /** Output address when it differs from the input (FLX10 pad-mode LED quirk). */
  channel?: number;
  number?: number;
  /** `rgb` pads take a palette colour number as velocity (FLX10). */
  kind?: 'onoff' | 'rgb';
}

export interface MidiBinding {
  control: ControlId;
  kind: MidiMessageKind;
  /** MIDI channel 0..15 (status low nibble). */
  channel: number;
  /** Note or CC number (MSB for 14-bit). */
  number: number;
  /** LSB CC number for 14-bit controls (Pioneer: MSB + 0x20). */
  lsb?: number;
  encoding: ValueEncoding;
  deck?: number;
  index?: number;
  padMode?: PadMode;
  shift?: boolean;
  /** Present when the controller accepts LED feedback for this control. */
  led?: LedSpec;
  source: MappingSource;
}

/** Controller-specific feedback beyond button LEDs. */
export interface ProfileOutputs {
  /** CH LEVEL METER: CC on each deck channel; the value bands differ per model. */
  levelMeter?: { cc: number };
  /** FLX4 "LOADED" illumination: note per deck on this channel, 0x7F = loaded. */
  trackLoaded?: { channel: number; notes: number[] };
  /** FLX4 vinyl mode is set only from the software: note on each deck channel. */
  vinylMode?: { note: number };
  /** FLX10 jog-display data over MIDI channel 16. */
  jogDisplay?: boolean;
  /** Pads light single-colour (0x7F) or take palette colours (FLX10 RGB). */
  padLeds: 'onoff' | 'rgb';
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
  /**
   * Controls whose level is applied by the unit's own analog/DSP stage
   * (master, booth, headphone level, mic). Their MIDI is shown in the UI but
   * not applied again in software, to avoid double attenuation.
   */
  hardwareLevels: ControlId[];
  bindings: MidiBinding[];
  outputs: ProfileOutputs;
  /** Documentation of where the map came from. */
  provenance: string;
}

export interface MidiPortInfo {
  id: string;
  name: string;
  manufacturer: string;
  state: MIDIPortDeviceState;
}
