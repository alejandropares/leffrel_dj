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
