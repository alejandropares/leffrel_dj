import { rampParam } from './dsp';

export const SAMPLER_SLOTS = 16;

export interface SamplerSlot {
  name: string;
  buffer: AudioBuffer;
}

/**
 * One-shot sampler bank shared by the DJ pads (FLX4: deck 1 pads = slots
 * 1-8, deck 2 pads = 9-16) and the "Bounce to sampler" action. Retriggering
 * a playing slot restarts it, like the hardware.
 */
export class Sampler {
  readonly output: GainNode;
  private readonly slots: (SamplerSlot | null)[] = Array.from({ length: SAMPLER_SLOTS }, () => null);
  private readonly voices = new Map<number, { source: AudioBufferSourceNode; gain: GainNode }>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly ctx: AudioContext) {
    this.output = ctx.createGain();
  }

  getSlots(): readonly (SamplerSlot | null)[] {
    return this.slots;
  }

  isPlaying(slot: number): boolean {
    return this.voices.has(slot);
  }

  load(slot: number, sample: SamplerSlot): void {
    if (slot < 0 || slot >= SAMPLER_SLOTS) return;
    this.stop(slot);
    this.slots[slot] = sample;
    this.emit();
  }

  clear(slot: number): void {
    this.stop(slot);
    this.slots[slot] = null;
    this.emit();
  }

  trigger(slot: number): boolean {
    const sample = this.slots[slot];
    if (!sample) return false;
    this.stop(slot);
    const source = this.ctx.createBufferSource();
    source.buffer = sample.buffer;
    const gain = this.ctx.createGain();
    source.connect(gain).connect(this.output);
    source.onended = () => {
      if (this.voices.get(slot)?.source === source) {
        this.voices.delete(slot);
        this.emit();
      }
    };
    source.start();
    this.voices.set(slot, { source, gain });
    this.emit();
    return true;
  }

  stop(slot: number): void {
    const voice = this.voices.get(slot);
    if (!voice) return;
    this.voices.delete(slot);
    rampParam(voice.gain.gain, 0, this.ctx, 0.01);
    voice.source.stop(this.ctx.currentTime + 0.03);
    this.emit();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    this.listeners.forEach((l) => l());
  }
}
