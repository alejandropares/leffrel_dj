import { holdAt, type Instrument } from '../instrument';
import { cloneKit, FULL_DECAY, getSample, PAD_BASE_NOTE, PAD_COUNT, reversedBuffer, type DrumKitConfig, type PadConfig } from './kit';

interface Hit {
  pad: number;
  source: AudioBufferSourceNode;
  amp: GainNode;
}

type HitListener = (pad: number, velocity: number, time: number) => void;

/**
 * 16-pad one-shot sampler. Each hit: buffer source (pitch = playback rate,
 * optional reverse) → low-pass → decay envelope → pan → output. Pads in a
 * choke group cut each other (open / closed hats). Runs in realtime and
 * offline contexts.
 */
export class DrumSampler implements Instrument {
  readonly output: GainNode;
  private kit: DrumKitConfig;
  private readonly hits = new Set<Hit>();
  private readonly listeners = new Set<HitListener>();

  constructor(private readonly ctx: BaseAudioContext, kit: DrumKitConfig) {
    this.kit = cloneKit(kit);
    this.output = ctx.createGain();
  }

  setKit(kit: DrumKitConfig): void {
    this.kit = cloneKit(kit);
  }

  /** Called for every triggered pad (UI flashes); `time` is the scheduled AudioContext time. */
  onHit(listener: HitListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  trigger(pad: number, velocity = 110, time = this.ctx.currentTime): void {
    const config = this.kit.pads[pad];
    if (!config || config.muted) return;
    const sample = getSample(config.sampleId);
    if (!sample) return;
    const t = Math.max(time, this.ctx.currentTime);
    if (config.choke > 0) this.choke(config.choke, pad, t);
    this.play(pad, config, sample.buffer, velocity, t);
    this.listeners.forEach((l) => l(pad, velocity, t));
  }

  private play(pad: number, config: PadConfig, buffer: AudioBuffer, velocity: number, t: number): void {
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = config.reverse ? reversedBuffer(buffer) : buffer;
    const rate = Math.pow(2, config.pitch / 12);
    source.playbackRate.value = rate;
    let node: AudioNode = source;
    if (config.cutoff < 19000) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = config.cutoff;
      lp.Q.value = 0.7;
      node.connect(lp);
      node = lp;
    }
    const amp = ctx.createGain();
    const level = Math.pow(10, config.gainDb / 20) * Math.pow(Math.max(1, velocity) / 127, 1.4);
    amp.gain.setValueAtTime(level, t);
    const length = buffer.duration / rate;
    if (config.decay < FULL_DECAY && config.decay < length) {
      // Hold, then a fast exponential fade so short decays still keep the attack.
      amp.gain.setValueAtTime(level, t + config.decay * 0.5);
      amp.gain.setTargetAtTime(0, t + config.decay * 0.5, config.decay * 0.18);
      source.stop(t + config.decay * 1.6);
    }
    const pan = ctx.createStereoPanner();
    pan.pan.value = config.pan;
    node.connect(amp).connect(pan).connect(this.output);
    const hit: Hit = { pad, source, amp };
    this.hits.add(hit);
    source.onended = () => {
      this.hits.delete(hit);
      pan.disconnect();
    };
    source.start(t);
  }

  private choke(group: number, except: number, t: number): void {
    for (const hit of this.hits) {
      if (hit.pad === except || this.kit.pads[hit.pad]?.choke !== group) continue;
      holdAt(hit.amp.gain, t);
      hit.amp.gain.linearRampToValueAtTime(0, t + 0.006);
      try {
        hit.source.stop(t + 0.01);
      } catch {
        // already stopped
      }
    }
  }

  noteOn(pitch: number, velocity: number, time?: number): void {
    const pad = pitch - PAD_BASE_NOTE;
    if (pad >= 0 && pad < PAD_COUNT) this.trigger(pad, velocity, time);
  }

  /** One-shots ignore note-off (like a drum machine). */
  noteOff(): void {}

  allNotesOff(): void {}

  /** Cuts everything (stop button). */
  stopAll(time = this.ctx.currentTime): void {
    for (const hit of this.hits) {
      holdAt(hit.amp.gain, time);
      hit.amp.gain.linearRampToValueAtTime(0, time + 0.01);
      try {
        hit.source.stop(time + 0.02);
      } catch {
        // already stopped
      }
    }
  }

  dispose(): void {
    this.stopAll();
    this.listeners.clear();
    this.output.disconnect();
  }
}
