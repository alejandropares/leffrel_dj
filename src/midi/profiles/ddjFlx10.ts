import type { ControllerProfile, MappingSource, MidiBinding, PadMode } from '../types';
import { cc, cc14, note, padBank } from './builders';
import provenance from './flx10-provenance.json';

/**
 * Pioneer DDJ-FLX10 — 4 decks on two layers (DECK 1/3, DECK 2/4).
 *
 * Addresses come from AlphaTheta's "DDJ-FLX10 MIDI message list" (E1). That
 * PDF could not be downloaded directly, so the map uses two independent
 * transcriptions of it (openwave-studio/opendj and alex-foster-personal/opendj)
 * and labels each binding with its provenance:
 *   list-hw      in the official-list transcription AND used by the
 *                hardware-tested Veezuhz Mixxx mapping
 *   list         in the official-list transcription (both agree where they overlap)
 *   list-single  only in the second transcription (mix point, page, FX part,
 *                sampler cue/volume, mic, input select)
 *
 * Channel layout (status low nibble):
 *   0..3   decks 1..4 (the hardware switches layers itself and sends on the
 *          selected deck's channel)
 *   4      Beat FX
 *   6      global mixer, browser, Sound Color FX buttons
 *   7/8, 9/10, 11/12, 13/14   pads of decks 1..4 (normal / SHIFT)
 *   15     jog-display data (MIDI-OUT only)
 */

const LIST = new Set(provenance.list);
const HW = new Set(provenance.hardwareTested);
const hex2 = (v: number) => v.toString(16).toUpperCase().padStart(2, '0');

/** Provenance label derived from the transcription fixtures. */
function src(kind: 'note' | 'cc', channel: number, number: number): MappingSource {
  const k = hex2((kind === 'note' ? 0x90 : 0xb0) | channel) + hex2(number);
  if (HW.has(k)) return 'list-hw';
  if (LIST.has(k)) return 'list';
  return 'list-single';
}
type NoteExtra = Parameters<typeof note>[4];
const n = (control: Parameters<typeof note>[0], channel: number, number: number, extra: NoteExtra = {}) =>
  note(control, channel, number, src('note', channel, number), extra);
const c14 = (control: Parameters<typeof cc14>[0], channel: number, msb: number, extra: NoteExtra = {}) =>
  cc14(control, channel, msb, src('cc', channel, msb), extra);
const rel = (control: Parameters<typeof cc>[0], channel: number, number: number, extra: NoteExtra = {}) =>
  cc(control, channel, number, 'relative64', src('cc', channel, number), extra);

const PAD_MODE_BUTTONS: { mode: PadMode; number: number; shift: boolean; ledNumber?: number }[] = [
  { mode: 'hotCue', number: 0x1b, shift: false },
  { mode: 'padFx', number: 0x1e, shift: false },
  { mode: 'beatJump', number: 0x20, shift: false },
  { mode: 'sampler', number: 0x22, shift: false },
  { mode: 'keyboard', number: 0x69, shift: true },
  // FLX10 quirk: SHIFT+PAD FX (PAD FX2) lights on the note SHIFT+SAMPLER sends, and vice versa.
  { mode: 'padFx2', number: 0x6b, shift: true, ledNumber: 0x6f },
  { mode: 'beatLoop', number: 0x6d, shift: true },
  { mode: 'keyShift', number: 0x6f, shift: true, ledNumber: 0x6b },
];
export const FLX10_PAD_MODES: PadMode[] = ['hotCue', 'padFx', 'beatJump', 'sampler', 'keyboard', 'padFx2', 'beatLoop', 'keyShift'];

function deckBindings(deck: 0 | 1 | 2 | 3): MidiBinding[] {
  const ch = deck;
  const b: MidiBinding[] = [
    n('play', ch, 0x0b, { deck, led: true }),
    n('play', ch, 0x47, { deck, shift: true, led: true }),
    n('cue', ch, 0x0c, { deck, led: true }),
    n('cue', ch, 0x48, { deck, shift: true }),
    // ACTIVE PART (Part ISO / stems), index = STEM_GROUPS order: vocals, drums, inst
    n('stemGroup', ch, 0x0e, { deck, index: 0, led: true }),
    n('stemGroup', ch, 0x0d, { deck, index: 1, led: true }),
    n('stemGroup', ch, 0x0f, { deck, index: 2, led: true }),
    // LOOP IN / 1/2X and LOOP OUT / 2X send different notes while a loop is active
    n('loopIn', ch, 0x10, { deck, led: true }),
    n('loopIn', ch, 0x4c, { deck, shift: true }),
    n('loopHalve', ch, 0x12, { deck }),
    n('loopOut', ch, 0x11, { deck, led: true }),
    n('loopOut', ch, 0x4d, { deck, shift: true }),
    n('loopDouble', ch, 0x13, { deck }),
    n('reloopExit', ch, 0x14, { deck, led: true }),
    n('reloopExit', ch, 0x50, { deck, shift: true }),
    n('cueLoopCallBack', ch, 0x51, { deck }),
    n('cueLoopCallBack', ch, 0x3d, { deck, shift: true }),
    n('cueLoopCallForward', ch, 0x53, { deck }),
    n('cueLoopCallForward', ch, 0x3e, { deck, shift: true }),
    n('slipReverse', ch, 0x15, { deck }),
    n('slipReverse', ch, 0x38, { deck, shift: true }),
    n('slip', ch, 0x40, { deck, led: true }),
    n('slip', ch, 0x17, { deck, shift: true }),
    n('quantize', ch, 0x35, { deck, led: true }),
    n('quantize', ch, 0x68, { deck, shift: true }),
    n('tempoReset', ch, 0x41, { deck, led: true }),
    n('tempoRange', ch, 0x60, { deck, shift: true }),
    n('keySync', ch, 0x65, { deck, led: true }),
    n('keySyncLongPress', ch, 0x1a, { deck }),
    n('keySync', ch, 0x64, { deck, shift: true }),
    n('sync', ch, 0x58, { deck, led: true }),
    n('syncLongPress', ch, 0x78, { deck }),
    n('master', ch, 0x5c, { deck, shift: true, led: true }),
    n('beatJumpBack', ch, 0x5e, { deck }),
    n('beatJumpForward', ch, 0x5f, { deck }),
    n('beatJumpBack', ch, 0x61, { deck, shift: true }),
    n('beatJumpForward', ch, 0x62, { deck, shift: true }),
    n('beatJumpBackLong', ch, 0x70, { deck }),
    n('beatJumpForwardLong', ch, 0x71, { deck }),
    n('mixPointSelectBack', ch, 0x59, { deck }),
    n('mixPointSelectForward', ch, 0x5a, { deck }),
    n('mixPointLink', ch, 0x4a, { deck, led: true }),
    n('pageBack', ch, 0x24, { deck, led: true }),
    n('pageForward', ch, 0x2c, { deck, led: true }),
    n('shift', ch, 0x3f, { deck }),
    n('deckSelect', ch, 0x3c, { deck }),
    // Jog: side = bend, top = scratch (vinyl on) / bend (vinyl off), SHIFT = search
    n('jogTouch', ch, 0x36, { deck }),
    n('jogTouch', ch, 0x67, { deck, shift: true }),
    rel('jogBend', ch, 0x21, { deck }),
    rel('jogScratch', ch, 0x22, { deck }),
    rel('jogBend', ch, 0x23, { deck, index: 1 }),
    rel('jogSearch', ch, 0x26, { deck, shift: true }),
    rel('jogSearch', ch, 0x29, { deck, shift: true, index: 1 }),
    c14('tempo', ch, 0x00, { deck }),
    // Mixer strip
    c14('trim', ch, 0x04, { deck }),
    c14('eqHigh', ch, 0x07, { deck }),
    c14('eqMid', ch, 0x0b, { deck }),
    c14('eqLow', ch, 0x0f, { deck }),
    c14('fader', ch, 0x13, { deck }),
    n('headphoneCue', ch, 0x54, { deck, led: true }),
    n('headphoneCue', ch, 0x39, { deck, shift: true }),
    n('faderStart', ch, 0x66, { deck, index: 0, shift: true }),
    n('faderStart', ch, 0x52, { deck, index: 1, shift: true }),
    n('faderStart', ch, 0x5d, { deck, index: 2, shift: true }),
    // CROSSFADER ASSIGN switch: A / THRU / B (index 0 / 1 / 2)
    n('crossfaderAssign', ch, 0x16, { deck, index: 0 }),
    n('crossfaderAssign', ch, 0x1d, { deck, index: 1 }),
    n('crossfaderAssign', ch, 0x18, { deck, index: 2 }),
    n('inputSelect', ch, 0x55, { deck }),
    c14('colorFx', 6, 0x17 + deck, { deck }),
    n('load', 6, 0x46 + deck, { deck }),
    n('load', 6, [0x5d, 0x6d, 0x5e, 0x6f][deck]!, { deck, shift: true }),
  ];
  for (const { mode, number, shift, ledNumber } of PAD_MODE_BUTTONS) {
    b.push(n('padMode', ch, number, { deck, padMode: mode, shift, led: ledNumber !== undefined ? { number: ledNumber } : true }));
  }
  const padChannel = 7 + deck * 2;
  const padSrc = (c: number, num: number) => src('note', c, num);
  for (const mode of FLX10_PAD_MODES) {
    b.push(...padBank(deck, padChannel, mode, padSrc, false, 'rgb'));
    b.push(...padBank(deck, padChannel + 1, mode, padSrc, true, 'rgb'));
  }
  // FLX10-only pad layers (no SHIFT variant in the list): HOT CUE page 2 (notes 0x08-0x0F) and LOOP ROLL
  b.push(...padBank(deck, padChannel, 'hotCue2', padSrc, false, 'rgb'));
  b.push(...padBank(deck, padChannel, 'loopRoll', padSrc, false, 'rgb'));
  return b;
}

/** BEAT FX SELECT dial positions (note 0x20 + position on channel 5). */
export const FLX10_BEAT_FX_DIAL = [
  'low-cut-echo',
  'echo',
  'mt-delay',
  'spiral',
  'reverb',
  'trans',
  'enigma-jet',
  'flanger',
  'phaser',
  'stretch',
  'slip-roll',
  'roll',
  'mobius-saw',
  'mobius-tri',
] as const;
/** BEAT FX CH SELECT dial positions (note 0x10 + position). */
export const FLX10_FX_CHANNEL_DIAL = ['CH1', 'CH2', 'CH3', 'CH4', 'MASTER', 'MIC', 'SAMPLER'] as const;
/** SOUND COLOR FX buttons (notes 0x00..0x05 on channel 7). */
export const FLX10_COLOR_FX_BUTTONS = ['space', 'dub-echo', 'crush', 'pitch', 'noise', 'filter'] as const;

const globalBindings: MidiBinding[] = [
  ...FLX10_BEAT_FX_DIAL.map((_, i) => n('beatFxSelectPosition', 4, 0x20 + i, { index: i })),
  ...FLX10_FX_CHANNEL_DIAL.map((_, i) => n('beatFxChannel', 4, 0x10 + i, { index: i })),
  c14('beatFxLevel', 4, 0x02),
  n('beatFxOn', 4, 0x47, { led: { number: 0x46 } }),
  n('beatFxRelease', 4, 0x43, { shift: true }),
  n('beatFxBeatDown', 4, 0x4a),
  n('beatFxBeatDown', 4, 0x66, { shift: true }),
  n('beatFxBeatUp', 4, 0x4b),
  n('beatFxBeatUp', 4, 0x6b, { shift: true }),
  ...FLX10_COLOR_FX_BUTTONS.map((_, i) => n('colorFxSelect', 6, i, { index: i, led: true })),
  ...FLX10_COLOR_FX_BUTTONS.map((_, i) => n('colorFxSelect', 6, 0x08 + i, { index: i, shift: true })),
  // FX PART SELECT: VOCAL, DRUMS, INST (same order as STEM_GROUPS)
  n('fxPartSelect', 6, 0x1b, { index: 0, led: true }),
  n('fxPartSelect', 6, 0x1c, { index: 1, led: true }),
  n('fxPartSelect', 6, 0x1d, { index: 2, led: true }),
  c14('masterLevel', 6, 0x08),
  c14('boothLevel', 6, 0x09),
  n('masterCue', 6, 0x63),
  n('masterCue', 6, 0x62, { shift: true }),
  c14('headphoneMix', 6, 0x0c),
  c14('headphoneLevel', 6, 0x0d),
  c14('samplerVolume', 6, 0x03),
  n('samplerCue', 6, 0x69, { led: true }),
  c14('micEqHigh', 6, 0x07),
  c14('micEqLow', 6, 0x0f),
  n('micSwitch', 6, 0x6a),
  c14('crossfader', 6, 0x1f),
  n('crossfaderStart', 6, 0x50, { index: 0, shift: true }),
  n('crossfaderStart', 6, 0x51, { index: 1, shift: true }),
  n('crossfaderStart', 6, 0x52, { index: 2, shift: true }),
  n('crossfaderStart', 6, 0x53, { index: 3, shift: true }),
  cc('browse', 6, 0x40, 'relativeSigned', src('cc', 6, 0x40)),
  cc('browse', 6, 0x64, 'relativeSigned', src('cc', 6, 0x64), { shift: true }),
  n('back', 6, 0x65),
  n('back', 6, 0x66, { shift: true }),
  n('view', 6, 0x7a),
  n('viewLongPress', 6, 0x67),
  n('view', 6, 0x68, { shift: true }),
  n('deckLayer', 6, 0x7c, { index: 0, shift: true }),
  n('deckLayer', 6, 0x7d, { index: 1, shift: true }),
];

export const DDJ_FLX10: ControllerProfile = {
  id: 'DDJ-FLX10',
  name: 'Pioneer DDJ-FLX10',
  portNamePattern: /DDJ-?FLX10/i,
  decks: 4,
  jogTicksPerRevolution: 720,
  eqKillDb: -80,
  hardwareLevels: ['masterLevel', 'boothLevel', 'headphoneLevel', 'micEqHigh', 'micEqLow', 'micSwitch'],
  provenance: 'AlphaTheta "DDJ-FLX10 MIDI message list" E1 via two independent transcriptions; cross-checked with the hardware-tested Veezuhz Mixxx mapping',
  outputs: { levelMeter: { cc: 0x02 }, jogDisplay: true, padLeds: 'rgb' },
  bindings: [...deckBindings(0), ...deckBindings(1), ...deckBindings(2), ...deckBindings(3), ...globalBindings],
};

/**
 * FLX10 RGB pad palette: velocity = colour number on a hue wheel
 * (1 blue … 21 green … 29 yellow … 41 red … 61 purple, 127 ≈ white; 0 = dim).
 */
export const FLX10_PAD_COLOR = {
  off: 0,
  blue: 1,
  azure: 9,
  cyan: 17,
  green: 21,
  yellow: 29,
  orange: 37,
  red: 41,
  pink: 53,
  purple: 61,
  white: 127,
} as const;
