import type { WaveformData } from '@/engine/analysis/trackAnalysis';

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
