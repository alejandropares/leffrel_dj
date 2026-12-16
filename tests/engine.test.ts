import { beforeAll, describe, expect, it } from 'vitest';
import { computeWaveform, estimateBeatGrid } from '@/engine/analysis/trackAnalysis';
import { camelot, estimateKey, keyName, semitonesToMatch, transposeKey } from '@/engine/analysis/keyDetection';
import { crossfaderGain, crossfaderGains, eqKnobToDb, faderToGain, trimKnobToGain } from '@/engine/dsp';
import { encodeWav } from '@/engine/wav';
import type { DeckCommand } from '@/engine/worklets/protocol';

const SR = 44100;

// ---------------------------------------------------------------- worklet shim
type ProcessorCtor = new () => {
  port: { onmessage: ((e: { data: DeckCommand }) => void) | null; postMessage(m: unknown): void };
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
};
let DeckProcessor: ProcessorCtor;

beforeAll(async () => {
  const g = globalThis as Record<string, unknown>;
  g.sampleRate = SR;
  g.currentTime = 0;
  g.AudioWorkletProcessor = class {
    port = { onmessage: null as unknown, postMessage: () => undefined };
  };
  g.registerProcessor = (_name: string, ctor: ProcessorCtor) => {
    DeckProcessor = ctor;
  };
  await import('@/engine/worklets/deck-player.worklet');
});

function makeDeck(stems: Float32Array[][], gains: number[] = stems.map(() => 1)) {
  const proc = new DeckProcessor();
  const send = (cmd: DeckCommand) => proc.port.onmessage!({ data: cmd });
  send({ type: 'load', stems, sampleRate: SR, gains });
  /** Renders both worklet outputs (FX-part bus and rest bus); outL/outR are their sum. */
  const render = (frames: number) => {
    const outL = new Float32Array(frames);
    const outR = new Float32Array(frames);
    const partL = new Float32Array(frames);
    const restL = new Float32Array(frames);
    for (let i = 0; i < frames; i += 128) {
      const part = [new Float32Array(128), new Float32Array(128)];
      const rest = [new Float32Array(128), new Float32Array(128)];
      proc.process([], [part, rest]);
      const n = Math.min(128, frames - i);
      for (let j = 0; j < n; j++) {
        outL[i + j] = part[0]![j]! + rest[0]![j]!;
        outR[i + j] = part[1]![j]! + rest[1]![j]!;
        partL[i + j] = part[0]![j]!;
        restL[i + j] = rest[0]![j]!;
      }
    }
    return { outL, outR, partL, restL };
  };
  const positions: { position: number; slipPosition: number }[] = [];
  proc.port.postMessage = (m: unknown) => {
    const msg = m as { type: string; position: number; slipPosition: number };
    if (msg.type === 'position') positions.push({ position: msg.position, slipPosition: msg.slipPosition });
  };
  const last = () => positions.at(-1)!;
  return { proc, send, render, last };
}

const sine = (freq: number, seconds: number, amp = 0.5) => {
  const out = new Float32Array(Math.round(SR * seconds));
  for (let i = 0; i < out.length; i++) out[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR);
  return out;
};
const ramp = (n: number) => Float32Array.from({ length: n }, (_, i) => i / n);

/** Dominant frequency from zero crossings over a steady region. */
function zeroCrossingFreq(signal: Float32Array, from: number, to: number): number {
  let crossings = 0;
  for (let i = from + 1; i < to; i++) if (signal[i - 1]! < 0 && signal[i]! >= 0) crossings++;
  return (crossings * SR) / (to - from);
}

describe('deck-player worklet', () => {
  it('plays stems summed with per-stem gain and phase invert', () => {
    const a = sine(440, 1);
    const { send, render } = makeDeck([[a, a], [a, a]], [1, -1]);
    send({ type: 'play' });
    const { outL } = render(SR / 2);
    // Equal stems with one phase-inverted cancel completely.
    expect(Math.max(...outL.slice(2000).map(Math.abs))).toBeLessThan(1e-4);
  });

  it('advances position at the tempo rate', () => {
    const data = ramp(SR * 4);
    const { send, render, proc } = makeDeck([[data, data]]);
    let last = 0;
    proc.port.postMessage = (m: unknown) => {
      const msg = m as { type: string; position?: number };
      if (msg.type === 'position') last = msg.position!;
    };
    send({ type: 'rate', rate: 1.5 });
    send({ type: 'play' });
    render(SR); // one second
    expect(last).toBeGreaterThan(1.4);
    expect(last).toBeLessThan(1.55);
  });

  it('wraps seamlessly inside a loop', () => {
    const data = ramp(SR * 4);
    const { send, render, proc } = makeDeck([[data, data]]);
    let last = 0;
    proc.port.postMessage = (m: unknown) => {
      const msg = m as { type: string; position?: number };
      if (msg.type === 'position') last = msg.position!;
    };
    send({ type: 'loop', start: 0.5, end: 1.0 });
    send({ type: 'seek', position: 0.5 });
    send({ type: 'play' });
    render(SR * 2);
    expect(last).toBeGreaterThanOrEqual(0.5);
    expect(last).toBeLessThan(1.0);
  });

  it('scratches backwards with negative platter velocity', () => {
    const data = ramp(SR * 4);
    const { send, render, proc } = makeDeck([[data, data]]);
    let last = 0;
    proc.port.postMessage = (m: unknown) => {
      const msg = m as { type: string; position?: number };
      if (msg.type === 'position') last = msg.position!;
    };
    send({ type: 'seek', position: 2 });
    send({ type: 'scratch-start' });
    for (let i = 0; i < 20; i++) {
      send({ type: 'scratch-velocity', velocity: -1 });
      render(1024);
    }
    expect(last).toBeLessThan(2);
  });

  it('key lock keeps pitch while changing tempo (WSOLA)', () => {
    const tone = sine(440, 6);
    const { send, render, proc } = makeDeck([[tone, tone]]);
    let last = 0;
    proc.port.postMessage = (m: unknown) => {
      const msg = m as { type: string; position?: number };
      if (msg.type === 'position') last = msg.position!;
    };
    send({ type: 'key-lock', enabled: true });
    send({ type: 'rate', rate: 1.25 });
    send({ type: 'play' });
    const { outL } = render(SR * 2);
    const freq = zeroCrossingFreq(outL, SR / 2, SR * 2);
    expect(freq).toBeGreaterThan(430);
    expect(freq).toBeLessThan(450); // without key lock it would be 550 Hz
    expect(last).toBeGreaterThan(2.3); // but the track still moved 1.25x
  });

  it('without key lock the pitch follows the rate', () => {
    const tone = sine(440, 6);
    const { send, render } = makeDeck([[tone, tone]]);
    send({ type: 'rate', rate: 1.25 });
    send({ type: 'play' });
    const { outL } = render(SR * 2);
    const freq = zeroCrossingFreq(outL, SR / 2, SR * 2);
    expect(freq).toBeGreaterThan(540);
    expect(freq).toBeLessThan(560);
  });

  it('key shift changes pitch without changing tempo', () => {
    const tone = sine(440, 6);
    const { send, render, last } = makeDeck([[tone, tone]]);
    send({ type: 'pitch', semitones: 2 });
    send({ type: 'play' });
    const { outL } = render(SR * 2);
    const freq = zeroCrossingFreq(outL, SR / 2, SR * 2);
    expect(freq).toBeGreaterThan(484); // 440 · 2^(2/12) = 493.9 Hz
    expect(freq).toBeLessThan(504);
    expect(last().position).toBeGreaterThan(1.95);
    expect(last().position).toBeLessThan(2.05);
  });

  it('plays in reverse', () => {
    const data = ramp(SR * 4);
    const { send, render, last } = makeDeck([[data, data]]);
    send({ type: 'seek', position: 3 });
    send({ type: 'reverse', enabled: true });
    send({ type: 'play' });
    render(SR);
    expect(last().position).toBeGreaterThan(1.95);
    expect(last().position).toBeLessThan(2.05);
  });

  it('slip mode returns to where the track would have been', () => {
    const data = ramp(SR * 8);
    const { send, render, last } = makeDeck([[data, data]]);
    send({ type: 'slip', enabled: true });
    send({ type: 'play' });
    render(SR); // 1 s
    send({ type: 'slip-hold', active: true });
    send({ type: 'reverse', enabled: true }); // censor: play backwards for 1 s
    render(SR);
    expect(last().position).toBeLessThan(0.1);
    expect(last().slipPosition).toBeGreaterThan(1.95);
    send({ type: 'reverse', enabled: false });
    send({ type: 'slip-hold', active: false });
    render(SR / 2);
    expect(last().position).toBeGreaterThan(2.45);
    expect(last().position).toBeLessThan(2.55);
  });

  it('routes the selected stems to the FX-part output', () => {
    const vocals = sine(440, 2);
    const drums = sine(110, 2);
    const { send, render } = makeDeck([[vocals, vocals], [drums, drums]]);
    send({ type: 'fx-part', mask: [true, false] });
    send({ type: 'play' });
    const { partL, restL } = render(SR);
    expect(zeroCrossingFreq(partL, 2000, SR)).toBeCloseTo(440, -1);
    expect(zeroCrossingFreq(restL, 2000, SR)).toBeCloseTo(110, -1);
    send({ type: 'fx-part', mask: null });
    const all = render(SR / 2);
    expect(Math.max(...all.restL.slice(4000).map(Math.abs))).toBeLessThan(1e-6);
  });
});

describe('key detection', () => {
  const chord = (freqs: number[], seconds: number) => {
    const out = new Float32Array(Math.round(SR * seconds));
    for (const f of freqs) for (let i = 0; i < out.length; i++) out[i]! += (0.2 * Math.sin((2 * Math.PI * f * i) / SR));
    return out;
  };
  const hz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);

  it('finds A minor from an Am – Dm – E progression', () => {
    const progression = [
      [57, 60, 64], [57, 60, 64], [50, 53, 57], [52, 56, 59], [57, 60, 64],
    ].map((notes) => chord(notes.map(hz), 2));
    const signal = new Float32Array(progression.reduce((n, c) => n + c.length, 0));
    let offset = 0;
    for (const c of progression) {
      signal.set(c, offset);
      offset += c.length;
    }
    const key = estimateKey(signal, SR);
    expect(keyName(key)).toBe('Am');
    expect(camelot(key)).toBe('8A');
  });

  it('computes harmonic-mixing shifts', () => {
    expect(semitonesToMatch(22, 1)).toBe(0); // Am ↔ C (relative)
    expect(semitonesToMatch(1, 3)).toBe(2); // C → D
    expect(semitonesToMatch(1, 12)).toBe(-1); // C → B
    expect(keyName(transposeKey(22, 3))).toBe('Cm');
  });
});

describe('track analysis', () => {
  it('detects tempo and first beat of a 128 BPM kick pattern', () => {
    const bpm = 128;
    const seconds = 40;
    const offset = 0.37;
    const data = new Float32Array(SR * seconds);
    const beat = 60 / bpm;
    for (let t = offset; t < seconds; t += beat) {
      const start = Math.round(t * SR);
      for (let i = 0; i < SR * 0.12 && start + i < data.length; i++) {
        const env = Math.exp(-i / (SR * 0.03));
        data[start + i]! += 0.9 * env * Math.sin((2 * Math.PI * (55 + 80 * Math.exp(-i / (SR * 0.01))) * i) / SR);
      }
    }
    const grid = estimateBeatGrid(data, SR);
    expect(Math.abs(grid.bpm - bpm)).toBeLessThan(0.1);
    const phaseError = Math.abs((((grid.firstBeat - offset) % beat) + beat) % beat);
    expect(Math.min(phaseError, beat - phaseError)).toBeLessThan(0.02);
  });

  it('colours bass, mids and highs into separate bands', () => {
    const low = computeWaveform(sine(60, 2), SR);
    const high = computeWaveform(sine(8000, 2), SR);
    const avg = (a: Float32Array) => a.reduce((s, v) => s + v, 0) / a.length;
    expect(avg(low.low)).toBeGreaterThan(avg(low.high) * 4);
    expect(avg(high.high)).toBeGreaterThan(avg(high.low) * 4);
  });
});

describe('mixer curves', () => {
  it('EQ knob spans kill..+6 dB with unity at centre', () => {
    expect(eqKnobToDb(0.5)).toBe(0);
    expect(eqKnobToDb(1)).toBeCloseTo(6);
    expect(eqKnobToDb(0, -26)).toBeCloseTo(-26);
  });
  it('trim, fader and crossfader behave', () => {
    expect(trimKnobToGain(0.5)).toBeCloseTo(1);
    expect(trimKnobToGain(0)).toBe(0);
    expect(faderToGain(1)).toBe(1);
    expect(faderToGain(0)).toBe(0);
    const mid = crossfaderGains(0.5);
    expect(mid.a ** 2 + mid.b ** 2).toBeCloseTo(1); // constant power
    expect(crossfaderGains(0).b).toBeCloseTo(0);
  });
});

describe('crossfader curves', () => {
  it('smooth is constant-power, linear sums to one, sharp cuts at the edge', () => {
    for (const p of [0, 0.25, 0.5, 0.75, 1]) {
      const a = crossfaderGain(p, 'A', 'smooth');
      const b = crossfaderGain(p, 'B', 'smooth');
      expect(a * a + b * b).toBeCloseTo(1, 6);
      expect(crossfaderGain(p, 'A', 'linear') + crossfaderGain(p, 'B', 'linear')).toBeCloseTo(1, 6);
    }
    expect(crossfaderGain(0.5, 'A', 'sharp')).toBe(1);
    expect(crossfaderGain(0.85, 'A', 'sharp')).toBe(1);
    expect(crossfaderGain(1, 'A', 'sharp')).toBe(0);
  });
});

describe('wav encoder', () => {
  it('writes a valid 24-bit stereo RIFF', () => {
    const buf = encodeWav([new Float32Array([0, 0.5, -0.5, 1]), new Float32Array([0, -1, 0.25, 0])], 48000, 24);
    const view = new DataView(buf);
    const tag = (o: number) => String.fromCharCode(...new Uint8Array(buf, o, 4));
    expect(tag(0)).toBe('RIFF');
    expect(tag(8)).toBe('WAVE');
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(48000);
    expect(view.getUint16(34, true)).toBe(24);
    expect(view.getUint32(40, true)).toBe(4 * 2 * 3);
    // Second frame, left channel = 0.5 → 0x3FFFFF (rounded) little-endian
    const v = view.getUint8(50) | (view.getUint8(51) << 8) | (view.getUint8(52) << 16);
    expect(v).toBe(Math.round(0.5 * 0x7fffff));
  });
});

describe('track analysis on a non-integer tempo with off-beat hats', () => {
  it('locks to 123.5 BPM within 0.1', () => {
    const bpm = 123.5;
    const seconds = 90;
    const beat = 60 / bpm;
    const data = new Float32Array(SR * seconds);
    let seed = 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
    for (let t = 0.12; t < seconds; t += beat) {
      const kick = Math.round(t * SR);
      for (let i = 0; i < SR * 0.1 && kick + i < data.length; i++) data[kick + i]! += 0.8 * Math.exp(-i / (SR * 0.025)) * Math.sin((2 * Math.PI * 60 * i) / SR);
      const hat = Math.round((t + beat / 2) * SR);
      for (let i = 0; i < SR * 0.03 && hat + i < data.length; i++) data[hat + i]! += 0.15 * Math.exp(-i / (SR * 0.005)) * rnd();
    }
    expect(Math.abs(estimateBeatGrid(data, SR).bpm - bpm)).toBeLessThan(0.1);
  });
});
