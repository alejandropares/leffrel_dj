import { BaseEffect, setSmooth } from './BaseEffect';
import { DELAY_DIVISIONS, saturationCurve } from './effects';
import type { EffectDefinition, KeysEffectType } from './types';

/**
 * The Piano FX strip: effects voiced for keys, built from native nodes so
 * they run live and offline and follow the same AudioEffectNode contract
 * (serialize / deserialize / dispose) as the mixer inserts.
 */

const ENUM = (key: string, label: string, options: readonly string[], value: number) => ({ key, label, min: 0, max: options.length - 1, default: value, step: 1, unit: 'enum' as const, options });

export const PHASER_STAGES = [2, 4, 6, 8, 12] as const;

export const KEYS_EFFECT_DEFINITIONS: Record<KeysEffectType, EffectDefinition> = {
  tape: {
    type: 'tape',
    label: 'Tape Saturation',
    short: 'TAPE',
    description: 'Tape drive and warmth with wow (slow drift) and flutter, plus optional hiss',
    mixLaw: 'linear',
    params: [
      { key: 'drive', label: 'Drive', min: 0, max: 24, default: 6, unit: 'db' },
      { key: 'warmth', label: 'Warmth', min: 0, max: 1, default: 0.5, unit: 'pct' },
      { key: 'driftRate', label: 'Drift rate', min: 0.1, max: 4, default: 0.6, scale: 'log', unit: 'hz' },
      { key: 'driftDepth', label: 'Drift', min: 0, max: 1, default: 0.25, unit: 'pct' },
      { key: 'flutter', label: 'Flutter', min: 0, max: 1, default: 0.15, unit: 'pct' },
      { key: 'hiss', label: 'Hiss', min: 0, max: 1, default: 0, unit: 'pct' },
      { key: 'mix', label: 'Mix', min: 0, max: 1, default: 1, unit: 'pct' },
    ],
  },
  keysVerb: {
    type: 'keysVerb',
    label: 'Spring / Plate / Hall',
    short: 'ROOM',
    description: 'Spring, plate or hall reverb with an octave-up shimmer feedback path',
    mixLaw: 'send',
    params: [
      ENUM('kind', 'Type', ['Spring', 'Plate', 'Hall'], 1),
      { key: 'decay', label: 'Decay', min: 0.3, max: 12, default: 2.8, scale: 'log', unit: 'sec' },
      { key: 'preDelay', label: 'Pre-delay', min: 0, max: 250, default: 20, unit: 'ms' },
      { key: 'shimmer', label: 'Shimmer', min: 0, max: 1, default: 0, unit: 'pct' },
      { key: 'damping', label: 'Damping', min: 0, max: 1, default: 0.4, unit: 'pct' },
      { key: 'mix', label: 'Mix', min: 0, max: 1, default: 0.3, unit: 'pct' },
    ],
  },
  ensemble: {
    type: 'ensemble',
    label: 'Chorus / Phaser / Ensemble',
    short: 'ENS',
    description: 'Stereo chorus, multi-stage phaser or three-voice string ensemble',
    mixLaw: 'linear',
    params: [
      ENUM('mode', 'Mode', ['Chorus', 'Phaser', 'Ensemble'], 0),
      { key: 'rate', label: 'Rate', min: 0.05, max: 8, default: 0.5, scale: 'log', unit: 'hz' },
      { key: 'depth', label: 'Depth', min: 0, max: 1, default: 0.5, unit: 'pct' },
      ENUM('stages', 'Stages', PHASER_STAGES.map(String), 1),
      { key: 'feedback', label: 'Feedback', min: 0, max: 0.9, default: 0.3, unit: 'pct' },
      { key: 'spread', label: 'Spread', min: 0, max: 1, default: 0.8, unit: 'pct' },
      { key: 'mix', label: 'Mix', min: 0, max: 1, default: 0.5, unit: 'pct' },
    ],
  },
  envFilter: {
    type: 'envFilter',
    label: 'Auto-Wah / Env Filter',
    short: 'WAH',
    description: 'Envelope-following filter: the harder you play, the further it opens',
    mixLaw: 'linear',
    params: [
      ENUM('mode', 'Mode', ['LP', 'Wah', 'HP'], 1),
      ENUM('direction', 'Direction', ['Up', 'Down'], 0),
      { key: 'base', label: 'Base', min: 80, max: 4000, default: 350, scale: 'log', unit: 'hz' },
      { key: 'range', label: 'Range', min: 0, max: 1, default: 0.6, unit: 'pct' },
      { key: 'sensitivity', label: 'Sensitivity', min: 0, max: 1, default: 0.6, unit: 'pct' },
      { key: 'resonance', label: 'Resonance', min: 0.5, max: 20, default: 5, scale: 'log', unit: 'x' },
      { key: 'response', label: 'Response', min: 0, max: 1, default: 0.4, unit: 'pct' },
      { key: 'mix', label: 'Mix', min: 0, max: 1, default: 1, unit: 'pct' },
    ],
  },
  tremolo: {
    type: 'tremolo',
    label: 'Tremolo / Auto-pan',
    short: 'TREM',
    description: 'Amplitude tremolo that morphs into a stereo auto-panner; free or synced to the clock',
    mixLaw: 'linear',
    params: [
      ENUM('sync', 'Sync', ['Free', 'Sync'], 0),
      { key: 'rate', label: 'Rate', min: 0.1, max: 20, default: 4.5, scale: 'log', unit: 'hz', visibleWhen: { key: 'sync', equals: 0 } },
      { ...ENUM('division', 'Division', DELAY_DIVISIONS.map((d) => d.label), 5), visibleWhen: { key: 'sync', equals: 1 } },
      { key: 'depth', label: 'Depth', min: 0, max: 1, default: 0.5, unit: 'pct' },
      ENUM('shape', 'Shape', ['Sine', 'Triangle', 'Square'], 0),
      { key: 'pan', label: 'Stereo pan', min: 0, max: 1, default: 0, unit: 'pct' },
      { key: 'mix', label: 'Mix', min: 0, max: 1, default: 1, unit: 'pct' },
    ],
  },
  shaper: {
    type: 'shaper',
    label: 'Transient / Tilt / Comp',
    short: 'DYN',
    description: 'Transient shaper (attack and sustain), tilt EQ around 800 Hz and a compressor with make-up gain',
    mixLaw: 'linear',
    params: [
      { key: 'attack', label: 'Attack', min: -1, max: 1, default: 0, unit: 'pct' },
      { key: 'sustain', label: 'Sustain', min: -1, max: 1, default: 0, unit: 'pct' },
      { key: 'tilt', label: 'Tilt', min: -6, max: 6, default: 0, unit: 'db' },
      { key: 'threshold', label: 'Threshold', min: -48, max: 0, default: -18, unit: 'db' },
      { key: 'ratio', label: 'Ratio', min: 1, max: 20, default: 3, scale: 'log', unit: 'x' },
      { key: 'makeup', label: 'Make-up', min: 0, max: 18, default: 3, unit: 'db' },
      { key: 'mix', label: 'Mix', min: 0, max: 1, default: 1, unit: 'pct' },
    ],
  },
};

// ---------------------------------------------------------------- shared helpers

/** A gain node that up-mixes mono to stereo, so a splitter after it always gets two real channels. */
function stereoInput(ctx: BaseAudioContext): GainNode {
  const node = ctx.createGain();
  node.channelCount = 2;
  node.channelCountMode = 'explicit';
  node.channelInterpretation = 'speakers';
  return node;
}

/** Full-wave rectifier curve (|x|) for envelope followers. */
export function rectifierCurve(size = 2049): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(size);
  for (let i = 0; i < size; i++) curve[i] = Math.abs((i / (size - 1)) * 2 - 1);
  return curve;
}

/** Half-wave soft limiter: keeps the positive (or negative, flipped) part, saturating at `ceiling`. */
export function halfWaveCurve(sign: 1 | -1, gain: number, ceiling: number, size = 2049): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    const x = ((i / (size - 1)) * 2 - 1) * sign;
    curve[i] = x > 0 ? ceiling * Math.tanh((x * gain) / ceiling) : 0;
  }
  return curve;
}

/**
 * Reverb impulse responses per type (pure, seeded). Plate: dense and bright
 * from the first sample. Hall: sparse early reflections, a slow build-up and
 * a darker tail. Spring: repeating dispersive "boing" chirps from two springs.
 */
export function generateKeysImpulse(
  sampleRate: number,
  kind: number,
  decay: number,
  damping: number,
  random: () => number = Math.random,
): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] {
  const length = Math.max(1, Math.floor(sampleRate * Math.min(14, decay * 1.1)));
  const k = Math.log(1000) / (decay * sampleRate);
  const out: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] = [new Float32Array(length), new Float32Array(length)];
  out.forEach((data, channel) => {
    let lp = 0;
    if (kind === 0) {
      // Spring: chirp template (fast downward sweep), repeated every spring round-trip.
      const chirpLen = Math.floor(sampleRate * 0.014);
      const chirp = new Float32Array(chirpLen);
      let phase = 0;
      for (let i = 0; i < chirpLen; i++) {
        const t = i / chirpLen;
        phase += (2 * Math.PI * (4200 * Math.pow(300 / 4200, t))) / sampleRate;
        chirp[i] = Math.sin(phase) * Math.sin(Math.PI * t);
      }
      const periods = [0.0283 + channel * 0.0011, 0.0412 - channel * 0.0007];
      for (const period of periods) {
        for (let echo = 0; ; echo++) {
          const start = Math.floor((0.004 + echo * period) * sampleRate);
          if (start >= length) break;
          const amp = 0.5 * Math.exp(-k * start) * (echo % 2 ? -1 : 1);
          if (Math.abs(amp) < 1e-4) break;
          for (let i = 0; i < chirpLen && start + i < length; i++) data[start + i]! += amp * chirp[i]!;
        }
      }
      for (let i = 0; i < length; i++) {
        lp += 0.35 * ((random() * 2 - 1) - lp);
        data[i]! += lp * 0.25 * Math.exp(-k * i);
      }
    } else {
      const hall = kind === 2;
      const buildUp = (hall ? 0.06 : 0.004) * sampleRate;
      for (let i = 0; i < length; i++) {
        const t = i / length;
        const alpha = Math.max(0.02, 1 - damping * ((hall ? 0.5 : 0.25) + 0.6 * t));
        lp += alpha * ((random() * 2 - 1) - lp);
        const env = Math.exp(-k * i) * (i < buildUp ? i / buildUp : 1);
        data[i] = lp * env;
      }
      if (hall) {
        // Early reflections: a handful of discrete taps in the first 80 ms.
        for (let r = 0; r < 9; r++) {
          const at = Math.floor((0.008 + random() * 0.072) * sampleRate);
          if (at < length) data[at]! += (random() < 0.5 ? -1 : 1) * (0.9 - r * 0.07);
        }
      }
    }
    let energy = 0;
    for (let i = 0; i < length; i++) energy += data[i]! * data[i]!;
    const norm = energy > 0 ? 0.5 / Math.sqrt(energy / 2) : 1;
    for (let i = 0; i < length; i++) data[i]! *= norm;
  });
  return out;
}

/**
 * Octave-up pitch shifter from two modulated delay taps (the classic
 * Doppler shifter): each tap's delay ramps down at one second per second,
 * so it plays back at double speed; the taps are offset by half a window
 * and crossfaded with sin² windows to hide the wrap-around.
 */
class OctaveShifter {
  readonly input: GainNode;
  readonly output: GainNode;
  private readonly nodes: AudioNode[] = [];
  private readonly sources: AudioBufferSourceNode[] = [];

  constructor(ctx: BaseAudioContext, window = 0.08) {
    this.input = ctx.createGain();
    this.output = ctx.createGain();
    const len = Math.max(2, Math.round(window * ctx.sampleRate));
    const ramp = ctx.createBuffer(1, len, ctx.sampleRate);
    const fade = ctx.createBuffer(1, len, ctx.sampleRate);
    const r = ramp.getChannelData(0);
    const f = fade.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const phase = i / len;
      r[i] = window * (1 - phase); // delay falls from `window` to 0 → 2× speed
      f[i] = Math.sin(Math.PI * phase) ** 2;
    }
    for (const offset of [0, window / 2]) {
      const delay = ctx.createDelay(window * 2);
      delay.delayTime.value = 0;
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const mod = ctx.createBufferSource();
      mod.buffer = ramp;
      mod.loop = true;
      const env = ctx.createBufferSource();
      env.buffer = fade;
      env.loop = true;
      mod.connect(delay.delayTime);
      env.connect(gain.gain);
      this.input.connect(delay).connect(gain).connect(this.output);
      mod.start(0, offset);
      env.start(0, offset);
      this.nodes.push(delay, gain, mod, env);
      this.sources.push(mod, env);
    }
  }

  dispose(): void {
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
        // already stopped
      }
    }
    this.nodes.forEach((n) => n.disconnect());
    this.input.disconnect();
    this.output.disconnect();
  }
}

// ---------------------------------------------------------------- tape

class TapeEffect extends BaseEffect {
  private readonly pre: GainNode;
  private readonly shaper: WaveShaperNode;
  private readonly post: GainNode;
  private readonly lowShelf: BiquadFilterNode;
  private readonly lowpass: BiquadFilterNode;
  private readonly delay: DelayNode;
  private readonly wow: OscillatorNode;
  private readonly wowDepth: GainNode;
  private readonly flutter: OscillatorNode;
  private readonly flutterDepth: GainNode;
  private readonly hissGain: GainNode;

  constructor(ctx: BaseAudioContext, id: string) {
    super(ctx, id, KEYS_EFFECT_DEFINITIONS.tape);
    this.pre = this.node(ctx.createGain());
    this.shaper = this.node(ctx.createWaveShaper());
    this.shaper.curve = saturationCurve(0);
    this.shaper.oversample = '4x';
    this.post = this.node(ctx.createGain());
    this.lowShelf = this.node(ctx.createBiquadFilter());
    this.lowShelf.type = 'lowshelf';
    this.lowShelf.frequency.value = 180;
    this.lowpass = this.node(ctx.createBiquadFilter());
    this.lowpass.type = 'lowpass';
    this.lowpass.Q.value = 0.5;
    this.delay = this.node(ctx.createDelay(0.05));
    this.delay.delayTime.value = 0.012;
    this.wetIn.connect(this.pre).connect(this.shaper).connect(this.post).connect(this.lowShelf).connect(this.lowpass).connect(this.delay).connect(this.wetOut);
    // Wow (slow, sine) and flutter (fast, triangle) modulate the tape delay → pitch drift.
    this.wow = this.source(ctx.createOscillator());
    this.wowDepth = this.node(ctx.createGain());
    this.wow.connect(this.wowDepth).connect(this.delay.delayTime);
    this.flutter = this.source(ctx.createOscillator());
    this.flutter.type = 'triangle';
    this.flutter.frequency.value = 9.3;
    this.flutterDepth = this.node(ctx.createGain());
    this.flutter.connect(this.flutterDepth).connect(this.delay.delayTime);
    // Hiss: looped pink-ish noise, band-limited.
    const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = noise.getChannelData(0);
    let b = 0;
    let seed = 22222;
    for (let i = 0; i < data.length; i++) {
      seed = (seed * 16807) % 2147483647;
      b = 0.97 * b + 0.03 * ((seed / 2147483647) * 2 - 1);
      data[i] = b * 6;
    }
    const hiss = this.source(ctx.createBufferSource());
    hiss.buffer = noise;
    hiss.loop = true;
    const hissBand = this.node(ctx.createBiquadFilter());
    hissBand.type = 'bandpass';
    hissBand.frequency.value = 5000;
    hissBand.Q.value = 0.4;
    this.hissGain = this.node(ctx.createGain());
    hiss.connect(hissBand).connect(this.hissGain).connect(this.wetOut);
    this.init();
  }

  protected apply(key: string, v: number): void {
    const ctx = this.ctx;
    switch (key) {
      case 'drive': {
        const g = Math.pow(10, v / 20);
        setSmooth(this.pre.gain, g, ctx);
        setSmooth(this.post.gain, 1 / Math.sqrt(g), ctx);
        break;
      }
      case 'warmth':
        setSmooth(this.lowShelf.gain, v * 4, ctx);
        setSmooth(this.lowpass.frequency, 18000 * Math.pow(2, -v * 2.2), ctx);
        break;
      case 'driftRate':
        setSmooth(this.wow.frequency, v, ctx);
        break;
      case 'driftDepth':
        setSmooth(this.wowDepth.gain, v * 0.0028, ctx);
        break;
      case 'flutter':
        setSmooth(this.flutterDepth.gain, v * 0.00022, ctx);
        break;
      case 'hiss':
        setSmooth(this.hissGain.gain, v * v * 0.02, ctx);
        break;
    }
  }
}

// ---------------------------------------------------------------- spring / plate / hall + shimmer

class KeysVerbEffect extends BaseEffect {
  private readonly preDelay: DelayNode;
  private readonly convolver: ConvolverNode;
  private readonly shimmerGain: GainNode;
  private readonly shifter: OctaveShifter;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(ctx: BaseAudioContext, id: string) {
    super(ctx, id, KEYS_EFFECT_DEFINITIONS.keysVerb);
    this.preDelay = this.node(ctx.createDelay(0.5));
    this.convolver = this.node(ctx.createConvolver());
    this.convolver.normalize = false;
    this.wetIn.connect(this.preDelay).connect(this.convolver).connect(this.wetOut);
    // Shimmer: the tail, an octave up, fed back into the reverb (cascading octaves).
    this.shifter = new OctaveShifter(ctx);
    const hp = this.node(ctx.createBiquadFilter());
    hp.type = 'highpass';
    hp.frequency.value = 400;
    const lp = this.node(ctx.createBiquadFilter());
    lp.type = 'lowpass';
    lp.frequency.value = 9000;
    this.shimmerGain = this.node(ctx.createGain());
    this.convolver.connect(this.shifter.input);
    this.shifter.output.connect(hp).connect(lp).connect(this.shimmerGain).connect(this.preDelay);
    this.init();
  }

  protected apply(key: string, v: number): void {
    if (key === 'preDelay') setSmooth(this.preDelay.delayTime, v / 1000, this.ctx);
    else if (key === 'shimmer') setSmooth(this.shimmerGain.gain, v * 0.62, this.ctx);
    else if (key === 'kind' || key === 'decay' || key === 'damping') this.scheduleImpulse();
  }

  private scheduleImpulse(): void {
    const build = () => {
      this.timer = null;
      const [l, r] = generateKeysImpulse(this.ctx.sampleRate, this.values.kind!, this.values.decay!, this.values.damping!);
      const buffer = this.ctx.createBuffer(2, l.length, this.ctx.sampleRate);
      buffer.copyToChannel(l, 0);
      buffer.copyToChannel(r, 1);
      this.convolver.buffer = buffer;
    };
    if (this.ctx instanceof OfflineAudioContext || !this.convolver.buffer) {
      if (this.timer) clearTimeout(this.timer);
      build();
    } else {
      if (this.timer) clearTimeout(this.timer);
      this.timer = setTimeout(build, 120);
    }
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.shifter.dispose();
    super.dispose();
  }
}

// ---------------------------------------------------------------- chorus / phaser / ensemble

const MAX_STAGES = 12;

class EnsembleEffect extends BaseEffect {
  private readonly lfo: OscillatorNode;
  private readonly lfo2: OscillatorNode;
  private readonly lfo3: OscillatorNode;
  private readonly modeGains: GainNode[] = [];
  private readonly chorusDepthL: GainNode;
  private readonly chorusDepthR: GainNode;
  private readonly ensembleDepths: { gain: GainNode; side: number }[] = [];
  private readonly phaserDepthL: GainNode;
  private readonly phaserDepthR: GainNode;
  private readonly stagesL: BiquadFilterNode[] = [];
  private readonly stagesR: BiquadFilterNode[] = [];
  private readonly tapL: GainNode[] = [];
  private readonly tapR: GainNode[] = [];
  private readonly fbL: GainNode;
  private readonly fbR: GainNode;

  constructor(ctx: BaseAudioContext, id: string) {
    super(ctx, id, KEYS_EFFECT_DEFINITIONS.ensemble);
    const stereo = this.node(stereoInput(ctx));
    const split = this.node(ctx.createChannelSplitter(2));
    const merge = this.node(ctx.createChannelMerger(2));
    this.wetIn.connect(stereo).connect(split);
    merge.connect(this.wetOut);
    this.lfo = this.source(ctx.createOscillator());
    this.lfo2 = this.source(ctx.createOscillator());
    this.lfo3 = this.source(ctx.createOscillator());
    for (let m = 0; m < 3; m++) {
      const l = this.node(ctx.createGain());
      const r = this.node(ctx.createGain());
      l.connect(merge, 0, 0);
      r.connect(merge, 0, 1);
      this.modeGains.push(l, r);
    }
    const [chorusL, chorusR, phaserL, phaserR, ensL, ensR] = this.modeGains as [GainNode, GainNode, GainNode, GainNode, GainNode, GainNode];

    // Chorus: one modulated delay per side; the right LFO is inverted by `spread`.
    this.chorusDepthL = this.node(ctx.createGain());
    this.chorusDepthR = this.node(ctx.createGain());
    for (const [side, out, depth] of [
      [0, chorusL, this.chorusDepthL],
      [1, chorusR, this.chorusDepthR],
    ] as const) {
      const d = this.node(ctx.createDelay(0.05));
      d.delayTime.value = 0.014;
      split.connect(d, side);
      d.connect(out);
      this.lfo.connect(depth).connect(d.delayTime);
    }

    // Ensemble: three delays per side, three LFOs at unrelated rates, phase-varied between sides.
    const lfos = [this.lfo, this.lfo2, this.lfo3];
    for (const [side, out] of [
      [0, ensL],
      [1, ensR],
    ] as const) {
      lfos.forEach((lfo, i) => {
        const d = this.node(ctx.createDelay(0.05));
        d.delayTime.value = 0.009 + i * 0.0045 + side * 0.002;
        const g = this.node(ctx.createGain());
        g.gain.value = 0.42;
        split.connect(d, side);
        d.connect(g).connect(out);
        const depth = this.node(ctx.createGain());
        lfo.connect(depth).connect(d.delayTime);
        this.ensembleDepths.push({ gain: depth, side: (i + side) % 2 === 0 ? 1 : -1 });
      });
    }

    // Phaser: up to 12 all-pass stages per side; a tap after each even stage picks the count.
    this.phaserDepthL = this.node(ctx.createGain());
    this.phaserDepthR = this.node(ctx.createGain());
    this.fbL = this.node(ctx.createGain());
    this.fbR = this.node(ctx.createGain());
    for (const [side, out, depth, stages, taps, fb] of [
      [0, phaserL, this.phaserDepthL, this.stagesL, this.tapL, this.fbL],
      [1, phaserR, this.phaserDepthR, this.stagesR, this.tapR, this.fbR],
    ] as const) {
      const head = this.node(ctx.createGain());
      split.connect(head, side);
      let node: AudioNode = head;
      const sum = this.node(ctx.createGain());
      for (let s = 0; s < MAX_STAGES; s++) {
        const ap = this.node(ctx.createBiquadFilter());
        ap.type = 'allpass';
        ap.frequency.value = 900;
        ap.Q.value = 0.6;
        node.connect(ap);
        this.lfo.connect(depth).connect(ap.frequency);
        stages.push(ap);
        node = ap;
        if ((s + 1) % 2 === 0) {
          const tap = this.node(ctx.createGain());
          tap.gain.value = 0;
          ap.connect(tap).connect(sum);
          taps.push(tap);
        }
      }
      sum.connect(out);
      sum.connect(fb).connect(head);
    }
    this.init();
  }

  private applyDepths(): void {
    const { depth = 0.5, spread = 0.8, rate = 0.5 } = this.values;
    const ctx = this.ctx;
    const rightSign = 1 - 2 * spread;
    setSmooth(this.chorusDepthL.gain, depth * 0.006, ctx);
    setSmooth(this.chorusDepthR.gain, depth * 0.006 * rightSign, ctx);
    for (const { gain, side } of this.ensembleDepths) setSmooth(gain.gain, depth * 0.0028 * (side > 0 ? 1 : rightSign), ctx);
    setSmooth(this.phaserDepthL.gain, depth * 750, ctx);
    setSmooth(this.phaserDepthR.gain, depth * 750 * rightSign, ctx);
    setSmooth(this.lfo.frequency, rate, ctx);
    setSmooth(this.lfo2.frequency, rate * 1.37, ctx);
    setSmooth(this.lfo3.frequency, rate * 0.71, ctx);
  }

  protected apply(key: string, v: number): void {
    const ctx = this.ctx;
    if (key === 'mode') this.modeGains.forEach((g, i) => setSmooth(g.gain, Math.floor(i / 2) === v ? (v === 1 ? 1 : 0.9) : 0, ctx));
    else if (key === 'stages') {
      const count = PHASER_STAGES[v] ?? 4;
      for (const taps of [this.tapL, this.tapR]) taps.forEach((t, i) => setSmooth(t.gain, (i + 1) * 2 === count ? 1 : 0, ctx));
    } else if (key === 'feedback') {
      setSmooth(this.fbL.gain, v * 0.85, ctx);
      setSmooth(this.fbR.gain, v * 0.85, ctx);
    } else if (key === 'depth' || key === 'spread' || key === 'rate') this.applyDepths();
  }
}

// ---------------------------------------------------------------- auto-wah / envelope filter

class EnvFilterEffect extends BaseEffect {
  private readonly filter: BiquadFilterNode;
  private readonly makeup: GainNode;
  private readonly smooth: BiquadFilterNode;
  private readonly amount: GainNode;

  constructor(ctx: BaseAudioContext, id: string) {
    super(ctx, id, KEYS_EFFECT_DEFINITIONS.envFilter);
    this.filter = this.node(ctx.createBiquadFilter());
    this.makeup = this.node(ctx.createGain());
    this.wetIn.connect(this.filter).connect(this.makeup).connect(this.wetOut);
    const rect = this.node(ctx.createWaveShaper());
    rect.curve = rectifierCurve();
    this.smooth = this.node(ctx.createBiquadFilter());
    this.smooth.type = 'lowpass';
    this.smooth.Q.value = 0.5;
    this.amount = this.node(ctx.createGain());
    this.wetIn.connect(rect).connect(this.smooth).connect(this.amount).connect(this.filter.frequency);
    this.init();
  }

  private applyAmount(): void {
    const { range = 0.6, sensitivity = 0.6, direction = 0, base = 350 } = this.values;
    // Envelope (≈0..0.5 for normal levels) × sensitivity → up to `range` × 9 kHz of sweep.
    const sweep = range * 9000 * sensitivity * 4 * (direction === 1 ? -1 : 1);
    setSmooth(this.amount.gain, direction === 1 ? Math.max(sweep, -base * 8) : sweep, this.ctx);
  }

  /** A band-pass passes a fraction of a broadband signal: make up roughly what it removes. */
  private applyMakeup(): void {
    const { mode = 1, resonance = 5 } = this.values;
    setSmooth(this.makeup.gain, mode === 1 ? Math.min(5, 1 + Math.sqrt(resonance) * 0.9) : 1, this.ctx);
  }

  protected apply(key: string, v: number): void {
    const ctx = this.ctx;
    switch (key) {
      case 'mode':
        this.filter.type = v === 0 ? 'lowpass' : v === 1 ? 'bandpass' : 'highpass';
        this.applyMakeup();
        break;
      case 'base':
        setSmooth(this.filter.frequency, this.values.direction === 1 ? v * 4 : v, ctx);
        this.applyAmount();
        break;
      case 'direction':
        setSmooth(this.filter.frequency, v === 1 ? this.values.base! * 4 : this.values.base!, ctx);
        this.applyAmount();
        break;
      case 'resonance':
        setSmooth(this.filter.Q, v, ctx);
        this.applyMakeup();
        break;
      case 'response':
        // Fast (40 Hz follower) .. slow (2 Hz).
        setSmooth(this.smooth.frequency, 40 * Math.pow(20, -v), ctx);
        break;
      case 'range':
      case 'sensitivity':
        this.applyAmount();
        break;
    }
  }
}

// ---------------------------------------------------------------- tremolo / auto-pan

/** LFO rate in Hz: free, or one cycle per note division at the clock tempo. */
export function tremoloRate(params: Record<string, number>, bpm: number): number {
  if (params.sync === 1) {
    const division = DELAY_DIVISIONS[Math.round(params.division ?? 5)] ?? DELAY_DIVISIONS[5]!;
    return 1 / ((division.beats * 60) / Math.max(20, bpm));
  }
  return params.rate ?? 4.5;
}

class TremoloEffect extends BaseEffect {
  private readonly lfo: OscillatorNode;
  private readonly gainL: GainNode;
  private readonly gainR: GainNode;
  private readonly depthL: GainNode;
  private readonly depthR: GainNode;

  constructor(ctx: BaseAudioContext, id: string) {
    super(ctx, id, KEYS_EFFECT_DEFINITIONS.tremolo);
    const stereo = this.node(stereoInput(ctx));
    const split = this.node(ctx.createChannelSplitter(2));
    const merge = this.node(ctx.createChannelMerger(2));
    this.gainL = this.node(ctx.createGain());
    this.gainR = this.node(ctx.createGain());
    this.wetIn.connect(stereo).connect(split);
    split.connect(this.gainL, 0).connect(merge, 0, 0);
    split.connect(this.gainR, 1).connect(merge, 0, 1);
    merge.connect(this.wetOut);
    this.lfo = this.source(ctx.createOscillator());
    this.depthL = this.node(ctx.createGain());
    this.depthR = this.node(ctx.createGain());
    this.lfo.connect(this.depthL).connect(this.gainL.gain);
    this.lfo.connect(this.depthR).connect(this.gainR.gain);
    this.init();
  }

  private applyDepth(): void {
    const { depth = 0.5, pan = 0 } = this.values;
    const half = depth / 2;
    setSmooth(this.gainL.gain, 1 - half, this.ctx);
    setSmooth(this.gainR.gain, 1 - half, this.ctx);
    setSmooth(this.depthL.gain, half, this.ctx);
    // pan 0: both sides together (tremolo); pan 1: opposite (auto-pan).
    setSmooth(this.depthR.gain, half * (1 - 2 * pan), this.ctx);
  }

  private applyRate(): void {
    setSmooth(this.lfo.frequency, tremoloRate(this.values, this.bpm), this.ctx);
  }

  protected onTempo(): void {
    this.applyRate();
  }

  protected apply(key: string, v: number): void {
    if (key === 'shape') this.lfo.type = v === 0 ? 'sine' : v === 1 ? 'triangle' : 'square';
    else if (key === 'depth' || key === 'pan') this.applyDepth();
    else this.applyRate();
  }
}

// ---------------------------------------------------------------- transient shaper / tilt / compressor

class ShaperEffect extends BaseEffect {
  private readonly attackGain: GainNode;
  private readonly sustainGain: GainNode;
  private readonly lowShelf: BiquadFilterNode;
  private readonly highShelf: BiquadFilterNode;
  private readonly comp: DynamicsCompressorNode;
  private readonly makeup: GainNode;

  constructor(ctx: BaseAudioContext, id: string) {
    super(ctx, id, KEYS_EFFECT_DEFINITIONS.shaper);
    const vca = this.node(ctx.createGain());
    vca.gain.value = 1;
    this.lowShelf = this.node(ctx.createBiquadFilter());
    this.lowShelf.type = 'lowshelf';
    this.lowShelf.frequency.value = 800;
    this.highShelf = this.node(ctx.createBiquadFilter());
    this.highShelf.type = 'highshelf';
    this.highShelf.frequency.value = 800;
    this.comp = this.node(ctx.createDynamicsCompressor());
    this.comp.knee.value = 6;
    this.comp.attack.value = 0.008;
    this.comp.release.value = 0.16;
    this.makeup = this.node(ctx.createGain());
    this.wetIn.connect(vca).connect(this.lowShelf).connect(this.highShelf).connect(this.comp).connect(this.makeup).connect(this.wetOut);

    // Detector: fast envelope − slow envelope is positive on attacks and negative while notes decay.
    const rect = this.node(ctx.createWaveShaper());
    rect.curve = rectifierCurve();
    const fast = this.node(ctx.createBiquadFilter());
    fast.type = 'lowpass';
    fast.frequency.value = 60;
    const slow = this.node(ctx.createBiquadFilter());
    slow.type = 'lowpass';
    slow.frequency.value = 5;
    const invert = this.node(ctx.createGain());
    invert.gain.value = -1;
    const diff = this.node(ctx.createGain());
    this.wetIn.connect(rect);
    rect.connect(fast).connect(diff);
    rect.connect(slow).connect(invert).connect(diff);
    const attackDetect = this.node(ctx.createWaveShaper());
    attackDetect.curve = halfWaveCurve(1, 4, 0.12);
    const sustainDetect = this.node(ctx.createWaveShaper());
    sustainDetect.curve = halfWaveCurve(-1, 4, 0.12);
    this.attackGain = this.node(ctx.createGain());
    this.sustainGain = this.node(ctx.createGain());
    diff.connect(attackDetect).connect(this.attackGain).connect(vca.gain);
    diff.connect(sustainDetect).connect(this.sustainGain).connect(vca.gain);
    this.init();
  }

  protected apply(key: string, v: number): void {
    const ctx = this.ctx;
    switch (key) {
      case 'attack':
        setSmooth(this.attackGain.gain, v * 7, ctx);
        break;
      case 'sustain':
        setSmooth(this.sustainGain.gain, v * 7, ctx);
        break;
      case 'tilt':
        setSmooth(this.lowShelf.gain, -v, ctx);
        setSmooth(this.highShelf.gain, v, ctx);
        break;
      case 'threshold':
        setSmooth(this.comp.threshold, v, ctx);
        break;
      case 'ratio':
        setSmooth(this.comp.ratio, v, ctx);
        break;
      case 'makeup':
        setSmooth(this.makeup.gain, Math.pow(10, v / 20), ctx);
        break;
    }
  }
}

export const KEYS_EFFECTS: Record<KeysEffectType, new (ctx: BaseAudioContext, id: string) => BaseEffect> = {
  tape: TapeEffect,
  keysVerb: KeysVerbEffect,
  ensemble: EnsembleEffect,
  envFilter: EnvFilterEffect,
  tremolo: TremoloEffect,
  shaper: ShaperEffect,
};
