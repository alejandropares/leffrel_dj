/**
 * WSOLA (Waveform-Similarity Overlap-Add) time stretcher used for key lock:
 * the deck plays faster or slower without changing pitch.
 *
 * Grains of WINDOW samples are taken from the source at a nominal analysis
 * position that advances by HOP * rate, while the output always advances by
 * HOP. Each new grain is shifted by up to ±TOLERANCE samples to the offset
 * whose waveform best matches the natural continuation of the previous
 * grain, which avoids the phasiness of plain overlap-add.
 */

export interface StereoSource {
  /** Total source length in samples. */
  length: number;
  /** Writes the gain-weighted stereo mix of all stems at integer index `i`. */
  frame(i: number, out: Float32Array): void;
  /** Unweighted mono sum at integer index `i`, used for similarity search. */
  mono(i: number): number;
}

const WINDOW = 2048;
const HOP = WINDOW / 2;
const TOLERANCE = 512;
const COMPARE = 512;
const COMPARE_STRIDE = 4;
const COARSE_STEP = 8;

export class Wsola {
  private readonly window = new Float32Array(WINDOW);
  private readonly accumL = new Float32Array(WINDOW);
  private readonly accumR = new Float32Array(WINDOW);
  private readonly readyL = new Float32Array(HOP);
  private readonly readyR = new Float32Array(HOP);
  private readonly frameBuf = new Float32Array(2);
  private readyIndex = HOP;
  private prevGrainStart = -1;
  /** Nominal source position (samples) of the next grain. */
  analysisPos = 0;

  constructor() {
    // Periodic Hann: overlapping windows at 50% hop sum exactly to 1.
    for (let i = 0; i < WINDOW; i++) this.window[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WINDOW);
  }

  reset(position: number): void {
    this.analysisPos = position;
    this.prevGrainStart = -1;
    this.accumL.fill(0);
    this.accumR.fill(0);
    this.readyIndex = HOP;
  }

  /** Moves the analysis position by `delta` samples while keeping grain continuity (used by loops). */
  shift(delta: number): void {
    this.analysisPos += delta;
    if (this.prevGrainStart >= 0) this.prevGrainStart += delta;
  }

  /** Approximate source position of the sample currently being output. */
  get outputPosition(): number {
    return this.analysisPos - (HOP - this.readyIndex);
  }

  next(source: StereoSource, rate: number, outL: Float32Array, outR: Float32Array, index: number): void {
    if (this.readyIndex >= HOP) this.produceGrain(source, rate);
    outL[index] = this.readyL[this.readyIndex]!;
    outR[index] = this.readyR[this.readyIndex]!;
    this.readyIndex++;
  }

  private similarity(source: StereoSource, a: number, b: number): number {
    let sum = 0;
    for (let k = 0; k < COMPARE; k += COMPARE_STRIDE) sum += source.mono(a + k) * source.mono(b + k);
    return sum;
  }

  private produceGrain(source: StereoSource, rate: number): void {
    const nominal = Math.round(this.analysisPos);
    let start = nominal;
    if (this.prevGrainStart >= 0) {
      const natural = this.prevGrainStart + HOP;
      let bestDelta = 0;
      let best = -Infinity;
      for (let delta = -TOLERANCE; delta <= TOLERANCE; delta += COARSE_STEP) {
        const score = this.similarity(source, natural, nominal + delta);
        if (score > best) {
          best = score;
          bestDelta = delta;
        }
      }
      const coarse = bestDelta;
      for (let delta = coarse - COARSE_STEP + 1; delta < coarse + COARSE_STEP; delta++) {
        const score = this.similarity(source, natural, nominal + delta);
        if (score > best) {
          best = score;
          bestDelta = delta;
        }
      }
      start = nominal + bestDelta;
    }

    const frame = this.frameBuf;
    for (let k = 0; k < WINDOW; k++) {
      source.frame(start + k, frame);
      const w = this.window[k]!;
      this.accumL[k]! += w * frame[0]!;
      this.accumR[k]! += w * frame[1]!;
    }
    this.readyL.set(this.accumL.subarray(0, HOP));
    this.readyR.set(this.accumR.subarray(0, HOP));
    this.accumL.copyWithin(0, HOP);
    this.accumR.copyWithin(0, HOP);
    this.accumL.fill(0, WINDOW - HOP);
    this.accumR.fill(0, WINDOW - HOP);
    this.readyIndex = 0;
    this.prevGrainStart = start;
    this.analysisPos += HOP * rate;
  }
}
