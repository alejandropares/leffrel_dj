/**
 * Procedural keys models. Each renders one "multisample" zone (a note at a
 * velocity layer) into a mono Float32Array, so the playback engine treats
 * procedural and recorded WAV samples the same way. Everything here is pure
 * and deterministic (seeded noise), so zones can be cached by key and tested
 * in Node.
 *
 *   acoustic  struck strings: inharmonic partials (f_n = n·f0·√(1 + B·n²)),
 *             hammer spectrum and strike-position comb, 1–3 detuned strings
 *             with two-stage decay, attack noise, soundboard body
 *   tine      Rhodes-style tine + tone-bar: sine fundamental, a fast bell
 *             partial and an asymmetric pickup nonlinearity ("bark")
 *   reed      Wurlitzer-style reed: odd-leaning harmonics with a clipped,
 *             growling pickup at hard velocities
 *   fm        two-operator FM electric piano / bell (1:1 body + 14:1 tine)
 *   pluck     Karplus–Strong string with pick position (clavinet /
 *             harpsichord); 2+ strings adds a 4' octave string
 *   glass     free-bar / crystal modes (inharmonic) blended with harmonics
 */

export type ModelKind = 'acoustic' | 'tine' | 'reed' | 'fm' | 'pluck' | 'glass';

export interface ModelParams {
  kind: ModelKind;
  /** Spectral tilt, 0 dark .. 1 bright. */
  brightness: number;
  /** Hammer / mallet hardness: how much brighter hard playing gets. */
  hardness: number;
  /** Decay-time multiplier (0.25..4). */
  decay: number;
  /** Unison strings (1..3). */
  strings: number;
  /** Detune between strings in cents (honky-tonk is 8–20). */
  detune: number;
  /** Inharmonicity multiplier (0..3); 1 is a typical grand. */
  inharmonicity: number;
  /** Soundboard / body resonance, 0..1. */
  body: number;
  /** Muting (felt, prepared piano), 0..1: shortens and darkens upper partials. */
  damping: number;
  /** Kind-specific colour: tine bark, reed growl, FM index, pick position, glass ratio blend, prepared rattle. */
  character: number;
  /** Baked attack noise (tack, pick, mallet), 0..1. */
  attackNoise: number;
}

export const LOWEST_NOTE = 21;
export const HIGHEST_NOTE = 108;
/** Zones every 3 semitones: a note is never shifted more than ±1 semitone (inaudible timbre change). */
export const ZONE_STEP = 3;
/** Velocity layers rendered per zone: soft and hard. */
export const VELOCITY_LAYERS = 2;
/** Above this note a piano has no dampers: notes ring on after key release. */
export const UNDAMPED_FROM = 89;

/** Zone loudness target (RMS of the first 300 ms) and peak ceiling. */
export const ZONE_RMS = 0.2;
export const ZONE_PEAK = 0.95;

export const midiHz = (midi: number) => 440 * Math.pow(2, (midi - 69) / 12);

/** Zone root for a note (nearest zone, clamped to the keyboard). */
export function zoneRoot(midi: number): number {
  const clamped = Math.min(HIGHEST_NOTE, Math.max(LOWEST_NOTE, midi));
  return LOWEST_NOTE + Math.round((clamped - LOWEST_NOTE) / ZONE_STEP) * ZONE_STEP;
}

/** Velocity layer for a 1..127 velocity. */
export const velocityLayer = (velocity: number) => (velocity >= 72 ? 1 : 0);

/** Natural T60 of a note's fundamental, seconds, before the decay multiplier. */
export function naturalDecay(kind: ModelKind, midi: number): number {
  const fromBottom = midi - LOWEST_NOTE;
  switch (kind) {
    case 'acoustic':
      return 22 * Math.pow(2, -fromBottom / 20) + 0.5;
    case 'tine':
      return 9 * Math.pow(2, -fromBottom / 24) + 0.6;
    case 'reed':
      return 5 * Math.pow(2, -fromBottom / 26) + 0.4;
    case 'fm':
      return 7 * Math.pow(2, -fromBottom / 24) + 0.5;
    case 'pluck':
      return 3.5 * Math.pow(2, -fromBottom / 22) + 0.25;
    case 'glass':
      return 10 * Math.pow(2, -fromBottom / 30) + 1.2;
  }
}

/** Rendered length of a zone, seconds (capped to keep memory bounded; the end fades out). */
export function zoneSeconds(params: ModelParams, midi: number): number {
  const t60 = naturalDecay(params.kind, midi) * params.decay * (1 - params.damping * 0.7);
  return Math.min(9, Math.max(0.35, t60 * 0.95));
}

/** Small seeded PRNG (mulberry32), so renders are reproducible. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Adds a damped sinusoid amp·r^n·sin(nω) to `out` with a two-pole resonator
 * (two multiplies per sample), stopping once it has decayed below −90 dB.
 */
function addPartial(out: Float32Array, sampleRate: number, hz: number, amp: number, t60: number, delaySamples = 0): void {
  if (!(hz > 0) || hz >= sampleRate * 0.47 || amp === 0) return;
  const w = (2 * Math.PI * hz) / sampleRate;
  const r = Math.pow(10, -3 / (Math.max(0.005, t60) * sampleRate));
  const a1 = 2 * r * Math.cos(w);
  const a2 = r * r;
  const audible = Math.min(out.length - delaySamples, Math.ceil(Math.log(3e-5) / Math.log(r)));
  let y1 = 0;
  let y2 = amp * Math.sin(w) * r; // y[0] = 0, y[1] = amp·r·sin(ω)
  if (delaySamples >= out.length) return;
  out[delaySamples]! += 0;
  for (let i = 1; i < audible; i++) {
    out[delaySamples + i]! += y2;
    const y = a1 * y2 - a2 * y1;
    y1 = y2;
    y2 = y;
  }
}

/** In-place RBJ biquad (peaking / lowpass / highpass) for body resonance and noise shaping. */
function biquad(data: Float32Array, sampleRate: number, type: 'peak' | 'lowpass' | 'highpass' | 'bandpass', freq: number, q: number, gainDb = 0): void {
  const w = (2 * Math.PI * Math.min(freq, sampleRate * 0.45)) / sampleRate;
  const cos = Math.cos(w);
  const alpha = Math.sin(w) / (2 * q);
  const A = Math.pow(10, gainDb / 40);
  let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
  if (type === 'peak') {
    b0 = 1 + alpha * A;
    b1 = -2 * cos;
    b2 = 1 - alpha * A;
    a0 = 1 + alpha / A;
    a1 = -2 * cos;
    a2 = 1 - alpha / A;
  } else if (type === 'lowpass') {
    b0 = (1 - cos) / 2;
    b1 = 1 - cos;
    b2 = (1 - cos) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cos;
    a2 = 1 - alpha;
  } else if (type === 'highpass') {
    b0 = (1 + cos) / 2;
    b1 = -(1 + cos);
    b2 = (1 + cos) / 2;
    a0 = 1 + alpha;
    a1 = -2 * cos;
    a2 = 1 - alpha;
  } else {
    b0 = alpha;
    b1 = 0;
    b2 = -alpha;
    a0 = 1 + alpha;
    a1 = -2 * cos;
    a2 = 1 - alpha;
  }
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0;
  for (let i = 0; i < data.length; i++) {
    const x = data[i]!;
    const y = (b0 * x + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0;
    x2 = x1;
    x1 = x;
    y2 = y1;
    y1 = y;
    data[i] = y;
  }
}

/** Short filtered noise burst added at the start (hammer / pick / mallet contact). */
function addAttackNoise(out: Float32Array, sampleRate: number, hz: number, amount: number, random: () => number, seconds = 0.03): void {
  if (amount <= 0) return;
  const len = Math.min(out.length, Math.floor(sampleRate * seconds));
  const burst = new Float32Array(len);
  const tau = len / 5;
  for (let i = 0; i < len; i++) burst[i] = (random() * 2 - 1) * Math.exp(-i / tau);
  biquad(burst, sampleRate, 'bandpass', Math.min(9000, hz * 3 + 900), 0.9);
  for (let i = 0; i < len; i++) out[i]! += burst[i]! * amount;
}

// ---------------------------------------------------------------- models

function renderAcoustic(p: ModelParams, midi: number, hard: boolean, sampleRate: number, out: Float32Array, random: () => number): void {
  const f0 = midiHz(midi);
  const B = p.inharmonicity * 1.8e-4 * Math.pow(2, (midi - LOWEST_NOTE) / 16);
  const t60 = naturalDecay('acoustic', midi) * p.decay * (1 - p.damping * 0.7);
  // Hammer spectrum: steeper roll-off for soft hammers / soft playing.
  const hardnessNow = p.hardness * (hard ? 1 : 0.35);
  const tilt = 2.4 - 1.5 * p.brightness - 0.9 * hardnessNow + p.damping * 0.9;
  const strikePoint = 1 / 7.3;
  const strings = Math.max(1, Math.min(3, Math.round(p.strings)));
  const maxHz = Math.min(sampleRate * 0.45, 15000 + 4000 * p.brightness);
  // Prepared piano: some partials muted by objects on the strings, others ring on.
  const prepared = p.kind === 'acoustic' && p.character > 0 ? p.character : 0;
  for (let n = 1; n <= 72; n++) {
    const hz = n * f0 * Math.sqrt(1 + B * n * n);
    if (hz > maxHz) break;
    let amp = Math.pow(n, -tilt) * (0.25 + Math.abs(Math.sin(Math.PI * n * strikePoint)));
    if (prepared > 0 && n > 1) amp *= ((n * 7919 + midi * 31) % 5 === 0 ? 1.8 : 1 - 0.8 * prepared);
    if (amp < 1e-4) continue;
    const partialT60 = t60 / (1 + (n - 1) * (0.09 + p.damping * 0.5 + prepared * 0.4));
    for (let s = 0; s < strings; s++) {
      const spread = strings === 1 ? 0 : (s / (strings - 1) - 0.5) * 2; // −1..1
      const cents = spread * p.detune + (random() - 0.5) * 0.6;
      // Coupled strings: one sustains (aftersound), the others decay ~3× faster (prompt sound).
      const decay = s === 0 ? partialT60 : partialT60 * 0.34;
      addPartial(out, sampleRate, hz * Math.pow(2, cents / 1200), amp / strings, decay);
    }
  }
  if (p.body > 0) {
    biquad(out, sampleRate, 'peak', 180, 0.9, p.body * 4);
    biquad(out, sampleRate, 'peak', 420, 1.4, p.body * 2);
  }
  addAttackNoise(out, sampleRate, f0, (p.attackNoise + (hard ? 0.15 : 0.04)) * 0.25, random, 0.012 + 0.03 * p.damping);
  if (prepared > 0) addAttackNoise(out, sampleRate, 2400, prepared * 0.35, random, 0.06);
}

function renderTine(p: ModelParams, midi: number, hard: boolean, sampleRate: number, out: Float32Array, random: () => number): void {
  const f0 = midiHz(midi);
  const t60 = naturalDecay('tine', midi) * p.decay * (1 - p.damping * 0.7);
  const raw = new Float32Array(out.length);
  addPartial(raw, sampleRate, f0, 1, t60);
  addPartial(raw, sampleRate, f0 * 2.003, 0.06 + 0.08 * p.brightness, t60 * 0.5);
  // Bell / tine strike transient, louder when played hard.
  addPartial(raw, sampleRate, f0 * 6.94, (hard ? 0.28 : 0.1) * (0.4 + p.hardness), Math.min(0.35, t60 * 0.12));
  addPartial(raw, sampleRate, f0 * 17.6, (hard ? 0.08 : 0.02) * p.hardness, 0.06);
  // Pickup: asymmetric soft saturation; drive rises with velocity → bark.
  const drive = 1 + (hard ? 3.2 : 0.8) * p.character + p.brightness;
  const offset = 0.35;
  const bias = Math.tanh(drive * offset);
  for (let i = 0; i < out.length; i++) out[i] = (Math.tanh(drive * (raw[i]! + offset)) - bias) / drive;
  addAttackNoise(out, sampleRate, f0 * 2, p.attackNoise * 0.12, random, 0.01);
  biquad(out, sampleRate, 'highpass', 30, 0.7);
}

function renderReed(p: ModelParams, midi: number, hard: boolean, sampleRate: number, out: Float32Array, random: () => number): void {
  const f0 = midiHz(midi);
  const t60 = naturalDecay('reed', midi) * p.decay * (1 - p.damping * 0.7);
  const raw = new Float32Array(out.length);
  for (let n = 1; n <= 24; n++) {
    const hz = f0 * n;
    if (hz > sampleRate * 0.45) break;
    const amp = Math.pow(n, -(1.9 - 0.8 * p.brightness - (hard ? 0.4 : 0))) * (n % 2 === 1 ? 1 : 0.55);
    addPartial(raw, sampleRate, hz, amp, t60 / (1 + (n - 1) * 0.12));
  }
  const growl = 1 + (hard ? 4 : 1) * p.character;
  for (let i = 0; i < out.length; i++) {
    const x = raw[i]! * growl;
    out[i] = (x > 0 ? Math.tanh(x) : Math.tanh(x * 0.7) / 0.7) / growl;
  }
  addAttackNoise(out, sampleRate, f0 * 4, p.attackNoise * 0.15, random, 0.008);
}

function renderFm(p: ModelParams, midi: number, hard: boolean, sampleRate: number, out: Float32Array): void {
  const f0 = midiHz(midi);
  const t60 = naturalDecay('fm', midi) * p.decay * (1 - p.damping * 0.7);
  const kc = Math.log(1000) / t60;
  const kBody = Math.log(1000) / (t60 * 0.45);
  const kBell = Math.log(1000) / Math.min(0.8, t60 * 0.15);
  const index1 = (0.6 + 1.8 * p.character) * (hard ? 1.6 : 0.8) * (0.6 + p.brightness * 0.8);
  const index2 = (hard ? 2.2 : 0.9) * p.hardness;
  const w = (2 * Math.PI * f0) / sampleRate;
  for (let i = 0; i < out.length; i++) {
    const t = i / sampleRate;
    const mod1 = index1 * Math.exp(-kBody * t) * Math.sin(w * i);
    const mod2 = index2 * Math.exp(-kBell * t) * Math.sin(w * 14 * i);
    out[i] = Math.exp(-kc * t) * Math.sin(w * i + mod1 + mod2) * 0.8;
  }
}

function renderPluck(p: ModelParams, midi: number, hard: boolean, sampleRate: number, out: Float32Array, random: () => number): void {
  const strings = p.strings >= 2 ? [{ ratio: 1, level: 1 }, { ratio: 2, level: 0.45 }] : [{ ratio: 1, level: 1 }];
  const t60 = naturalDecay('pluck', midi) * p.decay * (1 - p.damping * 0.7);
  for (const { ratio, level } of strings) {
    const hz = midiHz(midi) * ratio;
    if (hz > sampleRate * 0.4) continue;
    const period = sampleRate / hz;
    // Loss filter (1−s)·x[n] + s·x[n−1] adds s samples of delay; a first-order all-pass tunes the fraction.
    const s = 0.5 - 0.42 * Math.min(1, p.brightness * 0.7 + (hard ? 0.3 : 0));
    const total = period - s;
    const N = Math.max(2, Math.floor(total - 0.5));
    const frac = total - N;
    const apC = (1 - frac) / (1 + frac);
    const rho = Math.pow(10, -3 / (t60 * hz));
    const line = new Float32Array(N);
    // Excitation: noise burst with a pick-position comb, brighter when hard.
    const pick = Math.max(1, Math.round(N * (0.08 + 0.35 * p.character)));
    const exc = new Float32Array(N);
    let lp = 0;
    const exAlpha = hard ? 0.9 : 0.45;
    for (let i = 0; i < N; i++) {
      lp += exAlpha * ((random() * 2 - 1) - lp);
      exc[i] = lp;
    }
    for (let i = 0; i < N; i++) line[i] = exc[i]! - (i >= pick ? exc[i - pick]! : 0);
    let idx = 0;
    let prev = 0;
    let apX1 = 0;
    let apY1 = 0;
    for (let i = 0; i < out.length; i++) {
      const x = line[idx]!;
      out[i]! += x * level * 0.5;
      const lossy = rho * ((1 - s) * x + s * prev);
      prev = x;
      const y = apC * lossy + apX1 - apC * apY1;
      apX1 = lossy;
      apY1 = y;
      line[idx] = y;
      idx = (idx + 1) % N;
    }
  }
  addAttackNoise(out, sampleRate, midiHz(midi) * 5, p.attackNoise * 0.2, random, 0.006);
  if (p.body > 0) biquad(out, sampleRate, 'peak', 1200, 1.2, p.body * 5);
}

const GLASS_RATIOS = [1, 2.756, 5.404, 8.933, 13.34, 18.64];

function renderGlass(p: ModelParams, midi: number, hard: boolean, sampleRate: number, out: Float32Array, random: () => number): void {
  const f0 = midiHz(midi);
  const t60 = naturalDecay('glass', midi) * p.decay * (1 - p.damping * 0.7);
  GLASS_RATIOS.forEach((ratio, i) => {
    // character blends the inharmonic bar modes toward harmonic ones (crystal ↔ glassy keys).
    const r = ratio * (1 - p.character) + (i + 1) * p.character;
    const amp = Math.pow(i + 1, -(1.4 - 0.6 * p.brightness - (hard ? 0.3 : 0)));
    addPartial(out, sampleRate, f0 * r, amp, t60 / (1 + i * 0.55));
    addPartial(out, sampleRate, f0 * r * 1.0012, amp * 0.35, t60 / (1 + i * 0.55));
  });
  addAttackNoise(out, sampleRate, f0 * 6, p.attackNoise * 0.12, random, 0.005);
}

/**
 * Renders one zone: `midi` at the soft (0) or hard (1) layer. The end of the
 * buffer fades out and the level is normalized (early RMS, gentle treble
 * roll-off, peak ceiling), so every model and zone plays at a consistent loudness.
 */
export function renderZone(params: ModelParams, midi: number, layer: number, sampleRate: number): Float32Array<ArrayBuffer> {
  const seconds = zoneSeconds(params, midi);
  const out = new Float32Array(Math.max(1, Math.floor(seconds * sampleRate)));
  const random = seededRandom(midi * 131 + layer * 7 + Math.round(params.character * 1000));
  const hard = layer >= 1;
  switch (params.kind) {
    case 'acoustic':
      renderAcoustic(params, midi, hard, sampleRate, out, random);
      break;
    case 'tine':
      renderTine(params, midi, hard, sampleRate, out, random);
      break;
    case 'reed':
      renderReed(params, midi, hard, sampleRate, out, random);
      break;
    case 'fm':
      renderFm(params, midi, hard, sampleRate, out);
      break;
    case 'pluck':
      renderPluck(params, midi, hard, sampleRate, out, random);
      break;
    case 'glass':
      renderGlass(params, midi, hard, sampleRate, out, random);
      break;
  }
  const fadeLen = Math.floor(out.length * 0.15);
  for (let i = 0; i < fadeLen; i++) out[out.length - 1 - i]! *= i / fadeLen;
  // Loudness-normalize on the first 300 ms (what the ear judges a note by), so transient-heavy
  // models aren't quieter than smooth ones; the peak is capped below full scale.
  let peak = 0;
  let energy = 0;
  const early = Math.min(out.length, Math.floor(sampleRate * 0.3));
  for (let i = 0; i < out.length; i++) peak = Math.max(peak, Math.abs(out[i]!));
  for (let i = 0; i < early; i++) energy += out[i]! * out[i]!;
  const rms = Math.sqrt(energy / Math.max(1, early));
  const treble = 1 - 0.25 * Math.min(1, Math.max(0, (midi - 60) / 48));
  if (peak > 0 && rms > 0) {
    const gain = Math.min((ZONE_RMS * treble) / rms, ZONE_PEAK / peak);
    for (let i = 0; i < out.length; i++) out[i]! *= gain;
  }
  return out;
}

/** Stable cache key for a model's parameters. */
export const modelKey = (p: ModelParams) =>
  [p.kind, p.brightness, p.hardness, p.decay, p.strings, p.detune, p.inharmonicity, p.body, p.damping, p.character, p.attackNoise].map((v) => (typeof v === 'number' ? v.toFixed(3) : v)).join('|');

// ---------------------------------------------------------------- mechanical noises & resonance

/** Hammer thump: a low knock (shank / keybed) at the start of each note. */
export function renderHammerThump(sampleRate: number): Float32Array<ArrayBuffer> {
  const len = Math.floor(sampleRate * 0.09);
  const out = new Float32Array(len);
  const random = seededRandom(17);
  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    out[i] = Math.sin(2 * Math.PI * 72 * t) * Math.exp(-t / 0.018) * 0.8 + (random() * 2 - 1) * Math.exp(-t / 0.006) * 0.35;
  }
  biquad(out, sampleRate, 'lowpass', 900, 0.7);
  return out;
}

/** Key-off noise: damper felt landing on the strings plus the key returning. */
export function renderReleaseNoise(sampleRate: number): Float32Array<ArrayBuffer> {
  const len = Math.floor(sampleRate * 0.16);
  const out = new Float32Array(len);
  const random = seededRandom(29);
  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    out[i] = (random() * 2 - 1) * Math.exp(-t / 0.035) * 0.5 + Math.sin(2 * Math.PI * 140 * t) * Math.exp(-t / 0.025) * 0.4;
  }
  biquad(out, sampleRate, 'lowpass', 1600, 0.6);
  return out;
}

/** Damper pedal: the soft "whoosh" of 230 dampers lifting off the strings. */
export function renderPedalNoise(sampleRate: number): Float32Array<ArrayBuffer> {
  const len = Math.floor(sampleRate * 0.35);
  const out = new Float32Array(len);
  const random = seededRandom(41);
  for (let i = 0; i < len; i++) {
    const t = i / sampleRate;
    out[i] = (random() * 2 - 1) * Math.sin(Math.PI * Math.min(1, t / 0.35)) * Math.exp(-t / 0.12);
  }
  biquad(out, sampleRate, 'bandpass', 500, 0.5);
  return out;
}

/**
 * Sympathetic resonance impulse response: every string of the piano as a
 * decaying set of partials with random phase. Convolving the played notes
 * with it excites the strings whose partials they share, as on a real piano
 * with the dampers lifted. Stereo, decorrelated by different phases.
 */
export function renderResonanceIR(sampleRate: number, seconds = 2.4): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] {
  const len = Math.floor(sampleRate * seconds);
  const channels: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] = [new Float32Array(len), new Float32Array(len)];
  channels.forEach((out, c) => {
    const random = seededRandom(1000 + c);
    for (let midi = LOWEST_NOTE; midi <= HIGHEST_NOTE; midi++) {
      const f0 = midiHz(midi);
      for (let n = 1; n <= 4; n++) {
        const hz = f0 * n;
        if (hz > sampleRate * 0.45) break;
        const t60 = Math.min(seconds, 1.2 + 6 * Math.pow(2, -(midi - LOWEST_NOTE) / 24)) / n;
        // Random start offset (≤ 1.5 ms) stands in for a random phase.
        addPartial(out, sampleRate, hz, (1 / n) * (0.5 + random() * 0.5), t60, Math.floor(random() * sampleRate * 0.0015));
      }
    }
    let energy = 0;
    for (let i = 0; i < len; i++) energy += out[i]! * out[i]!;
    const norm = energy > 0 ? 0.35 / Math.sqrt(energy) : 1;
    for (let i = 0; i < len; i++) out[i]! *= norm;
  });
  return channels;
}
