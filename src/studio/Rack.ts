import { AudioEngine } from '@/engine/AudioEngine';
import { MeterTap } from '@/engine/MeterTap';
import { useDawStore } from '@/store/dawStore';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import { DrumSampler } from './drums/DrumSampler';
import { ensureDefaultKit, PAD_COUNT } from './drums/kit';
import { patternToNotes, STEP_BEATS, stepTime } from './drums/pattern';
import { defaultMixer, emptyProject, uid, type Project } from './model';
import { renderProject } from './render';
import { PolySynth } from './synth/PolySynth';

const LOOKAHEAD_S = 0.1;
const TICK_MS = 25;

/**
 * The Instruments workspace's live rack: one PolySynth and one DrumSampler
 * on the shared AudioContext, and a step sequencer (lookahead scheduled,
 * swing, tempo from the DAW project so both stay in time).
 */
class RackImpl {
  synth: PolySynth | null = null;
  drums: DrumSampler | null = null;
  meter: MeterTap | null = null;
  private output: GainNode | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private startTime = 0;
  private nextStep = 0;
  private listeners = new Set<() => void>();
  playing = false;

  async init(): Promise<void> {
    if (this.synth) return;
    const engine = AudioEngine.get();
    await engine.init();
    await ensureDefaultKit(engine.ctx.sampleRate);
    const state = useInstrumentsStore.getState();
    this.output = engine.ctx.createGain();
    this.output.connect(engine.studioBus);
    this.meter = new MeterTap(engine.ctx);
    this.output.connect(this.meter.input);
    this.synth = new PolySynth(engine.ctx, state.synth);
    this.drums = new DrumSampler(engine.ctx, state.kit);
    this.synth.output.connect(this.output);
    this.drums.output.connect(this.output);
    useInstrumentsStore.subscribe((s, prev) => {
      if (s.synth !== prev.synth) this.synth?.setParams(s.synth);
      if (s.kit !== prev.kit) this.drums?.setKit(s.kit);
    });
    this.emit();
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    this.listeners.forEach((l) => l());
  }

  private get bpm(): number {
    return useDawStore.getState().project.bpm;
  }

  // ---------------------------------------------------------------- sequencer
  start(): void {
    if (this.playing || !this.drums) return;
    const ctx = AudioEngine.get().ctx;
    void AudioEngine.get().resume();
    this.startTime = ctx.currentTime + 0.05;
    this.nextStep = 0;
    this.playing = true;
    this.tick();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.emit();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.playing = false;
    this.emit();
  }

  /** Step currently heard (for the running light), or −1. */
  currentStep(): number {
    if (!this.playing) return -1;
    const ctx = AudioEngine.get().ctx;
    const pattern = useInstrumentsStore.getState().pattern;
    const elapsedSteps = Math.floor(((ctx.currentTime - this.startTime) * this.bpm) / 60 / STEP_BEATS);
    return elapsedSteps < 0 ? -1 : elapsedSteps % pattern.steps;
  }

  private tick(): void {
    const drums = this.drums;
    if (!drums) return;
    const ctx = AudioEngine.get().ctx;
    const { pattern } = useInstrumentsStore.getState();
    const spb = 60 / this.bpm;
    const horizon = ctx.currentTime + LOOKAHEAD_S;
    for (;;) {
      const bar = Math.floor(this.nextStep / pattern.steps);
      const step = this.nextStep % pattern.steps;
      const time = this.startTime + (bar * pattern.steps * STEP_BEATS + stepTime(step, pattern.swing)) * spb;
      if (time > horizon) break;
      for (let pad = 0; pad < PAD_COUNT; pad++) {
        const velocity = pattern.grid[pad]?.[step] ?? 0;
        if (velocity > 0) drums.trigger(pad, velocity, time);
      }
      this.nextStep++;
    }
  }

  // ---------------------------------------------------------------- bounce
  /** Renders the drum pattern (dry, `bars` bars) to audio. */
  async bounceDrums(bars = 1): Promise<AudioBuffer> {
    const { pattern, kit } = useInstrumentsStore.getState();
    const base = emptyProject();
    const beats = pattern.steps * STEP_BEATS;
    const repeats = Math.max(1, Math.round((bars * base.beatsPerBar) / beats));
    const project: Project = {
      ...base,
      bpm: this.bpm,
      tracks: [
        {
          id: 'bounce',
          name: 'Drums',
          color: '#fff',
          kind: 'instrument',
          instrument: { type: 'drums', kit },
          clips: [{ kind: 'midi', id: uid('clip'), name: 'Beat', start: 0, length: beats * repeats, notes: patternToNotes(pattern, repeats) }],
          mixer: defaultMixer(),
          armed: false,
        },
      ],
    };
    // Exactly the loop length, so the bounce loops seamlessly on a sampler pad.
    return renderProject(project, { from: 0, to: beats * repeats, returns: false, tail: 0, sampleRate: AudioEngine.get().ctx.sampleRate });
  }
}

export const Rack = new RackImpl();
