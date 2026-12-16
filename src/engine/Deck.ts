import { analyzer } from './analysis/analyzer';
import { clamp } from './dsp';
import { StemPlayer } from './StemPlayer';
import {
  HOT_CUE_COLORS,
  STEM_GROUPS,
  stemGroupOf,
  type DeckIndex,
  type DeckSnapshot,
  type LoadableTrack,
  type StemGroup,
  type StemSlotState,
  type TempoRange,
} from './types';

const CUE_EPSILON = 0.005;
const MAX_JOG_SCRATCH_VELOCITY = 8;

function emptySnapshot(index: DeckIndex): DeckSnapshot {
  return {
    index,
    loaded: false,
    trackId: null,
    title: '',
    artist: '',
    duration: 0,
    playing: false,
    bpm: 0,
    firstBeat: 0,
    rate: 1,
    tempoSlider: 0.5,
    tempoRange: 0.1,
    keyLock: false,
    synced: false,
    isMaster: false,
    cuePoint: 0,
    hotCues: Array.from({ length: 8 }, () => null),
    loop: null,
    stems: [],
    stemGroups: { vocals: true, drums: true, inst: true },
    waveform: null,
  };
}

/**
 * A DJ deck: transport, CDJ-style cue logic, hot cues, quantised loops and
 * beat jumps, tempo / sync, jog-wheel scratching and pitch bend, key lock
 * and per-stem / Part ISO control. Audio is rendered by a StemPlayer.
 */
export class Deck {
  readonly player: StemPlayer;
  private state: DeckSnapshot;
  private readonly listeners = new Set<(snapshot: DeckSnapshot) => void>();
  private cuePreview = false;
  private hotCuePreview: number | null = null;
  private pendingLoopIn: number | null = null;
  private scratching = false;
  /** When true, beat-related actions snap to the beatgrid. */
  quantize = true;

  constructor(
    ctx: AudioContext,
    readonly index: DeckIndex,
  ) {
    this.player = new StemPlayer(ctx);
    this.state = emptySnapshot(index);
    this.player.onEnded(() => this.patch({ playing: false }));
  }

  get output(): AudioNode {
    return this.player.node;
  }

  get snapshot(): DeckSnapshot {
    return this.state;
  }

  subscribe(listener: (snapshot: DeckSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private patch(partial: Partial<DeckSnapshot>): void {
    this.state = { ...this.state, ...partial };
    this.listeners.forEach((listener) => listener(this.state));
  }

  // ---------------------------------------------------------------- loading
  async load(track: LoadableTrack): Promise<void> {
    const reference = track.stems[0]?.buffer;
    if (!reference) throw new Error('Track has no audio');
    this.player.pause();
    const analysis = track.analysis ?? (await analyzer.analyzeTrack(await mixdown(track)));
    const stems: StemSlotState[] = track.stems.map((s) => ({
      name: s.name,
      group: stemGroupOf(s.name),
      gain: 1,
      muted: false,
      soloed: false,
      phaseInverted: false,
    }));
    this.player.load(track.stems, stems.map(() => 1));
    this.cuePreview = false;
    this.hotCuePreview = null;
    this.pendingLoopIn = null;
    const firstBeat = analysis.beatGrid.firstBeat;
    this.patch({
      ...emptySnapshot(this.index),
      tempoRange: this.state.tempoRange,
      tempoSlider: this.state.tempoSlider,
      rate: this.state.rate,
      keyLock: this.state.keyLock,
      isMaster: this.state.isMaster,
      loaded: true,
      trackId: track.id,
      title: track.title,
      artist: track.artist ?? '',
      duration: this.player.duration,
      bpm: analysis.beatGrid.bpm,
      firstBeat,
      cuePoint: firstBeat,
      stems,
      waveform: analysis.waveform,
    });
    this.player.send({ type: 'rate', rate: this.state.rate });
    this.player.send({ type: 'key-lock', enabled: this.state.keyLock });
    this.player.seek(firstBeat);
  }

  eject(): void {
    if (this.state.playing) return; // Pioneer behaviour: can't unload a playing deck
    this.player.unload();
    this.patch({ ...emptySnapshot(this.index), tempoRange: this.state.tempoRange, isMaster: false });
  }

  // -------------------------------------------------------------- transport
  getPosition(): number {
    return this.player.getPosition();
  }

  /** Effective tempo in BPM after the tempo slider / sync. */
  get currentBpm(): number {
    return this.state.bpm * this.state.rate;
  }

  get beatLength(): number {
    return this.state.bpm > 0 ? 60 / this.state.bpm : 0.5;
  }

  /** Fractional beat index at a track position. */
  beatAt(position = this.getPosition()): number {
    return (position - this.state.firstBeat) / this.beatLength;
  }

  quantizePosition(position: number): number {
    if (!this.quantize || this.state.bpm <= 0) return position;
    return this.state.firstBeat + Math.round(this.beatAt(position)) * this.beatLength;
  }

  play(): void {
    if (!this.state.loaded) return;
    this.cuePreview = false;
    this.hotCuePreview = null;
    this.player.play();
    this.patch({ playing: true });
  }

  pause(): void {
    this.player.pause();
    this.patch({ playing: false });
  }

  togglePlay(): void {
    if (this.state.playing && !this.cuePreview && this.hotCuePreview === null) this.pause();
    else this.play();
  }

  seek(position: number): void {
    if (!this.state.loaded) return;
    this.player.seek(clamp(position, 0, this.state.duration));
  }

  /** CDJ cue button press. */
  cueDown(): void {
    if (!this.state.loaded) return;
    if (this.state.playing && !this.cuePreview) {
      this.pause();
      this.seek(this.state.cuePoint);
      return;
    }
    const position = this.getPosition();
    if (Math.abs(position - this.state.cuePoint) > CUE_EPSILON) {
      const cuePoint = this.quantizePosition(position);
      this.patch({ cuePoint });
      this.seek(cuePoint);
    } else {
      this.cuePreview = true;
      this.player.play();
      this.patch({ playing: true });
    }
  }

  cueUp(): void {
    if (!this.cuePreview) return;
    this.cuePreview = false;
    this.pause();
    this.seek(this.state.cuePoint);
  }

  // ---------------------------------------------------------------- hot cues
  hotCueDown(slot: number): void {
    if (!this.state.loaded || slot < 0 || slot > 7) return;
    const existing = this.state.hotCues[slot];
    if (!existing) {
      const hotCues = [...this.state.hotCues];
      hotCues[slot] = { position: this.quantizePosition(this.getPosition()), color: HOT_CUE_COLORS[slot]! };
      this.patch({ hotCues });
      return;
    }
    this.seek(existing.position);
    if (!this.state.playing) {
      this.hotCuePreview = slot;
      this.player.play();
      this.patch({ playing: true });
    }
  }

  hotCueUp(slot: number): void {
    if (this.hotCuePreview !== slot) return;
    const cue = this.state.hotCues[slot];
    this.hotCuePreview = null;
    this.pause();
    if (cue) this.seek(cue.position);
  }

  deleteHotCue(slot: number): void {
    const hotCues = [...this.state.hotCues];
    hotCues[slot] = null;
    this.patch({ hotCues });
  }

  // ------------------------------------------------------------------ loops
  private applyLoop(start: number, end: number): void {
    const s = clamp(start, 0, this.state.duration);
    const e = clamp(end, s + 0.01, this.state.duration);
    this.player.send({ type: 'loop', start: s, end: e });
    this.patch({ loop: { start: s, end: e, active: true } });
  }

  loopIn(): void {
    if (!this.state.loaded) return;
    this.pendingLoopIn = this.quantizePosition(this.getPosition());
  }

  loopOut(): void {
    if (!this.state.loaded) return;
    const start = this.pendingLoopIn ?? this.state.loop?.start;
    if (start === undefined) return;
    const end = this.quantizePosition(this.getPosition());
    if (end > start + 0.01) this.applyLoop(start, end);
    this.pendingLoopIn = null;
  }

  /** RELOOP/EXIT: exit an active loop, or re-enter the last loop (jumping to its start). */
  reloopExit(): void {
    const loop = this.state.loop;
    if (!loop) return;
    if (loop.active) {
      this.player.send({ type: 'loop-exit' });
      this.patch({ loop: { ...loop, active: false } });
    } else {
      this.applyLoop(loop.start, loop.end);
      this.seek(loop.start);
    }
  }

  autoLoop(beats: number): void {
    if (!this.state.loaded) return;
    const loop = this.state.loop;
    if (loop?.active && Math.abs(loop.end - loop.start - beats * this.beatLength) < 0.001) {
      this.reloopExit();
      return;
    }
    const position = this.getPosition();
    const start = this.quantize ? this.state.firstBeat + Math.floor(this.beatAt(position) + 1e-6) * this.beatLength : position;
    this.applyLoop(start, start + beats * this.beatLength);
  }

  loopHalve(): void {
    const loop = this.state.loop;
    if (!loop) return;
    this.applyLoop(loop.start, loop.start + (loop.end - loop.start) / 2);
  }

  loopDouble(): void {
    const loop = this.state.loop;
    if (!loop) return;
    this.applyLoop(loop.start, loop.start + (loop.end - loop.start) * 2);
  }

  /** Jumps by a number of beats (negative = backwards). An active loop moves with the playhead. */
  beatJump(beats: number): void {
    if (!this.state.loaded) return;
    const offset = beats * this.beatLength;
    const loop = this.state.loop;
    if (loop?.active) this.applyLoop(loop.start + offset, loop.end + offset);
    this.seek(this.getPosition() + offset);
  }

  // ------------------------------------------------------------------ tempo
  setTempoRange(range: TempoRange): void {
    this.patch({ tempoRange: range });
    this.setTempoSlider(this.state.tempoSlider);
  }

  /** Tempo slider 0..1, 0 = top (−range), 0.5 = centre, 1 = bottom (+range). */
  setTempoSlider(value: number, keepSync = false): void {
    const slider = clamp(value, 0, 1);
    const rate = 1 + this.state.tempoRange * (2 * slider - 1);
    this.setRate(rate);
    this.patch({ tempoSlider: slider, synced: keepSync ? this.state.synced : false });
  }

  setRate(rate: number): void {
    const r = clamp(rate, 0.05, 4);
    this.player.send({ type: 'rate', rate: r });
    this.patch({ rate: r });
  }

  setKeyLock(enabled: boolean): void {
    this.player.send({ type: 'key-lock', enabled });
    this.patch({ keyLock: enabled });
  }

  setMaster(isMaster: boolean): void {
    if (this.state.isMaster !== isMaster) this.patch({ isMaster });
  }

  /**
   * Beat sync to a master tempo and beat phase. Sets the rate so tempos match
   * and, if `masterBeat` is given, nudges the playhead into phase.
   */
  syncTo(masterBpm: number, masterBeat: number | null): void {
    if (!this.state.loaded || this.state.bpm <= 0 || masterBpm <= 0) return;
    // Tempo doubling/halving keeps e.g. 87 BPM hip-hop in sync with 174 BPM DnB.
    let target = masterBpm;
    while (target / this.state.bpm > 1.5) target /= 2;
    while (target / this.state.bpm < 0.67) target *= 2;
    const rate = target / this.state.bpm;
    this.setRate(rate);
    const slider = clamp((rate - 1) / (2 * this.state.tempoRange) + 0.5, 0, 1);
    this.patch({ synced: true, tempoSlider: slider });
    if (masterBeat !== null && this.state.playing) {
      const myBeat = this.beatAt();
      let diff = (masterBeat - myBeat) % 1;
      if (diff > 0.5) diff -= 1;
      if (diff < -0.5) diff += 1;
      if (Math.abs(diff) > 0.01) this.seek(this.getPosition() + diff * this.beatLength);
    }
  }

  setSynced(synced: boolean): void {
    this.patch({ synced });
  }

  // -------------------------------------------------------------------- jog
  jogTouch(touched: boolean): void {
    if (touched && !this.scratching) {
      this.scratching = true;
      this.player.send({ type: 'scratch-start' });
    } else if (!touched && this.scratching) {
      this.scratching = false;
      this.player.send({ type: 'scratch-end' });
    }
  }

  /**
   * Jog top-plate movement while touched (vinyl scratch). `ticks` is the
   * signed tick count since the last message; `ticksPerRevolution` and the
   * elapsed time convert it to platter velocity relative to 33⅓ RPM.
   */
  jogScratch(ticks: number, ticksPerRevolution: number, elapsedSeconds: number): void {
    if (!this.scratching) return;
    const revolutions = ticks / ticksPerRevolution;
    const rps = revolutions / Math.max(elapsedSeconds, 0.002);
    const velocity = clamp(rps / (100 / 3 / 60), -MAX_JOG_SCRATCH_VELOCITY, MAX_JOG_SCRATCH_VELOCITY);
    this.player.send({ type: 'scratch-velocity', velocity });
  }

  /** Jog outer ring: temporary pitch bend (nudge) proportional to spin speed. */
  jogBend(ticks: number): void {
    this.player.send({ type: 'bend', amount: clamp(ticks * 0.01, -0.6, 0.6) });
  }

  /** Shift + jog: fast search. */
  jogSearch(ticks: number): void {
    this.seek(this.getPosition() + ticks * this.beatLength * 0.25);
  }

  // ------------------------------------------------------------------ stems
  private pushStemGains(): void {
    const anySolo = this.state.stems.some((s) => s.soloed);
    this.state.stems.forEach((stem, i) => {
      const audible = anySolo ? stem.soloed : !stem.muted;
      const groupOn = this.state.stemGroups[stem.group];
      const gain = audible && groupOn ? stem.gain * (stem.phaseInverted ? -1 : 1) : 0;
      this.player.setStemGain(i, gain);
    });
  }

  updateStem(index: number, patch: Partial<Pick<StemSlotState, 'gain' | 'muted' | 'soloed' | 'phaseInverted'>>): void {
    const stems = this.state.stems.map((s, i) => (i === index ? { ...s, ...patch } : s));
    this.patch({ stems });
    this.pushStemGains();
  }

  /** FLX10 Part ISO / Stem Control: toggles a whole stem group. */
  setStemGroup(group: StemGroup, audible: boolean): void {
    this.patch({ stemGroups: { ...this.state.stemGroups, [group]: audible } });
    this.pushStemGains();
  }

  toggleStemGroup(group: StemGroup): void {
    this.setStemGroup(group, !this.state.stemGroups[group]);
  }

  /** Whether the loaded track has real separated stems for Part ISO. */
  get hasStems(): boolean {
    return STEM_GROUPS.some((g) => this.state.stems.some((s) => s.group === g)) && this.state.stems.length > 1;
  }
}

/** Sums a track's stems into one buffer for analysis. */
async function mixdown(track: LoadableTrack): Promise<AudioBuffer> {
  if (track.stems.length === 1) return track.stems[0]!.buffer;
  const first = track.stems[0]!.buffer;
  const length = Math.max(...track.stems.map((s) => s.buffer.length));
  const out = new AudioBuffer({ length, numberOfChannels: 2, sampleRate: first.sampleRate });
  for (let c = 0; c < 2; c++) {
    const target = out.getChannelData(c);
    for (const stem of track.stems) {
      const source = stem.buffer.getChannelData(Math.min(c, stem.buffer.numberOfChannels - 1));
      for (let i = 0; i < source.length; i++) target[i]! += source[i]!;
    }
  }
  return out;
}
