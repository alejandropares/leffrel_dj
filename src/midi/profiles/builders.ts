import type { ControlId, LedSpec, MappingSource, MidiBinding, PadMode, ValueEncoding } from '../types';

type Extra = Partial<Pick<MidiBinding, 'deck' | 'index' | 'shift' | 'padMode' | 'lsb'>> & { led?: LedSpec | boolean };

function normalizeLed(led: LedSpec | boolean | undefined): LedSpec | undefined {
  if (led === true) return {};
  if (!led) return undefined;
  return led;
}

export const note = (control: ControlId, channel: number, number: number, source: MappingSource, extra: Extra = {}): MidiBinding => {
  const { led, ...rest } = extra;
  return { control, kind: 'note', channel, number, encoding: 'button', source, ...rest, led: normalizeLed(led) };
};

export const cc = (
  control: ControlId,
  channel: number,
  number: number,
  encoding: ValueEncoding,
  source: MappingSource,
  extra: Extra = {},
): MidiBinding => {
  const { led, ...rest } = extra;
  return { control, kind: 'cc', channel, number, encoding, source, ...rest, led: normalizeLed(led) };
};

/** Pioneer 14-bit CC: LSB is always MSB + 0x20. */
export const cc14 = (control: ControlId, channel: number, msb: number, source: MappingSource, extra: Extra = {}): MidiBinding =>
  cc(control, channel, msb, 'absolute14', source, { lsb: msb + 0x20, ...extra });

/** Pad note bases shared by the FLX4 and FLX10 (pads 1-8 are base + 0..7). */
export const PAD_NOTE_BASE: Record<PadMode, number> = {
  hotCue: 0x00,
  hotCue2: 0x08,
  padFx: 0x10,
  beatJump: 0x20,
  sampler: 0x30,
  keyboard: 0x40,
  padFx2: 0x50,
  beatLoop: 0x60,
  keyShift: 0x70,
  loopRoll: 0x78,
};

/**
 * Eight pads of one mode. Pioneer pads report SHIFT by moving to the next
 * MIDI channel (deck 1: 8 → 9, i.e. status 0x97 → 0x98) with the same note.
 */
export function padBank(
  deck: number,
  channel: number,
  mode: PadMode,
  source: MappingSource | ((channel: number, number: number) => MappingSource),
  shift: boolean,
  ledKind: 'onoff' | 'rgb',
): MidiBinding[] {
  const base = PAD_NOTE_BASE[mode];
  return Array.from({ length: 8 }, (_, i) => {
    const number = base + i;
    const src = typeof source === 'function' ? source(channel, number) : source;
    return note('pad', channel, number, src, { deck, index: i, padMode: mode, shift, led: { kind: ledKind } });
  });
}
