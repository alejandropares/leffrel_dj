import { createReverbImpulse } from '@/engine/dsp';
import { MeterTap } from '@/engine/MeterTap';
import { createEffect } from './fx/effects';
import type { AudioEffectNode, EffectState } from './fx/types';
import { dbToGain, type MixerSettings, type Project } from './model';

const SMOOTH = 0.015;
const set = (param: AudioParam, value: number, ctx: BaseAudioContext) => {
  if (ctx instanceof OfflineAudioContext) param.value = value;
  else param.setTargetAtTime(value, ctx.currentTime, SMOOTH);
};

/**
 * One mixer channel:
 *   input → low shelf 200 Hz → bell 1 kHz → high shelf 5 kHz → compressor (bypassable)
 *         → insert FX chain (ordered, any length) → pan → fader (incl. mute/solo) → output
 *                                                              └→ post-fader sends A (reverb) / B (delay)
 */
export class ChannelStrip {
  readonly input: GainNode;
  readonly output: GainNode;
  readonly sendA: GainNode;
  readonly sendB: GainNode;
  readonly meter: MeterTap | null;
  private readonly low: BiquadFilterNode;
  private readonly mid: BiquadFilterNode;
  private readonly high: BiquadFilterNode;
  private readonly comp: DynamicsCompressorNode;
  private readonly compWet: GainNode;
  private readonly compDry: GainNode;
  private readonly pan: StereoPannerNode;
  private readonly fader: GainNode;
  /** Sum of the compressor's dry / wet paths: where the insert chain starts. */
  private readonly postComp: GainNode;
  private inserts: AudioEffectNode[] = [];

  constructor(private readonly ctx: BaseAudioContext, destination: AudioNode, sendATarget: AudioNode, sendBTarget: AudioNode) {
    this.input = ctx.createGain();
    this.low = ctx.createBiquadFilter();
    this.low.type = 'lowshelf';
    this.low.frequency.value = 200;
    this.mid = ctx.createBiquadFilter();
    this.mid.type = 'peaking';
    this.mid.frequency.value = 1000;
    this.mid.Q.value = 0.8;
    this.high = ctx.createBiquadFilter();
    this.high.type = 'highshelf';
    this.high.frequency.value = 5000;
    this.comp = ctx.createDynamicsCompressor();
    this.comp.attack.value = 0.008;
    this.comp.release.value = 0.15;
    this.compWet = ctx.createGain();
    this.compDry = ctx.createGain();
    this.pan = ctx.createStereoPanner();
    this.fader = ctx.createGain();
    this.output = ctx.createGain();
    this.sendA = ctx.createGain();
    this.sendB = ctx.createGain();
    this.sendA.gain.value = 0;
    this.sendB.gain.value = 0;

    this.input.connect(this.low).connect(this.mid).connect(this.high);
    this.postComp = ctx.createGain();
    this.high.connect(this.compDry).connect(this.postComp);
    this.high.connect(this.comp).connect(this.compWet).connect(this.postComp);
    this.postComp.connect(this.pan);
    this.pan.connect(this.fader).connect(this.output).connect(destination);
    this.fader.connect(this.sendA).connect(sendATarget);
    this.fader.connect(this.sendB).connect(sendBTarget);
    this.meter = ctx instanceof AudioContext ? new MeterTap(ctx) : null;
    if (this.meter) this.output.connect(this.meter.input);
  }

  apply(settings: MixerSettings, audible: boolean, bpm = 120): void {
    const ctx = this.ctx;
    this.setInserts(settings.inserts ?? [], bpm);
    set(this.low.gain, settings.eq.low, ctx);
    set(this.mid.gain, settings.eq.mid, ctx);
    set(this.high.gain, settings.eq.high, ctx);
    this.comp.threshold.value = settings.comp.threshold;
    this.comp.ratio.value = settings.comp.ratio;
    // Make-up gain of roughly half the reduction at a typical level.
    const makeup = settings.comp.enabled ? dbToGain(Math.min(12, -settings.comp.threshold * (1 - 1 / settings.comp.ratio) * 0.5)) : 1;
    set(this.compWet.gain, settings.comp.enabled ? makeup : 0, ctx);
    set(this.compDry.gain, settings.comp.enabled ? 0 : 1, ctx);
    set(this.pan.pan, settings.pan, ctx);
    set(this.fader.gain, audible ? dbToGain(settings.volumeDb) : 0, ctx);
    set(this.sendA.gain, settings.sends[0], ctx);
    set(this.sendB.gain, settings.sends[1], ctx);
  }

  /** Live effect instances, in chain order (for meters / tests). */
  get insertNodes(): readonly AudioEffectNode[] {
    return this.inserts;
  }

  /**
   * Brings the insert chain in line with `states`: existing effects (same id
   * and type) are updated in place, new ones are created, removed ones are
   * disposed, and the chain is only re-wired when the order changes.
   */
  setInserts(states: EffectState[], bpm: number): void {
    const previous = this.inserts;
    const next = states.map((state) => {
      const existing = previous.find((e) => e.id === state.id && e.type === state.type);
      if (existing) {
        existing.setTempo(bpm);
        existing.deserialize(state);
        return existing;
      }
      return createEffect(this.ctx, state, bpm);
    });
    const removed = previous.filter((e) => !next.includes(e));
    const orderChanged = removed.length > 0 || next.length !== previous.length || next.some((e, i) => e !== previous[i]);
    if (orderChanged) {
      this.postComp.disconnect();
      for (const effect of previous) effect.disconnect();
      let node: AudioNode = this.postComp;
      for (const effect of next) {
        node.connect(effect.input);
        node = effect.output;
      }
      node.connect(this.pan);
    }
    removed.forEach((e) => e.dispose());
    this.inserts = next;
  }

  dispose(): void {
    this.inserts.forEach((e) => e.dispose());
    this.inserts = [];
    this.output.disconnect();
    this.sendA.disconnect();
    this.sendB.disconnect();
    this.input.disconnect();
  }
}

/** Reverb return: convolution with a generated decaying-noise impulse. */
export class ReverbReturn {
  readonly input: GainNode;
  readonly output: GainNode;
  readonly meter: MeterTap | null;
  private readonly convolver: ConvolverNode;
  private seconds = 0;

  constructor(private readonly ctx: BaseAudioContext, destination: AudioNode) {
    this.input = ctx.createGain();
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 180;
    this.convolver = ctx.createConvolver();
    this.output = ctx.createGain();
    this.input.connect(hp).connect(this.convolver).connect(this.output).connect(destination);
    this.meter = ctx instanceof AudioContext ? new MeterTap(ctx) : null;
    if (this.meter) this.output.connect(this.meter.input);
  }

  apply(settings: Project['returns']['reverb']): void {
    if (Math.abs(settings.seconds - this.seconds) > 0.01) {
      this.seconds = settings.seconds;
      this.convolver.buffer = createReverbImpulse(this.ctx, settings.seconds, 3);
    }
    set(this.output.gain, dbToGain(settings.levelDb), this.ctx);
  }
}

/** Tempo-synced feedback delay return, darkened a little on every repeat. */
export class DelayReturn {
  readonly input: GainNode;
  readonly output: GainNode;
  readonly meter: MeterTap | null;
  private readonly delay: DelayNode;
  private readonly feedback: GainNode;

  constructor(private readonly ctx: BaseAudioContext, destination: AudioNode) {
    this.input = ctx.createGain();
    this.delay = ctx.createDelay(4);
    this.feedback = ctx.createGain();
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = 4500;
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 150;
    this.output = ctx.createGain();
    this.input.connect(hp).connect(this.delay);
    this.delay.connect(tone).connect(this.feedback).connect(this.delay);
    tone.connect(this.output).connect(destination);
    this.meter = ctx instanceof AudioContext ? new MeterTap(ctx) : null;
    if (this.meter) this.output.connect(this.meter.input);
  }

  apply(settings: Project['returns']['delay'], bpm: number): void {
    set(this.delay.delayTime, Math.min(3.9, (settings.beats * 60) / bpm), this.ctx);
    set(this.feedback.gain, Math.min(0.92, settings.feedback), this.ctx);
    set(this.output.gain, dbToGain(settings.levelDb), this.ctx);
  }
}
