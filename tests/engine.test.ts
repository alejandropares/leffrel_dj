import { beforeAll, describe, expect, it } from 'vitest';
import { computeWaveform, estimateBeatGrid } from '@/engine/analysis/trackAnalysis';
import { crossfaderGains, eqKnobToDb, faderToGain, trimKnobToGain } from '@/engine/dsp';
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
  const render = (frames: number) => {
    const outL = new Float32Array(frames);
    const outR = new Float32Array(frames);
    for (let i = 0; i < frames; i += 128) {
      const l = new Float32Array(128);
      const r = new Float32Array(128);
      proc.process([], [[l, r]]);
      outL.set(l.subarray(0, Math.min(128, frames - i)), i);
      outR.set(r.subarray(0, Math.min(128, frames - i)), i);
    }
    return { outL, outR };
  };
  return { proc, send, render };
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
