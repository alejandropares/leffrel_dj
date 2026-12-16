/// <reference path="./worklet-env.d.ts" />
import { DECK_PROCESSOR, MAX_STEMS, type DeckCommand, type DeckEvent } from './protocol';
import { Wsola, type StereoSource } from './wsola';

/**
 * Deck playback processor. Plays up to MAX_STEMS phase-aligned stereo stems
 * with per-stem gain (negative = phase invert), variable rate, jog-wheel
 * scratching and pitch bend, seamless loops, reverse, slip mode, key lock and
 * key shift (WSOLA), and splits the stems over two outputs for FX PART SELECT.
 */

const POSITION_REPORT_BLOCKS = 4; // ~11.6 ms at 44.1 kHz
const GAIN_SMOOTHING_SECONDS = 0.01;
const PLAY_FADE_SECONDS = 0.004;
const SCRATCH_SMOOTHING_SECONDS = 0.012;
const SCRATCH_IDLE_SECONDS = 0.035; // no jog movement for this long = platter held still
const BEND_DECAY_SECONDS = 0.08;
const RESTART_FADE_SECONDS = 0.003;

/** 4-point, 3rd-order Hermite interpolation. */
function hermite(data: Float32Array, pos: number, length: number): number {
  const i = Math.floor(pos);
  const t = pos - i;
  const xm1 = i - 1 >= 0 && i - 1 < length ? data[i - 1]! : 0;
  const x0 = i >= 0 && i < length ? data[i]! : 0;
  const x1 = i + 1 >= 0 && i + 1 < length ? data[i + 1]! : 0;
  const x2 = i + 2 >= 0 && i + 2 < length ? data[i + 2]! : 0;
  const c1 = 0.5 * (x1 - xm1);
  const c2 = xm1 - 2.5 * x0 + 2 * x1 - 0.5 * x2;
  const c3 = 0.5 * (x2 - xm1) + 1.5 * (x0 - x1);
  return ((c3 * t + c2) * t + c1) * t + x0;
}

class DeckPlayerProcessor extends AudioWorkletProcessor implements StereoSource {
  private stems: Float32Array[][] = [];
  length = 0;
  private sourceRatio = 1; // source sample rate / context sample rate
  private position = 0; // in source samples
  private playing = false;
  private playGain = 0;
  private rate = 1;
  private bend = 0;
  private scratching = false;
  private scratchTarget = 0;
  private scratchVelocity = 0;
  private scratchIdleFrames = 0;
  private loopActive = false;
  private loopStart = 0;
  private loopEnd = 0;
  private keyLock = false;
  private semitoneRatio = 1;
  private reverse = false;
  private slipEnabled = false;
  private slipHold = false;
  private slipPosition = 0;
  /** Short fade-in after jumps so seeks don't click. */
  private restartGain = 1;
  private readonly wsola = new Wsola();
  private wsolaActive = false;
  private readonly wsolaOut = [new Float32Array(1), new Float32Array(1), new Float32Array(1), new Float32Array(1)];
  private readonly targetGains = new Float32Array(MAX_STEMS).fill(1);
  private readonly gains = new Float32Array(MAX_STEMS).fill(1);
  /** true = stem goes to output 0 ("part"). */
  private readonly partMask = new Uint8Array(MAX_STEMS).fill(1);
  private blockCounter = 0;

  private readonly gainCoef = 1 - Math.exp(-1 / (GAIN_SMOOTHING_SECONDS * sampleRate));
  private readonly playCoef = 1 - Math.exp(-1 / (PLAY_FADE_SECONDS * sampleRate));
  private readonly scratchCoef = 1 - Math.exp(-1 / (SCRATCH_SMOOTHING_SECONDS * sampleRate));
  private readonly bendDecay = Math.exp(-1 / (BEND_DECAY_SECONDS * sampleRate));
  private readonly restartStep = 1 / (RESTART_FADE_SECONDS * sampleRate);

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent<DeckCommand>) => this.handle(event.data);
  }

  private post(message: DeckEvent): void {
    this.port.postMessage(message);
  }

  private jumpTo(samples: number): void {
    this.position = Math.max(0, Math.min(Math.max(0, this.length - 1), samples));
    this.wsolaActive = false;
    this.restartGain = 0;
  }

  private handle(command: DeckCommand): void {
    switch (command.type) {
      case 'load':
        this.stems = command.stems.slice(0, MAX_STEMS);
        this.length = this.stems[0]?.[0]?.length ?? 0;
        this.sourceRatio = command.sampleRate / sampleRate;
        this.position = 0;
        this.slipPosition = 0;
        this.playing = false;
        this.playGain = 0;
        this.loopActive = false;
        this.wsolaActive = false;
        this.partMask.fill(1);
        for (let i = 0; i < MAX_STEMS; i++) {
          const gain = command.gains[i] ?? 1;
          this.targetGains[i] = gain;
          this.gains[i] = gain;
        }
        this.post({ type: 'loaded', duration: this.length / command.sampleRate });
        break;
      case 'unload':
        this.stems = [];
        this.length = 0;
        this.playing = false;
        this.position = 0;
        break;
      case 'play':
        if (this.length > 0) this.playing = true;
        break;
      case 'pause':
        this.playing = false;
        break;
      case 'seek':
        this.jumpTo(command.position * sampleRate * this.sourceRatio);
        if (!this.slipHold) this.slipPosition = this.position;
        break;
      case 'rate':
        this.rate = command.rate;
        break;
      case 'bend':
        this.bend = command.amount;
        break;
      case 'scratch-start':
        this.scratching = true;
        this.scratchTarget = 0;
        this.scratchVelocity = this.playing ? this.rate * (this.reverse ? -1 : 1) : 0;
        this.scratchIdleFrames = 0;
        this.wsolaActive = false;
        break;
      case 'scratch-velocity':
        this.scratchTarget = command.velocity;
        this.scratchIdleFrames = 0;
        break;
      case 'scratch-end':
        this.scratching = false;
        break;
      case 'loop':
        this.loopStart = command.start * sampleRate * this.sourceRatio;
        this.loopEnd = command.end * sampleRate * this.sourceRatio;
        this.loopActive = this.loopEnd > this.loopStart;
        break;
      case 'loop-exit':
        this.loopActive = false;
        break;
      case 'stem-gain':
        if (command.index >= 0 && command.index < MAX_STEMS) this.targetGains[command.index] = command.gain;
        break;
      case 'key-lock':
        this.keyLock = command.enabled;
        this.wsolaActive = false;
        break;
      case 'pitch':
        this.semitoneRatio = Math.pow(2, command.semitones / 12);
        this.wsolaActive = false;
        break;
      case 'reverse':
        this.reverse = command.enabled;
        this.wsolaActive = false;
        break;
      case 'slip':
        this.slipEnabled = command.enabled;
        this.slipPosition = this.position;
        break;
      case 'slip-hold':
        if (command.active) {
          this.slipHold = true;
        } else {
          if (this.slipHold && this.slipEnabled) this.jumpTo(this.slipPosition);
          this.slipHold = false;
          this.slipPosition = this.position;
        }
        break;
      case 'fx-part':
        for (let i = 0; i < MAX_STEMS; i++) this.partMask[i] = command.mask ? (command.mask[i] ? 1 : 0) : 1;
        break;
    }
  }

  // --- StereoSource (used by WSOLA) -------------------------------------
  frame(pos: number, out: Float32Array): void {
    out[0] = out[1] = out[2] = out[3] = 0;
    const i = Math.floor(pos);
    if (i < 0 || i + 1 >= this.length) return;
    const t = pos - i;
    for (let s = 0; s < this.stems.length; s++) {
      const g = this.gains[s]!;
      if (g === 0) continue;
      const stem = this.stems[s]!;
      const l0 = stem[0]!;
      const r0 = stem[1]!;
      const l = l0[i]! + (l0[i + 1]! - l0[i]!) * t;
      const r = r0[i]! + (r0[i + 1]! - r0[i]!) * t;
      const o = this.partMask[s] ? 0 : 2;
      out[o]! += g * l;
      out[o + 1]! += g * r;
    }
  }

  mono(i: number): number {
    if (i < 0 || i >= this.length) return 0;
    let sum = 0;
    for (let s = 0; s < this.stems.length; s++) {
      const stem = this.stems[s]!;
      sum += stem[0]![i]! + stem[1]![i]!;
    }
    return sum;
  }

  // --- render ------------------------------------------------------------
  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const part = outputs[0];
    const rest = outputs[1];
    if (!part || part.length === 0) return true;
    const partL = part[0]!;
    const partR = part[1] ?? part[0]!;
    const restL = rest?.[0] ?? new Float32Array(partL.length);
    const restR = rest?.[1] ?? restL;
    const frames = partL.length;

    if (this.length === 0) {
      partL.fill(0);
      partR.fill(0);
      restL.fill(0);
      restR.fill(0);
      this.report();
      return true;
    }

    const scratchIdleLimit = SCRATCH_IDLE_SECONDS * sampleRate;
    const w = this.wsolaOut;
    for (let n = 0; n < frames; n++) {
      // Smooth stem gains to avoid zipper noise on mutes / Part ISO.
      for (let s = 0; s < this.stems.length; s++) {
        this.gains[s]! += (this.targetGains[s]! - this.gains[s]!) * this.gainCoef;
      }

      let velocity: number;
      let audible: number;
      if (this.scratching) {
        if (++this.scratchIdleFrames > scratchIdleLimit) this.scratchTarget = 0;
        this.scratchVelocity += (this.scratchTarget - this.scratchVelocity) * this.scratchCoef;
        velocity = this.scratchVelocity;
        audible = 1;
        this.playGain = 1;
      } else {
        this.playGain += ((this.playing ? 1 : 0) - this.playGain) * this.playCoef;
        this.bend *= this.bendDecay;
        velocity = this.playing || this.playGain > 1e-4 ? (this.rate + this.bend) * (this.reverse ? -1 : 1) : 0;
        audible = this.playGain;
      }
      if (this.restartGain < 1) this.restartGain = Math.min(1, this.restartGain + this.restartStep);
      audible *= this.restartGain;

      // Key lock / key shift go through WSOLA; plain resampling otherwise.
      const pitchTotal = (this.keyLock ? 1 : Math.abs(velocity)) * this.semitoneRatio;
      const needsStretch = Math.abs(pitchTotal - Math.abs(velocity)) > 1e-4;
      const useWsola = needsStretch && !this.scratching && velocity > 0;
      if (useWsola) {
        if (!this.wsolaActive) {
          this.wsola.reset(this.position);
          this.wsolaActive = true;
        }
        this.wsola.next(this, velocity * this.sourceRatio, pitchTotal * this.sourceRatio, w, 0);
        if (this.loopActive && this.wsola.analysisPos >= this.loopEnd) {
          this.wsola.shift(this.loopStart - this.loopEnd);
        }
        this.position = this.wsola.outputPosition;
        partL[n] = w[0]![0]! * audible;
        partR[n] = w[1]![0]! * audible;
        restL[n] = w[2]![0]! * audible;
        restR[n] = w[3]![0]! * audible;
      } else {
        this.wsolaActive = false;
        let pl = 0;
        let pr = 0;
        let rl = 0;
        let rr = 0;
        if (velocity !== 0 || audible > 1e-4) {
          for (let s = 0; s < this.stems.length; s++) {
            const g = this.gains[s]!;
            if (g === 0) continue;
            const stem = this.stems[s]!;
            const l = g * hermite(stem[0]!, this.position, this.length);
            const r = g * hermite(stem[1]!, this.position, this.length);
            if (this.partMask[s]) {
              pl += l;
              pr += r;
            } else {
              rl += l;
              rr += r;
            }
          }
        }
        partL[n] = pl * audible;
        partR[n] = pr * audible;
        restL[n] = rl * audible;
        restR[n] = rr * audible;
        this.position += velocity * this.sourceRatio;
        if (this.loopActive && velocity > 0 && this.position >= this.loopEnd) {
          this.position -= this.loopEnd - this.loopStart;
        } else if (this.loopActive && velocity < 0 && this.position < this.loopStart) {
          this.position += this.loopEnd - this.loopStart;
        }
      }

      // Slip: the shadow playhead advances at the normal forward tempo while playing.
      if (this.slipEnabled && this.slipHold) {
        if (this.playing) this.slipPosition += this.rate * this.sourceRatio;
      } else {
        this.slipPosition = this.position;
      }

      if (this.position < 0) {
        this.position = 0;
        if (this.scratching) this.scratchVelocity = Math.max(0, this.scratchVelocity);
      } else if (this.position >= this.length - 1) {
        this.position = this.length - 1;
        if (this.playing && velocity > 0) {
          this.playing = false;
          this.post({ type: 'ended' });
        }
      }
    }
    this.report();
    return true;
  }

  private report(): void {
    if (++this.blockCounter < POSITION_REPORT_BLOCKS) return;
    this.blockCounter = 0;
    const toSeconds = 1 / (sampleRate * this.sourceRatio);
    this.post({
      type: 'position',
      position: this.position * toSeconds,
      slipPosition: this.slipPosition * toSeconds,
      playing: this.playing || this.scratching,
      rate: this.scratching ? this.scratchVelocity : this.playing ? (this.rate + this.bend) * (this.reverse ? -1 : 1) : 0,
      contextTime: currentTime,
    });
  }
}

registerProcessor(DECK_PROCESSOR, DeckPlayerProcessor);
