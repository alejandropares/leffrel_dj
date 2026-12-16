import { describe, expect, it } from 'vitest';
import { ledAddress } from '@/midi/MidiControllerManager';
import { DDJ_FLX10, DDJ_FLX4 } from '@/midi/profiles';
import type { MidiBinding } from '@/midi/types';
import flx4List from './fixtures/ddj-flx4-midi-list.json';
import flx10List from './fixtures/ddj-flx10-midi-list.json';

const status = (b: MidiBinding) => (b.kind === 'note' ? 0x90 : 0xb0) | b.channel;
const addr = (s: number, d: number) => `${s.toString(16)}:${d.toString(16)}`;

describe('DDJ-FLX4 profile vs the vendor MIDI message list', () => {
  const bound = new Map<string, MidiBinding[]>();
  for (const b of DDJ_FLX4.bindings) {
    const key = addr(status(b), b.number);
    bound.set(key, [...(bound.get(key) ?? []), b]);
  }
  const fxSwitch = new Set(flx4List.fxChannelSwitch.notes.map(([s, d]) => addr(s!, d!)));

  it('binds every MIDI-IN address in the vendor list', () => {
    const missing = flx4List.inputs.filter((r) => !bound.has(addr(r.status, r.data1)));
    expect(missing).toEqual([]);
  });

  it('invents no address that is not in the vendor list', () => {
    const listed = new Set(flx4List.inputs.map((r) => addr(r.status, r.data1)));
    const extra = DDJ_FLX4.bindings.filter((b) => !listed.has(addr(status(b), b.number)) && !fxSwitch.has(addr(status(b), b.number)));
    expect(extra.map((b) => `${b.control} ${addr(status(b), b.number)}`)).toEqual([]);
  });

  it('uses the right message kinds (14-bit pairs, relative encoders, notes)', () => {
    for (const row of flx4List.inputs) {
      const bindings = bound.get(addr(row.status, row.data1))!;
      for (const b of bindings) {
        if (row.kind === 'cc14') {
          expect(b.encoding, `${b.control}`).toBe('absolute14');
          expect(b.lsb).toBe(row.data1 + 0x20);
        } else if (row.kind === 'cc') expect(['relative64', 'relativeSigned']).toContain(b.encoding);
        else expect(b.encoding).toBe('button');
      }
    }
  });

  it('drives LEDs exactly where the vendor list has MIDI-OUT', () => {
    const withLed = new Set(DDJ_FLX4.bindings.filter((b) => b.led).map((b) => addr(status(b), b.number)));
    const vendorOut = new Set(flx4List.inputs.filter((r) => r.ledOut).map((r) => addr(r.status, r.data1)));
    expect([...vendorOut].filter((a) => !withLed.has(a))).toEqual([]);
    expect([...withLed].filter((a) => !vendorOut.has(a))).toEqual([]);
  });

  it('every binding is labelled as coming from the vendor list', () => {
    expect(new Set(DDJ_FLX4.bindings.map((b) => b.source))).toEqual(new Set(['vendor-pdf']));
  });
});

describe('DDJ-FLX10 profile vs the official-list transcriptions', () => {
  const listed = new Set(flx10List.inputs.map((r) => addr(r.status, r.data1)));
  const hw = new Set(flx10List.inputs.filter((r) => r.hardwareTested).map((r) => addr(r.status, r.data1)));
  const layout = Object.values(flx10List.layoutBaseCodes as Record<string, { type: string; channel: number; data1: number }>);
  const inLayout = (b: MidiBinding) => layout.some((l) => l.data1 === b.number && (l.type === 'note') === (b.kind === 'note'));

  it('labels provenance consistently with the fixtures', () => {
    for (const b of DDJ_FLX10.bindings) {
      const a = addr(status(b), b.number);
      if (b.source === 'list-hw') expect(hw.has(a), `${b.control} ${a}`).toBe(true);
      if (b.source === 'list') expect(listed.has(a) && !hw.has(a), `${b.control} ${a}`).toBe(true);
      if (b.source === 'list-single') {
        expect(listed.has(a), `${b.control} ${a}`).toBe(false);
        expect(inLayout(b), `${b.control} ${a} must come from the second transcription`).toBe(true);
      }
    }
  });

  it('covers the official list (except jog-screen and the few modes we do not use)', () => {
    const bound = new Set(DDJ_FLX10.bindings.map((b) => addr(status(b), b.number)));
    // LED output addresses count as covered (e.g. 0x94 0x46 = BEAT FX ON state light).
    for (const b of DDJ_FLX10.bindings) {
      const led = ledAddress(b);
      if (led) bound.add(addr((led.kind === 'note' ? 0x90 : 0xb0) | led.channel, led.number));
    }
    const ignored = (r: (typeof flx10List.inputs)[number]) =>
      // SLICER / FREEZE pad layers and the remaining HOT CUE page-2 SHIFT notes are not modelled.
      /\.(slicer|freeze)$|deck_\d_(slicer|freeze)$/.test(r.id) ||
      // LOOP ROLL only exists unshifted.
      /loop_roll/.test(r.id) && r.status % 2 === 0;
    const missing = flx10List.inputs.filter((r) => !bound.has(addr(r.status, r.data1)) && !ignored(r));
    expect(missing.map((r) => `${r.id} ${addr(r.status, r.data1)}`)).toEqual([]);
  });

  it('has the LED quirk for PAD FX2 / KEY SHIFT mode buttons', () => {
    const fx2 = DDJ_FLX10.bindings.find((b) => b.control === 'padMode' && b.padMode === 'padFx2' && b.deck === 0)!;
    const ks = DDJ_FLX10.bindings.find((b) => b.control === 'padMode' && b.padMode === 'keyShift' && b.deck === 0)!;
    expect([fx2.number, ledAddress(fx2)!.number]).toEqual([0x6b, 0x6f]);
    expect([ks.number, ledAddress(ks)!.number]).toEqual([0x6f, 0x6b]);
  });

  it('maps four decks and their pad channels', () => {
    for (let deck = 0; deck < 4; deck++) {
      const play = DDJ_FLX10.bindings.find((b) => b.control === 'play' && b.deck === deck && !b.shift)!;
      expect(status(play)).toBe(0x90 + deck);
      const pad = DDJ_FLX10.bindings.find((b) => b.control === 'pad' && b.deck === deck && b.padMode === 'hotCue' && !b.shift)!;
      expect(status(pad)).toBe(0x97 + deck * 2);
    }
  });
});

describe('profile hygiene', () => {
  for (const profile of [DDJ_FLX4, DDJ_FLX10]) {
    it(`${profile.id}: one binding per address (except the FLX4 fader/crossfader start notes)`, () => {
      const seen = new Map<string, string>();
      for (const b of profile.bindings) {
        const a = addr(status(b), b.number);
        const id = `${b.control}/${b.deck}/${b.index}/${b.padMode}`;
        expect(seen.get(a), `${a} used by ${seen.get(a)} and ${id}`).toBeUndefined();
        seen.set(a, id);
      }
    });
  }
});
