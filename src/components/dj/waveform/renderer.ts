import type { WaveformData } from '@/engine/analysis/trackAnalysis';

/**
 * Waveform rendering for the DJ decks.
 *
 * Scrolling waveforms are pre-rendered into fixed-width tiles at the current
 * zoom (pixels per second) and only blitted each frame, so four decks scroll
 * at display rate without recomputing a single column. Tiles are rebuilt only
 * when the zoom, height, style or device pixel ratio changes.
 */

export type WaveformStyle = 'rgb' | '3band' | 'mono';
export const WAVEFORM_STYLES: readonly { id: WaveformStyle; label: string; title: string }[] = [
  { id: 'rgb', label: 'RGB', title: 'Frequency-coloured: red = bass, green = mids, blue = highs' },
  { id: '3band', label: '3-Band', title: 'Layered bands: blue = bass, amber = mids, white = highs' },
  { id: 'mono', label: 'Blue', title: 'Single colour with highs in white' },
];

export interface Column {
  low: number;
  mid: number;
  high: number;
  peak: number;
}

const sample = (band: Float32Array, position: number): number => {
  const i = Math.floor(position);
  if (i < 0 || i >= band.length) return 0;
  const frac = position - i;
  const a = band[i]!;
  const b = i + 1 < band.length ? band[i + 1]! : a;
  return a + (b - a) * frac;
};

const maxIn = (band: Float32Array, from: number, to: number): number => {
  let v = 0;
  const end = Math.min(band.length, to);
  for (let i = Math.max(0, from); i < end; i++) if (band[i]! > v) v = band[i]!;
  return v;
};

/**
 * Band levels for the time span [t0, t1). Spans narrower than a bin are
 * interpolated (smooth when zoomed in); wider spans take the peak (no
 * transients lost when zoomed out).
 */
export function columnAt(waveform: WaveformData, t0: number, t1: number, out: Column = { low: 0, mid: 0, high: 0, peak: 0 }): Column {
  const bps = waveform.binsPerSecond;
  const p0 = t0 * bps;
  const p1 = t1 * bps;
  if (p1 - p0 < 1) {
    const centre = (p0 + p1) / 2 - 0.5;
    out.low = sample(waveform.low, centre);
    out.mid = sample(waveform.mid, centre);
    out.high = sample(waveform.high, centre);
    out.peak = sample(waveform.peak, centre);
  } else {
    const i0 = Math.floor(p0);
    const i1 = Math.max(i0 + 1, Math.floor(p1));
    out.low = maxIn(waveform.low, i0, i1);
    out.mid = maxIn(waveform.mid, i0, i1);
    out.high = maxIn(waveform.high, i0, i1);
    out.peak = maxIn(waveform.peak, i0, i1);
  }
  return out;
}

/** RGB colour for a column: band balance sets the hue, quiet columns are darker. */
export function rgbColor(c: Column): [number, number, number] {
  const max = Math.max(c.low, c.mid, c.high, 1e-6);
  const min = Math.min(c.low, c.mid, c.high);
  // Full-range content drifts toward white, like the additive mix it represents.
  const white = (min / max) * 0.55;
  const level = 0.55 + 0.45 * Math.min(1, c.peak * 1.4);
  const channel = (v: number) => Math.round(255 * level * Math.min(1, v / max + white));
  return [channel(c.low), channel(c.mid), channel(c.high)];
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Draws columns [x0, x1) of a waveform, `secondsAt(px)` giving each column's start time. */
export function drawColumns(
  ctx: Ctx,
  waveform: WaveformData,
  style: WaveformStyle,
  x0: number,
  x1: number,
  height: number,
  secondsAt: (px: number) => number,
  mirrored = true,
): void {
  const half = mirrored ? height / 2 : height;
  const base = mirrored ? height / 2 : height;
  const col: Column = { low: 0, mid: 0, high: 0, peak: 0 };
  const bar = (x: number, amp: number) => {
    const h = Math.min(1, amp) * half;
    if (h < 0.4) return;
    ctx.fillRect(x, base - h, 1, mirrored ? h * 2 : h);
  };
  for (let x = x0; x < x1; x++) {
    const t0 = secondsAt(x);
    const t1 = secondsAt(x + 1);
    if (t1 <= 0 || t0 >= waveform.peak.length / waveform.binsPerSecond) continue;
    columnAt(waveform, t0, t1, col);
    if (col.peak <= 0.002) continue;
    if (style === 'rgb') {
      const [r, g, b] = rgbColor(col);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      bar(x, col.peak);
      // Brighter core on the louder half, for the "solid" look of club waveforms.
      ctx.fillStyle = `rgb(${Math.min(255, r + 70)},${Math.min(255, g + 70)},${Math.min(255, b + 70)})`;
      bar(x, col.peak * 0.5);
    } else if (style === '3band') {
      ctx.fillStyle = '#2e6bff';
      bar(x, col.low);
      ctx.fillStyle = '#ffa53a';
      bar(x, col.mid * 0.85);
      ctx.fillStyle = '#f4f6ff';
      bar(x, col.high * 0.7);
    } else {
      ctx.fillStyle = '#1f7dff';
      bar(x, col.peak);
      ctx.fillStyle = '#d8ecff';
      bar(x, col.high * 0.75);
    }
  }
}

// ------------------------------------------------------------------ tile cache
const TILE = 512;

type AnyCanvas = HTMLCanvasElement | OffscreenCanvas;
const makeCanvas = (w: number, h: number): AnyCanvas => {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};

interface TileSet {
  key: string;
  tiles: Map<number, AnyCanvas>;
}

const cache = new WeakMap<WaveformData, TileSet[]>();
const MAX_SETS_PER_WAVEFORM = 3;

function tileSet(waveform: WaveformData, key: string): TileSet {
  let sets = cache.get(waveform);
  if (!sets) cache.set(waveform, (sets = []));
  let set = sets.find((s) => s.key === key);
  if (!set) {
    set = { key, tiles: new Map() };
    sets.unshift(set);
    sets.length = Math.min(sets.length, MAX_SETS_PER_WAVEFORM);
  } else if (sets[0] !== set) {
    sets.splice(sets.indexOf(set), 1);
    sets.unshift(set);
  }
  return set;
}

/**
 * Draws the waveform so that time `centre` sits at CSS x `centreX`, at `pps`
 * CSS pixels per second, using cached device-pixel tiles.
 */
export function blitScrolling(
  ctx: CanvasRenderingContext2D,
  waveform: WaveformData,
  style: WaveformStyle,
  centre: number,
  centreX: number,
  pps: number,
  width: number,
  y: number,
  height: number,
  dpr: number,
): void {
  const devPps = pps * dpr;
  const devH = Math.max(1, Math.round(height * dpr));
  // Quantise the zoom slightly so smooth zoom gestures reuse tiles.
  const qPps = Math.round(devPps * 4) / 4;
  const set = tileSet(waveform, `${qPps}|${devH}|${style}`);
  const startDev = (centre * qPps - centreX * dpr);
  const first = Math.floor(startDev / TILE);
  const last = Math.floor((startDev + width * dpr) / TILE);
  const duration = waveform.peak.length / waveform.binsPerSecond;
  const lastTile = Math.floor((duration * qPps) / TILE);
  for (let i = Math.max(0, first); i <= Math.min(last, lastTile); i++) {
    let tile = set.tiles.get(i);
    if (!tile) {
      tile = makeCanvas(TILE, devH);
      const tctx = tile.getContext('2d') as Ctx;
      drawColumns(tctx, waveform, style, 0, TILE, devH, (px) => (i * TILE + px) / qPps);
      set.tiles.set(i, tile);
    }
    const xCss = (i * TILE - startDev) / dpr;
    ctx.drawImage(tile as CanvasImageSource, xCss, y, TILE / dpr, height);
  }
}

const overviewCache = new WeakMap<WaveformData, { key: string; canvas: AnyCanvas }>();

/** Whole-track overview (bottom-anchored), cached per size and style. */
export function blitOverview(ctx: CanvasRenderingContext2D, waveform: WaveformData, style: WaveformStyle, width: number, height: number, dpr: number): void {
  const w = Math.max(1, Math.round(width * dpr));
  const h = Math.max(1, Math.round(height * dpr));
  const key = `${w}|${h}|${style}`;
  let entry = overviewCache.get(waveform);
  if (!entry || entry.key !== key) {
    const canvas = makeCanvas(w, h);
    const duration = waveform.peak.length / waveform.binsPerSecond;
    drawColumns(canvas.getContext('2d') as Ctx, waveform, style, 0, w, h, (px) => (px / w) * duration, false);
    entry = { key, canvas };
    overviewCache.set(waveform, entry);
  }
  ctx.drawImage(entry.canvas as CanvasImageSource, 0, 0, width, height);
}
