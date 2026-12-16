import { estimateKey } from './keyDetection';

/**
 * Offline track analysis: 3-band waveform (for frequency-coloured RGB
 * waveforms) and tempo / beatgrid estimation. Pure functions so they run in
 * a Web Worker and in tests.
 */

export interface WaveformData {
  binsPerSecond: number;
  /** Per-bin peak amplitude of each band, 0..1. */
  low: Float32Array;
  mid: Float32Array;
  high: Float32Array;
  /** Per-bin full-band peak, 0..1. */
  peak: Float32Array;
}

export interface BeatGrid {
  bpm: number;
  /** Time of the first downbeat in seconds. */
  firstBeat: number;
  /** 0..1, how strongly the winning tempo stood out. */
  confidence: number;
}

export interface TrackAnalysis {
  waveform: WaveformData;
  beatGrid: BeatGrid;
  /** Musical key, Mixxx numbering (1..12 major C..B, 13..24 minor), null if unknown. */
  key: number | null;
}

export const WAVEFORM_BINS_PER_SECOND = 150;
const LOW_CUTOFF_HZ = 250;
const HIGH_CUTOFF_HZ = 2500;

function onePoleCoef(cutoff: number, sampleRate: number): number {
  return 1 - Math.exp((-2 * Math.PI * cutoff) / sampleRate);
}

/** Mixes any number of channels down to mono. */
export function toMono(channels: Float32Array[]): Float32Array {
  const first = channels[0];
  if (!first) return new Float32Array(0);
  if (channels.length === 1) return first;
  const out = new Float32Array(first.length);
  const scale = 1 / channels.length;
  for (const channel of channels) for (let i = 0; i < out.length; i++) out[i]! += channel[i]! * scale;
  return out;
}

/**
 * `normalize` scales the bands to the track's own peak (best for DJ waveforms of mastered
 * tracks). Stems pass false so their relative levels stay visible side by side.
 */
export function computeWaveform(mono: Float32Array, sampleRate: number, binsPerSecond = WAVEFORM_BINS_PER_SECOND, normalize = true): WaveformData {
  const samplesPerBin = Math.max(1, Math.floor(sampleRate / binsPerSecond));
  const bins = Math.ceil(mono.length / samplesPerBin);
  const low = new Float32Array(bins);
  const mid = new Float32Array(bins);
  const high = new Float32Array(bins);
  const peak = new Float32Array(bins);
  const aLow = onePoleCoef(LOW_CUTOFF_HZ, sampleRate);
  const aHigh = onePoleCoef(HIGH_CUTOFF_HZ, sampleRate);
  // Two cascaded one-pole low-passes per split point (12 dB/oct).
  let lp1a = 0;
  let lp1b = 0;
  let lp2a = 0;
  let lp2b = 0;
  for (let b = 0; b < bins; b++) {
    const start = b * samplesPerBin;
    const end = Math.min(mono.length, start + samplesPerBin);
    let pl = 0;
    let pm = 0;
    let ph = 0;
    let pk = 0;
    for (let i = start; i < end; i++) {
      const x = mono[i]!;
      lp1a += aLow * (x - lp1a);
      lp1b += aLow * (lp1a - lp1b);
      lp2a += aHigh * (x - lp2a);
      lp2b += aHigh * (lp2a - lp2b);
      const l = Math.abs(lp1b);
      const m = Math.abs(lp2b - lp1b);
      const h = Math.abs(x - lp2b);
      const a = Math.abs(x);
      if (l > pl) pl = l;
      if (m > pm) pm = m;
      if (h > ph) ph = h;
      if (a > pk) pk = a;
    }
    low[b] = pl;
    mid[b] = pm;
    high[b] = ph;
    peak[b] = pk;
  }
  if (!normalize) return { binsPerSecond: sampleRate / samplesPerBin, low, mid, high, peak };
  // Normalise each band to the track's peak so quiet masters still read well.
  const norm = (arr: Float32Array) => {
    let max = 0;
    for (let i = 0; i < arr.length; i++) if (arr[i]! > max) max = arr[i]!;
    if (max > 0) for (let i = 0; i < arr.length; i++) arr[i]! /= max;
  };
  norm(peak);
  let globalBandMax = 0;
  for (const arr of [low, mid, high]) for (let i = 0; i < arr.length; i++) globalBandMax = Math.max(globalBandMax, arr[i]!);
  if (globalBandMax > 0) for (const arr of [low, mid, high]) for (let i = 0; i < arr.length; i++) arr[i]! /= globalBandMax;
  return { binsPerSecond: sampleRate / samplesPerBin, low, mid, high, peak };
}

/** Half-wave rectified log-energy flux, one value per `hop` samples. */
export function onsetEnvelope(mono: Float32Array, sampleRate: number, hop = 512): { envelope: Float32Array; frameRate: number } {
  const frames = Math.floor(mono.length / hop);
  const envelope = new Float32Array(frames);
  const aLow = onePoleCoef(150, sampleRate);
  let lp = 0;
  let prevFull = 0;
  let prevLow = 0;
  for (let f = 0; f < frames; f++) {
    let eFull = 0;
    let eLow = 0;
    for (let i = f * hop; i < (f + 1) * hop; i++) {
      const x = mono[i]!;
      lp += aLow * (x - lp);
      eFull += x * x;
      eLow += lp * lp;
    }
    const full = Math.log1p(1000 * eFull);
    const lowE = Math.log1p(1000 * eLow);
    // Kick drums dominate DJ material, so the low band counts double.
    envelope[f] = Math.max(0, full - prevFull) + 2 * Math.max(0, lowE - prevLow);
    prevFull = full;
    prevLow = lowE;
  }
  // Remove the local mean so sustained loud passages don't bias the autocorrelation.
  const win = 16;
  const out = new Float32Array(frames);
  let acc = 0;
  for (let f = 0; f < frames; f++) {
    acc += envelope[f]!;
    if (f >= win) acc -= envelope[f - win]!;
    const mean = acc / Math.min(f + 1, win);
    out[f] = Math.max(0, envelope[f]! - mean);
  }
  return { envelope: out, frameRate: sampleRate / hop };
}

export function estimateBeatGrid(mono: Float32Array, sampleRate: number, minBpm = 70, maxBpm = 180): BeatGrid {
  const { envelope, frameRate } = onsetEnvelope(mono, sampleRate);
  const n = envelope.length;
  if (n < frameRate * 4) return { bpm: 120, firstBeat: 0, confidence: 0 };

  const minLag = Math.floor((60 * frameRate) / maxBpm);
  const maxLag = Math.ceil((60 * frameRate) / minBpm);
  const scores = new Float32Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    let sum = 0;
    for (let i = 0; i + lag < n; i++) sum += envelope[i]! * envelope[i + lag]!;
    // Also reward the 2x lag (bar-level periodicity) to stabilise against half/double errors.
    let sum2 = 0;
    for (let i = 0; i + 2 * lag < n; i++) sum2 += envelope[i]! * envelope[i + 2 * lag]!;
    const bpm = (60 * frameRate) / lag;
    // Log-Gaussian prior centred at 122 BPM.
    const prior = Math.exp(-0.5 * Math.pow(Math.log2(bpm / 122) / 0.9, 2));
    scores[lag] = ((sum + 0.5 * sum2) / (n - lag)) * prior;
  }
  let bestLag = minLag;
  let total = 0;
  let count = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    total += scores[lag]!;
    count++;
    if (scores[lag]! > scores[bestLag]!) bestLag = lag;
  }
  // Parabolic interpolation around the peak for sub-frame tempo precision.
  const y0 = scores[bestLag - 1]!;
  const y1 = scores[bestLag]!;
  const y2 = scores[bestLag + 1]!;
  const denom = y0 - 2 * y1 + y2;
  const refinedLag = denom !== 0 ? bestLag + (0.5 * (y0 - y2)) / denom : bestLag;
  let bpm = (60 * frameRate) / refinedLag;
  // DJ convention: fold into 78..165 BPM.
  while (bpm < 78) bpm *= 2;
  while (bpm > 165) bpm /= 2;

  // The autocorrelation is limited by the envelope frame rate (~86 Hz). Refine by sweeping a
  // fine tempo grid and scoring a beat comb across the whole track: a long baseline makes
  // small tempo errors drift out of phase, so the true tempo wins sharply.
  const combScore = (candidateBpm: number): { score: number; phase: number } => {
    const period = (60 * frameRate) / candidateBpm;
    let bestScore = -Infinity;
    let bestPhase = 0;
    for (let phase = 0; phase < period; phase += 0.5) {
      let sum = 0;
      for (let t = phase; t < n - 1; t += period) {
        const i = Math.floor(t);
        const frac = t - i;
        sum += envelope[i]! * (1 - frac) + envelope[i + 1]! * frac;
      }
      if (sum > bestScore) {
        bestScore = sum;
        bestPhase = phase;
      }
    }
    return { score: bestScore, phase: bestPhase };
  };
  let best = { bpm, ...combScore(bpm) };
  for (let candidate = bpm - 1.5; candidate <= bpm + 1.5; candidate += 0.02) {
    const result = combScore(candidate);
    if (result.score > best.score) best = { bpm: candidate, ...result };
  }
  bpm = Math.round(best.bpm * 100) / 100;

  const period = (60 * frameRate) / bpm;
  let bestPhase = best.phase;
  let bestPhaseScore = -Infinity;
  for (let phase = Math.max(0, best.phase - 1); phase < Math.min(period, best.phase + 1); phase += 0.05) {
    let sum = 0;
    for (let t = phase; t < n - 1; t += period) {
      const i = Math.floor(t);
      const frac = t - i;
      sum += envelope[i]! * (1 - frac) + envelope[i + 1]! * frac;
    }
    if (sum > bestPhaseScore) {
      bestPhaseScore = sum;
      bestPhase = phase;
    }
  }
  // The envelope marks the end of the hop where energy rose; shift back half a hop.
  const firstBeat = Math.max(0, (bestPhase - 0.5) / frameRate);
  const mean = total / Math.max(1, count);
  const confidence = mean > 0 ? Math.min(1, (scores[bestLag]! / mean - 1) / 3) : 0;
  return { bpm, firstBeat, confidence };
}

export function analyzeTrack(channels: Float32Array[], sampleRate: number): TrackAnalysis {
  const mono = toMono(channels);
  return { waveform: computeWaveform(mono, sampleRate), beatGrid: estimateBeatGrid(mono, sampleRate), key: estimateKey(mono, sampleRate) };
}
