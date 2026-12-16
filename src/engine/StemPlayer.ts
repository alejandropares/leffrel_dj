import { DECK_PROCESSOR, MAX_STEMS, type DeckCommand, type DeckEvent } from './worklets/protocol';
import type { StemSource } from './types';

/**
 * Main-thread handle for one `deck-player` AudioWorklet: loads phase-aligned
 * stems, drives transport, and extrapolates the play position between the
 * processor's ~11 ms position reports so 60+ FPS waveforms scroll smoothly.
 *
 * The node has two stereo outputs (FX part / rest); `connect()` sums both
 * into a destination for callers that don't need the split.
 */
export class StemPlayer {
  readonly node: AudioWorkletNode;
  private lastReport = { position: 0, slipPosition: 0, playing: false, rate: 0, contextTime: 0 };
  private durationSeconds = 0;
  private readonly endedListeners = new Set<() => void>();

  constructor(private readonly ctx: AudioContext) {
    this.node = new AudioWorkletNode(ctx, DECK_PROCESSOR, {
      numberOfInputs: 0,
      numberOfOutputs: 2,
      outputChannelCount: [2, 2],
    });
    this.node.port.onmessage = (event: MessageEvent<DeckEvent>) => {
      const message = event.data;
      if (message.type === 'position') {
        this.lastReport = message;
      } else if (message.type === 'ended') {
        this.lastReport = { ...this.lastReport, playing: false, rate: 0 };
        this.endedListeners.forEach((listener) => listener());
      } else if (message.type === 'loaded') {
        this.durationSeconds = message.duration;
      }
    };
  }

  /** Connects both outputs (part + rest) to one destination. */
  connect(destination: AudioNode): void {
    this.node.connect(destination, 0);
    this.node.connect(destination, 1);
  }

  send(command: DeckCommand, transfer: Transferable[] = []): void {
    this.node.port.postMessage(command, transfer);
  }

  get duration(): number {
    return this.durationSeconds;
  }

  get playing(): boolean {
    return this.lastReport.playing;
  }

  onEnded(listener: () => void): () => void {
    this.endedListeners.add(listener);
    return () => this.endedListeners.delete(listener);
  }

  private extrapolate(position: number): number {
    const { rate, contextTime } = this.lastReport;
    const elapsed = Math.max(0, this.ctx.currentTime - contextTime);
    // Never extrapolate further than ~2 report intervals to avoid overshoot on stops.
    return Math.max(0, Math.min(this.durationSeconds, position + rate * Math.min(elapsed, 0.05)));
  }

  /** Position in seconds, extrapolated to "now" using the last reported rate. */
  getPosition(): number {
    return this.extrapolate(this.lastReport.position);
  }

  /** Shadow (slip) playhead in seconds. */
  getSlipPosition(): number {
    return this.lastReport.slipPosition;
  }

  /**
   * Loads stems (all must share length and sample rate). Channel data is
   * copied before transfer so the caller's AudioBuffers remain usable.
   */
  load(stems: StemSource[], gains: number[]): void {
    if (stems.length === 0) throw new Error('No stems to load');
    if (stems.length > MAX_STEMS) throw new Error(`A deck holds at most ${MAX_STEMS} stems`);
    const sampleRate = stems[0]!.buffer.sampleRate;
    const length = Math.max(...stems.map((s) => s.buffer.length));
    const transfer: Transferable[] = [];
    const data = stems.map(({ buffer }) => {
      if (buffer.sampleRate !== sampleRate) throw new Error('All stems must share one sample rate');
      const left = new Float32Array(length);
      const right = new Float32Array(length);
      left.set(buffer.getChannelData(0));
      right.set(buffer.getChannelData(buffer.numberOfChannels > 1 ? 1 : 0));
      transfer.push(left.buffer, right.buffer);
      return [left, right];
    });
    this.durationSeconds = length / sampleRate;
    this.lastReport = { position: 0, slipPosition: 0, playing: false, rate: 0, contextTime: this.ctx.currentTime };
    this.send({ type: 'load', stems: data, sampleRate, gains }, transfer);
  }

  unload(): void {
    this.durationSeconds = 0;
    this.lastReport = { position: 0, slipPosition: 0, playing: false, rate: 0, contextTime: this.ctx.currentTime };
    this.send({ type: 'unload' });
  }

  play(): void {
    this.send({ type: 'play' });
  }

  pause(): void {
    this.send({ type: 'pause' });
  }

  seek(seconds: number): void {
    this.lastReport = { ...this.lastReport, position: seconds, contextTime: this.ctx.currentTime };
    this.send({ type: 'seek', position: seconds });
  }

  setStemGain(index: number, gain: number): void {
    this.send({ type: 'stem-gain', index, gain });
  }

  dispose(): void {
    this.node.port.onmessage = null;
    this.node.disconnect();
  }
}
