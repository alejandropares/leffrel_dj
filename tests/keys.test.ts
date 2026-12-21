import { describe, expect, it } from 'vitest';
import { applyVelocityCurve, JitterBuffer, parseKeyboardMessage } from '@/midi/keyboardInput';
import { generateKeysImpulse, halfWaveCurve, KEYS_EFFECT_DEFINITIONS, rectifierCurve, tremoloRate } from '@/studio/fx/keysEffects';
import { EFFECT_TYPES, normalizeEffectState, PIANO_STRIP_TYPES } from '@/studio/fx/registry';
import { bakeTake, mergeIntoClip, overlappingClip, quantizeNotes, takeRange, toClipNotes, type TakeEvent } from '@/studio/keys/capture';
import { HIGHEST_NOTE, LOWEST_NOTE, midiHz, naturalDecay, renderResonanceIR, renderZone, velocityLayer, zoneRoot, type ModelKind } from '@/studio/keys/models';
import { blendGains, defaultModel, normalizePatch } from '@/studio/keys/patch';
import { FX_PRESETS, freshChain, KEYS_PRESETS } from '@/studio/keys/presets';
import { parseSampleName, pickZone } from '@/studio/keys/sampleSets';
import type { MidiClip } from '@/studio/model';

// The engine module needs AudioBuffer only at runtime; these helpers are pure.
const { releaseTime, velocityGain } = await import('@/studio/keys/PianoEngine');

const SR = 22050;

/** Dominant frequency of a signal by autocorrelation (for pitch checks). */
function pitchOf(data: Float32Array, sampleRate: number, from = 0.05, len = 0.25): number {
  const start = Math.floor(from * sampleRate);
  const n = Math.floor(len * sampleRate);
  const x = data.subarray(start, start + n);
  let best = 0;
  let bestLag = 0;
  for (let lag = Math.floor(sampleRate / 2000); lag < Math.floor(sampleRate / 25); lag++) {
    let sum = 0;
    for (let i = 0; i + lag < x.length; i++) sum += x[i]! * x[i + lag]!;
    if (sum > best) {
      best = sum;
      bestLag = lag;
    }
  }
  return sampleRate / bestLag;
}

describe('keys models', () => {
  const kinds: ModelKind[] = ['acoustic', 'tine', 'reed', 'fm', 'pluck', 'glass'];

  it('every model renders finite, normalized zones that fade to silence', { timeout: 30000 }, () => {
    for (const kind of kinds) {
      for (const midi of [24, 60, 96]) {
        for (const layer of [0, 1]) {
          const z = renderZone(defaultModel(kind), midi, layer, SR);
          let peak = 0;
          let finite = true;
          for (const v of z) {
            if (!Number.isFinite(v)) finite = false;
            peak = Math.max(peak, Math.abs(v));
          }
          expect(finite).toBe(true);
          expect(peak).toBeGreaterThan(0.2);
          expect(peak).toBeLessThanOrEqual(0.951);
          expect(Math.abs(z[z.length - 1]!)).toBeLessThan(1e-3);
        }
      }
    }
  });

  it('zones are in tune (fundamental within 1.5 % of the note)', () => {
    for (const kind of ['acoustic', 'tine', 'fm', 'pluck'] as const) {
      for (const midi of [48, 60, 69]) {
        const z = renderZone(defaultModel(kind, { strings: 1 }), midi, 1, SR);
        const hz = pitchOf(z, SR);
        const target = midiHz(midi);
        // Autocorrelation can lock onto the octave below for bright spectra; accept the fundamental's period multiples.
        const ratio = hz / target;
        const nearest = Math.max(1, Math.round(ratio)) === 1 ? ratio : ratio * Math.round(1 / ratio);
        expect(Math.abs(nearest - 1)).toBeLessThan(0.015);
      }
    }
  });

  it('hard layer is brighter than soft layer (more high-frequency energy)', () => {
    const hf = (z: Float32Array) => {
      let e = 0;
      for (let i = 1; i < z.length; i++) e += (z[i]! - z[i - 1]!) ** 2;
      return e;
    };
    for (const kind of ['acoustic', 'tine', 'reed', 'fm'] as const) {
      const soft = renderZone(defaultModel(kind), 60, 0, SR);
      const hard = renderZone(defaultModel(kind), 60, 1, SR);
      expect(hf(hard)).toBeGreaterThan(hf(soft));
    }
  });

  it('honky-tonk detune produces beating (amplitude modulation) that a single string lacks', () => {
    const envelopeVariation = (z: Float32Array) => {
      const block = Math.floor(SR * 0.02);
      const rms: number[] = [];
      for (let b = 5; b < 60; b++) {
        let s = 0;
        for (let i = b * block; i < (b + 1) * block; i++) s += z[i]! ** 2;
        rms.push(Math.sqrt(s / block));
      }
      let ups = 0;
      for (let i = 1; i < rms.length; i++) if (rms[i]! > rms[i - 1]! * 1.03) ups++;
      return ups;
    };
    const single = renderZone(defaultModel('acoustic', { strings: 1, detune: 0 }), 60, 1, SR);
    const tonk = renderZone(defaultModel('acoustic', { strings: 3, detune: 16 }), 60, 1, SR);
    expect(envelopeVariation(tonk)).toBeGreaterThan(envelopeVariation(single));
  });

  it('zones and layers map notes and velocities', () => {
    expect(zoneRoot(60)).toBe(60);
    expect(zoneRoot(61)).toBe(60);
    expect(zoneRoot(62)).toBe(63);
    expect(zoneRoot(0)).toBe(LOWEST_NOTE);
    expect(zoneRoot(127)).toBe(HIGHEST_NOTE);
    for (let m = LOWEST_NOTE; m <= HIGHEST_NOTE; m++) expect(Math.abs(zoneRoot(m) - m)).toBeLessThanOrEqual(1);
    expect(velocityLayer(40)).toBe(0);
    expect(velocityLayer(110)).toBe(1);
    expect(naturalDecay('acoustic', 21)).toBeGreaterThan(naturalDecay('acoustic', 100));
  });

  it('sympathetic resonance IR is stereo, decorrelated and finite', () => {
    const [l, r] = renderResonanceIR(SR, 0.8);
    expect(l.length).toBe(Math.floor(SR * 0.8));
    let same = 0;
    for (let i = 0; i < 2000; i++) if (Math.abs(l[i]! - r[i]!) < 1e-6) same++;
    expect(same).toBeLessThan(200);
    expect([...l, ...r].every(Number.isFinite)).toBe(true);
  });
});

describe('keys engine helpers', () => {
  it('velocity gain spans the dynamics range and respects sensitivity', () => {
    expect(velocityGain(127, 30, 1)).toBeCloseTo(1, 6);
    expect(20 * Math.log10(velocityGain(1, 30, 1))).toBeCloseTo(-30 * (1 - 1 / 127), 3);
    expect(velocityGain(1, 30, 0)).toBe(1);
  });

  it('bass dampers release slower than treble; blend gains are equal at 0.5', () => {
    const m = defaultModel('acoustic');
    expect(releaseTime(m, 30)).toBeGreaterThan(releaseTime(m, 80));
    expect(blendGains(0)).toEqual([1, 0]);
    expect(blendGains(0.5)).toEqual([1, 1]);
    expect(blendGains(1)).toEqual([0, 1]);
  });
});

describe('presets', () => {
  it('15 presets: 5 per category, unique ids, each FX chain valid', () => {
    expect(KEYS_PRESETS).toHaveLength(15);
    for (const c of ['Acoustic', 'Electric', 'Modern'] as const) expect(KEYS_PRESETS.filter((p) => p.category === c)).toHaveLength(5);
    expect(new Set(KEYS_PRESETS.map((p) => p.id)).size).toBe(15);
    for (const p of KEYS_PRESETS) {
      expect(p.patch.presetId).toBe(p.id);
      expect(p.patch.name).toBe(p.name);
      for (const fx of p.fx) expect(normalizeEffectState(fx)).toEqual(fx);
    }
  });

  it('5 FX chain presets use only Piano FX strip effects; fresh copies get new ids', () => {
    expect(FX_PRESETS.map((p) => p.name)).toEqual(['Late-Night Felt', 'Neo-Soul Rhodes', 'Warehouse Chord Stab', 'Cinematic Shimmer', 'Dubby Tape Echo']);
    for (const p of FX_PRESETS) for (const fx of p.chain) expect(PIANO_STRIP_TYPES).toContain(fx.type);
    const copy = freshChain(FX_PRESETS[0]!.chain);
    expect(copy.map((e) => e.id)).not.toEqual(FX_PRESETS[0]!.chain.map((e) => e.id));
    expect(copy.map((e) => e.params)).toEqual(FX_PRESETS[0]!.chain.map((e) => e.params));
  });

  it('normalizePatch fills missing fields from older saves', () => {
    const base = KEYS_PRESETS[0]!.patch;
    const old = normalizePatch({ name: 'Old', main: { source: { engine: 'model', model: { kind: 'tine' } } } } as never, base);
    expect(old.main.source.engine).toBe('model');
    if (old.main.source.engine === 'model') {
      expect(old.main.source.model.kind).toBe('tine');
      expect(old.main.source.model.brightness).toBeTypeOf('number');
    }
    expect(old.articulation.dynamics).toBe(30);
    expect(old.layer).toBeNull();
    expect(normalizePatch(null, base)).toEqual(base);
  });
});

describe('piano FX', () => {
  it('keys effects are registered with complete definitions', () => {
    for (const type of ['tape', 'keysVerb', 'ensemble', 'envFilter', 'tremolo', 'shaper'] as const) {
      expect(EFFECT_TYPES).toContain(type);
      const def = KEYS_EFFECT_DEFINITIONS[type];
      expect(def.params.some((p) => p.key === 'mix')).toBe(true);
      for (const p of def.params) expect(p.default).toBeGreaterThanOrEqual(p.min);
    }
  });

  it('tremolo syncs to the clock', () => {
    expect(tremoloRate({ sync: 1, division: 8 }, 120)).toBeCloseTo(2, 6); // 1/4 at 120 BPM
    expect(tremoloRate({ sync: 1, division: 5 }, 120)).toBeCloseTo(4, 6); // 1/8
    expect(tremoloRate({ sync: 0, rate: 3.3 }, 120)).toBe(3.3);
  });

  it('spring, plate and hall impulses are finite, normalized and differ in build-up', () => {
    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const irs = [0, 1, 2].map((kind) => generateKeysImpulse(SR, kind, 1.5, 0.4, random));
    for (const [l, r] of irs) {
      expect([...l.slice(0, 5000), ...r.slice(0, 5000)].every(Number.isFinite)).toBe(true);
      let e = 0;
      for (const v of l) e += v * v;
      expect(Math.sqrt(e)).toBeGreaterThan(0.2);
    }
    const early = (x: Float32Array) => {
      let s = 0;
      for (let i = 0; i < SR * 0.01; i++) s += x[i]! ** 2;
      return s;
    };
    // Plate builds up instantly; hall's diffuse tail fades in over 60 ms.
    expect(early(irs[1]![0])).toBeGreaterThan(early(irs[2]![0]) * 0.5);
  });

  it('detector curves: rectifier is |x|, half-wave curves keep one polarity and saturate', () => {
    const rect = rectifierCurve(5);
    expect(Array.from(rect)).toEqual([1, 0.5, 0, 0.5, 1]);
    const pos = halfWaveCurve(1, 4, 0.12, 5);
    expect(pos[0]).toBe(0);
    expect(pos[4]!).toBeLessThanOrEqual(0.12);
    expect(pos[4]!).toBeGreaterThan(0.1);
    const neg = halfWaveCurve(-1, 4, 0.12, 5);
    expect(neg[4]).toBe(0);
    expect(neg[0]!).toBeGreaterThan(0.1);
  });
});

describe('MIDI keyboard input', () => {
  it('parses notes, sustain (CC 64), mod, expression, bend and all-notes-off', () => {
    expect(parseKeyboardMessage([0x91, 60, 100])).toEqual({ type: 'note', pitch: 60, velocity: 100, on: true, channel: 1 });
    expect(parseKeyboardMessage([0x90, 60, 0])).toMatchObject({ type: 'note', on: false });
    expect(parseKeyboardMessage([0x80, 60, 40])).toMatchObject({ type: 'note', on: false, velocity: 0 });
    expect(parseKeyboardMessage([0xb0, 64, 127])).toMatchObject({ type: 'sustain', down: true });
    expect(parseKeyboardMessage([0xb0, 64, 63])).toMatchObject({ type: 'sustain', down: false });
    expect(parseKeyboardMessage([0xb0, 1, 127])).toMatchObject({ type: 'mod', value: 1 });
    expect(parseKeyboardMessage([0xb0, 11, 0])).toMatchObject({ type: 'expression', value: 0 });
    expect(parseKeyboardMessage([0xe0, 0, 64])).toMatchObject({ type: 'bend', value: 0 });
    expect(parseKeyboardMessage([0xe0, 127, 127])).toMatchObject({ type: 'bend', value: 1 });
    expect(parseKeyboardMessage([0xe0, 0, 0])).toMatchObject({ type: 'bend', value: -1 });
    expect(parseKeyboardMessage([0xb3, 123, 0])).toEqual({ type: 'allNotesOff', channel: 3 });
    expect(parseKeyboardMessage([0xb0, 7, 100])).toBeNull();
    expect(parseKeyboardMessage([0xf8])).toBeNull();
  });

  it('velocity curves', () => {
    expect(applyVelocityCurve(64, 'linear')).toBe(64);
    expect(applyVelocityCurve(40, 'soft')).toBeGreaterThan(40);
    expect(applyVelocityCurve(40, 'hard')).toBeLessThan(40);
    expect(applyVelocityCurve(10, 'fixed', 90)).toBe(90);
    expect(applyVelocityCurve(127, 'soft')).toBe(127);
    expect(applyVelocityCurve(1, 'hard')).toBeGreaterThanOrEqual(1);
    expect(applyVelocityCurve(0, 'soft')).toBe(0);
  });

  it('jitter buffer schedules events with one constant latency', () => {
    const jb = new JitterBuffer(0.002);
    // Events arrive with jittery delivery: (event time, now when processed).
    const arrivals = [
      [1.0, 1.004],
      [1.1, 1.109],
      [1.2, 1.203],
      [1.3, 1.306],
    ] as const;
    const out = arrivals.map(([t, now]) => jb.schedule(t, now) - t);
    for (const [i, d] of out.entries()) expect(d).toBeGreaterThanOrEqual(arrivals[i]![1] - arrivals[i]![0]);
    // After the worst delay was seen, later offsets stay within a fraction of a ms of each other.
    expect(Math.abs(out[3]! - out[2]!)).toBeLessThan(0.001);
  });
});

describe('multisample sets', () => {
  it('parses note names, MIDI numbers and dynamics from file names', () => {
    expect(parseSampleName('Grand Piano C4 mf.wav')).toEqual({ midi: 60, velocity: 80 });
    expect(parseSampleName('Rhodes_A#2_v8.wav')).toEqual({ midi: 46, velocity: 64 });
    expect(parseSampleName('Upright-Db3-vel100.wav')).toEqual({ midi: 49, velocity: 100 });
    expect(parseSampleName('keys_060_ff.wav')).toEqual({ midi: 60, velocity: 112 });
    expect(parseSampleName('A0.wav')).toEqual({ midi: 21, velocity: null });
    expect(parseSampleName('ambience.wav')).toBeNull();
  });

  it('picks the nearest root, then the closest velocity layer', () => {
    const zones = [
      { root: 60, velocity: 40 },
      { root: 60, velocity: 110 },
      { root: 64, velocity: 80 },
    ];
    expect(pickZone(zones, 61, 30)).toEqual({ root: 60, velocity: 40 });
    expect(pickZone(zones, 61, 120)).toEqual({ root: 60, velocity: 110 });
    expect(pickZone(zones, 62, 100)).toEqual({ root: 60, velocity: 110 }); // tie → root below
    expect(pickZone(zones, 70, 10)).toEqual({ root: 64, velocity: 80 });
    expect(pickZone([], 60, 60)).toBeNull();
  });
});

describe('capture', () => {
  const on = (pitch: number, beat: number, velocity = 100): TakeEvent => ({ kind: 'on', pitch, velocity, beat });
  const off = (pitch: number, beat: number): TakeEvent => ({ kind: 'off', pitch, beat });
  const pedal = (down: boolean, beat: number): TakeEvent => ({ kind: 'pedal', down, beat });

  it('bakes the sustain pedal into note lengths', () => {
    const notes = bakeTake([on(60, 0), pedal(true, 0.5), off(60, 1), on(64, 1), off(64, 1.5), pedal(false, 3), on(67, 4), off(67, 4.5)], 8);
    expect(notes.map((n) => [n.pitch, n.start, n.end])).toEqual([
      [60, 0, 3],
      [64, 1, 3],
      [67, 4, 4.5],
    ]);
  });

  it('a re-struck key under the pedal ends the previous note; open notes close at the end', () => {
    const notes = bakeTake([pedal(true, 0), on(60, 0, 90), off(60, 0.5), on(60, 2, 50), off(60, 2.25)], 6);
    expect(notes.map((n) => [n.start, n.end, n.velocity])).toEqual([
      [0, 2, 90],
      [2, 6, 50],
    ]);
  });

  it('notes wrapping a loop end are clamped to the loop end', () => {
    const notes = bakeTake([on(60, 7.5), off(60, 0.25)], 1, 8);
    expect(notes[0]!.end).toBe(8);
  });

  it('quantize keeps lengths; range is bar-aligned; overdub merges and extends', () => {
    const q = quantizeNotes(
      [
        { pitch: 60, velocity: 100, start: 4.13, end: 5.13 },
        { pitch: 62, velocity: 100, start: 5.37, end: 5.62 },
      ],
      0.25,
    );
    expect(q.map((n) => [n.start, +(n.end - n.start).toFixed(6)])).toEqual([
      [4.25, 1],
      [5.25, 0.25],
    ]);
    expect(takeRange(q, 4)).toEqual({ start: 4, end: 8 });
    const clip: MidiClip = { kind: 'midi', id: 'c', name: 'Take', start: 4, length: 4, notes: toClipNotes([{ pitch: 48, velocity: 80, start: 4, end: 5 }], 4) };
    const merged = mergeIntoClip(clip, [{ pitch: 72, velocity: 90, start: 7, end: 9 }], 4);
    expect(merged.start).toBe(4);
    expect(merged.length).toBe(8);
    expect(merged.notes.map((n) => [n.pitch, n.start])).toEqual([
      [48, 0],
      [72, 3],
    ]);
    const earlier = mergeIntoClip(clip, [{ pitch: 50, velocity: 90, start: 1, end: 2 }], 4);
    expect(earlier.start).toBe(0);
    expect(earlier.notes.find((n) => n.pitch === 48)!.start).toBe(4);
    expect(overlappingClip([clip], 6, 10)).toBe(0);
    expect(overlappingClip([clip], 8, 12)).toBe(-1);
  });
});
