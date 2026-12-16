/**
 * Transient detection for "slice to pads": finds up to N hits in a sample
 * (a drum stem from the Decomposer, a loop) using positive spectral-energy
 * flux on short frames, then cuts one-shots between them.
 */

export interface SliceOptions {
  maxSlices?: number;
  /** Minimum distance between two hits, seconds. */
  minGap?: number;
  /** Longest slice, seconds. */
  maxLength?: number;
}

const FRAME = 1024;
const HOP = 256;

/** Sample index of the attack inside a frame: first sample above 20 % of the region's peak. */
function refine(mono: Float32Array, start: number, length: number): number {
  const end = Math.min(mono.length, start + length);
  let peak = 0;
  for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(mono[i]!));
  const threshold = peak * 0.2;
  for (let i = start; i < end; i++) if (Math.abs(mono[i]!) >= threshold) return i;
  return start;
}

/** Onset times in seconds, strongest `maxSlices` kept, returned in time order. */
export function detectOnsets(mono: Float32Array, sampleRate: number, options: SliceOptions = {}): number[] {
  const maxSlices = options.maxSlices ?? 16;
  const minGap = options.minGap ?? 0.07;
  const frames = Math.max(0, Math.floor((mono.length - FRAME) / HOP) + 1);
  if (frames < 3) return mono.length > 0 ? [0] : [];

  // Energy of a first-difference (high-passed) signal per frame: emphasises attacks.
  const energy = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    const start = f * HOP;
    for (let i = 1; i < FRAME; i++) {
      const d = mono[start + i]! - mono[start + i - 1]!;
      sum += d * d;
    }
    energy[f] = Math.log10(1e-9 + sum / FRAME);
  }
  const flux = new Float32Array(frames);
  for (let f = 1; f < frames; f++) flux[f] = Math.max(0, energy[f]! - energy[f - 1]!);

  // Adaptive threshold: local mean + a fraction of the global maximum.
  const maxFlux = flux.reduce((m, v) => Math.max(m, v), 0);
  if (maxFlux <= 0) return [0];
  const window = 8;
  const candidates: { time: number; strength: number }[] = [];
  for (let f = 1; f < frames - 1; f++) {
    const v = flux[f]!;
    if (v < flux[f - 1]! || v < flux[f + 1]!) continue;
    let mean = 0;
    let count = 0;
    for (let k = Math.max(0, f - window); k <= Math.min(frames - 1, f + window); k++) {
      mean += flux[k]!;
      count++;
    }
    mean /= count;
    if (v > mean * 1.5 && v > maxFlux * 0.15) candidates.push({ time: refine(mono, f * HOP, FRAME + HOP) / sampleRate, strength: v });
  }

  // Strongest first, enforce the minimum gap, then sort by time.
  candidates.sort((a, b) => b.strength - a.strength);
  const picked: number[] = [];
  for (const c of candidates) {
    if (picked.length >= maxSlices) break;
    if (picked.every((t) => Math.abs(t - c.time) >= minGap)) picked.push(c.time);
  }
  return picked.sort((a, b) => a - b);
}

/** Cuts `buffer` into one-shots starting at `onsets` (each ends at the next onset or after maxLength). */
export function sliceBuffer(buffer: AudioBuffer, onsets: number[], maxLength = 2): AudioBuffer[] {
  const sr = buffer.sampleRate;
  const fade = Math.floor(sr * 0.004);
  return onsets.map((start, i) => {
    // Start a few ms early so the attack isn't clipped.
    const from = Math.max(0, Math.floor((start - 0.003) * sr));
    const nextStart = onsets[i + 1] !== undefined ? Math.floor((onsets[i + 1]! - 0.003) * sr) : buffer.length;
    const to = Math.min(buffer.length, nextStart, from + Math.floor(maxLength * sr));
    const length = Math.max(1, to - from);
    const out = new AudioBuffer({ length, numberOfChannels: buffer.numberOfChannels, sampleRate: sr });
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const src = buffer.getChannelData(c).subarray(from, to);
      const dst = out.getChannelData(c);
      dst.set(src);
      for (let k = 0; k < Math.min(fade, length); k++) dst[length - 1 - k]! *= k / fade;
    }
    return out;
  });
}

/** Mono mix of a buffer for analysis. */
export function monoOf(buffer: AudioBuffer): Float32Array {
  const out = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < data.length; i++) out[i]! += data[i]! / buffer.numberOfChannels;
  }
  return out;
}
