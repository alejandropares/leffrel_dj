/**
 * Musical key estimation: chromagram from an FFT of the downsampled track,
 * correlated against Krumhansl–Kessler major/minor key profiles.
 *
 * Keys use the Mixxx numbering: 1..12 = C..B major, 13..24 = C..B minor,
 * 0 / null = unknown.
 */

const TARGET_RATE = 11025;
const FFT_SIZE = 4096;
const HOP = 2048;
const MIN_FREQ = 55;
const MAX_FREQ = 1760;

const MAJOR_PROFILE = [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88];
const MINOR_PROFILE = [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17];

export const KEY_NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
/** Camelot wheel code for each Mixxx key number (index 0 unused). */
const CAMELOT_MAJOR = ['8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B'];
const CAMELOT_MINOR = ['5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A'];

export function keyName(key: number | null): string {
  if (!key) return '—';
  return key <= 12 ? KEY_NAMES[key - 1]! : `${KEY_NAMES[key - 13]!}m`;
}

export function camelot(key: number | null): string {
  if (!key) return '—';
  return key <= 12 ? CAMELOT_MAJOR[key - 1]! : CAMELOT_MINOR[key - 13]!;
}

/** Tonic pitch class (0 = C) and mode of a Mixxx key number. */
export function keyParts(key: number): { tonic: number; minor: boolean } {
  return key <= 12 ? { tonic: key - 1, minor: false } : { tonic: key - 13, minor: true };
}

/**
 * Smallest semitone shift (−6..+6) that puts `key` on `target`, treating a
 * relative major/minor as a match (same notes), so 8A and 8B sync without moving.
 */
export function semitonesToMatch(key: number, target: number): number {
  const a = keyParts(key);
  const b = keyParts(target);
  // Compare on the relative-major tonic.
  const aMajor = a.minor ? (a.tonic + 3) % 12 : a.tonic;
  const bMajor = b.minor ? (b.tonic + 3) % 12 : b.tonic;
  let diff = (bMajor - aMajor + 12) % 12;
  if (diff > 6) diff -= 12;
  return diff;
}

/** Key number after shifting by `semitones`. */
export function transposeKey(key: number, semitones: number): number {
  const { tonic, minor } = keyParts(key);
  const t = (((tonic + semitones) % 12) + 12) % 12;
  return minor ? 13 + t : 1 + t;
}

/** In-place iterative radix-2 FFT. */
function fft(re: Float32Array, im: Float32Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const angle = (-2 * Math.PI) / len;
    const wr = Math.cos(angle);
    const wi = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k;
        const b = a + len / 2;
        const tr = re[b]! * cr - im[b]! * ci;
        const ti = re[b]! * ci + im[b]! * cr;
        re[b] = re[a]! - tr;
        im[b] = im[a]! - ti;
        re[a]! += tr;
        im[a]! += ti;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
}

function correlation(a: number[], b: number[]): number {
  const ma = a.reduce((s, v) => s + v, 0) / a.length;
  const mb = b.reduce((s, v) => s + v, 0) / b.length;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i]! - ma) * (b[i]! - mb);
    da += (a[i]! - ma) ** 2;
    db += (b[i]! - mb) ** 2;
  }
  return da > 0 && db > 0 ? num / Math.sqrt(da * db) : 0;
}

/** Track-level chroma vector (12 bins, C first). */
export function chromagram(mono: Float32Array, sampleRate: number): number[] {
  const factor = Math.max(1, Math.floor(sampleRate / TARGET_RATE));
  const rate = sampleRate / factor;
  const length = Math.floor(mono.length / factor);
  const down = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    let sum = 0;
    for (let k = 0; k < factor; k++) sum += mono[i * factor + k]!;
    down[i] = sum / factor;
  }
  const window = new Float32Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE);
  const binClass = new Int8Array(FFT_SIZE / 2).fill(-1);
  for (let k = 1; k < FFT_SIZE / 2; k++) {
    const f = (k * rate) / FFT_SIZE;
    if (f < MIN_FREQ || f > MAX_FREQ) continue;
    const midi = 69 + 12 * Math.log2(f / 440);
    binClass[k] = ((Math.round(midi) % 12) + 12) % 12;
  }
  const chroma = new Array<number>(12).fill(0);
  const re = new Float32Array(FFT_SIZE);
  const im = new Float32Array(FFT_SIZE);
  const frame = new Array<number>(12);
  for (let start = 0; start + FFT_SIZE <= length; start += HOP) {
    for (let i = 0; i < FFT_SIZE; i++) {
      re[i] = down[start + i]! * window[i]!;
      im[i] = 0;
    }
    fft(re, im);
    frame.fill(0);
    let total = 0;
    for (let k = 1; k < FFT_SIZE / 2; k++) {
      const pc = binClass[k]!;
      if (pc < 0) continue;
      const mag = Math.sqrt(re[k]! * re[k]! + im[k]! * im[k]!);
      frame[pc]! += mag;
      total += mag;
    }
    if (total <= 1e-6) continue;
    for (let c = 0; c < 12; c++) chroma[c]! += frame[c]! / total;
  }
  return chroma;
}

/** Most likely key (Mixxx numbering) or null for silence / no tonal content. */
export function estimateKey(mono: Float32Array, sampleRate: number): number | null {
  const chroma = chromagram(mono, sampleRate);
  if (chroma.every((v) => v === 0)) return null;
  let best = -Infinity;
  let bestKey: number | null = null;
  for (let tonic = 0; tonic < 12; tonic++) {
    const rotated = chroma.map((_, i) => chroma[(i + tonic) % 12]!);
    const major = correlation(rotated, MAJOR_PROFILE);
    const minor = correlation(rotated, MINOR_PROFILE);
    if (major > best) {
      best = major;
      bestKey = 1 + tonic;
    }
    if (minor > best) {
      best = minor;
      bestKey = 13 + tonic;
    }
  }
  return best > 0.2 ? bestKey : null;
}
