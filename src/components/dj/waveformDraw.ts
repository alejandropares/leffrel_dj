import type { WaveformData } from '@/engine/analysis/trackAnalysis';

/**
 * Draws a frequency-coloured RGB waveform: low band in red, mids in green,
 * highs in blue, composited additively so full-range transients read white
 * and bass-heavy material reads red/orange (rekordbox-style).
 */
export function drawRgbWaveform(
  ctx: CanvasRenderingContext2D,
  waveform: WaveformData,
  x: number,
  y: number,
  width: number,
  height: number,
  startSeconds: number,
  endSeconds: number,
  mirrored = true,
): void {
  const bps = waveform.binsPerSecond;
  const bins = waveform.peak.length;
  const mid = y + height / 2;
  const half = mirrored ? height / 2 : height;
  const base = mirrored ? mid : y + height;
  const secondsPerPixel = (endSeconds - startSeconds) / width;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const bands: [Float32Array, string, number][] = [
    [waveform.low, 'rgb(255,40,40)', 1],
    [waveform.mid, 'rgb(60,230,70)', 0.9],
    [waveform.high, 'rgb(50,120,255)', 0.85],
  ];
  for (const [band, color, scale] of bands) {
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let px = 0; px < width; px++) {
      const t0 = startSeconds + px * secondsPerPixel;
      const i0 = Math.floor(t0 * bps);
      const i1 = Math.max(i0 + 1, Math.floor((t0 + secondsPerPixel) * bps));
      let v = 0;
      for (let i = i0; i < i1; i++) if (i >= 0 && i < bins && band[i]! > v) v = band[i]!;
      if (v <= 0.002) continue;
      const h = Math.min(1, v * scale) * half;
      ctx.rect(x + px, mirrored ? mid - h : base - h, 1, mirrored ? h * 2 : h);
    }
    ctx.fill();
  }
  ctx.restore();
}

/** Single-colour amplitude waveform (Decomposer stem lanes). */
export function drawMonoWaveform(
  ctx: CanvasRenderingContext2D,
  waveform: WaveformData,
  x: number,
  y: number,
  width: number,
  height: number,
  startSeconds: number,
  endSeconds: number,
  color: string,
  gain = 1,
  /** Draw amplitude on a 48 dB log scale so quiet stems stay legible while keeping relative levels. */
  logScale = false,
): void {
  const bps = waveform.binsPerSecond;
  const bins = waveform.peak.length;
  const mid = y + height / 2;
  const secondsPerPixel = (endSeconds - startSeconds) / width;
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let px = 0; px < width; px++) {
    const t0 = startSeconds + px * secondsPerPixel;
    const i0 = Math.floor(t0 * bps);
    const i1 = Math.max(i0 + 1, Math.floor((t0 + secondsPerPixel) * bps));
    let v = 0;
    for (let i = i0; i < i1; i++) if (i >= 0 && i < bins && waveform.peak[i]! > v) v = waveform.peak[i]!;
    const amp = v * gain;
    const level = logScale ? (amp <= 0 ? 0 : Math.max(0, (20 * Math.log10(amp) + 48) / 48)) : amp;
    const h = Math.min(1, level) * (height / 2 - 1);
    if (h > 0.3) ctx.rect(x + px, mid - h, 1, h * 2);
  }
  ctx.fill();
}
