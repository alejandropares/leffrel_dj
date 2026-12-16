import { describe, expect, it } from 'vitest';
import { columnAt, drawColumns, rgbColor } from '@/components/dj/waveform/renderer';
import type { WaveformData } from '@/engine/analysis/trackAnalysis';
import { isHeld, reportActivity, resetActivity } from '@/store/controlActivity';

const wave = (low: number[], mid: number[], high: number[]): WaveformData => ({
  binsPerSecond: 10,
  low: Float32Array.from(low),
  mid: Float32Array.from(mid),
  high: Float32Array.from(high),
  peak: Float32Array.from(low.map((l, i) => Math.max(l, mid[i]!, high[i]!))),
});

describe('waveform columns', () => {
  const w = wave([0, 1, 0, 0, 0.5], [0, 0, 0, 0.2, 0], [0, 0, 0, 0, 0]);

  it('takes the peak over a column wider than a bin (no lost transients when zoomed out)', () => {
    expect(columnAt(w, 0, 0.5).low).toBe(1); // bins 0..4 → max 1
    expect(columnAt(w, 0.2, 0.5).low).toBe(0.5); // bins 2..4
  });

  it('interpolates between bins when zoomed in', () => {
    // A 0.01 s column centred between bin 0 (0) and bin 1 (1).
    const c = columnAt(w, 0.095, 0.105);
    expect(c.low).toBeGreaterThan(0.4);
    expect(c.low).toBeLessThan(0.6);
  });

  it('is silent outside the track', () => {
    expect(columnAt(w, -1, -0.9).peak).toBe(0);
    expect(columnAt(w, 10, 10.1).peak).toBe(0);
  });

  it('colours bass red, mids green, highs blue and full range near white', () => {
    const [r1, g1, b1] = rgbColor({ low: 1, mid: 0, high: 0, peak: 1 });
    expect(r1).toBeGreaterThan(200);
    expect(g1).toBeLessThan(60);
    expect(b1).toBeLessThan(60);
    const [r2, g2, b2] = rgbColor({ low: 0, mid: 0.1, high: 0.8, peak: 0.8 });
    expect(b2).toBeGreaterThan(r2);
    expect(b2).toBeGreaterThan(g2);
    const [r3, g3, b3] = rgbColor({ low: 1, mid: 1, high: 1, peak: 1 });
    expect(Math.min(r3, g3, b3)).toBe(255);
  });

  it('draws one bar per audible column, mirrored around the centre', () => {
    const rects: [number, number, number, number][] = [];
    const ctx = { fillStyle: '', fillRect: (x: number, y: number, rw: number, rh: number) => rects.push([x, y, rw, rh]) };
    // 1 px = 0.1 s = one bin; style 'mono' draws the peak, then the highs (none here).
    drawColumns(ctx as unknown as CanvasRenderingContext2D, w, 'mono', 0, 5, 20, (px) => px / 10);
    expect(rects.map((r) => r[0])).toEqual([1, 3, 4]);
    const [, y, , h] = rects[0]!;
    expect([y, h]).toEqual([0, 20]); // full-scale bin fills the height
  });
});

describe('hardware activity mirroring', () => {
  it('tracks held MIDI buttons and ignores UI and continuous controls', () => {
    resetActivity();
    const time = 0;
    reportActivity({ control: 'play', deck: 0, value: 1, source: 'midi', time });
    reportActivity({ control: 'pad', deck: 1, index: 3, value: 1, source: 'midi', time });
    reportActivity({ control: 'fader', deck: 0, value: 1, source: 'midi', time });
    reportActivity({ control: 'cue', deck: 1, value: 1, source: 'ui', time });
    expect(isHeld('play', 0)).toBe(true);
    expect(isHeld('pad', 1, 3)).toBe(true);
    expect(isHeld('pad', 1, 2)).toBe(false);
    expect(isHeld('fader', 0)).toBe(false);
    expect(isHeld('cue', 1)).toBe(false);
    reportActivity({ control: 'play', deck: 0, value: 0, source: 'midi', time });
    expect(isHeld('play', 0)).toBe(false);
    resetActivity();
    expect(isHeld('pad', 1, 3)).toBe(false);
  });
});
