import type { ControlId, MidiBinding, ValueEncoding } from '../types';

type Extra = Partial<Pick<MidiBinding, 'deck' | 'index' | 'shift' | 'led' | 'lsb'>>;

export const note = (control: ControlId, channel: number, number: number, verified: boolean, extra: Extra = {}): MidiBinding => ({
  control,
  kind: 'note',
  channel,
  number,
  encoding: 'button',
  verified,
  ...extra,
});

export const cc = (
  control: ControlId,
  channel: number,
  number: number,
  encoding: ValueEncoding,
  verified: boolean,
  extra: Extra = {},
): MidiBinding => ({ control, kind: 'cc', channel, number, encoding, verified, ...extra });

/** Pioneer 14-bit CC: LSB is always MSB + 0x20. */
export const cc14 = (control: ControlId, channel: number, msb: number, verified: boolean, extra: Extra = {}): MidiBinding =>
  cc(control, channel, msb, 'absolute14', verified, { lsb: msb + 0x20, ...extra });

/** Eight consecutive pad notes. */
export const pads = (channel: number, base: number, deck: number, verified: boolean, shift = false): MidiBinding[] =>
  Array.from({ length: 8 }, (_, i) => note('pad', channel, base + i, verified, { deck, index: i, led: true, shift }));
