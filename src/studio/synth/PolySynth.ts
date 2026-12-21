import { createNoiseBuffer } from '@/engine/dsp';
import { holdAt, type Instrument } from '../instrument';
import { cloneParams, INIT_PATCH, midiToHz, unisonDetune, unisonPan, VoiceAllocator, type Adsr, type OscParams, type SynthParams } from './params';

const MIN_CUTOFF = 20;
const MAX_CUTOFF = 20000;
/** Filter envelope range at envAmount = ±1. */
const ENV_OCTAVES = 6;

interface Voice {
  id: number;
  pitch: number;
  velocity: number;
  oscillators: OscillatorNode[];
  /** Every osc whose frequency follows the played pitch, with its pitch ratio. */
  pitched: { osc: OscillatorNode; ratio: number }[];
  /** FM depth gains (Hz), scaled with the pitch. */
  fmGains: { gain: GainNode; ratio: number }[];
  sources: AudioScheduledSourceNode[];
  filters: BiquadFilterNode[];
  amp: GainNode;
  baseCutoff: number;
}

const clampCutoff = (hz: number) => Math.min(MAX_CUTOFF, Math.max(MIN_CUTOFF, hz));

/**
 * Polyphonic subtractive / FM synthesizer from native nodes, so it runs in
 * realtime and in an OfflineAudioContext (bounce, mixdown):
 *
 *   per voice: [osc1 + osc2 (+FM 2→1)] × unison (detune, stereo spread) + sub + noise
 *              → filter (12/24 dB, key-tracked, ADSR) → amp (ADSR × velocity)
 *   shared:    LFO (pitch / cutoff / amp / pan) → drive → stereo chorus → output
 *
 * Mono mode plays one legato voice with glide.
 */
export class PolySynth implements Instrument {
  readonly output: GainNode;
  private params: SynthParams;
  private readonly allocator: VoiceAllocator;
  private readonly voices = new Map<number, Voice>();
  private readonly bus: GainNode;
  private readonly tremolo: GainNode;
  private readonly lfo: OscillatorNode;
  private readonly lfoPitch: GainNode;
  private readonly lfoCutoff: GainNode;
  private readonly lfoAmp: GainNode;
  private readonly lfoPan: GainNode;
  private readonly panner: StereoPannerNode;
  private readonly drivePre: GainNode;
  private readonly shaper: WaveShaperNode;
  private readonly driveDry: GainNode;
  private readonly driveWet: GainNode;
  private readonly chorusWet: GainNode;
  private readonly chorusLfo: OscillatorNode;
  private readonly noiseBuffer: AudioBuffer;
  private lastPitch: number | null = null;
  /** Mono mode: held pitches in order. */
  private readonly monoStack: number[] = [];
  private shaperDrive = -1;
  /** Pitch bend in cents, fed to every oscillator's detune. */
  private readonly bend: ConstantSourceNode;

  constructor(private readonly ctx: BaseAudioContext, params: SynthParams = INIT_PATCH) {
    this.params = cloneParams(params);
    this.allocator = new VoiceAllocator(this.params.mono ? 1 : this.params.voices);
    this.noiseBuffer = createNoiseBuffer(ctx, 2);

    this.bus = ctx.createGain();
    this.tremolo = ctx.createGain();
    this.panner = ctx.createStereoPanner();
    this.output = ctx.createGain();

    // Shared LFO with one depth gain per destination.
    this.lfo = ctx.createOscillator();
    this.lfoPitch = ctx.createGain();
    this.lfoCutoff = ctx.createGain();
    this.lfoAmp = ctx.createGain();
    this.lfoPan = ctx.createGain();
    this.lfo.connect(this.lfoPitch);
    this.lfo.connect(this.lfoCutoff);
    this.lfo.connect(this.lfoAmp).connect(this.tremolo.gain);
    this.lfo.connect(this.lfoPan).connect(this.panner.pan);
    this.lfo.start();
    this.bend = ctx.createConstantSource();
    this.bend.offset.value = 0;
    this.bend.start();

    // Drive: parallel dry / shaped, so 0 is perfectly clean.
    this.drivePre = ctx.createGain();
    this.shaper = ctx.createWaveShaper();
    this.shaper.oversample = '2x';
    this.driveDry = ctx.createGain();
    this.driveWet = ctx.createGain();

    // Stereo chorus: two modulated delays, opposite LFO phase.
    const chorusIn = ctx.createGain();
    const delayL = ctx.createDelay(0.05);
    const delayR = ctx.createDelay(0.05);
    delayL.delayTime.value = 0.012;
    delayR.delayTime.value = 0.016;
    this.chorusLfo = ctx.createOscillator();
    this.chorusLfo.frequency.value = 0.6;
    const depthL = ctx.createGain();
    const depthR = ctx.createGain();
    depthL.gain.value = 0.003;
    depthR.gain.value = -0.003;
    this.chorusLfo.connect(depthL).connect(delayL.delayTime);
    this.chorusLfo.connect(depthR).connect(delayR.delayTime);
    this.chorusLfo.start();
    const merger = ctx.createChannelMerger(2);
    this.chorusWet = ctx.createGain();
    chorusIn.connect(delayL).connect(merger, 0, 0);
    chorusIn.connect(delayR).connect(merger, 0, 1);
    merger.connect(this.chorusWet).connect(this.output);

    // bus → tremolo → pan → drive → (output + chorus)
    this.bus.connect(this.tremolo).connect(this.panner);
    this.panner.connect(this.driveDry);
    this.panner.connect(this.drivePre).connect(this.shaper).connect(this.driveWet);
    for (const node of [this.driveDry, this.driveWet]) {
      node.connect(this.output);
      node.connect(chorusIn);
    }
    this.applyGlobal(0);
  }

  getParams(): SynthParams {
    return cloneParams(this.params);
  }

  /** New values reach new notes; filter, LFO, FX and level also update sounding notes. */
  setParams(params: SynthParams): void {
    this.params = cloneParams(params);
    this.allocator.limit = this.params.mono ? 1 : this.params.voices;
    this.applyGlobal(this.ctx.currentTime);
    const t = this.ctx.currentTime;
    for (const voice of this.voices.values()) {
      voice.baseCutoff = this.cutoffFor(voice.pitch);
      for (const filter of voice.filters) {
        filter.type = this.params.filter.type;
        filter.Q.setTargetAtTime(this.params.filter.resonance, t, 0.02);
      }
    }
  }

  private applyGlobal(t: number): void {
    const p = this.params;
    const depth = p.lfo.depth;
    this.lfo.type = p.lfo.wave;
    this.lfo.frequency.setTargetAtTime(p.lfo.rate, t, 0.01);
    this.lfoPitch.gain.setTargetAtTime(p.lfo.target === 'pitch' ? depth * 100 : 0, t, 0.01); // cents
    this.lfoCutoff.gain.setTargetAtTime(p.lfo.target === 'cutoff' ? depth * 3600 : 0, t, 0.01); // cents (3 oct)
    this.lfoAmp.gain.setTargetAtTime(p.lfo.target === 'amp' ? depth * 0.5 : 0, t, 0.01);
    this.tremolo.gain.setTargetAtTime(p.lfo.target === 'amp' ? 1 - depth * 0.5 : 1, t, 0.01);
    this.lfoPan.gain.setTargetAtTime(p.lfo.target === 'pan' ? depth : 0, t, 0.01);
    if (p.fx.drive !== this.shaperDrive) {
      this.shaperDrive = p.fx.drive;
      const k = 1 + p.fx.drive * 30;
      const curve = new Float32Array(2048);
      for (let i = 0; i < curve.length; i++) {
        const x = (i / (curve.length - 1)) * 2 - 1;
        curve[i] = Math.tanh(k * x) / Math.tanh(k);
      }
      this.shaper.curve = curve;
    }
    this.driveDry.gain.setTargetAtTime(1 - p.fx.drive, t, 0.01);
    this.driveWet.gain.setTargetAtTime(p.fx.drive * 0.7, t, 0.01);
    this.chorusWet.gain.setTargetAtTime(p.fx.chorus * 0.7, t, 0.01);
    this.output.gain.setTargetAtTime(Math.pow(10, p.gainDb / 20), t, 0.01);
  }

  private cutoffFor(pitch: number): number {
    const f = this.params.filter;
    // Key tracking around middle C.
    return clampCutoff(f.cutoff * Math.pow(midiToHz(pitch) / 261.63, f.keyTrack));
  }

  // ---------------------------------------------------------------- notes
  noteOn(pitch: number, velocity: number, time = this.ctx.currentTime): void {
    const t = Math.max(time, this.ctx.currentTime);
    const vel = Math.max(0.05, Math.min(1, velocity / 127));
    if (this.params.mono) {
      const held = [...this.voices.values()].find((v) => this.allocator.held().includes(v.id));
      const existing = this.monoStack.indexOf(pitch);
      if (existing >= 0) this.monoStack.splice(existing, 1);
      this.monoStack.push(pitch);
      if (held) {
        // Legato: glide the sounding voice, no retrigger.
        this.glideVoice(held, pitch, t);
        this.lastPitch = pitch;
        return;
      }
    }
    const { id, stop } = this.allocator.noteOn(pitch);
    stop.forEach((victim) => this.killVoice(victim, t));
    this.voices.set(id, this.startVoice(id, pitch, vel, t));
    this.lastPitch = pitch;
  }

  noteOff(pitch: number, time = this.ctx.currentTime): void {
    const t = Math.max(time, this.ctx.currentTime);
    if (this.params.mono) {
      const index = this.monoStack.lastIndexOf(pitch);
      if (index >= 0) this.monoStack.splice(index, 1);
      const voice = [...this.voices.values()].find((v) => this.allocator.held().includes(v.id));
      if (!voice) return;
      if (voice.pitch !== pitch) return; // released a note that isn't sounding
      const previous = this.monoStack.at(-1);
      if (previous !== undefined) {
        this.glideVoice(voice, previous, t);
        return;
      }
      this.allocator.noteOff(voice.pitch);
      this.releaseVoice(voice, t);
      return;
    }
    const id = this.allocator.noteOff(pitch);
    const voice = id === null ? undefined : this.voices.get(id);
    if (voice) this.releaseVoice(voice, t);
  }

  allNotesOff(time = this.ctx.currentTime): void {
    this.monoStack.length = 0;
    for (const voice of this.voices.values()) {
      if (this.allocator.held().includes(voice.id)) {
        this.allocator.noteOff(voice.pitch);
        this.releaseVoice(voice, Math.max(time, this.ctx.currentTime));
      }
    }
  }

  /** Pitch bend in cents for every sounding and future voice. */
  setBend(cents: number, time = this.ctx.currentTime): void {
    const t = Math.max(time, this.ctx.currentTime);
    this.bend.offset.cancelScheduledValues(t);
    this.bend.offset.setTargetAtTime(cents, t, 0.004);
  }

  dispose(): void {
    const t = this.ctx.currentTime;
    this.bend.stop();
    for (const id of [...this.voices.keys()]) this.killVoice(id, t);
    this.lfo.stop();
    this.chorusLfo.stop();
    this.output.disconnect();
  }

  get activeVoices(): number {
    return this.voices.size;
  }

  private oscRatio(osc: OscParams): number {
    return Math.pow(2, osc.octave + osc.semitone / 12);
  }

  private startVoice(id: number, pitch: number, velocity: number, t: number): Voice {
    const ctx = this.ctx;
    const p = this.params;
    const freq = midiToHz(pitch);
    const startFreq = p.glide > 0 && this.lastPitch !== null ? midiToHz(this.lastPitch) : freq;
    const mix = ctx.createGain();
    const voice: Voice = { id, pitch, velocity, oscillators: [], pitched: [], fmGains: [], sources: [], filters: [], amp: ctx.createGain(), baseCutoff: this.cutoffFor(pitch) };

    const setFreq = (param: AudioParam, ratio: number) => {
      param.setValueAtTime(startFreq * ratio, t);
      if (startFreq !== freq) param.exponentialRampToValueAtTime(freq * ratio, t + p.glide);
    };

    const n = Math.max(1, Math.min(7, Math.round(p.unison.voices)));
    const unisonGain = 1 / Math.sqrt(n);
    for (let u = 0; u < n; u++) {
      const cents = unisonDetune(u, n, p.unison.detune);
      const pan = ctx.createStereoPanner();
      pan.pan.value = unisonPan(u, n, p.unison.spread);
      const level = ctx.createGain();
      level.gain.value = unisonGain;
      level.connect(pan).connect(mix);
      const makeOsc = (osc: OscParams) => {
        const node = ctx.createOscillator();
        node.type = osc.wave;
        node.detune.value = osc.detune + cents;
        const ratio = this.oscRatio(osc);
        setFreq(node.frequency, ratio);
        this.lfoPitch.connect(node.detune);
        voice.oscillators.push(node);
        voice.pitched.push({ osc: node, ratio });
        return node;
      };
      const o1 = makeOsc(p.osc1);
      const g1 = ctx.createGain();
      g1.gain.value = p.osc1.level;
      o1.connect(g1).connect(level);
      if (p.osc2.level > 0 || p.fm > 0) {
        const o2 = makeOsc(p.osc2);
        if (p.osc2.level > 0) {
          const g2 = ctx.createGain();
          g2.gain.value = p.osc2.level;
          o2.connect(g2).connect(level);
        }
        if (p.fm > 0) {
          // Modulation index scales with the carrier frequency so the timbre stays constant across the keyboard.
          const fmGain = ctx.createGain();
          const ratio = this.oscRatio(p.osc1) * p.fm * 6;
          fmGain.gain.setValueAtTime(startFreq * ratio, t);
          if (startFreq !== freq) fmGain.gain.exponentialRampToValueAtTime(freq * ratio, t + p.glide);
          o2.connect(fmGain).connect(o1.frequency);
          voice.fmGains.push({ gain: fmGain, ratio });
        }
      }
    }
    if (p.sub > 0) {
      const sub = ctx.createOscillator();
      sub.type = 'sine';
      setFreq(sub.frequency, this.oscRatio(p.osc1) / 2);
      voice.pitched.push({ osc: sub, ratio: this.oscRatio(p.osc1) / 2 });
      const g = ctx.createGain();
      g.gain.value = p.sub;
      sub.connect(g).connect(mix);
      voice.oscillators.push(sub);
    }
    if (p.noise > 0) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;
      noise.loop = true;
      const g = ctx.createGain();
      g.gain.value = p.noise * 0.5;
      noise.connect(g).connect(mix);
      voice.sources.push(noise);
    }

    // Filter (two stages for 24 dB/oct)
    let node: AudioNode = mix;
    const stages = p.filter.slope === 24 ? 2 : 1;
    for (let s = 0; s < stages; s++) {
      const filter = ctx.createBiquadFilter();
      filter.type = p.filter.type;
      filter.Q.value = s === 0 ? p.filter.resonance : Math.min(p.filter.resonance, 0.7);
      this.lfoCutoff.connect(filter.detune);
      node.connect(filter);
      node = filter;
      voice.filters.push(filter);
    }
    node.connect(voice.amp).connect(this.bus);

    this.envelopeOn(voice, t);
    for (const osc of voice.oscillators) {
      this.bend.connect(osc.detune);
      osc.start(t);
    }
    for (const src of voice.sources) src.start(t);
    return voice;
  }

  private envelopeOn(voice: Voice, t: number): void {
    const p = this.params;
    const a: Adsr = p.ampEnv;
    const peak = voice.velocity;
    const gain = voice.amp.gain;
    gain.setValueAtTime(0, t);
    gain.linearRampToValueAtTime(peak, t + Math.max(0.001, a.attack));
    gain.setTargetAtTime(peak * a.sustain, t + Math.max(0.001, a.attack), Math.max(0.005, a.decay / 4));

    const f = p.filterEnv;
    const base = voice.baseCutoff;
    const amount = p.filter.envAmount * ENV_OCTAVES;
    const peakHz = clampCutoff(base * Math.pow(2, amount));
    const sustainHz = clampCutoff(base * Math.pow(2, amount * f.sustain));
    for (const filter of voice.filters) {
      filter.frequency.setValueAtTime(base, t);
      filter.frequency.exponentialRampToValueAtTime(peakHz, t + Math.max(0.001, f.attack));
      filter.frequency.setTargetAtTime(sustainHz, t + Math.max(0.001, f.attack), Math.max(0.005, f.decay / 4));
    }
  }

  private glideVoice(voice: Voice, pitch: number, t: number): void {
    const glide = Math.max(0.005, this.params.glide);
    const freq = midiToHz(pitch);
    for (const { osc, ratio } of voice.pitched) {
      holdAt(osc.frequency, t);
      osc.frequency.exponentialRampToValueAtTime(freq * ratio, t + glide);
    }
    for (const { gain, ratio } of voice.fmGains) {
      holdAt(gain.gain, t);
      gain.gain.exponentialRampToValueAtTime(freq * ratio, t + glide);
    }
    voice.pitch = pitch;
  }

  private releaseVoice(voice: Voice, t: number): void {
    const release = Math.max(0.005, this.params.ampEnv.release);
    holdAt(voice.amp.gain, t);
    voice.amp.gain.setTargetAtTime(0, t, release / 4);
    const fRelease = Math.max(0.005, this.params.filterEnv.release);
    for (const filter of voice.filters) {
      holdAt(filter.frequency, t);
      filter.frequency.setTargetAtTime(voice.baseCutoff, t, fRelease / 4);
    }
    const end = t + release * 1.6 + 0.05;
    for (const osc of voice.oscillators) osc.stop(end);
    for (const src of voice.sources) src.stop(end);
    const last = voice.oscillators[0] ?? voice.sources[0];
    if (last) last.onended = () => this.cleanup(voice.id);
  }

  /** Immediate (5 ms) stop for stolen / retriggered voices. */
  private killVoice(id: number, t: number): void {
    const voice = this.voices.get(id);
    if (!voice) return;
    holdAt(voice.amp.gain, t);
    voice.amp.gain.linearRampToValueAtTime(0, t + 0.005);
    for (const osc of voice.oscillators) osc.stop(t + 0.01);
    for (const src of voice.sources) src.stop(t + 0.01);
    this.voices.delete(id);
    this.allocator.free(id);
    setTimeout(() => voice.amp.disconnect(), 100);
  }

  private cleanup(id: number): void {
    const voice = this.voices.get(id);
    if (!voice) return;
    this.voices.delete(id);
    this.allocator.free(id);
    voice.amp.disconnect();
  }
}
