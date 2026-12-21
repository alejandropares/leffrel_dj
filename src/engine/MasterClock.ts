import type { Deck } from './Deck';
import type { DeckIndex } from './types';

type BeatListener = (beat: number, contextTime: number) => void;
type TempoListener = (bpm: number) => void;

const TICK_MS = 20;

/**
 * Who drives the global tempo:
 * - 'daw'  — the DAW project tempo; SYNCed decks follow it (time-stretched with
 *            key lock) and lock their phase to the DAW playhead.
 * - 'deck' — the master deck (auto-picked, or a fixed deck); its tempo fader and
 *            pitch bends drive the DAW tempo, the step sequencer and synced FX.
 * - 'free' — decks and DAW run independently (the clock follows the decks only).
 */
export type ClockMode = 'daw' | 'deck' | 'free';
export type DeckMasterSelection = 'auto' | DeckIndex;

/** The DAW transport as the clock sees it. Positions in beats. */
export interface TransportSource {
  readonly playing: boolean;
  /** Beat at a context time (may be slightly before the start beat during pre-roll). */
  beatAtTime(contextTime: number): number;
}

export interface ClockStatus {
  mode: ClockMode;
  selection: DeckMasterSelection;
  bpm: number;
  beat: number;
  running: boolean;
  /** "DAW", "Deck 2" or "Internal". */
  source: string;
  masterDeck: DeckIndex | null;
}

/**
 * The single source of truth for tempo and beat phase, on AudioContext time.
 * Deck tempo, the DAW transport, the step sequencer and tempo-synced effects
 * all read it; it hands scheduling to their own lookahead schedulers.
 */
export class MasterClock {
  private internalBpm = 120;
  private internalRunning = false;
  private internalStartTime = 0;
  private internalStartBeat = 0;
  private masterDeck: Deck | null = null;
  private transport: TransportSource | null = null;
  private modeValue: ClockMode = 'deck';
  private selectionValue: DeckMasterSelection = 'auto';
  private lastBeat = -Infinity;
  private lastBpm = 0;
  private readonly beatListeners = new Set<BeatListener>();
  private readonly tempoListeners = new Set<TempoListener>();
  private readonly changeListeners = new Set<() => void>();
  private readonly transportListeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly ctx: BaseAudioContext) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  // ---------------------------------------------------------------- mode
  get mode(): ClockMode {
    return this.modeValue;
  }

  get selection(): DeckMasterSelection {
    return this.selectionValue;
  }

  setMode(mode: ClockMode): void {
    if (mode === this.modeValue) return;
    // Keep the beat continuous across the hand-over.
    this.internalStartBeat = this.beat;
    this.internalStartTime = this.ctx.currentTime;
    this.internalBpm = this.bpm;
    this.modeValue = mode;
    this.emitChange();
    this.emitTempo(true);
  }

  setSelection(selection: DeckMasterSelection): void {
    if (selection === this.selectionValue) return;
    this.selectionValue = selection;
    this.emitChange();
  }

  /** The DAW transport registers itself so 'daw' mode can follow its playhead. */
  setTransport(transport: TransportSource | null): void {
    this.transport = transport;
  }

  /** The DAW calls this on play / stop / seek so synced decks can re-align their phase. */
  notifyTransport(): void {
    this.transportListeners.forEach((l) => l());
  }

  onTransport(listener: () => void): () => void {
    this.transportListeners.add(listener);
    return () => this.transportListeners.delete(listener);
  }

  onChange(listener: () => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  private emitChange(): void {
    this.changeListeners.forEach((l) => l());
  }

  // ---------------------------------------------------------------- master deck
  get master(): Deck | null {
    return this.masterDeck;
  }

  setMasterDeck(deck: Deck | null): void {
    if (this.masterDeck === deck) return;
    // Hand over seamlessly: keep the internal transport on the same beat.
    this.internalStartBeat = this.beat;
    this.internalStartTime = this.ctx.currentTime;
    if (this.masterDeck && this.modeValue !== 'daw') this.internalBpm = this.masterDeck.currentBpm || this.internalBpm;
    this.masterDeck?.setMaster(false);
    this.masterDeck = deck;
    deck?.setMaster(true);
    this.emitChange();
  }

  /** True when a loaded master deck drives the clock (modes 'deck' and 'free'). */
  get followingDeck(): boolean {
    return this.modeValue !== 'daw' && Boolean(this.masterDeck?.snapshot.loaded && this.masterDeck.snapshot.bpm > 0);
  }

  // ---------------------------------------------------------------- tempo
  get bpm(): number {
    return this.followingDeck ? this.masterDeck!.currentBpm : this.internalBpm;
  }

  /**
   * Sets the tempo from the DAW or the UI. In 'deck' mode with a master deck
   * this moves the master deck's tempo; in 'free' mode the DAW tempo is not
   * linked, so a change coming from the DAW is ignored.
   */
  setBpm(bpm: number, origin: 'daw' | 'user' = 'user'): void {
    if (!(bpm > 0)) return;
    if (origin === 'daw' && this.modeValue === 'free') return;
    if (this.followingDeck) {
      if (Math.abs(this.masterDeck!.currentBpm - bpm) > 0.005) this.masterDeck!.syncTo(bpm, null);
      return;
    }
    this.internalStartBeat = this.internalBeat(this.ctx.currentTime);
    this.internalStartTime = this.ctx.currentTime;
    this.internalBpm = bpm;
    this.emitTempo();
  }

  /** The tempo the clock runs at when no deck drives it. */
  get baseBpm(): number {
    return this.internalBpm;
  }

  // ---------------------------------------------------------------- beat
  get running(): boolean {
    if (this.modeValue === 'daw') return Boolean(this.transport?.playing);
    return this.followingDeck ? this.masterDeck!.snapshot.playing : this.internalRunning;
  }

  startTransport(fromBeat = 0): void {
    this.internalStartBeat = fromBeat;
    this.internalStartTime = this.ctx.currentTime;
    this.internalRunning = true;
  }

  stopTransport(): void {
    this.internalStartBeat = this.internalBeat(this.ctx.currentTime);
    this.internalRunning = false;
  }

  private internalBeat(time: number): number {
    if (!this.internalRunning) return this.internalStartBeat;
    return this.internalStartBeat + ((time - this.internalStartTime) * this.internalBpm) / 60;
  }

  /** Beat position at a context time (default now). */
  beatAtTime(time = this.ctx.currentTime): number {
    if (this.modeValue === 'daw' && this.transport?.playing) return this.transport.beatAtTime(time);
    if (this.followingDeck) return this.masterDeck!.beatAt() + ((time - this.ctx.currentTime) * this.bpm) / 60;
    return this.internalBeat(time);
  }

  /** Current fractional beat of the master. */
  get beat(): number {
    return this.beatAtTime(this.ctx.currentTime);
  }

  /** Context time at which a future beat will occur, assuming constant tempo. */
  timeOfBeat(beat: number): number {
    return this.ctx.currentTime + ((beat - this.beat) * 60) / this.bpm;
  }

  status(): ClockStatus {
    const deck = this.masterDeck?.snapshot.index ?? null;
    return {
      mode: this.modeValue,
      selection: this.selectionValue,
      bpm: this.bpm,
      beat: this.beat,
      running: this.running,
      source: this.modeValue === 'daw' ? 'DAW' : this.followingDeck && deck !== null ? `Deck ${deck + 1}` : 'Internal',
      masterDeck: deck,
    };
  }

  // ---------------------------------------------------------------- listeners
  onBeat(listener: BeatListener): () => void {
    this.beatListeners.add(listener);
    return () => this.beatListeners.delete(listener);
  }

  onTempo(listener: TempoListener): () => void {
    this.tempoListeners.add(listener);
    listener(this.bpm);
    return () => this.tempoListeners.delete(listener);
  }

  private emitTempo(force = false): void {
    const bpm = this.bpm;
    if (!force && Math.abs(bpm - this.lastBpm) <= 0.005) return;
    this.lastBpm = bpm;
    this.tempoListeners.forEach((listener) => listener(bpm));
  }

  /** Runs the tempo / beat listeners; public so tests can drive it without timers. */
  tick(): void {
    this.emitTempo();
    if (!this.running) {
      this.lastBeat = -Infinity;
      return;
    }
    const beat = Math.floor(this.beat);
    if (beat !== this.lastBeat) {
      this.lastBeat = beat;
      const time = this.timeOfBeat(beat);
      this.beatListeners.forEach((listener) => listener(beat, time));
    }
  }
}
