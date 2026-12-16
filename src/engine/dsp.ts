/** Small DSP helpers shared by the engine's node graphs. */

export const dbToGain = (db: number): number => (db <= -120 ? 0 : Math.pow(10, db / 20));
export const gainToDb = (gain: number): number => (gain <= 1e-6 ? -120 : 20 * Math.log10(gain));
export const clamp = (v: number, min: number, max: number): number => Math.min(max, Math.max(min, v));

/** Maps 0..1 to min..max on a logarithmic (frequency) scale. */
export const expMap = (t: number, min: number, max: number): number => min * Math.pow(max / min, clamp(t, 0, 1));

/** Smoothly ramps an AudioParam to avoid zipper noise. */
export function rampParam(param: AudioParam, value: number, ctx: BaseAudioContext, time = 0.015): void {
  const now = ctx.currentTime;
  param.cancelScheduledValues(now);
  param.setValueAtTime(param.value, now);
  param.setTargetAtTime(value, now, time / 3);
}

/**
 * Pioneer-style EQ knob: 0..1 with 0.5 = 0 dB, 1 = +6 dB, 0 = `killDb`.
 * The lower half follows a curve that reaches the kill depth at the end.
 */
export function eqKnobToDb(value: number, killDb = -26): number {
  const v = clamp(value, 0, 1);
  if (v >= 0.5) return (v - 0.5) * 2 * 6;
  const t = (0.5 - v) * 2; // 0..1 toward the kill
  return killDb * Math.pow(t, 1.6);
}

/** Trim knob: 0 = silence, 0.5 = 0 dB, 1 = +9 dB. */
export function trimKnobToGain(value: number): number {
  const v = clamp(value, 0, 1);
  if (v <= 0.001) return 0;
  if (v >= 0.5) return dbToGain((v - 0.5) * 2 * 9);
  return dbToGain(-60 * Math.pow((0.5 - v) * 2, 1.4));
}

/** Channel fader: square-law audio taper (0 = -inf, 0.5 = -12 dB, 1 = 0 dB). */
export function faderToGain(value: number): number {
  const v = clamp(value, 0, 1);
  return v * v;
}

/** Constant-power crossfader: position 0 = full A, 1 = full B. */
export function crossfaderGains(position: number): { a: number; b: number } {
  const p = clamp(position, 0, 1);
  return { a: Math.cos((p * Math.PI) / 2), b: Math.sin((p * Math.PI) / 2) };
}

/** Exponentially decaying stereo noise impulse response for algorithmic reverbs. */
export function createReverbImpulse(ctx: BaseAudioContext, seconds: number, decay: number): AudioBuffer {
  const length = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const data = impulse.getChannelData(c);
    for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, decay);
  }
  return impulse;
}

export function createNoiseBuffer(ctx: BaseAudioContext, seconds = 2): AudioBuffer {
  const buffer = ctx.createBuffer(2, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  return buffer;
}

/** Quantising transfer curve for a WaveShaper bit crusher. */
export function crushCurve(levels: number, size = 4096): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    const x = (i / (size - 1)) * 2 - 1;
    curve[i] = Math.round(x * levels) / levels;
  }
  return curve;
}

/** Crossfader curves: smooth = constant power, sharp = scratch cut, linear = constant gain sum. */
export type CrossfaderCurve = 'smooth' | 'sharp' | 'linear';
export const CROSSFADER_CURVES: readonly CrossfaderCurve[] = ['smooth', 'sharp', 'linear'];

/** Gain for the A or B side of the crossfader (position 0 = full A, 1 = full B). */
export function crossfaderGain(position: number, side: 'A' | 'B', curve: CrossfaderCurve): number {
  const p = clamp(position, 0, 1);
  const t = side === 'A' ? p : 1 - p; // 0 = fully on this side, 1 = fully away
  switch (curve) {
    case 'smooth':
      return Math.cos((t * Math.PI) / 2);
    case 'linear':
      return 1 - t;
    case 'sharp':
      // Full level until the last few percent of travel, then a fast cut (scratch curve).
      return t >= 0.97 ? 0 : t <= 0.9 ? 1 : Math.cos(((t - 0.9) / 0.07) * (Math.PI / 2));
  }
}

/**
 * Doppler-style real-time pitch shifter built from native nodes: two delay
 * lines swept by sawtooth LFOs half a cycle apart, each faded in and out by a
 * triangular window so the jumps are inaudible. `setRatio(r)` sets the pitch
 * ratio (r > 1 = up). Used by the PITCH Sound Color FX and Möbius Beat FX.
 */
export class DopplerPitchShifter {
  readonly input: GainNode;
  readonly output: GainNode;
  private readonly sawA: OscillatorNode;
  private readonly sawB: OscillatorNode;
  private readonly depthA: GainNode;
  private readonly depthB: GainNode;
  private readonly windowSize: number;

  constructor(
    private readonly ctx: BaseAudioContext,
    windowSeconds = 0.06,
  ) {
    this.windowSize = windowSeconds;
    this.input = ctx.createGain();
    this.output = ctx.createGain();
    const makeVoice = (phase: number) => {
      const delay = ctx.createDelay(1);
      delay.delayTime.value = windowSeconds / 2;
      const saw = ctx.createOscillator();
      saw.type = 'sawtooth';
      // Phase offset by a delayed start isn't sample-accurate across contexts; use a periodic wave instead.
      const real = new Float32Array(64);
      const imag = new Float32Array(64);
      for (let k = 1; k < 64; k++) {
        // Sawtooth with a phase shift: sum of sin(k(x + phase)) / k.
        real[k] = (Math.sin(k * phase) * 2) / (Math.PI * k);
        imag[k] = (Math.cos(k * phase) * 2) / (Math.PI * k) * -1;
      }
      saw.setPeriodicWave(ctx.createPeriodicWave(real, imag));
      const depth = ctx.createGain();
      depth.gain.value = 0;
      saw.connect(depth).connect(delay.delayTime);
      // Triangular crossfade window driven by the same phase (|saw| shape).
      const shaper = ctx.createWaveShaper();
      const curve = new Float32Array(1024);
      for (let i = 0; i < curve.length; i++) {
        const x = (i / (curve.length - 1)) * 2 - 1;
        curve[i] = 1 - Math.abs(x);
      }
      shaper.curve = curve;
      const windowGain = ctx.createGain();
      windowGain.gain.value = 0;
      saw.connect(shaper).connect(windowGain.gain);
      this.input.connect(delay).connect(windowGain).connect(this.output);
      saw.start();
      return { saw, depth };
    };
    const a = makeVoice(0);
    const b = makeVoice(Math.PI);
    this.sawA = a.saw;
    this.sawB = b.saw;
    this.depthA = a.depth;
    this.depthB = b.depth;
    this.setRatio(1);
  }

  /** Pitch ratio, e.g. 2 = one octave up, 0.5 = one octave down. */
  setRatio(ratio: number): void {
    const r = clamp(ratio, 0.25, 4);
    // Delay sweeps at slope (1 - r): frequency f with depth window/2 gives slope ±f*window.
    const slope = 1 - r;
    const freq = Math.abs(slope) / this.windowSize;
    const now = this.ctx.currentTime;
    this.sawA.frequency.setTargetAtTime(Math.max(freq, 0.0001), now, 0.02);
    this.sawB.frequency.setTargetAtTime(Math.max(freq, 0.0001), now, 0.02);
    const depth = (Math.sign(slope) || 1) * (this.windowSize / 2);
    this.depthA.gain.setTargetAtTime(slope === 0 ? 0 : depth, now, 0.02);
    this.depthB.gain.setTargetAtTime(slope === 0 ? 0 : depth, now, 0.02);
  }
}
