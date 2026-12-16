import type { ControllerProfile, MidiBinding, PadMode } from '../types';
import { PAD_MODES } from '../types';
import { cc, cc14, note, pads } from './builders';
import { FLX4_PAD_BASE } from './ddjFlx4';

/**
 * Pioneer DDJ-FLX10 — 4 decks. The hardware's DECK 1/3 and DECK 2/4
 * buttons switch layers itself and send on the selected deck's channel, so
 * a binding's deck is fixed by its channel.
 *
 * Every FLX10 address here follows the shared Pioneer DDJ layout (the
 * same family as the FLX4 / DDJ-1000: deck n on channel n-1, pads on
 * channels 7/9/11/13, mixer/global on channel 6, Beat FX on channel 4).
 * None has been checked on a real FLX10 yet, so all are marked unverified
 * and can be corrected with MIDI learn. The on-jog displays are driven by
 * a proprietary protocol, not MIDI, so they are rendered on screen only.
 */

const PAD_CHANNEL = [7, 9, 11, 13] as const;
const CFX_CC = [0x17, 0x18, 0x19, 0x1a] as const;
const LOAD_NOTE = [0x46, 0x47, 0x48, 0x49] as const;
/** Part ISO / stem buttons (VOCAL, DRUMS, INST) on each deck channel. */
const STEM_NOTES = [0x30, 0x31, 0x32] as const;

const PAD_MODE_NOTES: { mode: PadMode; number: number }[] = [
  { mode: 'hotCue', number: 0x1b },
  { mode: 'padFx', number: 0x1e },
  { mode: 'beatJump', number: 0x20 },
  { mode: 'sampler', number: 0x22 },
  { mode: 'keyboard', number: 0x69 },
  { mode: 'beatLoop', number: 0x6d },
];

function deckBindings(deck: 0 | 1 | 2 | 3): MidiBinding[] {
  const ch = deck;
  const bindings: MidiBinding[] = [
    note('play', ch, 0x0b, false, { deck, led: true }),
    note('cue', ch, 0x0c, false, { deck, led: true }),
    note('sync', ch, 0x58, false, { deck, led: true }),
    note('master', ch, 0x5c, false, { deck, led: true }),
    note('keyLock', ch, 0x1a, false, { deck, led: true }),
    note('tempoRange', ch, 0x60, false, { deck, shift: true }),
    note('shift', ch, 0x3f, false, { deck }),
    note('loopIn', ch, 0x10, false, { deck, led: true }),
    note('loopOut', ch, 0x11, false, { deck, led: true }),
    note('reloopExit', ch, 0x4d, false, { deck, led: true }),
    note('loopHalve', ch, 0x51, false, { deck }),
    note('loopDouble', ch, 0x53, false, { deck }),
    note('jogTouch', ch, 0x36, false, { deck }),
    cc('jogBend', ch, 0x21, 'relative64', false, { deck }),
    cc('jogScratch', ch, 0x22, 'relative64', false, { deck }),
    cc('jogSearch', ch, 0x26, 'relative64', false, { deck, shift: true }),
    cc14('tempo', ch, 0x00, false, { deck }),
    cc14('trim', ch, 0x04, false, { deck }),
    cc14('eqHigh', ch, 0x07, false, { deck }),
    cc14('eqMid', ch, 0x0b, false, { deck }),
    cc14('eqLow', ch, 0x0f, false, { deck }),
    cc14('fader', ch, 0x13, false, { deck }),
    cc14('colorFx', 6, CFX_CC[deck], false, { deck }),
    note('headphoneCue', ch, 0x54, false, { deck, led: true }),
    note('load', 6, LOAD_NOTE[deck], false, { deck }),
  ];
  STEM_NOTES.forEach((number, group) => bindings.push(note('stemGroup', ch, number, false, { deck, index: group, led: true })));
  for (const { mode, number } of PAD_MODE_NOTES) {
    bindings.push(note('padMode', ch, number, false, { deck, index: PAD_MODES.indexOf(mode), led: true }));
  }
  for (const [mode, spec] of Object.entries(FLX4_PAD_BASE)) {
    if (!spec) continue;
    for (const binding of pads(PAD_CHANNEL[deck], spec.base, deck, false, spec.shift)) {
      bindings.push({ ...binding, index: PAD_MODES.indexOf(mode as PadMode) * 8 + binding.index! });
    }
  }
  return bindings;
}

export const DDJ_FLX10: ControllerProfile = {
  id: 'DDJ-FLX10',
  name: 'Pioneer DDJ-FLX10',
  portNamePattern: /DDJ-?FLX10/i,
  decks: 4,
  jogTicksPerRevolution: 720,
  eqKillDb: -80,
  bindings: [
    ...deckBindings(0),
    ...deckBindings(1),
    ...deckBindings(2),
    ...deckBindings(3),
    cc14('crossfader', 6, 0x1f, false),
    cc14('headphoneMix', 6, 0x0c, false),
    cc14('masterLevel', 6, 0x08, false),
    cc14('headphoneLevel', 6, 0x0d, false),
    cc('browse', 6, 0x40, 'relativeSigned', false),
    note('browsePush', 6, 0x41, false),
    note('beatFxOn', 4, 0x47, false, { led: true }),
    note('beatFxSelect', 4, 0x63, false),
    note('beatFxBeatDown', 4, 0x4a, false),
    note('beatFxBeatUp', 4, 0x4b, false),
    cc14('beatFxLevel', 4, 0x02, false),
    cc('beatFxChannel', 4, 0x11, 'absolute7', false),
    note('colorFxSelect', 6, 0x14, false),
  ],
};
