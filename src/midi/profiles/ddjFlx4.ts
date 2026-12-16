import type { ControllerProfile, MidiBinding, PadMode } from '../types';
import { cc, cc14, note, padBank } from './builders';

/**
 * Pioneer DDJ-FLX4 — 2 decks.
 *
 * Every address below is taken from Pioneer DJ / AlphaTheta's
 * "DDJ-FLX4 List of MIDI messages" Ver 1.0, and is checked against a
 * fixture extracted from that PDF (tests/fixtures/ddj-flx4-midi-list.json).
 *
 * Channel layout (status low nibble):
 *   0 / 1      deck 1 / deck 2 (transport, jog, tempo, loop, mixer strip)
 *   4 / 5      Beat FX (CH1 / CH2 side of the FX CH SELECT switch)
 *   6          global mixer + browser (MIDI channel 7)
 *   7 / 8      deck 1 pads / deck 1 pads with SHIFT
 *   9 / 10     deck 2 pads / deck 2 pads with SHIFT
 *   15         illumination (MIDI-OUT only)
 *
 * The unit never sends 0x8n note-off; a release is note-on with velocity 0.
 * BEAT SYNC sends its message on release (vendor footnote *3).
 */

const SRC = 'vendor-pdf' as const;
const PAD_CHANNEL: Record<0 | 1, { normal: number; shift: number }> = { 0: { normal: 7, shift: 8 }, 1: { normal: 9, shift: 10 } };

/** Pad mode buttons on the deck channel; the shifted modes send their own notes. */
const PAD_MODE_BUTTONS: { mode: PadMode; number: number; shift: boolean }[] = [
  { mode: 'hotCue', number: 0x1b, shift: false },
  { mode: 'padFx', number: 0x1e, shift: false },
  { mode: 'beatJump', number: 0x20, shift: false },
  { mode: 'sampler', number: 0x22, shift: false },
  { mode: 'keyboard', number: 0x69, shift: true },
  { mode: 'padFx2', number: 0x6b, shift: true },
  { mode: 'beatLoop', number: 0x6d, shift: true },
  { mode: 'keyShift', number: 0x6f, shift: true },
];
export const FLX4_PAD_MODES: PadMode[] = ['hotCue', 'padFx', 'beatJump', 'sampler', 'keyboard', 'padFx2', 'beatLoop', 'keyShift'];

function deckBindings(deck: 0 | 1): MidiBinding[] {
  const ch = deck;
  const b: MidiBinding[] = [
    note('play', ch, 0x0b, SRC, { deck, led: true }),
    note('play', ch, 0x0e, SRC, { deck, shift: true, led: true }),
    note('cue', ch, 0x0c, SRC, { deck, led: true }),
    note('cue', ch, 0x48, SRC, { deck, shift: true, led: true }),
    note('shift', ch, 0x3f, SRC, { deck }),
    // JOG DIAL: platter top (vinyl mode on → scratch, off → bend), wheel side (bend), SHIFT (search)
    cc('jogScratch', ch, 0x22, 'relative64', SRC, { deck }),
    cc('jogBend', ch, 0x23, 'relative64', SRC, { deck, index: 1 }),
    cc('jogSearch', ch, 0x29, 'relative64', SRC, { deck, shift: true }),
    cc('jogBend', ch, 0x21, 'relative64', SRC, { deck }),
    note('jogTouch', ch, 0x36, SRC, { deck }),
    note('jogTouch', ch, 0x67, SRC, { deck, shift: true }),
    // Loop section
    note('loopIn', ch, 0x10, SRC, { deck, led: true }),
    note('loopIn', ch, 0x4c, SRC, { deck, shift: true, led: true }),
    note('loopOut', ch, 0x11, SRC, { deck, led: true }),
    note('loopOut', ch, 0x4e, SRC, { deck, shift: true, led: true }),
    note('reloopExit', ch, 0x4d, SRC, { deck }),
    note('reloopExit', ch, 0x50, SRC, { deck, shift: true }),
    note('cueLoopCallBack', ch, 0x51, SRC, { deck }),
    note('cueLoopCallBack', ch, 0x3e, SRC, { deck, shift: true }),
    note('cueLoopCallForward', ch, 0x53, SRC, { deck }),
    note('cueLoopCallForward', ch, 0x3d, SRC, { deck, shift: true }),
    // BEAT SYNC: press / long press / SHIFT
    note('sync', ch, 0x58, SRC, { deck, led: true }),
    note('syncLongPress', ch, 0x5c, SRC, { deck }),
    note('tempoRange', ch, 0x60, SRC, { deck, shift: true, led: true }),
    cc14('tempo', ch, 0x00, SRC, { deck }),
    // Mixer strip (deck channel)
    cc14('trim', ch, 0x04, SRC, { deck }),
    cc14('eqHigh', ch, 0x07, SRC, { deck }),
    cc14('eqMid', ch, 0x0b, SRC, { deck }),
    cc14('eqLow', ch, 0x0f, SRC, { deck }),
    cc14('fader', ch, 0x13, SRC, { deck }),
    note('headphoneCue', ch, 0x54, SRC, { deck, led: true }),
    note('headphoneCue', ch, 0x68, SRC, { deck, shift: true, led: true }),
    // SHIFT + channel fader / crossfader start (the crossfader start sends on the deck channel too)
    note('faderStart', ch, 0x66, SRC, { deck, index: 0, shift: true }),
    note('faderStart', ch, 0x52, SRC, { deck, index: 1, shift: true }),
    // Sound color FX knob lives on the global channel
    cc14('colorFx', 6, deck === 0 ? 0x17 : 0x18, SRC, { deck }),
    note('load', 6, deck === 0 ? 0x46 : 0x47, SRC, { deck }),
    note('load', 6, deck === 0 ? 0x68 : 0x7a, SRC, { deck, shift: true }),
  ];
  for (const { mode, number, shift } of PAD_MODE_BUTTONS) {
    b.push(note('padMode', ch, number, SRC, { deck, padMode: mode, shift, led: true }));
  }
  const { normal, shift } = PAD_CHANNEL[deck];
  for (const mode of FLX4_PAD_MODES) {
    b.push(...padBank(deck, normal, mode, SRC, false, 'onoff'));
    b.push(...padBank(deck, shift, mode, SRC, true, 'onoff'));
  }
  return b;
}

export const DDJ_FLX4: ControllerProfile = {
  id: 'DDJ-FLX4',
  name: 'Pioneer DDJ-FLX4',
  portNamePattern: /DDJ-?FLX4/i,
  decks: 2,
  jogTicksPerRevolution: 720,
  eqKillDb: -26,
  hardwareLevels: ['masterLevel', 'headphoneLevel', 'micLevel'],
  provenance: 'Pioneer DJ / AlphaTheta "DDJ-FLX4 List of MIDI messages" Ver 1.0',
  outputs: {
    levelMeter: { cc: 0x02 },
    trackLoaded: { channel: 15, notes: [0x00, 0x01] },
    vinylMode: { note: 0x17 },
    padLeds: 'onoff',
  },
  bindings: [
    ...deckBindings(0),
    ...deckBindings(1),
    // Beat FX (channel 5 = CH1 / CH1&CH2 side, channel 6 = CH2 side of FX CH SELECT)
    note('beatFxSelect', 4, 0x63, SRC),
    note('beatFxSelect', 4, 0x64, SRC, { shift: true }),
    note('beatFxBeatDown', 4, 0x4a, SRC),
    note('beatFxBeatDown', 4, 0x66, SRC, { shift: true }),
    note('beatFxBeatUp', 4, 0x4b, SRC),
    note('beatFxBeatUp', 4, 0x6b, SRC, { shift: true }),
    cc14('beatFxLevel', 4, 0x02, SRC),
    note('beatFxOn', 4, 0x47, SRC),
    note('beatFxOn', 5, 0x47, SRC),
    note('beatFxRelease', 4, 0x43, SRC, { shift: true }),
    note('beatFxRelease', 5, 0x43, SRC, { shift: true }),
    // FX CH SELECT slide switch: reports its state on these four notes (index = channel*2 + note-0x10)
    note('fxChannelSwitch', 4, 0x10, SRC, { index: 0 }),
    note('fxChannelSwitch', 4, 0x11, SRC, { index: 1 }),
    note('fxChannelSwitch', 5, 0x10, SRC, { index: 2 }),
    note('fxChannelSwitch', 5, 0x11, SRC, { index: 3 }),
    // Global mixer
    cc14('masterLevel', 6, 0x08, SRC),
    note('masterCue', 6, 0x63, SRC),
    note('masterCue', 6, 0x78, SRC, { shift: true }),
    cc14('micLevel', 6, 0x05, SRC),
    note('smartCfx', 6, 0x00, SRC, { led: true }),
    note('smartCfx', 6, 0x08, SRC, { shift: true }),
    cc14('headphoneMix', 6, 0x0c, SRC),
    cc14('headphoneLevel', 6, 0x0d, SRC),
    note('smartFader', 6, 0x01, SRC, { led: true }),
    note('smartFader', 6, 0x09, SRC, { shift: true }),
    note('monoStereo', 6, 0x6d, SRC),
    cc14('crossfader', 6, 0x1f, SRC),
    // Browser
    cc('browse', 6, 0x40, 'relativeSigned', SRC),
    cc('browse', 6, 0x64, 'relativeSigned', SRC, { shift: true }),
    note('browsePush', 6, 0x41, SRC),
    note('browsePush', 6, 0x42, SRC, { shift: true }),
  ],
};

/** Decodes the FLX4 FX CH SELECT switch from the last value of its four notes. */
export function flx4FxChannelFromSwitch(state: [number, number, number, number]): 'CH1' | 'CH2' | 'CH1&CH2' {
  const ch1 = state[0] > 0;
  const ch2 = state[3] > 0;
  if (ch1 && ch2) return 'CH1&CH2';
  return ch2 ? 'CH2' : 'CH1';
}
