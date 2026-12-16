/// <reference path="./worklet-env.d.ts" />
import { DECK_PROCESSOR, MAX_STEMS, type DeckCommand, type DeckEvent } from './protocol';
import { Wsola, type StereoSource } from './wsola';

/**
 * Deck playback processor. Plays up to MAX_STEMS phase-aligned stereo stems
 * with per-stem gain (negative gain = phase invert), variable rate, jog-wheel
 * scratching and pitch bend, seamless loops and WSOLA key lock.
 */

const POSITION_REPORT_BLOCKS = 4; // ~11.6 ms at 44.1 kHz
const GAIN_SMOOTHING_SECONDS = 0.01;
const PLAY_FADE_SECONDS = 0.004;
const SCRATCH_SMOOTHING_SECONDS = 0.012;
const SCRATCH_IDLE_SECONDS = 0.035; // no jog movement for this long = platter held still
const BEND_DECAY_SECONDS = 0.08;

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
  private readonly wsola = new Wsola();
  private wsolaActive = false;
  private readonly targetGains = new Float32Array(MAX_STEMS).fill(1);
  private readonly gains = new Float32Array(MAX_STEMS).fill(1);
  private blockCounter = 0;

  private readonly gainCoef = 1 - Math.exp(-1 / (GAIN_SMOOTHING_SECONDS * sampleRate));
  private readonly playCoef = 1 - Math.exp(-1 / (PLAY_FADE_SECONDS * sampleRate));
  private readonly scratchCoef = 1 - Math.exp(-1 / (SCRATCH_SMOOTHING_SECONDS * sampleRate));
  private readonly bendDecay = Math.exp(-1 / (BEND_DECAY_SECONDS * sampleRate));

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent<DeckCommand>) => this.handle(event.data);
  }

  private post(message: DeckEvent): void {
    this.port.postMessage(message);
  }

  private handle(command: DeckCommand): void {
    switch (command.type) {
      case 'load':
        this.stems = command.stems.slice(0, MAX_STEMS);
        this.length = this.stems[0]?.[0]?.length ?? 0;
        this.sourceRatio = command.sampleRate / sampleRate;
        this.position = 0;
        this.playing = false;
        this.playGain = 0;
        this.loopActive = false;
        this.wsolaActive = false;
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
        this.position = Math.max(0, Math.min(this.length - 1, command.position * sampleRate * this.sourceRatio));
        this.wsolaActive = false;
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
        this.scratchVelocity = this.playing ? this.rate : 0;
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
    }
  }

  // --- StereoSource (used by WSOLA) -------------------------------------
  frame(i: number, out: Float32Array): void {
    let l = 0;
    let r = 0;
    if (i >= 0 && i < this.length) {
      for (let s = 0; s < this.stems.length; s++) {
        const g = this.gains[s]!;
        if (g === 0) continue;
        const stem = this.stems[s]!;
        l += g * stem[0]![i]!;
        r += g * stem[1]![i]!;
      }
    }
    out[0] = l;
    out[1] = r;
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
    const output = outputs[0];
    if (!output || output.length === 0) return true;
    const outL = output[0]!;
    const outR = output[1] ?? output[0]!;
    const frames = outL.length;

    if (this.length === 0) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      this.report();
      return true;
    }

    const scratchIdleLimit = SCRATCH_IDLE_SECONDS * sampleRate;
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
        velocity = this.playing || this.playGain > 1e-4 ? this.rate + this.bend : 0;
        audible = this.playGain;
      }

      const useWsola = this.keyLock && !this.scratching && velocity > 0;
      if (useWsola) {
        if (!this.wsolaActive) {
          this.wsola.reset(this.position);
          this.wsolaActive = true;
        }
        this.wsola.next(this, velocity * this.sourceRatio, outL, outR, n);
        if (this.loopActive && this.wsola.analysisPos >= this.loopEnd) {
          this.wsola.shift(this.loopStart - this.loopEnd);
        }
        this.position = this.wsola.outputPosition;
        outL[n]! *= audible;
        outR[n]! *= audible;
      } else {
        this.wsolaActive = false;
        let l = 0;
        let r = 0;
        if (velocity !== 0 || audible > 1e-4) {
          for (let s = 0; s < this.stems.length; s++) {
            const g = this.gains[s]!;
            if (g === 0) continue;
            const stem = this.stems[s]!;
            l += g * hermite(stem[0]!, this.position, this.length);
            r += g * hermite(stem[1]!, this.position, this.length);
          }
        }
        outL[n] = l * audible;
        outR[n] = r * audible;
        this.position += velocity * this.sourceRatio;
        if (this.loopActive && velocity > 0 && this.position >= this.loopEnd) {
          this.position -= this.loopEnd - this.loopStart;
        }
      }

      if (this.position < 0) {
        this.position = 0;
        if (this.scratching) this.scratchVelocity = Math.max(0, this.scratchVelocity);
      } else if (this.position >= this.length - 1) {
        this.position = this.length - 1;
        if (this.playing) {
          this.playing = false;
          this.post({ type: 'ended' });
        }
      }
    }
    if (outR !== outL && output.length === 1) outR.set(outL);
    this.report();
    return true;
  }

  private report(): void {
    if (++this.blockCounter < POSITION_REPORT_BLOCKS) return;
    this.blockCounter = 0;
    this.post({
      type: 'position',
      position: this.position / (sampleRate * this.sourceRatio),
      playing: this.playing || this.scratching,
      rate: this.scratching ? this.scratchVelocity : this.playing ? this.rate + this.bend : 0,
      contextTime: currentTime,
    });
  }
}

registerProcessor(DECK_PROCESSOR, DeckPlayerProcessor);
