/**
 * WSOLA (Waveform-Similarity Overlap-Add) time stretcher / pitch shifter,
 * used for key lock and key shift.
 *
 * Grains of WINDOW output samples are read from the source at `pitch`
 * source samples per output sample (pitch 1 = original pitch), starting at a
 * nominal analysis position that advances by HOP * rate per grain while the
 * output advances by HOP. So `rate` sets the tempo and `pitch` the pitch,
 * independently. Each new grain is shifted by up to ±TOLERANCE samples to
 * the offset whose waveform best matches the natural continuation of the
 * previous grain, which avoids the phasiness of plain overlap-add.
 *
 * The source provides four channels: part L/R and rest L/R (see protocol.ts).
 */

export interface StereoSource {
  /** Total source length in samples. */
  length: number;
  /** Writes the gain-weighted [partL, partR, restL, restR] mix at fractional index `pos`. */
  frame(pos: number, out: Float32Array): void;
  /** Unweighted mono sum at integer index `i`, used for similarity search. */
  mono(i: number): number;
}

const WINDOW = 2048;
const HOP = WINDOW / 2;
const TOLERANCE = 512;
const COMPARE = 512;
const COMPARE_STRIDE = 4;
const COARSE_STEP = 8;
export const WSOLA_CHANNELS = 4;

export class Wsola {
  private readonly window = new Float32Array(WINDOW);
  private readonly accum = Array.from({ length: WSOLA_CHANNELS }, () => new Float32Array(WINDOW));
  private readonly ready = Array.from({ length: WSOLA_CHANNELS }, () => new Float32Array(HOP));
  private readonly frameBuf = new Float32Array(WSOLA_CHANNELS);
  private readyIndex = HOP;
  private prevGrainStart = -1;
  private lastRate = 1;
  /** Nominal source position (samples) of the next grain. */
  analysisPos = 0;

  constructor() {
    // Periodic Hann: overlapping windows at 50% hop sum exactly to 1.
    for (let i = 0; i < WINDOW; i++) this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WINDOW);
  }

  reset(position: number): void {
    this.analysisPos = position;
    this.prevGrainStart = -1;
    for (const a of this.accum) a.fill(0);
    this.readyIndex = HOP;
  }

  /** Moves the analysis position by `delta` samples while keeping grain continuity (used by loops). */
  shift(delta: number): void {
    this.analysisPos += delta;
    if (this.prevGrainStart >= 0) this.prevGrainStart += delta;
  }

  /** Approximate source position of the sample currently being output. */
  get outputPosition(): number {
    return this.analysisPos - (HOP - this.readyIndex) * this.lastRate;
  }

  /** Writes one output frame into outs[0..3][index]. */
  next(source: StereoSource, rate: number, pitch: number, outs: Float32Array[], index: number): void {
    if (this.readyIndex >= HOP) this.produceGrain(source, rate, pitch);
    for (let c = 0; c < WSOLA_CHANNELS; c++) outs[c]![index] = this.ready[c]![this.readyIndex]!;
    this.readyIndex++;
  }

  private similarity(source: StereoSource, a: number, b: number, pitch: number): number {
    let sum = 0;
    for (let k = 0; k < COMPARE; k += COMPARE_STRIDE) {
      const offset = Math.round(k * pitch);
      sum += source.mono(a + offset) * source.mono(b + offset);
    }
    return sum;
  }

  private produceGrain(source: StereoSource, rate: number, pitch: number): void {
    this.lastRate = rate;
    const nominal = Math.round(this.analysisPos);
    let start = nominal;
    if (this.prevGrainStart >= 0) {
      // Where the previous grain's source read would have continued after HOP output samples.
      const natural = Math.round(this.prevGrainStart + HOP * pitch);
      let bestDelta = 0;
      let best = -Infinity;
      for (let delta = -TOLERANCE; delta <= TOLERANCE; delta += COARSE_STEP) {
        const score = this.similarity(source, natural, nominal + delta, pitch);
        if (score > best) {
          best = score;
          bestDelta = delta;
        }
      }
      const coarse = bestDelta;
      for (let delta = coarse - COARSE_STEP + 1; delta < coarse + COARSE_STEP; delta++) {
        const score = this.similarity(source, natural, nominal + delta, pitch);
        if (score > best) {
          best = score;
          bestDelta = delta;
        }
      }
      start = nominal + bestDelta;
    }

    const frame = this.frameBuf;
    for (let k = 0; k < WINDOW; k++) {
      source.frame(start + k * pitch, frame);
      const w = this.window[k]!;
      for (let c = 0; c < WSOLA_CHANNELS; c++) this.accum[c]![k]! += w * frame[c]!;
    }
    for (let c = 0; c < WSOLA_CHANNELS; c++) {
      const accum = this.accum[c]!;
      this.ready[c]!.set(accum.subarray(0, HOP));
      accum.copyWithin(0, HOP);
      accum.fill(0, WINDOW - HOP);
    }
    this.readyIndex = 0;
    this.prevGrainStart = start;
    this.analysisPos += HOP * rate;
  }
}
