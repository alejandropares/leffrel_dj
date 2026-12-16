import type { ControllerProfile, MidiBinding, PadMode } from '../types';
import { PAD_MODES } from '../types';
import { cc, cc14, note, pads } from './builders';

/**
 * Pioneer DDJ-FLX4 — 2 decks.
 *
 * Addresses marked verified were cross-checked against the Mixxx
 * Pioneer-DDJ-FLX4 mapping (via the pyflx4 provenance table). Unverified
 * ones follow the DDJ-400 family layout and can be re-learned in the MIDI
 * panel. The FLX4 never sends 0x8n note-off: release is note-on velocity 0.
 *
 * Channels: deck 1 = 0, deck 2 = 1, Beat FX = 4, mixer/global = 6,
 * pads deck 1 = 7, pads deck 2 = 9.
 */

/** Pad note base per mode (pads 1-8 are base + 0..7). */
export const FLX4_PAD_BASE: Partial<Record<PadMode, { base: number; shift: boolean; verified: boolean }>> = {
  hotCue: { base: 0x00, shift: false, verified: true },
  padFx: { base: 0x10, shift: false, verified: true },
  beatJump: { base: 0x20, shift: false, verified: true },
  sampler: { base: 0x30, shift: false, verified: true },
  keyboard: { base: 0x40, shift: true, verified: false },
  beatLoop: { base: 0x60, shift: true, verified: false },
};

/** Pad mode buttons on the deck channel (shifted modes send their own notes). */
const PAD_MODE_NOTES: { mode: PadMode; number: number; verified: boolean }[] = [
  { mode: 'hotCue', number: 0x1b, verified: true },
  { mode: 'padFx', number: 0x1e, verified: true },
  { mode: 'beatJump', number: 0x20, verified: true },
  { mode: 'sampler', number: 0x22, verified: true },
  { mode: 'keyboard', number: 0x69, verified: false },
  { mode: 'beatLoop', number: 0x6d, verified: false },
];

const PAD_CHANNEL = [7, 9] as const;

function deckBindings(deck: 0 | 1): MidiBinding[] {
  const ch = deck;
  const padCh = PAD_CHANNEL[deck];
  const bindings: MidiBinding[] = [
    note('play', ch, 0x0b, true, { deck, led: true }),
    note('cue', ch, 0x0c, true, { deck, led: true }),
    note('sync', ch, 0x58, true, { deck, led: true }),
    note('tempoRange', ch, 0x60, true, { deck, shift: true }),
    note('shift', ch, 0x3f, true, { deck }),
    note('loopIn', ch, 0x10, true, { deck, led: true }),
    note('loopOut', ch, 0x11, true, { deck, led: true }),
    note('reloopExit', ch, 0x4d, true, { deck, led: true }),
    note('loopHalve', ch, 0x51, true, { deck }),
    note('loopDouble', ch, 0x53, true, { deck }),
    note('jogTouch', ch, 0x36, true, { deck }),
    cc('jogBend', ch, 0x21, 'relative64', true, { deck }),
    cc('jogScratch', ch, 0x22, 'relative64', true, { deck }),
    cc('jogSearch', ch, 0x26, 'relative64', false, { deck, shift: true }),
    cc14('tempo', ch, 0x00, true, { deck }),
    cc14('trim', ch, 0x04, true, { deck }),
    cc14('eqHigh', ch, 0x07, true, { deck }),
    cc14('eqMid', ch, 0x0b, true, { deck }),
    cc14('eqLow', ch, 0x0f, true, { deck }),
    cc14('fader', ch, 0x13, true, { deck }),
    cc14('colorFx', 6, deck === 0 ? 0x17 : 0x18, true, { deck }),
    note('headphoneCue', ch, 0x54, false, { deck, led: true }),
    note('load', 6, deck === 0 ? 0x46 : 0x47, true, { deck }),
  ];
  for (const { mode, number, verified } of PAD_MODE_NOTES) {
    bindings.push(note('padMode', ch, number, verified, { deck, index: PAD_MODES.indexOf(mode), led: true }));
  }
  for (const [mode, spec] of Object.entries(FLX4_PAD_BASE)) {
    if (!spec) continue;
    for (const binding of pads(padCh, spec.base, deck, spec.verified, spec.shift)) {
      // Encode the pad mode in the high bits of `index` so the router knows which layer fired.
      bindings.push({ ...binding, index: PAD_MODES.indexOf(mode as PadMode) * 8 + binding.index! });
    }
  }
  return bindings;
}

export const DDJ_FLX4: ControllerProfile = {
  id: 'DDJ-FLX4',
  name: 'Pioneer DDJ-FLX4',
  portNamePattern: /DDJ-?FLX4/i,
  decks: 2,
  jogTicksPerRevolution: 720,
  eqKillDb: -26,
  bindings: [
    ...deckBindings(0),
    ...deckBindings(1),
    cc14('crossfader', 6, 0x1f, true),
    cc14('headphoneMix', 6, 0x0c, true),
    cc('browse', 6, 0x40, 'relativeSigned', true),
    note('browsePush', 6, 0x41, false),
    note('beatFxOn', 4, 0x47, true, { led: true }),
    note('beatFxSelect', 4, 0x63, true),
    note('beatFxBeatDown', 4, 0x4a, true),
    note('beatFxBeatUp', 4, 0x4b, true),
    cc14('beatFxLevel', 4, 0x02, true),
    note('smartCfx', 6, 0x01, false, { led: true }),
    note('smartFader', 6, 0x02, false, { led: true }),
  ],
};

/** Pad index → (mode, pad) as encoded above. */
export function decodePadIndex(index: number): { mode: PadMode; pad: number } {
  return { mode: PAD_MODES[Math.floor(index / 8)] ?? 'hotCue', pad: index % 8 };
}
