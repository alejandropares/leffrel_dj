import { uid } from '../model';
import { BaseEffect, setSmooth } from './BaseEffect';
import type { AudioEffectNode, EffectDefinition, EffectState, EffectType } from './types';

// ---------------------------------------------------------------- definitions

const ENUM = (key: string, label: string, options: readonly string[], value: number) => ({ key, label, min: 0, max: options.length - 1, default: value, step: 1, unit: 'enum' as const, options });

/** Note divisions for the synced delay, in beats. */
export const DELAY_DIVISIONS: readonly { label: string; beats: number }[] = [
  { label: '1/32', beats: 0.125 },
  { label: '1/16T', beats: 1 / 6 },
  { label: '1/16', beats: 0.25 },
  { label: '1/16D', beats: 0.375 },
  { label: '1/8T', beats: 1 / 3 },
  { label: '1/8', beats: 0.5 },
  { label: '1/8D', beats: 0.75 },
  { label: '1/4T', beats: 2 / 3 },
  { label: '1/4', beats: 1 },
  { label: '1/4D', beats: 1.5 },
  { label: '1/2', beats: 2 },
  { label: '1 bar', beats: 4 },
];

export const EFFECT_DEFINITIONS: Record<EffectType, EffectDefinition> = {
  reverb: {
    type: 'reverb',
    label: 'Reverb',
    short: 'VERB',
    description: 'Convolution reverb with a generated, frequency-dependent decaying tail',
    mixLaw: 'send',
    params: [
      { key: 'decay', label: 'Decay', min: 0.3, max: 10, default: 2.2, scale: 'log', unit: 'sec' },
      { key: 'preDelay', label: 'Pre-delay', min: 0, max: 200, default: 18, unit: 'ms' },
      { key: 'damping', label: 'Damping', min: 0, max: 1, default: 0.45, unit: 'pct' },
      { key: 'width', label: 'Width', min: 0, max: 1, default: 1, unit: 'pct' },
      { key: 'mix', label: 'Mix', min: 0, max: 1, default: 0.3, unit: 'pct' },
    ],
  },
  delay: {
    type: 'delay',
    label: 'Tape Delay',
    short: 'DLY',
    description: 'Stereo tape / sync delay: tempo-synced divisions or free time, ping-pong, filtered and saturated repeats, tape wow',
    mixLaw: 'send',
    params: [
      ENUM('sync', 'Sync', ['Free', 'Sync'], 1),
      ENUM('division', 'Division', DELAY_DIVISIONS.map((d) => d.label), 6),
      { key: 'time', label: 'Time', min: 1, max: 2000, default: 350, scale: 'log', unit: 'ms', visibleWhen: { key: 'sync', equals: 0 } },
      { key: 'feedback', label: 'Feedback', min: 0, max: 0.95, default: 0.42, unit: 'pct' },
      { key: 'highCut', label: 'High cut', min: 500, max: 20000, default: 6500, scale: 'log', unit: 'hz' },
      ENUM('pingPong', 'Ping-pong', ['Off', 'On'], 1),
      { key: 'wow', label: 'Wow', min: 0, max: 1, default: 0.15, unit: 'pct' },
      { key: 'mix', label: 'Mix', min: 0, max: 1, default: 0.25, unit: 'pct' },
    ],
  },
  filter: {
    type: 'filter',
    label: 'Multimode Filter',
    short: 'FILT',
    description: 'Low-pass, high-pass, band-pass or notch at 12 or 24 dB/oct',
    mixLaw: 'linear',
    params: [
      ENUM('mode', 'Mode', ['LP', 'HP', 'BP', 'Notch'], 0),
      { key: 'cutoff', label: 'Cutoff', min: 20, max: 20000, default: 1200, scale: 'log', unit: 'hz' },
      { key: 'resonance', label: 'Resonance', min: 0.1, max: 24, default: 1, scale: 'log', unit: 'x' },
      ENUM('slope', 'Slope', ['12 dB', '24 dB'], 0),
      { key: 'mix', label: 'Mix', min: 0, max: 1, default: 1, unit: 'pct' },
    ],
  },
  saturator: {
    type: 'saturator',
    label: 'Saturation',
    short: 'SAT',
    description: 'Tape, tube or hard-clip saturation with tone tilt and output trim (4× oversampled)',
    mixLaw: 'linear',
    params: [
      ENUM('character', 'Character', ['Tape', 'Tube', 'Hard'], 0),
      { key: 'drive', label: 'Drive', min: 0, max: 36, default: 12, unit: 'db' },
      { key: 'tone', label: 'Tone', min: -1, max: 1, default: 0, unit: 'pct' },
      { key: 'output', label: 'Output', min: -24, max: 6, default: -4, unit: 'db' },
      { key: 'mix', label: 'Mix', min: 0, max: 1, default: 1, unit: 'pct' },
    ],
  },
  chorus: {
    type: 'chorus',
    label: 'Chorus',
    short: 'CHOR',
    description: 'Stereo chorus / modulation from two antiphase modulated delays',
    mixLaw: 'linear',
    params: [
      { key: 'rate', label: 'Rate', min: 0.05, max: 8, default: 0.8, scale: 'log', unit: 'hz' },
      { key: 'depth', label: 'Depth', min: 0, max: 1, default: 0.5, unit: 'pct' },
      { key: 'feedback', label: 'Feedback', min: 0, max: 0.7, default: 0.1, unit: 'pct' },
      { key: 'mix', label: 'Mix', min: 0, max: 1, default: 0.5, unit: 'pct' },
    ],
  },
};

export const EFFECT_TYPES = Object.keys(EFFECT_DEFINITIONS) as EffectType[];

export function defaultEffectState(type: EffectType): EffectState {
  const params: Record<string, number> = {};
  for (const p of EFFECT_DEFINITIONS[type].params) params[p.key] = p.default;
  return { id: uid('fx'), type, bypass: false, params };
}

// ---------------------------------------------------------------- reverb

/**
 * Stereo impulse response: decorrelated noise with an exponential envelope
 * reaching −60 dB at `decay` seconds, low-passed progressively harder over
 * time by `damping` (air and walls absorb the highs first).
 */
export function generateImpulse(sampleRate: number, decay: number, damping: number, random: () => number = Math.random): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] {
  const length = Math.max(1, Math.floor(sampleRate * Math.min(12, decay * 1.15)));
  const channels: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] = [new Float32Array(length), new Float32Array(length)];
  const k = Math.log(1000) / (decay * sampleRate); // −60 dB at `decay`
  for (const data of channels) {
    let lp = 0;
    for (let i = 0; i < length; i++) {
      const t = i / length;
      // One-pole low-pass whose cutoff falls over the tail: bright start, dark end.
      const alpha = Math.max(0.02, 1 - damping * (0.35 + 0.6 * t));
      lp += alpha * ((random() * 2 - 1) - lp);
      data[i] = lp * Math.exp(-k * i);
    }
    // Normalize so different decays sound equally loud.
    let energy = 0;
    for (let i = 0; i < length; i++) energy += data[i]! * data[i]!;
    const norm = energy > 0 ? 1 / Math.sqrt(energy / 2) : 1;
    for (let i = 0; i < length; i++) data[i]! *= norm * 0.5;
  }
  return channels;
}

class ReverbEffect extends BaseEffect {
  private readonly preDelay: DelayNode;
  private readonly convolver: ConvolverNode;
  /** Wet stereo image: straight (L→L, R→R) and crossfeed (L→R, R→L) gains. */
  private readonly straight: GainNode[];
  private readonly cross: GainNode[];
  private impulseTimer: ReturnType<typeof setTimeout> | null = null;
  private impulseKey = '';

  constructor(ctx: BaseAudioContext, id: string) {
    super(ctx, id, EFFECT_DEFINITIONS.reverb);
    this.preDelay = this.node(ctx.createDelay(0.5));
    this.convolver = this.node(ctx.createConvolver());
    this.convolver.normalize = false;
    const splitter = this.node(ctx.createChannelSplitter(2));
    const merger = this.node(ctx.createChannelMerger(2));
    const [ll, rr, lr, rl] = [0, 1, 2, 3].map(() => this.node(ctx.createGain())) as [GainNode, GainNode, GainNode, GainNode];
    this.straight = [ll, rr];
    this.cross = [lr, rl];
    this.wetIn.connect(this.preDelay).connect(this.convolver).connect(splitter);
    splitter.connect(ll, 0).connect(merger, 0, 0);
    splitter.connect(rr, 1).connect(merger, 0, 1);
    splitter.connect(lr, 0).connect(merger, 0, 1);
    splitter.connect(rl, 1).connect(merger, 0, 0);
    merger.connect(this.wetOut);
    this.init();
  }

  protected apply(key: string, value: number): void {
    if (key === 'preDelay') setSmooth(this.preDelay.delayTime, value / 1000, this.ctx);
    else if (key === 'width') {
      // width 1 = full stereo, 0 = mono: crossfeed (1 − w)/2 between the sides.
      const cross = (1 - value) / 2;
      this.straight.forEach((g) => setSmooth(g.gain, 1 - cross, this.ctx));
      this.cross.forEach((g) => setSmooth(g.gain, cross, this.ctx));
    } else if (key === 'decay' || key === 'damping') this.scheduleImpulse();
  }

  /** Impulse generation is debounced while a knob turns (it is ~1 M samples at long decays). */
  private scheduleImpulse(): void {
    const key = `${this.values.decay!.toFixed(3)}|${this.values.damping!.toFixed(3)}`;
    if (key === this.impulseKey) return;
    const build = () => {
      this.impulseTimer = null;
      this.impulseKey = key;
      const [l, r] = generateImpulse(this.ctx.sampleRate, this.values.decay!, this.values.damping!);
      const buffer = this.ctx.createBuffer(2, l.length, this.ctx.sampleRate);
      buffer.copyToChannel(l, 0);
      buffer.copyToChannel(r, 1);
      this.convolver.buffer = buffer;
    };
    if (this.ctx instanceof OfflineAudioContext || !this.convolver.buffer) {
      build();
      return;
    }
    if (this.impulseTimer) clearTimeout(this.impulseTimer);
    this.impulseTimer = setTimeout(build, 120);
  }

  dispose(): void {
    if (this.impulseTimer) clearTimeout(this.impulseTimer);
    super.dispose();
  }
}

// ---------------------------------------------------------------- delay

/** Delay time in seconds for the current settings (pure, for tests and the UI readout). */
export function delaySeconds(params: Record<string, number>, bpm: number): number {
  const seconds = params.sync ? ((DELAY_DIVISIONS[params.division ?? 6]?.beats ?? 0.75) * 60) / bpm : (params.time ?? 350) / 1000;
  return Math.min(4.9, Math.max(0.001, seconds));
}

class DelayEffect extends BaseEffect {
  private readonly delayL: DelayNode;
  private readonly delayR: DelayNode;
  private readonly fbLL: GainNode;
  private readonly fbRR: GainNode;
  private readonly fbLR: GainNode;
  private readonly fbRL: GainNode;
  private readonly inL: GainNode;
  private readonly inR: GainNode;
  private readonly inMono: GainNode;
  private readonly toneL: BiquadFilterNode;
  private readonly toneR: BiquadFilterNode;
  private readonly wowDepthL: GainNode;
  private readonly wowDepthR: GainNode;

  constructor(ctx: BaseAudioContext, id: string) {
    super(ctx, id, EFFECT_DEFINITIONS.delay);
    const splitter = this.node(ctx.createChannelSplitter(2));
    const merger = this.node(ctx.createChannelMerger(2));
    this.delayL = this.node(ctx.createDelay(5));
    this.delayR = this.node(ctx.createDelay(5));
    this.inL = this.node(ctx.createGain());
    this.inR = this.node(ctx.createGain());
    this.inMono = this.node(ctx.createGain());
    this.fbLL = this.node(ctx.createGain());
    this.fbRR = this.node(ctx.createGain());
    this.fbLR = this.node(ctx.createGain());
    this.fbRL = this.node(ctx.createGain());

    // Each repeat passes high cut, a low cut and gentle tape saturation.
    const loop = (delay: DelayNode) => {
      const hp = this.node(ctx.createBiquadFilter());
      hp.type = 'highpass';
      hp.frequency.value = 90;
      const lp = this.node(ctx.createBiquadFilter());
      lp.type = 'lowpass';
      lp.Q.value = 0.5;
      const tape = this.node(ctx.createWaveShaper());
      const curve = new Float32Array(1024);
      for (let i = 0; i < curve.length; i++) {
        const x = (i / (curve.length - 1)) * 2 - 1;
        curve[i] = Math.tanh(1.4 * x) / Math.tanh(1.4);
      }
      tape.curve = curve;
      delay.connect(hp).connect(lp).connect(tape);
      return { out: tape, lp };
    };
    const l = loop(this.delayL);
    const r = loop(this.delayR);
    this.toneL = l.lp;
    this.toneR = r.lp;

    this.wetIn.connect(splitter);
    splitter.connect(this.inL, 0).connect(this.delayL);
    splitter.connect(this.inR, 1).connect(this.delayR);
    // Ping-pong feeds the mono sum into the left line only, then bounces.
    this.wetIn.connect(this.inMono).connect(this.delayL);
    l.out.connect(this.fbLL).connect(this.delayL);
    r.out.connect(this.fbRR).connect(this.delayR);
    l.out.connect(this.fbLR).connect(this.delayR);
    r.out.connect(this.fbRL).connect(this.delayL);
    l.out.connect(merger, 0, 0);
    r.out.connect(merger, 0, 1);
    merger.connect(this.wetOut);

    // Tape wow: slow pitch wobble on both lines in opposite directions.
    const wow = this.source(ctx.createOscillator());
    wow.frequency.value = 0.55;
    this.wowDepthL = this.node(ctx.createGain());
    this.wowDepthR = this.node(ctx.createGain());
    wow.connect(this.wowDepthL).connect(this.delayL.delayTime);
    wow.connect(this.wowDepthR).connect(this.delayR.delayTime);
    this.init();
  }

  protected onTempo(): void {
    this.applyTime();
  }

  private applyTime(): void {
    const seconds = delaySeconds(this.values, this.bpm);
    setSmooth(this.delayL.delayTime, seconds, this.ctx);
    setSmooth(this.delayR.delayTime, seconds, this.ctx);
  }

  private applyRouting(): void {
    const fb = this.values.feedback!;
    const ping = this.values.pingPong === 1;
    setSmooth(this.inL.gain, ping ? 0 : 1, this.ctx);
    setSmooth(this.inR.gain, ping ? 0 : 1, this.ctx);
    setSmooth(this.inMono.gain, ping ? 0.7 : 0, this.ctx);
    setSmooth(this.fbLL.gain, ping ? 0 : fb, this.ctx);
    setSmooth(this.fbRR.gain, ping ? 0 : fb, this.ctx);
    setSmooth(this.fbLR.gain, ping ? fb : 0, this.ctx);
    setSmooth(this.fbRL.gain, ping ? fb : 0, this.ctx);
  }

  protected apply(key: string): void {
    if (key === 'sync' || key === 'division' || key === 'time') this.applyTime();
    else if (key === 'feedback' || key === 'pingPong') this.applyRouting();
    else if (key === 'highCut') {
      setSmooth(this.toneL.frequency, this.values.highCut!, this.ctx);
      setSmooth(this.toneR.frequency, this.values.highCut!, this.ctx);
    } else if (key === 'wow') {
      const depth = this.values.wow! * 0.0018;
      setSmooth(this.wowDepthL.gain, depth, this.ctx);
      setSmooth(this.wowDepthR.gain, -depth, this.ctx);
    }
  }
}

// ---------------------------------------------------------------- filter

const FILTER_TYPES: BiquadFilterType[] = ['lowpass', 'highpass', 'bandpass', 'notch'];

class FilterEffect extends BaseEffect {
  private readonly stage1: BiquadFilterNode;
  private readonly stage2: BiquadFilterNode;
  private slope: number | null = null;

  constructor(ctx: BaseAudioContext, id: string) {
    super(ctx, id, EFFECT_DEFINITIONS.filter);
    this.stage1 = this.node(ctx.createBiquadFilter());
    this.stage2 = this.node(ctx.createBiquadFilter());
    this.wetIn.connect(this.stage1);
    this.stage2.connect(this.wetOut);
    this.init();
  }

  protected apply(key: string, value: number): void {
    const stages = [this.stage1, this.stage2];
    if (key === 'mode') stages.forEach((f) => (f.type = FILTER_TYPES[value] ?? 'lowpass'));
    else if (key === 'cutoff') stages.forEach((f) => setSmooth(f.frequency, value, this.ctx));
    else if (key === 'resonance') {
      setSmooth(this.stage1.Q, value, this.ctx);
      // The second stage stays gentle so 24 dB resonance doesn't explode.
      setSmooth(this.stage2.Q, Math.min(value, 0.75), this.ctx);
    } else if (key === 'slope' && value !== this.slope) {
      this.slope = value;
      this.stage1.disconnect();
      this.stage1.connect(value === 1 ? this.stage2 : this.wetOut);
    }
  }
}

// ---------------------------------------------------------------- saturation

/** Transfer curve for a saturation character (pure, so tests can check symmetry / limits). */
export function saturationCurve(character: number, size = 4096): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    const x = (i / (size - 1)) * 2 - 1;
    if (character === 2) curve[i] = Math.max(-0.9, Math.min(0.9, x)) / 0.9; // hard clip
    else if (character === 1) {
      // Tube: asymmetric, adds even harmonics; DC is removed after the shaper.
      const y = x >= 0 ? 1 - Math.exp(-2.2 * x) : -(1 - Math.exp(1.6 * x)) * 0.85;
      curve[i] = y / (1 - Math.exp(-2.2));
    } else curve[i] = Math.tanh(1.6 * x) / Math.tanh(1.6); // tape
  }
  return curve;
}

class SaturatorEffect extends BaseEffect {
  private readonly pre: GainNode;
  private readonly shaper: WaveShaperNode;
  private readonly low: BiquadFilterNode;
  private readonly high: BiquadFilterNode;
  private readonly trim: GainNode;

  constructor(ctx: BaseAudioContext, id: string) {
    super(ctx, id, EFFECT_DEFINITIONS.saturator);
    this.pre = this.node(ctx.createGain());
    this.shaper = this.node(ctx.createWaveShaper());
    this.shaper.oversample = '4x';
    const dcBlock = this.node(ctx.createBiquadFilter());
    dcBlock.type = 'highpass';
    dcBlock.frequency.value = 12;
    this.low = this.node(ctx.createBiquadFilter());
    this.low.type = 'lowshelf';
    this.low.frequency.value = 300;
    this.high = this.node(ctx.createBiquadFilter());
    this.high.type = 'highshelf';
    this.high.frequency.value = 3200;
    this.trim = this.node(ctx.createGain());
    this.wetIn.connect(this.pre).connect(this.shaper).connect(dcBlock).connect(this.low).connect(this.high).connect(this.trim).connect(this.wetOut);
    this.init();
  }

  protected apply(key: string, value: number): void {
    if (key === 'character') this.shaper.curve = saturationCurve(value);
    else if (key === 'drive') setSmooth(this.pre.gain, Math.pow(10, value / 20), this.ctx);
    else if (key === 'tone') {
      setSmooth(this.low.gain, -value * 6, this.ctx);
      setSmooth(this.high.gain, value * 6, this.ctx);
    } else if (key === 'output') setSmooth(this.trim.gain, Math.pow(10, value / 20), this.ctx);
  }
}

// ---------------------------------------------------------------- chorus

class ChorusEffect extends BaseEffect {
  private readonly lfo: OscillatorNode;
  private readonly depthL: GainNode;
  private readonly depthR: GainNode;
  private readonly fbL: GainNode;
  private readonly fbR: GainNode;

  constructor(ctx: BaseAudioContext, id: string) {
    super(ctx, id, EFFECT_DEFINITIONS.chorus);
    const splitter = this.node(ctx.createChannelSplitter(2));
    const merger = this.node(ctx.createChannelMerger(2));
    const delayL = this.node(ctx.createDelay(0.1));
    const delayR = this.node(ctx.createDelay(0.1));
    delayL.delayTime.value = 0.012;
    delayR.delayTime.value = 0.0155;
    this.fbL = this.node(ctx.createGain());
    this.fbR = this.node(ctx.createGain());
    this.wetIn.connect(splitter);
    splitter.connect(delayL, 0);
    splitter.connect(delayR, 1);
    delayL.connect(this.fbL).connect(delayL);
    delayR.connect(this.fbR).connect(delayR);
    delayL.connect(merger, 0, 0);
    delayR.connect(merger, 0, 1);
    merger.connect(this.wetOut);
    this.lfo = this.source(ctx.createOscillator());
    this.depthL = this.node(ctx.createGain());
    this.depthR = this.node(ctx.createGain());
    this.lfo.connect(this.depthL).connect(delayL.delayTime);
    this.lfo.connect(this.depthR).connect(delayR.delayTime);
    this.init();
  }

  protected apply(key: string, value: number): void {
    if (key === 'rate') setSmooth(this.lfo.frequency, value, this.ctx);
    else if (key === 'depth') {
      setSmooth(this.depthL.gain, value * 0.0045, this.ctx);
      setSmooth(this.depthR.gain, -value * 0.0045, this.ctx);
    } else if (key === 'feedback') {
      setSmooth(this.fbL.gain, value, this.ctx);
      setSmooth(this.fbR.gain, value, this.ctx);
    }
  }
}

// ---------------------------------------------------------------- factory

const CONSTRUCTORS: Record<EffectType, new (ctx: BaseAudioContext, id: string) => BaseEffect> = {
  reverb: ReverbEffect,
  delay: DelayEffect,
  filter: FilterEffect,
  saturator: SaturatorEffect,
  chorus: ChorusEffect,
};

/** Builds an effect from its stored state. */
export function createEffect(ctx: BaseAudioContext, state: EffectState, bpm: number): AudioEffectNode {
  const effect = new CONSTRUCTORS[state.type](ctx, state.id);
  effect.setTempo(bpm);
  effect.deserialize(state);
  return effect;
}

/** Fills in parameters added after a project was saved and drops unknown ones. */
export function normalizeEffectState(state: EffectState): EffectState | null {
  const definition = EFFECT_DEFINITIONS[state.type];
  if (!definition) return null;
  const params: Record<string, number> = {};
  for (const p of definition.params) {
    const v = state.params?.[p.key];
    params[p.key] = typeof v === 'number' && Number.isFinite(v) ? Math.min(p.max, Math.max(p.min, v)) : p.default;
  }
  return { id: state.id || uid('fx'), type: state.type, bypass: Boolean(state.bypass), params };
}
