import { AudioEngine } from '@/engine/AudioEngine';
import { MeterTap } from '@/engine/MeterTap';
import { RECORDER_PROCESSOR, type RecorderMessage } from '@/engine/worklets/protocol';
import { JitterBuffer, keyboardInput } from '@/midi/keyboardInput';
import { useAppStore } from '@/store/appStore';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import { useKeysStore } from '@/store/keysStore';
import { EffectChain } from '../fx/EffectChain';
import { noteInput, type NoteInfo } from '../NoteInput';
import { PianoEngine } from './PianoEngine';

/** A note or pedal event as it was played, at the context time it sounded. */
export type PerformanceEvent = { kind: 'note'; pitch: number; velocity: number; on: boolean; time: number } | { kind: 'pedal'; down: boolean; time: number };

/**
 * The Keys studio's live instrument: hardware / on-screen notes →
 * PianoEngine → Piano FX chain → recorder tap → monitor → studio bus
 * (master). Notes can be scheduled at their MIDI timestamps ("stable"
 * timing) or played immediately ("direct", lowest latency).
 */
class KeysRackImpl {
  engine: PianoEngine | null = null;
  meter: MeterTap | null = null;
  private chain: EffectChain | null = null;
  private recorder: AudioWorkletNode | null = null;
  private monitor: GainNode | null = null;
  private readonly jitter = new JitterBuffer();
  private readonly listeners = new Set<(e: PerformanceEvent) => void>();
  private readonly held = new Set<number>();
  private initPromise: Promise<void> | null = null;
  private chunks: { left: Float32Array; right: Float32Array }[] = [];
  private pendingStop: ((m: { startFrame: number; frames: number }) => void) | null = null;

  init(): Promise<void> {
    this.initPromise ??= this.build();
    return this.initPromise;
  }

  private async build(): Promise<void> {
    const audio = AudioEngine.get();
    await audio.init();
    const ctx = audio.ctx;
    const state = useKeysStore.getState();
    this.engine = new PianoEngine(ctx, state.patch);
    const fxIn = ctx.createGain();
    const fxOut = ctx.createGain();
    this.engine.output.connect(fxIn);
    this.chain = new EffectChain(ctx, fxIn, fxOut);
    this.chain.set(state.chain, audio.clock.bpm);
    this.recorder = new AudioWorkletNode(ctx, RECORDER_PROCESSOR, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2] });
    this.recorder.port.onmessage = (event: MessageEvent<RecorderMessage>) => {
      const m = event.data;
      if (m.type === 'chunk') this.chunks.push({ left: m.left, right: m.right });
      else this.pendingStop?.(m);
    };
    this.monitor = ctx.createGain();
    fxOut.connect(this.recorder).connect(this.monitor).connect(audio.studioBus);
    this.meter = new MeterTap(ctx);
    this.monitor.connect(this.meter.input);

    useKeysStore.subscribe((s, prev) => {
      if (s.patch !== prev.patch) this.engine?.setPatch(s.patch);
      if (s.chain !== prev.chain) this.chain?.set(s.chain, audio.clock.bpm);
      if (s.monitor !== prev.monitor && s.monitor === 'off') this.allNotesOff();
    });
    audio.clock.onTempo((bpm) => this.chain?.setTempo(bpm));
    noteInput.subscribe((pitch, velocity, on, info) => this.onNote(pitch, velocity, on, info));
    noteInput.onControl((event, timestamp) => {
      if (event.type === 'allNotesOff') return this.panic();
      if (!this.active()) return;
      const t = this.timeFor({ source: 'midi', timestamp });
      if (event.type === 'sustain') {
        this.engine?.sustain(event.down, t);
        this.emit({ kind: 'pedal', down: event.down, time: t });
      } else if (event.type === 'bend') this.engine?.setBend(event.value, t);
      else if (event.type === 'mod') this.engine?.setMod(event.value);
      else if (event.type === 'expression') this.engine?.setExpression(event.value, t);
    });
  }

  /** Whether played notes reach the keys engine right now. */
  active(): boolean {
    const { monitor } = useKeysStore.getState();
    if (monitor === 'always') return true;
    if (monitor === 'off') return false;
    return useAppStore.getState().workspace === 'instruments' && useInstrumentsStore.getState().tab === 'keys';
  }

  /** Context time for an input event: now ("direct"), or its timestamp plus a constant latency ("stable"). */
  timeFor(info: NoteInfo): number {
    const ctx = AudioEngine.get().ctx;
    if (info.source !== 'midi' || keyboardInput.settings.timing !== 'stable' || info.timestamp === undefined) return ctx.currentTime;
    const stamp = ctx.getOutputTimestamp?.();
    if (!stamp?.performanceTime || stamp.contextTime === undefined) return ctx.currentTime;
    const mapped = stamp.contextTime + (info.timestamp - stamp.performanceTime) / 1000;
    return this.jitter.schedule(mapped, ctx.currentTime);
  }

  get stableLatencyMs(): number {
    return this.jitter.current * 1000;
  }

  private onNote(pitch: number, velocity: number, on: boolean, info: NoteInfo): void {
    if (!this.engine) return;
    // A key released after monitoring turned off still has to stop.
    if (!this.active() && !(!on && this.held.has(pitch))) return;
    void AudioEngine.get().resume();
    const t = this.timeFor(info);
    if (on) {
      this.held.add(pitch);
      this.engine.noteOn(pitch, velocity, t);
    } else {
      this.held.delete(pitch);
      this.engine.noteOff(pitch, t);
    }
    this.emit({ kind: 'note', pitch, velocity, on, time: t });
  }

  /** Plays a note directly (on-screen keyboard inside the studio, tests). */
  play(pitch: number, velocity: number, on: boolean): void {
    this.onNote(pitch, velocity, on, { source: 'ui' });
  }

  sustain(down: boolean): void {
    const t = AudioEngine.get().ctx.currentTime;
    this.engine?.sustain(down, t);
    this.emit({ kind: 'pedal', down, time: t });
  }

  onPerformance(listener: (e: PerformanceEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(e: PerformanceEvent): void {
    this.listeners.forEach((l) => l(e));
  }

  allNotesOff(): void {
    for (const pitch of this.held) this.emit({ kind: 'note', pitch, velocity: 0, on: false, time: AudioEngine.get().ctx.currentTime });
    this.held.clear();
    this.engine?.allNotesOff();
  }

  panic(): void {
    this.held.clear();
    this.engine?.panic();
    this.emit({ kind: 'pedal', down: false, time: AudioEngine.get().ctx.currentTime });
  }

  // ---------------------------------------------------------------- audio capture (post-FX)

  get recording(): boolean {
    return this.pendingStop !== null || this.chunks.length > 0;
  }

  startRecording(at: number): void {
    this.chunks = [];
    this.recorder?.port.postMessage({ type: 'start', at });
  }

  /** Stops at `at` and returns the recording (start time = the context time of its first frame). */
  stopRecording(at: number): Promise<{ buffer: AudioBuffer; startTime: number } | null> {
    const recorder = this.recorder;
    if (!recorder) return Promise.resolve(null);
    const ctx = AudioEngine.get().ctx;
    return new Promise((resolve) => {
      const timeout = setTimeout(() => finish({ startFrame: Math.round(at * ctx.sampleRate), frames: this.chunks.reduce((n, c) => n + c.left.length, 0) }), Math.max(500, (at - ctx.currentTime) * 1000 + 500));
      const finish = (m: { startFrame: number; frames: number }) => {
        clearTimeout(timeout);
        this.pendingStop = null;
        const frames = this.chunks.reduce((n, c) => n + c.left.length, 0);
        if (frames === 0) {
          this.chunks = [];
          resolve(null);
          return;
        }
        const buffer = new AudioBuffer({ length: frames, numberOfChannels: 2, sampleRate: ctx.sampleRate });
        let offset = 0;
        for (const c of this.chunks) {
          buffer.copyToChannel(c.left as Float32Array<ArrayBuffer>, 0, offset);
          buffer.copyToChannel(c.right as Float32Array<ArrayBuffer>, 1, offset);
          offset += c.left.length;
        }
        this.chunks = [];
        resolve({ buffer, startTime: m.startFrame / ctx.sampleRate });
      };
      this.pendingStop = finish;
      recorder.port.postMessage({ type: 'stop', at });
    });
  }
}

export const KeysRack = new KeysRackImpl();
