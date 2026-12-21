import { holdAt, type Instrument } from '../instrument';
import { PolySynth } from '../synth/PolySynth';
import { midiHz, renderHammerThump, renderPedalNoise, renderReleaseNoise, renderResonanceIR, UNDAMPED_FROM, velocityLayer, zoneRoot, type ModelParams } from './models';
import { blendGains, clonePatch, type KeysLayer, type KeysPatch } from './patch';
import { getSampleSet, pickZone } from './sampleSets';
import { getZone, prewarm } from './zoneCache';

/**
 * Layered piano / keys instrument (Instrument interface, so it plays live,
 * on DAW tracks and in offline bounces):
 *
 *   layer A / B: model voices (multisample zone or procedural zone → velocity
 *                low-pass → amp envelope → key-position pan) or a PolySynth
 *   → A/B blend → sum → expression → volume → output
 *   sum → sympathetic / damper resonance (convolution with every string) ┘
 *   hammer thump, key-off noise and pedal noise from the mechanism       ┘
 *
 * Sustain pedal (CC 64) holds released notes; pitch bend and vibrato drive
 * one shared detune bus; brightness is a shared filter-detune bus.
 */

interface Voice {
  pitch: number;
  layer: 0 | 1;
  velocity: number;
  source: AudioBufferSourceNode;
  filter: BiquadFilterNode;
  amp: GainNode;
  pan: StereoPannerNode;
  /** Key is down. */
  held: boolean;
  /** Key released while the pedal was down. */
  sustained: boolean;
  released: boolean;
  started: number;
  model: ModelParams | null;
}

const resourceCache = new Map<number, { thump: AudioBuffer; release: AudioBuffer; pedal: AudioBuffer; resonance: AudioBuffer }>();

function mono(data: Float32Array<ArrayBuffer>, sampleRate: number): AudioBuffer {
  const b = new AudioBuffer({ length: data.length, numberOfChannels: 1, sampleRate });
  b.copyToChannel(data, 0);
  return b;
}

/** Mechanism noises and the string-resonance impulse, rendered once per sample rate. */
function resources(sampleRate: number) {
  let r = resourceCache.get(sampleRate);
  if (!r) {
    const [l, rr] = renderResonanceIR(sampleRate);
    const resonance = new AudioBuffer({ length: l.length, numberOfChannels: 2, sampleRate });
    resonance.copyToChannel(l, 0);
    resonance.copyToChannel(rr, 1);
    r = { thump: mono(renderHammerThump(sampleRate), sampleRate), release: mono(renderReleaseNoise(sampleRate), sampleRate), pedal: mono(renderPedalNoise(sampleRate), sampleRate), resonance };
    resourceCache.set(sampleRate, r);
  }
  return r;
}

const dbToGain = (db: number) => Math.pow(10, db / 20);

/** Damper release time for a model at a pitch (seconds, before the layer's release multiplier). */
export function releaseTime(model: ModelParams | null, pitch: number): number {
  if (!model) return 0.3;
  switch (model.kind) {
    case 'acoustic':
      // Bass dampers take longer to stop the heavier strings.
      return 0.09 + 0.32 * Math.max(0, 1 - (pitch - 21) / 70);
    case 'tine':
    case 'reed':
      return 0.14;
    case 'pluck':
      return 0.07;
    case 'fm':
      return 0.3;
    case 'glass':
      return 0.8;
  }
}

/** Voice level for a velocity: `dynamics` dB between velocity 1 and 127, scaled by the layer's sensitivity. */
export function velocityGain(velocity: number, dynamicsDb: number, sensitivity: number): number {
  const v = Math.min(1, Math.max(1, velocity) / 127);
  const db = -(1 - v) * dynamicsDb * Math.min(1, Math.max(0, sensitivity));
  return dbToGain(db);
}

export class PianoEngine implements Instrument {
  readonly output: GainNode;
  private patch: KeysPatch;
  private readonly sum: GainNode;
  private readonly layerBus: [GainNode, GainNode];
  private readonly expression: GainNode;
  private readonly resonanceSend: GainNode;
  private readonly noiseBus: GainNode;
  private readonly pitchBus: GainNode;
  private readonly bendSource: ConstantSourceNode;
  private readonly brightSource: ConstantSourceNode;
  private readonly vibrato: OscillatorNode;
  private readonly vibratoDepth: GainNode;
  private readonly convolver: ConvolverNode;
  private readonly res: ReturnType<typeof resources>;
  private voices: Voice[] = [];
  private synth: [PolySynth | null, PolySynth | null] = [null, null];
  /** Synth-layer notes whose key-up waits for the pedal. */
  private readonly synthSustained = new Set<number>();
  private readonly heldKeys = new Set<number>();
  private pedal = false;
  private mod = 0;
  private bend = 0;
  private disposed = false;

  constructor(private readonly ctx: BaseAudioContext, patch: KeysPatch) {
    this.patch = clonePatch(patch);
    this.res = resources(ctx.sampleRate);
    this.output = ctx.createGain();
    this.sum = ctx.createGain();
    this.expression = ctx.createGain();
    this.layerBus = [ctx.createGain(), ctx.createGain()];
    this.layerBus.forEach((b) => b.connect(this.sum));
    this.sum.connect(this.expression).connect(this.output);
    this.noiseBus = ctx.createGain();
    this.noiseBus.connect(this.expression);

    // Strings ringing in sympathy: the sum convolved with every string of the piano.
    this.resonanceSend = ctx.createGain();
    this.convolver = ctx.createConvolver();
    this.convolver.normalize = false;
    this.convolver.buffer = this.res.resonance;
    this.sum.connect(this.resonanceSend).connect(this.convolver).connect(this.expression);

    // Shared modulation buses (connected to every voice).
    this.pitchBus = ctx.createGain();
    this.bendSource = ctx.createConstantSource();
    this.bendSource.offset.value = 0;
    this.bendSource.connect(this.pitchBus);
    this.bendSource.start();
    this.vibrato = ctx.createOscillator();
    this.vibrato.frequency.value = 5.6;
    this.vibratoDepth = ctx.createGain();
    this.vibratoDepth.gain.value = 0;
    this.vibrato.connect(this.vibratoDepth).connect(this.pitchBus);
    this.vibrato.start();
    this.brightSource = ctx.createConstantSource();
    this.brightSource.start();

    this.applyPatch(true);
  }

  // ---------------------------------------------------------------- patch

  getPatch(): KeysPatch {
    return this.patch;
  }

  setPatch(patch: KeysPatch): void {
    const previous = this.patch;
    this.patch = clonePatch(patch);
    // A layer whose engine type changed restarts its synth (model voices just ring out).
    for (const i of [0, 1] as const) {
      const before = i === 0 ? previous.main : previous.layer;
      const after = this.layerConfig(i);
      if (before?.source.engine === 'synth' && after?.source.engine !== 'synth') {
        this.synth[i]?.allNotesOff();
        const s = this.synth[i];
        this.synth[i] = null;
        if (s) setTimeout(() => s.dispose(), 4000);
      }
    }
    this.applyPatch(false);
  }

  private layerConfig(i: 0 | 1): KeysLayer | null {
    return i === 0 ? this.patch.main : this.patch.layer;
  }

  private set(param: AudioParam, value: number, immediate: boolean): void {
    if (immediate || this.ctx instanceof OfflineAudioContext) param.value = value;
    else param.setTargetAtTime(value, this.ctx.currentTime, 0.02);
  }

  private applyPatch(immediate: boolean): void {
    const p = this.patch;
    const a = p.articulation;
    this.set(this.output.gain, dbToGain(p.volumeDb), immediate);
    this.applyBlend(immediate);
    this.set(this.resonanceSend.gain, this.resonanceLevel(), immediate);
    this.set(this.noiseBus.gain, 1, immediate);
    this.set(this.brightSource.offset, a.brightness * 2400 + (p.modTarget === 'brightness' ? this.mod * 3600 : 0), immediate);
    this.set(this.vibratoDepth.gain, p.modTarget === 'vibrato' ? this.mod * 35 : 0, immediate);
    for (const i of [0, 1] as const) {
      const layer = this.layerConfig(i);
      if (layer?.source.engine === 'synth') {
        if (!this.synth[i]) {
          const synth = new PolySynth(this.ctx, layer.source.synth);
          synth.output.connect(this.layerBus[i]);
          synth.setBend(this.bend * p.bendRange * 100);
          this.synth[i] = synth;
        } else this.synth[i]!.setParams(layer.source.synth);
      }
    }
    this.schedulePrewarm(immediate);
  }

  private prewarmTimer: ReturnType<typeof setTimeout> | null = null;

  /** Renders the patch's zones in the background (live contexts only; debounced while knobs move). */
  private schedulePrewarm(immediate: boolean): void {
    if (!(this.ctx instanceof AudioContext)) return;
    if (this.prewarmTimer) clearTimeout(this.prewarmTimer);
    const run = () => {
      this.prewarmTimer = null;
      for (const i of [0, 1] as const) {
        const layer = this.layerConfig(i);
        if (layer?.source.engine === 'model' && !getSampleSet(layer.source.sampleSetId)) prewarm(layer.source.model, this.ctx.sampleRate);
      }
    };
    if (immediate) run();
    else this.prewarmTimer = setTimeout(run, 350);
  }

  private applyBlend(immediate = false): void {
    const p = this.patch;
    const blend = p.modTarget === 'blend' ? Math.min(1, p.blend + this.mod * (1 - p.blend)) : p.blend;
    const [ga, gb] = p.layer ? blendGains(blend) : [1, 0];
    this.set(this.layerBus[0].gain, ga * dbToGain(p.main.levelDb), immediate);
    this.set(this.layerBus[1].gain, p.layer ? gb * dbToGain(p.layer.levelDb) : 0, immediate);
  }

  private resonanceLevel(): number {
    const a = this.patch.articulation;
    return a.sympathetic * 0.18 + (this.pedal ? a.damperResonance * 0.55 : 0);
  }

  // ---------------------------------------------------------------- notes

  noteOn(pitch: number, velocity: number, time = this.ctx.currentTime): void {
    if (this.disposed) return;
    const t = Math.max(time, this.ctx.currentTime);
    const vel = Math.min(127, Math.max(1, velocity));
    this.heldKeys.add(pitch);
    for (const i of [0, 1] as const) {
      const layer = this.layerConfig(i);
      if (!layer) continue;
      const note = pitch + layer.transpose;
      if (layer.source.engine === 'synth') {
        this.synthSustained.delete(note * 2 + i);
        const scaled = Math.round(127 * velocityGain(vel, 30, layer.velocitySens));
        this.synth[i]?.noteOn(note, Math.max(1, scaled), t);
      } else this.startVoice(i, pitch, note, vel, layer, t);
    }
    this.mechanism('thump', pitch, vel, t);
  }

  private startVoice(i: 0 | 1, pitch: number, note: number, velocity: number, layer: KeysLayer, t: number): void {
    if (layer.source.engine !== 'model') return;
    const ctx = this.ctx;
    const model = layer.source.model;
    const set = getSampleSet(layer.source.sampleSetId);
    let buffer: AudioBuffer | null;
    let root: number;
    const sample = set ? pickZone(set.zones, note, velocity) : null;
    if (sample) {
      buffer = sample.buffer;
      root = sample.root;
    } else {
      root = zoneRoot(note);
      buffer = getZone(model, root, velocityLayer(velocity), ctx.sampleRate);
    }
    if (!buffer) return;

    // Re-striking a note that is still ringing: the old voice is damped quickly (same string).
    for (const v of this.voices) if (v.pitch === pitch && v.layer === i && !v.released) this.releaseVoice(v, t, 0.06);
    this.enforcePolyphony(i, t);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = Math.pow(2, (note - root) / 12);
    source.detune.value = layer.tune;
    this.pitchBus.connect(source.detune);

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 0.6;
    // Within a velocity layer the timbre still follows velocity: open fully at 127.
    const v = velocity / 127;
    filter.frequency.value = Math.min(20000, Math.max(midiHz(note) * 4, 1100 * Math.pow(2, v * 4.3)));
    this.brightSource.connect(filter.detune);

    const amp = ctx.createGain();
    const level = velocityGain(velocity, this.patch.articulation.dynamics, layer.velocitySens);
    if (layer.attack > 0.002) {
      amp.gain.setValueAtTime(0, t);
      amp.gain.linearRampToValueAtTime(level, t + layer.attack);
    } else amp.gain.setValueAtTime(level, t);

    const pan = ctx.createStereoPanner();
    pan.pan.value = Math.max(-1, Math.min(1, ((pitch - 64) / 44) * this.patch.articulation.width));

    source.connect(filter).connect(amp).connect(pan).connect(this.layerBus[i]);
    source.start(t);
    const voice: Voice = { pitch, layer: i, velocity, source, filter, amp, pan, held: true, sustained: false, released: false, started: t, model: sample ? null : model };
    source.onended = () => this.cleanup(voice);
    this.voices.push(voice);
  }

  /** Steals the oldest released voice (or the oldest voice) beyond the polyphony limit. */
  private enforcePolyphony(layer: 0 | 1, t: number): void {
    const mine = this.voices.filter((v) => v.layer === layer && !v.released);
    const limit = Math.max(8, this.patch.polyphony);
    if (mine.length < limit) return;
    const victim = mine.find((v) => v.sustained || !v.held) ?? mine[0]!;
    this.releaseVoice(victim, t, 0.03);
  }

  noteOff(pitch: number, time = this.ctx.currentTime): void {
    const t = Math.max(time, this.ctx.currentTime);
    this.heldKeys.delete(pitch);
    for (const i of [0, 1] as const) {
      const layer = this.layerConfig(i);
      if (layer?.source.engine === 'synth') {
        const note = pitch + layer.transpose;
        if (this.pedal) this.synthSustained.add(note * 2 + i);
        else this.synth[i]?.noteOff(note, t);
      }
    }
    let released = false;
    for (const v of this.voices) {
      if (v.pitch !== pitch || !v.held) continue;
      v.held = false;
      if (this.pedal) v.sustained = true;
      else {
        this.releaseVoice(v, t);
        released = true;
      }
    }
    if (released) this.mechanism('release', pitch, 80, t);
  }

  private releaseVoice(v: Voice, t: number, fade?: number): void {
    if (v.released) return;
    v.released = true;
    v.sustained = false;
    const layer = this.layerConfig(v.layer);
    // Top-octave strings have no dampers: they ring on unless stolen.
    if (fade === undefined && v.model?.kind === 'acoustic' && v.pitch >= UNDAMPED_FROM) return;
    const time = fade ?? releaseTime(v.model, v.pitch) * (layer?.release ?? 1);
    holdAt(v.amp.gain, t);
    v.amp.gain.setTargetAtTime(0, t, Math.max(0.005, time / 4));
    try {
      v.source.stop(t + time * 1.6 + 0.02);
    } catch {
      // already stopped
    }
  }

  private cleanup(v: Voice): void {
    v.source.disconnect();
    v.filter.disconnect();
    v.amp.disconnect();
    v.pan.disconnect();
    const i = this.voices.indexOf(v);
    if (i >= 0) this.voices.splice(i, 1);
  }

  /** Hammer thump on note-on, damper / key noise on release, a whoosh when the pedal lifts the dampers. */
  private mechanism(kind: 'thump' | 'release' | 'pedal', pitch: number, velocity: number, t: number): void {
    const a = this.patch.articulation;
    const main = this.patch.main.source;
    const acoustic = main.engine === 'model' && (main.model.kind === 'acoustic' || main.model.kind === 'tine' || main.model.kind === 'reed' || main.model.kind === 'pluck');
    const v = velocity / 127;
    const amount = kind === 'thump' ? a.hammerNoise * Math.pow(v, 1.5) * 0.45 : kind === 'release' ? a.releaseNoise * 0.25 : a.damperResonance * 0.18;
    if (amount < 0.002 || (kind !== 'pedal' && !acoustic)) return;
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = kind === 'thump' ? this.res.thump : kind === 'release' ? this.res.release : this.res.pedal;
    source.playbackRate.value = kind === 'pedal' ? 1 : Math.pow(2, (pitch - 60) / 60);
    const gain = ctx.createGain();
    gain.gain.value = amount;
    const pan = ctx.createStereoPanner();
    pan.pan.value = kind === 'pedal' ? 0 : Math.max(-1, Math.min(1, ((pitch - 64) / 44) * a.width));
    source.connect(gain).connect(pan).connect(this.noiseBus);
    source.onended = () => {
      source.disconnect();
      gain.disconnect();
      pan.disconnect();
    };
    source.start(t);
  }

  // ---------------------------------------------------------------- controllers

  /** Sustain (damper) pedal, CC 64. */
  sustain(down: boolean, time = this.ctx.currentTime): void {
    const t = Math.max(time, this.ctx.currentTime);
    if (down === this.pedal) return;
    this.pedal = down;
    this.resonanceSend.gain.setTargetAtTime(this.resonanceLevel(), t, down ? 0.05 : 0.15);
    if (down) {
      this.mechanism('pedal', 60, 100, t);
      return;
    }
    for (const v of this.voices) if (v.sustained && !this.heldKeys.has(v.pitch)) this.releaseVoice(v, t);
    for (const key of this.synthSustained) {
      const layer = (key % 2) as 0 | 1;
      const note = (key - layer) / 2;
      const transpose = this.layerConfig(layer)?.transpose ?? 0;
      if (!this.heldKeys.has(note - transpose)) this.synth[layer]?.noteOff(note, t);
    }
    this.synthSustained.clear();
  }

  get sustainDown(): boolean {
    return this.pedal;
  }

  /** Pitch bend, −1..1 (scaled by the patch's bend range). */
  setBend(value: number, time = this.ctx.currentTime): void {
    this.bend = Math.max(-1, Math.min(1, value));
    const cents = this.bend * this.patch.bendRange * 100;
    const t = Math.max(time, this.ctx.currentTime);
    this.bendSource.offset.cancelScheduledValues(t);
    this.bendSource.offset.setTargetAtTime(cents, t, 0.004);
    this.synth.forEach((s) => s?.setBend(cents, t));
  }

  /** Mod wheel, 0..1, routed to the patch's mod target. */
  setMod(value: number): void {
    this.mod = Math.max(0, Math.min(1, value));
    const p = this.patch;
    this.set(this.vibratoDepth.gain, p.modTarget === 'vibrato' ? this.mod * 35 : 0, false);
    this.set(this.brightSource.offset, p.articulation.brightness * 2400 + (p.modTarget === 'brightness' ? this.mod * 3600 : 0), false);
    this.applyBlend();
  }

  /** Expression pedal / CC 11, 0..1. */
  setExpression(value: number, time = this.ctx.currentTime): void {
    const v = Math.max(0, Math.min(1, value));
    this.expression.gain.setTargetAtTime(v * v, Math.max(time, this.ctx.currentTime), 0.01);
  }

  /** Number of sounding voices (meters / tests). */
  get activeVoices(): number {
    return this.voices.filter((v) => !v.released).length;
  }

  allNotesOff(time = this.ctx.currentTime): void {
    const t = Math.max(time, this.ctx.currentTime);
    this.heldKeys.clear();
    this.pedal = false;
    this.synthSustained.clear();
    this.resonanceSend.gain.setTargetAtTime(this.resonanceLevel(), t, 0.05);
    for (const v of this.voices) this.releaseVoice(v, t, releaseTime(v.model, v.pitch));
    this.synth.forEach((s) => s?.allNotesOff(t));
  }

  /** Panic: everything silent within ~20 ms, controllers reset. */
  panic(): void {
    const t = this.ctx.currentTime;
    this.allNotesOff(t);
    for (const v of this.voices) {
      holdAt(v.amp.gain, t);
      v.amp.gain.setTargetAtTime(0, t, 0.004);
      try {
        v.source.stop(t + 0.03);
      } catch {
        // already stopped
      }
    }
    this.setBend(0, t);
    this.setMod(0);
    this.setExpression(1, t);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.prewarmTimer) clearTimeout(this.prewarmTimer);
    const t = this.ctx.currentTime;
    for (const v of [...this.voices]) {
      try {
        v.source.stop(t);
      } catch {
        // already stopped
      }
      this.cleanup(v);
    }
    this.synth.forEach((s) => s?.dispose());
    this.bendSource.stop();
    this.brightSource.stop();
    this.vibrato.stop();
    this.output.disconnect();
  }
}
