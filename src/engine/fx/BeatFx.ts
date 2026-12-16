import { clamp, createReverbImpulse, DopplerPitchShifter, rampParam } from '../dsp';

/**
 * Tempo-synced Beat FX unit — an insert effect (dry + effect out) that the
 * engine moves between channels, the FX part of a channel, the master and the
 * sampler. Covers the FLX10 BEAT FX SELECT dial plus the FLX4's set.
 *
 * Roll / slip roll capture the next `beats` and repeat them while the track
 * keeps playing underneath (the insert sits after the deck), so turning the
 * effect off lands where the track would have been.
 */
export type BeatFxType =
  | 'delay'
  | 'echo'
  | 'ping-pong'
  | 'low-cut-echo'
  | 'mt-delay'
  | 'spiral'
  | 'reverb'
  | 'trans'
  | 'enigma-jet'
  | 'flanger'
  | 'phaser'
  | 'stretch'
  | 'slip-roll'
  | 'roll'
  | 'mobius-saw'
  | 'mobius-tri';

export const BEAT_FX_TYPES: readonly BeatFxType[] = [
  'delay',
  'echo',
  'ping-pong',
  'low-cut-echo',
  'mt-delay',
  'spiral',
  'reverb',
  'trans',
  'enigma-jet',
  'flanger',
  'phaser',
  'stretch',
  'slip-roll',
  'roll',
  'mobius-saw',
  'mobius-tri',
];
export const BEAT_FX_LABELS: Record<BeatFxType, string> = {
  delay: 'DELAY',
  echo: 'ECHO',
  'ping-pong': 'PING PONG',
  'low-cut-echo': 'LOW CUT ECHO',
  'mt-delay': 'MT DELAY',
  spiral: 'SPIRAL',
  reverb: 'REVERB',
  trans: 'TRANS',
  'enigma-jet': 'ENIGMA JET',
  flanger: 'FLANGER',
  phaser: 'PHASER',
  stretch: 'STRETCH',
  'slip-roll': 'SLIP ROLL',
  roll: 'ROLL',
  'mobius-saw': 'MOBIUS SAW',
  'mobius-tri': 'MOBIUS TRI',
};
export const BEAT_FX_BEATS = [1 / 16, 1 / 8, 1 / 4, 1 / 2, 3 / 4, 1, 2, 4, 8, 16] as const;

const PHASER_STAGES = 6;
const ROLL_MAX_SECONDS = 20;

const DELAY_TYPES = new Set<BeatFxType>(['delay', 'echo', 'ping-pong', 'low-cut-echo', 'mt-delay', 'spiral']);
const ROLL_TYPES = new Set<BeatFxType>(['roll', 'slip-roll', 'stretch']);

export class BeatFx {
  readonly input: GainNode;
  readonly output: GainNode;
  private readonly dry: GainNode;
  private readonly wet: GainNode;
  // delay family
  private readonly delayIn: GainNode;
  private readonly delayL: DelayNode;
  private readonly delayR: DelayNode;
  private readonly lowCut: BiquadFilterNode[];
  private readonly tap1: DelayNode;
  private readonly tap2: DelayNode;
  private readonly tapGain: GainNode;
  private readonly feedbackTone: BiquadFilterNode;
  private readonly feedback: GainNode;
  private readonly crossFeed: GainNode;
  private readonly spiralShift: DopplerPitchShifter;
  private readonly spiralGain: GainNode;
  private readonly delayBus: GainNode;
  // reverb
  private readonly reverb: ConvolverNode;
  private readonly reverbBus: GainNode;
  // flanger / enigma jet
  private readonly flangeDelay: DelayNode;
  private readonly flangeLfo: OscillatorNode;
  private readonly flangeDepth: GainNode;
  private readonly flangeFeedback: GainNode;
  private readonly flangeBus: GainNode;
  private readonly jetFilter: BiquadFilterNode;
  private readonly jetLfoDepth: GainNode;
  private readonly jetBus: GainNode;
  // phaser
  private readonly phaserLfo: OscillatorNode;
  private readonly phaserDepth: GainNode;
  private readonly phaserBus: GainNode;
  // trans (tempo-synced gate)
  private readonly transVca: GainNode;
  private transOsc: OscillatorNode | null = null;
  private readonly transShaper: WaveShaperNode;
  private readonly transDepth: GainNode;
  private readonly transBus: GainNode;
  // roll / stretch
  private readonly rollIn: GainNode;
  private readonly rollLoop: DelayNode;
  private readonly rollFeedback: GainNode;
  private readonly rollOut: GainNode;
  private readonly stretchShift: DopplerPitchShifter;
  private readonly stretchBus: GainNode;
  // mobius (barber-pole flanger)
  private readonly mobius: DopplerPitchShifter;
  private readonly mobiusBus: GainNode;
  private mobiusTimer: ReturnType<typeof setInterval> | null = null;

  type: BeatFxType = 'echo';
  beats: number = 1 / 2;
  level = 0.5;
  enabled = false;
  private bpm = 120;
  private releasing = false;
  private beatTimeProvider: (() => number) | null = null;

  constructor(private readonly ctx: BaseAudioContext) {
    this.input = ctx.createGain();
    this.output = ctx.createGain();
    this.dry = ctx.createGain();
    this.wet = ctx.createGain();
    this.wet.gain.value = 0;
    this.input.connect(this.dry).connect(this.output);
    this.wet.connect(this.output);

    // ---- delay family: stereo delays with self feedback, cross feed (ping-pong),
    //      a low cut in the loop (low cut echo) and two extra taps (multi-tap).
    this.delayIn = ctx.createGain();
    this.input.connect(this.delayIn);
    const splitter = ctx.createChannelSplitter(2);
    const merger = ctx.createChannelMerger(2);
    this.delayL = ctx.createDelay(ROLL_MAX_SECONDS);
    this.delayR = ctx.createDelay(ROLL_MAX_SECONDS);
    this.feedbackTone = ctx.createBiquadFilter();
    this.feedbackTone.type = 'lowpass';
    this.feedbackTone.frequency.value = 12000;
    this.feedback = ctx.createGain();
    this.crossFeed = ctx.createGain();
    this.delayBus = ctx.createGain();
    this.delayIn.connect(splitter);
    splitter.connect(this.delayL, 0);
    splitter.connect(this.delayR, 1);
    const fbL = ctx.createGain();
    const fbR = ctx.createGain();
    const xL = ctx.createGain();
    const xR = ctx.createGain();
    for (const g of [fbL, fbR, xL, xR]) g.gain.value = 0;
    // A constant 1.0 source through `feedback` / `crossFeed` drives the four loop gains,
    // so one AudioParam ramp controls both channels.
    const unity = ctx.createConstantSource();
    unity.offset.value = 1;
    this.feedback.gain.value = 0;
    this.crossFeed.gain.value = 0;
    unity.connect(this.feedback);
    unity.connect(this.crossFeed);
    this.feedback.connect(fbL.gain);
    this.feedback.connect(fbR.gain);
    this.crossFeed.connect(xL.gain);
    this.crossFeed.connect(xR.gain);
    unity.start();
    const toneL = ctx.createBiquadFilter();
    toneL.type = 'highpass';
    toneL.frequency.value = 20;
    const toneR = ctx.createBiquadFilter();
    toneR.type = 'highpass';
    toneR.frequency.value = 20;
    this.lowCut = [toneL, toneR];
    this.delayL.connect(toneL).connect(fbL).connect(this.delayL);
    this.delayR.connect(toneR).connect(fbR).connect(this.delayR);
    this.delayL.connect(xL).connect(this.delayR);
    this.delayR.connect(xR).connect(this.delayL);
    this.delayL.connect(merger, 0, 0);
    this.delayR.connect(merger, 0, 1);
    merger.connect(this.feedbackTone).connect(this.delayBus);
    // Multi-tap: two more taps at 1/3 and 2/3 of the delay time.
    this.tap1 = ctx.createDelay(ROLL_MAX_SECONDS);
    this.tap2 = ctx.createDelay(ROLL_MAX_SECONDS);
    this.tapGain = ctx.createGain();
    this.tapGain.gain.value = 0;
    this.delayIn.connect(this.tap1).connect(this.tapGain);
    this.delayIn.connect(this.tap2).connect(this.tapGain);
    this.tapGain.connect(this.delayBus);
    // Spiral: the echo loop rises in pitch each repeat.
    this.spiralShift = new DopplerPitchShifter(ctx, 0.05);
    this.spiralShift.setRatio(1.06);
    this.spiralGain = ctx.createGain();
    this.spiralGain.gain.value = 0;
    this.delayL.connect(this.spiralShift.input);
    this.spiralShift.output.connect(this.spiralGain).connect(this.delayR);
    this.delayBus.connect(this.wet);

    // ---- reverb
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = createReverbImpulse(ctx, 4, 3);
    this.reverbBus = ctx.createGain();
    this.reverbBus.gain.value = 0;
    this.input.connect(this.reverb).connect(this.reverbBus).connect(this.wet);

    // ---- flanger (+ enigma jet = flanger into a swept resonant band-pass)
    this.flangeDelay = ctx.createDelay(0.05);
    this.flangeDelay.delayTime.value = 0.004;
    this.flangeLfo = ctx.createOscillator();
    this.flangeLfo.type = 'triangle';
    this.flangeDepth = ctx.createGain();
    this.flangeDepth.gain.value = 0.0035;
    this.flangeFeedback = ctx.createGain();
    this.flangeFeedback.gain.value = 0.6;
    this.flangeBus = ctx.createGain();
    this.flangeBus.gain.value = 0;
    this.flangeLfo.connect(this.flangeDepth).connect(this.flangeDelay.delayTime);
    this.input.connect(this.flangeDelay);
    this.flangeDelay.connect(this.flangeFeedback).connect(this.flangeDelay);
    this.flangeDelay.connect(this.flangeBus).connect(this.wet);
    this.jetFilter = ctx.createBiquadFilter();
    this.jetFilter.type = 'bandpass';
    this.jetFilter.frequency.value = 1500;
    this.jetFilter.Q.value = 4;
    this.jetLfoDepth = ctx.createGain();
    this.jetLfoDepth.gain.value = 1200;
    this.flangeLfo.connect(this.jetLfoDepth).connect(this.jetFilter.frequency);
    this.jetBus = ctx.createGain();
    this.jetBus.gain.value = 0;
    this.flangeDelay.connect(this.jetFilter).connect(this.jetBus).connect(this.wet);
    this.flangeLfo.start();

    // ---- phaser
    this.phaserLfo = ctx.createOscillator();
    this.phaserDepth = ctx.createGain();
    this.phaserDepth.gain.value = 800;
    this.phaserBus = ctx.createGain();
    this.phaserBus.gain.value = 0;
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
    }
    node.connect(this.phaserBus).connect(this.wet);
    this.phaserLfo.start();

    // ---- trans: a tempo-synced gate on the signal
    this.transVca = ctx.createGain();
    this.transVca.gain.value = 1;
    this.transShaper = ctx.createWaveShaper();
    // square (-1..1) → -1 on the second half of each cycle: the gate closes by `depth`
    this.transShaper.curve = Float32Array.from({ length: 256 }, (_, i) => (i < 128 ? -1 : 0));
    this.transDepth = ctx.createGain();
    this.transDepth.gain.value = 0;
    this.transShaper.connect(this.transDepth).connect(this.transVca.gain);
    this.transBus = ctx.createGain();
    this.transBus.gain.value = 0;
    this.input.connect(this.transVca).connect(this.transBus).connect(this.wet);

    // ---- roll / stretch: a delay loop that captures `beats` and repeats it
    this.rollIn = ctx.createGain();
    this.rollLoop = ctx.createDelay(ROLL_MAX_SECONDS);
    this.rollFeedback = ctx.createGain();
    this.rollOut = ctx.createGain();
    this.rollIn.gain.value = 1;
    this.rollFeedback.gain.value = 0;
    this.rollOut.gain.value = 0;
    this.input.connect(this.rollIn).connect(this.rollLoop);
    this.rollLoop.connect(this.rollFeedback).connect(this.rollLoop);
    this.rollLoop.connect(this.rollOut).connect(this.output);
    this.stretchShift = new DopplerPitchShifter(ctx, 0.08);
    this.stretchShift.setRatio(0.5);
    this.stretchBus = ctx.createGain();
    this.stretchBus.gain.value = 0;
    this.rollLoop.connect(this.stretchShift.input);
    this.stretchShift.output.connect(this.stretchBus).connect(this.output);

    // ---- mobius: endlessly rising (saw) or rising/falling (tri) barber-pole flange
    this.mobius = new DopplerPitchShifter(ctx, 0.02);
    this.mobiusBus = ctx.createGain();
    this.mobiusBus.gain.value = 0;
    this.input.connect(this.mobius.input);
    this.mobius.output.connect(this.mobiusBus).connect(this.wet);

    this.apply();
  }

  /** Lets TRANS start its gate on the beat. Returns the context time of the next beat. */
  setBeatTimeProvider(provider: () => number): void {
    this.beatTimeProvider = provider;
  }

  setBpm(bpm: number): void {
    if (bpm > 0 && Math.abs(bpm - this.bpm) > 0.01) {
      this.bpm = bpm;
      this.apply();
    }
  }

  setType(type: BeatFxType): void {
    if (type === this.type) return;
    const wasRoll = ROLL_TYPES.has(this.type);
    this.type = type;
    if (wasRoll || ROLL_TYPES.has(type)) this.resetRoll();
    this.apply(true);
  }

  setBeats(beats: number): void {
    this.beats = beats;
    this.apply(ROLL_TYPES.has(this.type));
  }

  setLevel(level: number): void {
    this.level = clamp(level, 0, 1);
    this.apply();
  }

  setEnabled(enabled: boolean): void {
    if (enabled === this.enabled && !this.releasing) return;
    this.enabled = enabled;
    this.releasing = false;
    rampParam(this.delayIn.gain, 1, this.ctx, 0.01);
    if (ROLL_TYPES.has(this.type)) this.resetRoll();
    this.apply(true);
  }

  get isReleasing(): boolean {
    return this.releasing;
  }

  /**
   * Release FX (SHIFT + FX ON/OFF): stop feeding the effect, let an echo tail
   * ring out over four beats, then switch off.
   */
  release(onDone?: () => void): void {
    const ctx = this.ctx;
    const beat = 60 / this.bpm;
    this.releasing = true;
    this.enabled = true;
    this.stopTrans();
    this.resetRoll();
    rampParam(this.delayIn.gain, 0, ctx, 0.01);
    this.delayL.delayTime.setTargetAtTime(Math.min(4, beat / 2), ctx.currentTime, 0.01);
    this.delayR.delayTime.setTargetAtTime(Math.min(4, beat / 2), ctx.currentTime, 0.01);
    rampParam(this.feedback.gain, 0.75, ctx, 0.01);
    rampParam(this.delayBus.gain, 1, ctx, 0.01);
    rampParam(this.wet.gain, 1, ctx, 0.01);
    rampParam(this.dry.gain, 1, ctx, 0.01);
    const end = ctx.currentTime + beat * 4;
    this.wet.gain.setTargetAtTime(0, end, 0.2);
    setTimeout(() => {
      if (!this.releasing) return;
      this.releasing = false;
      this.enabled = false;
      rampParam(this.delayIn.gain, 1, ctx, 0.01);
      this.apply();
      onDone?.();
    }, beat * 4000 + 600);
  }

  /** Effect time in seconds for the current beat fraction and tempo. */
  get timeSeconds(): number {
    return (60 / this.bpm) * this.beats;
  }

  private resetRoll(): void {
    const now = this.ctx.currentTime;
    for (const p of [this.rollIn.gain, this.rollFeedback.gain, this.rollOut.gain, this.stretchBus.gain]) p.cancelScheduledValues(now);
    this.rollIn.gain.setValueAtTime(1, now);
    this.rollFeedback.gain.setValueAtTime(0, now);
    this.rollOut.gain.setValueAtTime(0, now);
    this.stretchBus.gain.setValueAtTime(0, now);
  }

  /** Starts a roll: records the next slice, then loops it instead of the dry signal. */
  private startRoll(): void {
    const ctx = this.ctx;
    const t = Math.min(ROLL_MAX_SECONDS - 0.1, this.timeSeconds);
    const now = ctx.currentTime;
    this.rollLoop.delayTime.setValueAtTime(t, now);
    this.resetRoll();
    const loopAt = now + t;
    this.rollIn.gain.setValueAtTime(0, loopAt);
    this.rollFeedback.gain.setValueAtTime(1, loopAt);
    const out = this.type === 'stretch' ? this.stretchBus.gain : this.rollOut.gain;
    out.setValueAtTime(this.level > 0 ? 1 : 0, loopAt);
    this.dry.gain.cancelScheduledValues(now);
    this.dry.gain.setValueAtTime(this.dry.gain.value, now);
    this.dry.gain.setValueAtTime(0, loopAt);
  }

  private startTrans(): void {
    this.transOsc?.stop();
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.type = 'square';
    osc.frequency.value = 1 / Math.max(0.03, this.timeSeconds);
    osc.connect(this.transShaper);
    const startAt = Math.max(ctx.currentTime, this.beatTimeProvider?.() ?? ctx.currentTime);
    osc.start(startAt);
    this.transOsc = osc;
  }

  private stopTrans(): void {
    this.transOsc?.stop();
    this.transOsc = null;
  }

  private apply(retrigger = false): void {
    if (this.releasing) return;
    const ctx = this.ctx;
    const t = this.timeSeconds;
    const type = this.type;
    const on = this.enabled;
    const isDelay = DELAY_TYPES.has(type);
    const isRoll = ROLL_TYPES.has(type);

    // Wet/dry: send-style effects add a wet signal; trans/roll replace the dry.
    if (!isRoll) rampParam(this.dry.gain, on && type === 'trans' ? 0 : 1, ctx, 0.01);

    rampParam(this.delayBus.gain, isDelay ? 1 : 0, ctx);
    rampParam(this.reverbBus.gain, type === 'reverb' ? 1 : 0, ctx);
    rampParam(this.flangeBus.gain, type === 'flanger' ? 1 : 0, ctx);
    rampParam(this.jetBus.gain, type === 'enigma-jet' ? 1.6 : 0, ctx);
    rampParam(this.phaserBus.gain, type === 'phaser' ? 1 : 0, ctx);
    rampParam(this.transBus.gain, type === 'trans' ? 1 : 0, ctx);
    rampParam(this.mobiusBus.gain, type === 'mobius-saw' || type === 'mobius-tri' ? 1 : 0, ctx);

    // Delay family
    const delayTime = Math.min(ROLL_MAX_SECONDS - 0.1, t);
    this.delayL.delayTime.setTargetAtTime(delayTime, ctx.currentTime, 0.01);
    this.delayR.delayTime.setTargetAtTime(delayTime, ctx.currentTime, 0.01);
    this.tap1.delayTime.setTargetAtTime(delayTime / 3, ctx.currentTime, 0.01);
    this.tap2.delayTime.setTargetAtTime((delayTime * 2) / 3, ctx.currentTime, 0.01);
    const fb = 0.3 + this.level * 0.45;
    const selfFeedback = type === 'echo' || type === 'low-cut-echo' || type === 'mt-delay' ? fb : type === 'spiral' ? fb * 0.5 : 0;
    rampParam(this.feedback.gain, selfFeedback, ctx);
    rampParam(this.crossFeed.gain, type === 'ping-pong' ? fb : 0, ctx);
    rampParam(this.spiralGain.gain, type === 'spiral' ? fb * 0.6 : 0, ctx);
    rampParam(this.tapGain.gain, type === 'mt-delay' ? 0.5 : 0, ctx);
    for (const f of this.lowCut) rampParam(f.frequency, type === 'low-cut-echo' ? 250 + this.level * 900 : 20, ctx);

    // Modulation effects sweep once per `beats` (never faster than one sweep per beat).
    const lfoRate = 1 / Math.max(t, 60 / this.bpm);
    this.flangeLfo.frequency.setTargetAtTime(lfoRate, ctx.currentTime, 0.02);
    this.phaserLfo.frequency.setTargetAtTime(lfoRate, ctx.currentTime, 0.02);

    // Trans: depth = how far the gate closes
    rampParam(this.transDepth.gain, type === 'trans' ? this.level : 0, ctx);
    if (on && type === 'trans') {
      if (retrigger || !this.transOsc) this.startTrans();
      else this.transOsc.frequency.setTargetAtTime(1 / Math.max(0.03, t), ctx.currentTime, 0.01);
    } else {
      this.stopTrans();
    }

    // Mobius: barber-pole flange, saw = always rising, tri = rising then falling each `beats`
    if (this.mobiusTimer) clearInterval(this.mobiusTimer);
    this.mobiusTimer = null;
    if (type === 'mobius-saw' || type === 'mobius-tri') {
      const step = 1 + 0.004 * (0.3 + this.level);
      this.mobius.setRatio(step);
      if (type === 'mobius-tri' && on) {
        let up = true;
        this.mobiusTimer = setInterval(() => {
          up = !up;
          this.mobius.setRatio(up ? step : 1 / step);
        }, Math.max(100, t * 1000));
      }
    }

    // Roll / stretch
    if (isRoll) {
      if (on && retrigger) this.startRoll();
      if (!on) {
        this.resetRoll();
        rampParam(this.dry.gain, 1, ctx, 0.005);
      }
    }

    const wet = on ? (type === 'delay' ? this.level : isRoll ? 0 : type === 'trans' ? 1 : 0.25 + this.level * 0.75) : 0;
    rampParam(this.wet.gain, wet, ctx, 0.03);
  }
}
