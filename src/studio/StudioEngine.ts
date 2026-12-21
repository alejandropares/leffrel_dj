import { AudioEngine } from '@/engine/AudioEngine';
import type { TransportSource } from '@/engine/MasterClock';
import { useDawStore } from '@/store/dawStore';
import { ensureDefaultKit } from './drums/kit';
import { ProjectGraph } from './graph';
import { beatsToSeconds, collectEvents, uid, type Beat, type Note, type Project } from './model';
import type { KeyboardEvent_ } from '@/midi/keyboardInput';
import { PianoEngine } from './keys/PianoEngine';
import { noteInput } from './NoteInput';

const LOOKAHEAD_S = 0.12;
const TICK_MS = 25;

/**
 * Maps elapsed beats since play to timeline beats, wrapping inside the loop
 * (pure; shared by the scheduler and the playhead so they always agree).
 */
export function wrapBeat(startBeat: Beat, elapsed: Beat, loop: { start: Beat; end: Beat } | null): Beat {
  const b = startBeat + elapsed;
  if (!loop || b < loop.end || startBeat >= loop.end) return b;
  const length = loop.end - loop.start;
  return loop.start + ((b - loop.end) % length);
}

/** The scheduling windows for elapsed beats [e0, e1): split at the loop end; `ongoing` after a wrap. */
export function windows(startBeat: Beat, e0: Beat, e1: Beat, loop: { start: Beat; end: Beat } | null): { e: Beat; from: Beat; to: Beat; ongoing: boolean }[] {
  const out: { e: Beat; from: Beat; to: Beat; ongoing: boolean }[] = [];
  let e = e0;
  let guard = 0;
  while (e < e1 - 1e-9 && guard++ < 64) {
    const from = wrapBeat(startBeat, e, loop);
    const span = loop ? Math.min(e1 - e, loop.end - from) : e1 - e;
    // At exactly the loop start after a wrap, clips that span it must start mid-clip.
    const wrapped = loop !== null && Math.abs(from - loop.start) < 1e-9 && e > 0;
    out.push({ e, from, to: from + span, ongoing: e === 0 || wrapped });
    e += span;
  }
  return out;
}

type Listener = () => void;

/**
 * The DAW's realtime side: one ProjectGraph on the shared AudioContext (into
 * the studio bus), a lookahead scheduler for clips / notes / metronome, loop
 * playback, live monitoring of the armed (or selected) instrument track and
 * MIDI recording.
 */
class StudioEngineImpl implements TransportSource {
  private graph: ProjectGraph | null = null;
  private project: Project | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private listeners = new Set<Listener>();

  playing = false;
  recording = false;
  /** Playhead when stopped. */
  cursor: Beat = 0;
  private startBeat: Beat = 0;
  private startTime = 0;
  private scheduledElapsed: Beat = 0;
  private loop: { start: Beat; end: Beat } | null = null;

  private recorded: Note[] = [];
  /** Notes being recorded: start, velocity, and whether the key is up but held by the sustain pedal. */
  private held = new Map<number, { start: Beat; velocity: number; released: boolean }>();
  private pedal = false;
  private recordTrackId: string | null = null;
  private unsubscribeNotes: (() => void) | null = null;
  /** Adding a recorded clip must not re-anchor playback. */
  private committing = false;

  private get ctx(): AudioContext {
    return AudioEngine.get().ctx;
  }

  /** Builds the graph on first use and follows the project store. */
  async init(): Promise<void> {
    if (this.graph) return;
    const engine = AudioEngine.get();
    await engine.init();
    await ensureDefaultKit(this.ctx.sampleRate);
    this.graph = new ProjectGraph(this.ctx, engine.studioBus);
    engine.clock.setTransport(this);
    this.apply(useDawStore.getState().project);
    useDawStore.subscribe((state) => this.apply(state.project));
  }

  getGraph(): ProjectGraph | null {
    return this.graph;
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    this.listeners.forEach((l) => l());
  }

  private apply(project: Project): void {
    const previous = this.project;
    this.project = project;
    this.graph?.sync(project);
    if (!this.playing || !previous || this.committing) return;
    // Arrangement edits re-anchor playback at the current position (a 5 ms crossfade).
    const arrangementChanged =
      previous.loop !== project.loop ||
      previous.tracks.length !== project.tracks.length ||
      previous.tracks.some((t, i) => t.clips !== project.tracks[i]?.clips || t.id !== project.tracks[i]?.id);
    if (arrangementChanged) this.relocate(this.positionAt(this.ctx.currentTime, previous.bpm));
    // A tempo-only change (typing a BPM, or a DJ tempo fader in Deck master mode) is seamless.
    else if (previous.bpm !== project.bpm) this.retime(previous.bpm, project.bpm);
  }

  /** Current playhead in beats (wrapped in the loop while playing). */
  position(): Beat {
    if (!this.playing || !this.project) return this.cursor;
    return this.positionAt(this.ctx.currentTime, this.project.bpm);
  }

  private positionAt(time: number, bpm: number): Beat {
    if (!this.playing) return this.cursor;
    const elapsed = Math.max(0, ((time - this.startTime) * bpm) / 60);
    return wrapBeat(this.startBeat, elapsed, this.loop);
  }

  /** TransportSource for the master clock: the beat at a context time, negative offsets during pre-roll. */
  beatAtTime(time: number): Beat {
    if (!this.playing || !this.project) return this.cursor;
    const elapsed = ((time - this.startTime) * this.project.bpm) / 60;
    return elapsed < 0 ? this.startBeat + elapsed : wrapBeat(this.startBeat, elapsed, this.loop);
  }

  /**
   * Re-anchors the running transport at a new tempo without stopping:
   * keeps the playhead where it is and continues scheduling from the same
   * beat, so nothing is skipped or played twice. Audio clips already
   * sounding keep their own speed (no time-stretch on DAW audio).
   */
  private retime(oldBpm: number, newBpm: number): void {
    const now = this.ctx.currentTime;
    const position = this.positionAt(now, oldBpm);
    const scheduledAhead = Math.max(0, this.scheduledElapsed - ((now - this.startTime) * oldBpm) / 60);
    this.startBeat = position;
    this.startTime = now;
    this.scheduledElapsed = scheduledAhead;
    void newBpm;
  }

  async play(from: Beat = this.cursor): Promise<void> {
    await this.init();
    await AudioEngine.get().resume();
    const project = this.project!;
    this.stopScheduling();
    this.graph!.stopAll();
    const loop = project.loop;
    this.loop = loop.enabled && loop.end > loop.start && from < loop.end ? { start: loop.start, end: loop.end } : null;
    this.startBeat = from;
    this.startTime = this.ctx.currentTime + 0.04 + this.phaseDelay(from, project.bpm, this.ctx.currentTime + 0.04);
    this.scheduledElapsed = 0;
    this.playing = true;
    this.tick();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    AudioEngine.get().clock.notifyTransport();
    this.emit();
  }

  stop(): void {
    if (!this.playing) {
      // Second stop: back to the start (or the loop start).
      this.cursor = this.project?.loop.enabled ? this.project.loop.start : 0;
      this.emit();
      return;
    }
    this.cursor = this.position();
    this.playing = false;
    this.stopScheduling();
    this.graph?.stopAll();
    if (this.recording) this.finishRecording();
    AudioEngine.get().clock.notifyTransport();
    this.emit();
  }

  toggle(): void {
    if (this.playing) this.stop();
    else void this.play();
  }

  seek(beat: Beat): void {
    const target = Math.max(0, beat);
    if (this.playing) this.relocate(target);
    else {
      this.cursor = target;
      this.emit();
    }
  }

  /**
   * Deck master mode: wait (less than one beat) so the DAW starts in phase
   * with the playing master deck's beatgrid.
   */
  private phaseDelay(from: Beat, bpm: number, startTime: number): number {
    const clock = AudioEngine.get().clock;
    if (clock.mode !== 'deck' || !clock.followingDeck || !clock.running) return 0;
    const frac = (x: number) => ((x % 1) + 1) % 1;
    const waitBeats = frac(frac(from) - frac(clock.beatAtTime(startTime)));
    return (waitBeats * 60) / bpm;
  }

  private relocate(beat: Beat): void {
    if (this.recording) this.finishRecording(true);
    this.cursor = beat;
    void this.play(beat);
  }

  private stopScheduling(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private tick(): void {
    const project = this.project;
    const graph = this.graph;
    if (!project || !graph || !this.playing) return;
    const spb = 60 / project.bpm;
    const horizon = (this.ctx.currentTime + LOOKAHEAD_S - this.startTime) / spb;
    if (horizon <= this.scheduledElapsed) return;
    for (const w of windows(this.startBeat, this.scheduledElapsed, horizon, this.loop)) {
      const windowTime = this.startTime + w.e * spb;
      const events = collectEvents(project, w.from, w.to, { ongoing: w.ongoing, until: this.loop?.end });
      for (const event of events) {
        if (event.type === 'audio') graph.schedule(event, windowTime + beatsToSeconds(event.at - w.from, project.bpm));
        else graph.schedule(event, windowTime + (event.on - w.from) * spb, windowTime + (event.off - w.from) * spb);
      }
      if (project.metronome) {
        for (let b = Math.ceil(w.from - 1e-9); b < w.to - 1e-9; b++) this.click(windowTime + (b - w.from) * spb, b % project.beatsPerBar === 0);
      }
    }
    this.scheduledElapsed = horizon;
  }

  private click(time: number, downbeat: boolean): void {
    const ctx = this.ctx;
    const osc = ctx.createOscillator();
    osc.frequency.value = downbeat ? 1760 : 1180;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0, time);
    gain.gain.linearRampToValueAtTime(downbeat ? 0.35 : 0.22, time + 0.001);
    gain.gain.exponentialRampToValueAtTime(0.001, time + 0.05);
    osc.connect(gain).connect(AudioEngine.get().studioBus);
    osc.start(time);
    osc.stop(time + 0.06);
  }

  // ---------------------------------------------------------------- live notes and recording

  /** Plays notes from the keyboard / MIDI on the armed track (else the selected instrument track). */
  enableMonitoring(computerKeyboard: boolean): () => void {
    this.unsubscribeNotes?.();
    const offNotes = noteInput.subscribe((pitch, velocity, on) => this.liveNote(pitch, velocity, on), { computerKeyboard });
    const offControls = noteInput.onControl((event) => this.liveControl(event));
    const off = () => {
      offNotes();
      offControls();
    };
    this.unsubscribeNotes = off;
    return () => {
      off();
      if (this.unsubscribeNotes === off) this.unsubscribeNotes = null;
    };
  }

  monitorTrackId(): string | null {
    const state = useDawStore.getState();
    const tracks = state.project.tracks;
    const armed = tracks.find((t) => t.armed && t.kind === 'instrument');
    if (armed) return armed.id;
    const selected = tracks.find((t) => t.id === state.selectedTrackId && t.kind === 'instrument');
    return selected?.id ?? null;
  }

  liveNote(pitch: number, velocity: number, on: boolean): void {
    const trackId = this.monitorTrackId();
    if (!trackId || !this.graph) return;
    const instrument = this.graph.instrument(trackId);
    if (!instrument) return;
    void AudioEngine.get().resume();
    if (on) instrument.noteOn(pitch, velocity);
    else instrument.noteOff(pitch);
    if (this.recording && this.playing && trackId === this.recordTrackId) {
      const beat = this.position();
      if (on) {
        this.closeNote(pitch, beat);
        this.held.set(pitch, { start: beat, velocity: velocity || 100, released: false });
      } else if (this.pedal) {
        const note = this.held.get(pitch);
        if (note) note.released = true;
      } else this.closeNote(pitch, beat);
    }
  }

  private closeNote(pitch: number, beat: Beat): void {
    const note = this.held.get(pitch);
    if (!note) return;
    this.held.delete(pitch);
    this.recorded.push({ id: uid('note'), pitch, start: note.start, length: Math.max(0.0625, beat - note.start), velocity: note.velocity });
  }

  /**
   * Pedal, bend, wheels and panic for the monitored track's instrument. On a
   * Keys track the PianoEngine plays them; while recording, the pedal is
   * baked into note lengths (clips store notes only).
   */
  liveControl(event: Exclude<KeyboardEvent_, { type: 'note' }>): void {
    const trackId = this.monitorTrackId();
    const instrument = trackId && this.graph ? this.graph.instrument(trackId) : null;
    if (event.type === 'allNotesOff') {
      instrument?.allNotesOff();
      if (instrument instanceof PianoEngine) instrument.panic();
      return;
    }
    if (event.type === 'sustain') {
      this.pedal = event.down;
      if (!event.down && this.recording && this.playing) {
        const beat = this.position();
        for (const [pitch, note] of [...this.held]) if (note.released) this.closeNote(pitch, beat);
      }
    }
    if (!(instrument instanceof PianoEngine)) return;
    if (event.type === 'sustain') instrument.sustain(event.down);
    else if (event.type === 'bend') instrument.setBend(event.value);
    else if (event.type === 'mod') instrument.setMod(event.value);
    else if (event.type === 'expression') instrument.setExpression(event.value);
  }

  /** Starts recording MIDI on the armed instrument track (arms the selected one if none is). */
  async record(): Promise<void> {
    const state = useDawStore.getState();
    let trackId = state.project.tracks.find((t) => t.armed && t.kind === 'instrument')?.id ?? null;
    if (!trackId) {
      const selected = state.project.tracks.find((t) => t.id === state.selectedTrackId && t.kind === 'instrument');
      trackId = selected?.id ?? state.addTrack('synth');
      state.patchTrack(trackId, { armed: true });
    }
    this.recordTrackId = trackId;
    this.recorded = [];
    this.held.clear();
    this.recording = true;
    if (!this.playing) await this.play();
    this.emit();
  }

  private finishRecording(keepRecording = false): void {
    const trackId = this.recordTrackId;
    const end = this.playing ? this.position() : this.cursor;
    for (const [pitch, note] of this.held) this.recorded.push({ id: uid('note'), pitch, start: note.start, length: Math.max(0.0625, end - note.start), velocity: note.velocity });
    this.held.clear();
    if (!keepRecording) this.recording = false;
    const notes = this.recorded;
    this.recorded = [];
    if (!trackId || notes.length === 0 || !this.project) return;
    const bar = this.project.beatsPerBar;
    this.committing = true;
    const first = Math.floor(Math.min(...notes.map((n) => n.start)) / bar) * bar;
    const last = Math.ceil(Math.max(...notes.map((n) => n.start + n.length)) / bar) * bar;
    useDawStore.getState().addMidiClip(
      trackId,
      first,
      Math.max(bar, last - first),
      notes.map((n) => ({ ...n, start: n.start - first })),
      'Recording',
    );
    this.committing = false;
    this.emit();
  }
}

export const StudioEngine = new StudioEngineImpl();
