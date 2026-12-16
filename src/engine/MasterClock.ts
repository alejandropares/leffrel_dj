import type { Deck } from './Deck';

type BeatListener = (beat: number, contextTime: number) => void;
type TempoListener = (bpm: number) => void;

const TICK_MS = 20;

/**
 * Global tempo and beat clock shared by the DJ decks, DAW, sequencers and
 * tempo-synced effects. When a master deck is playing, the clock follows
 * that deck's tempo and beatgrid; otherwise it runs from its own BPM so the
 * DAW and instruments have a transport.
 */
export class MasterClock {
  private internalBpm = 120;
  private internalRunning = false;
  private internalStartTime = 0;
  private internalStartBeat = 0;
  private masterDeck: Deck | null = null;
  private lastBeat = -Infinity;
  private lastBpm = 0;
  private readonly beatListeners = new Set<BeatListener>();
  private readonly tempoListeners = new Set<TempoListener>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly ctx: AudioContext) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  get master(): Deck | null {
    return this.masterDeck;
  }

  setMasterDeck(deck: Deck | null): void {
    if (this.masterDeck === deck) return;
    // Hand over seamlessly: keep the internal transport on the same beat.
    this.internalStartBeat = this.beat;
    this.internalStartTime = this.ctx.currentTime;
    if (this.masterDeck) this.internalBpm = this.masterDeck.currentBpm || this.internalBpm;
    this.masterDeck?.setMaster(false);
    this.masterDeck = deck;
    deck?.setMaster(true);
  }

  private get followingDeck(): boolean {
    return Boolean(this.masterDeck?.snapshot.loaded && this.masterDeck.snapshot.bpm > 0);
  }

  get bpm(): number {
    return this.followingDeck ? this.masterDeck!.currentBpm : this.internalBpm;
  }

  setBpm(bpm: number): void {
    if (bpm <= 0) return;
    this.internalStartBeat = this.internalBeat();
    this.internalStartTime = this.ctx.currentTime;
    this.internalBpm = bpm;
    if (this.followingDeck) this.masterDeck!.syncTo(bpm, null);
  }

  get running(): boolean {
    return this.followingDeck ? this.masterDeck!.snapshot.playing : this.internalRunning;
  }

  startTransport(fromBeat = 0): void {
    this.internalStartBeat = fromBeat;
    this.internalStartTime = this.ctx.currentTime;
    this.internalRunning = true;
  }

  stopTransport(): void {
    this.internalStartBeat = this.internalBeat();
    this.internalRunning = false;
  }

  private internalBeat(): number {
    if (!this.internalRunning) return this.internalStartBeat;
    return this.internalStartBeat + ((this.ctx.currentTime - this.internalStartTime) * this.internalBpm) / 60;
  }

  /** Current fractional beat position of the master. */
  get beat(): number {
    return this.followingDeck ? this.masterDeck!.beatAt() : this.internalBeat();
  }

  /** Context time at which a future beat will occur, assuming constant tempo. */
  timeOfBeat(beat: number): number {
    return this.ctx.currentTime + ((beat - this.beat) * 60) / this.bpm;
  }

  onBeat(listener: BeatListener): () => void {
    this.beatListeners.add(listener);
    return () => this.beatListeners.delete(listener);
  }

  onTempo(listener: TempoListener): () => void {
    this.tempoListeners.add(listener);
    return () => this.tempoListeners.delete(listener);
  }

  private tick(): void {
    const bpm = this.bpm;
    if (Math.abs(bpm - this.lastBpm) > 0.005) {
      this.lastBpm = bpm;
      this.tempoListeners.forEach((listener) => listener(bpm));
    }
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
