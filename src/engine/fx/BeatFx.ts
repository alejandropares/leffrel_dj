import { clamp, createReverbImpulse, rampParam } from '../dsp';

/**
 * Tempo-synced Beat FX unit (FLX10 Beat FX strip / FLX4 Beat FX). It is a
 * send effect: the selected channel (or master) feeds `input`, and `output`
 * carries only the wet signal, which is summed onto the master bus.
 */
export type BeatFxType = 'delay' | 'echo' | 'ping-pong' | 'reverb' | 'flanger' | 'phaser';
export const BEAT_FX_TYPES: readonly BeatFxType[] = ['delay', 'echo', 'ping-pong', 'reverb', 'flanger', 'phaser'];
export const BEAT_FX_BEATS = [1 / 8, 1 / 4, 1 / 2, 3 / 4, 1, 2, 4, 8, 16] as const;

const PHASER_STAGES = 6;

export class BeatFx {
  readonly input: GainNode;
  readonly output: GainNode;
  private readonly wet: GainNode;
  // delay / echo / ping-pong
  private readonly delayL: DelayNode;
  private readonly delayR: DelayNode;
  private readonly feedback: GainNode;
  private readonly crossFeed: GainNode;
  private readonly splitter: ChannelSplitterNode;
  private readonly merger: ChannelMergerNode;
  private readonly delayBus: GainNode;
  // reverb
  private readonly reverb: ConvolverNode;
  private readonly reverbBus: GainNode;
  // flanger
  private readonly flangeDelay: DelayNode;
  private readonly flangeLfo: OscillatorNode;
  private readonly flangeDepth: GainNode;
  private readonly flangeFeedback: GainNode;
  private readonly flangeBus: GainNode;
  // phaser
  private readonly phaserStages: BiquadFilterNode[] = [];
  private readonly phaserLfo: OscillatorNode;
  private readonly phaserDepth: GainNode;
  private readonly phaserBus: GainNode;

  type: BeatFxType = 'echo';
  beats: number = 1 / 2;
  level = 0.5;
  enabled = false;
  private bpm = 120;

  constructor(private readonly ctx: BaseAudioContext) {
    this.input = ctx.createGain();
    this.output = ctx.createGain();
    this.wet = ctx.createGain();
    this.wet.gain.value = 0;
    this.wet.connect(this.output);

    // Delay network: stereo delays with self feedback and optional cross feed (ping-pong).
    this.splitter = ctx.createChannelSplitter(2);
    this.merger = ctx.createChannelMerger(2);
    this.delayL = ctx.createDelay(10);
    this.delayR = ctx.createDelay(10);
    this.feedback = ctx.createGain();
    this.crossFeed = ctx.createGain();
    this.delayBus = ctx.createGain();
    this.input.connect(this.splitter);
    this.splitter.connect(this.delayL, 0);
    this.splitter.connect(this.delayR, 1);
    const fbL = ctx.createGain();
    const fbR = ctx.createGain();
    const xL = ctx.createGain();
    const xR = ctx.createGain();
    this.delayL.connect(fbL).connect(this.delayL);
    this.delayR.connect(fbR).connect(this.delayR);
    this.delayL.connect(xL).connect(this.delayR);
    this.delayR.connect(xR).connect(this.delayL);
    // A constant 1.0 source through `feedback` / `crossFeed` drives the four loop gains,
    // so a single AudioParam ramp controls both channels.
    this.feedback.gain.value = 0;
    this.crossFeed.gain.value = 0;
    fbL.gain.value = 0;
    fbR.gain.value = 0;
    xL.gain.value = 0;
    xR.gain.value = 0;
    this.feedback.connect(fbL.gain);
    this.feedback.connect(fbR.gain);
    this.crossFeed.connect(xL.gain);
    this.crossFeed.connect(xR.gain);
    const unity = ctx.createConstantSource();
    unity.offset.value = 1;
    unity.connect(this.feedback);
    unity.connect(this.crossFeed);
    unity.start();
    this.delayL.connect(this.merger, 0, 0);
    this.delayR.connect(this.merger, 0, 1);
    this.merger.connect(this.delayBus).connect(this.wet);

    this.reverb = ctx.createConvolver();
    this.reverb.buffer = createReverbImpulse(ctx, 4, 3);
    this.reverbBus = ctx.createGain();
    this.input.connect(this.reverb).connect(this.reverbBus).connect(this.wet);

    this.flangeDelay = ctx.createDelay(0.05);
    this.flangeDelay.delayTime.value = 0.004;
    this.flangeLfo = ctx.createOscillator();
    this.flangeLfo.type = 'triangle';
    this.flangeDepth = ctx.createGain();
    this.flangeDepth.gain.value = 0.0035;
    this.flangeFeedback = ctx.createGain();
    this.flangeFeedback.gain.value = 0.6;
    this.flangeBus = ctx.createGain();
    this.flangeLfo.connect(this.flangeDepth).connect(this.flangeDelay.delayTime);
    this.input.connect(this.flangeDelay);
    this.flangeDelay.connect(this.flangeFeedback).connect(this.flangeDelay);
    this.flangeDelay.connect(this.flangeBus).connect(this.wet);
    this.flangeLfo.start();

    this.phaserLfo = ctx.createOscillator();
    this.phaserLfo.type = 'sine';
    this.phaserDepth = ctx.createGain();
    this.phaserDepth.gain.value = 800;
    this.phaserBus = ctx.createGain();
    this.phaserLfo.connect(this.phaserDepth);
    let node: AudioNode = this.input;
    for (let i = 0; i < PHASER_STAGES; i++) {
      const stage = ctx.createBiquadFilter();
      stage.type = 'allpass';
      stage.frequency.value = 1000;
      stage.Q.value = 0.5;
      this.phaserDepth.connect(stage.frequency);
      node.connect(stage);
      node = stage;
      this.phaserStages.push(stage);
    }
    node.connect(this.phaserBus).connect(this.wet);
    this.phaserLfo.start();

    this.apply();
  }

  setBpm(bpm: number): void {
    if (bpm > 0 && Math.abs(bpm - this.bpm) > 0.01) {
      this.bpm = bpm;
      this.apply();
    }
  }

  setType(type: BeatFxType): void {
    this.type = type;
    this.apply();
  }

  setBeats(beats: number): void {
    this.beats = beats;
    this.apply();
  }

  setLevel(level: number): void {
    this.level = clamp(level, 0, 1);
    this.apply();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.apply();
  }

  /** Effect time in seconds for the current beat fraction and tempo. */
  get timeSeconds(): number {
    return (60 / this.bpm) * this.beats;
  }

  private apply(): void {
    const ctx = this.ctx;
    const t = this.timeSeconds;
    const isDelay = this.type === 'delay' || this.type === 'echo' || this.type === 'ping-pong';
    rampParam(this.delayBus.gain, isDelay ? 1 : 0, ctx);
    rampParam(this.reverbBus.gain, this.type === 'reverb' ? 1 : 0, ctx);
    rampParam(this.flangeBus.gain, this.type === 'flanger' ? 1 : 0, ctx);
    rampParam(this.phaserBus.gain, this.type === 'phaser' ? 1 : 0, ctx);

    const delayTime = Math.min(9.5, t);
    this.delayL.delayTime.setTargetAtTime(delayTime, ctx.currentTime, 0.01);
    this.delayR.delayTime.setTargetAtTime(delayTime, ctx.currentTime, 0.01);
    if (this.type === 'delay') {
      rampParam(this.feedback.gain, 0, ctx);
      rampParam(this.crossFeed.gain, 0, ctx);
    } else if (this.type === 'echo') {
      rampParam(this.feedback.gain, 0.3 + this.level * 0.45, ctx);
      rampParam(this.crossFeed.gain, 0, ctx);
    } else if (this.type === 'ping-pong') {
      rampParam(this.feedback.gain, 0, ctx);
      rampParam(this.crossFeed.gain, 0.3 + this.level * 0.45, ctx);
    } else {
      rampParam(this.feedback.gain, 0, ctx);
      rampParam(this.crossFeed.gain, 0, ctx);
    }

    // Modulation effects sweep once per `beats` (never faster than one sweep per beat).
    const lfoRate = 1 / Math.max(t, 60 / this.bpm);
    this.flangeLfo.frequency.setTargetAtTime(lfoRate, ctx.currentTime, 0.02);
    this.phaserLfo.frequency.setTargetAtTime(lfoRate, ctx.currentTime, 0.02);

    const wet = this.enabled ? (this.type === 'delay' ? this.level : 0.25 + this.level * 0.75) : 0;
    rampParam(this.wet.gain, wet, ctx, 0.03);
  }
}
