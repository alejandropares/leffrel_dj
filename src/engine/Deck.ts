import { analyzer } from './analysis/analyzer';
import { semitonesToMatch, transposeKey } from './analysis/keyDetection';
import { clamp } from './dsp';
import { StemPlayer } from './StemPlayer';
import {
  HOT_CUE_COLORS,
  HOT_CUE_COUNT,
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
const TAP_WINDOW = 8;
const TAP_TIMEOUT_MS = 2000;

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
    hotCues: Array.from({ length: HOT_CUE_COUNT }, () => null),
    hotCuePage: 0,
    loop: null,
    loopInPending: false,
    slip: false,
    slipping: false,
    reverse: false,
    quantize: true,
    vinyl: true,
    tempoReset: false,
    key: null,
    keyShift: 0,
    keySynced: false,
    mixPoint: null,
    mixPointLink: false,
    stems: [],
    stemGroups: { vocals: true, drums: true, inst: true },
    waveform: null,
  };
}

/**
 * A DJ deck: transport, CDJ-style cue logic, 16 hot cues on two pages,
 * quantised loops / loop roll / beat jumps, tempo / sync / tempo reset,
 * jog-wheel scratching, pitch bend and search, key lock / key shift / key
 * sync, slip mode and slip reverse (censor), tap tempo, mix points and
 * per-stem / Part ISO / FX-part control. Audio is rendered by a StemPlayer.
 */
export class Deck {
  readonly player: StemPlayer;
  private state: DeckSnapshot;
  private readonly listeners = new Set<(snapshot: DeckSnapshot) => void>();
  private cuePreview = false;
  private hotCuePreview: number | null = null;
  private pendingLoopIn: number | null = null;
  private scratching = false;
  private slipHolds = new Set<string>();
  private rollRestore: { loop: DeckSnapshot['loop'] } | null = null;
  private taps: number[] = [];
  private fxPart: StemGroup | null = null;

  constructor(
    ctx: AudioContext,
    readonly index: DeckIndex,
  ) {
    this.player = new StemPlayer(ctx);
    this.state = emptySnapshot(index);
    this.player.onEnded(() => this.patch({ playing: false }));
  }

  get node(): AudioWorkletNode {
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
    this.slipHolds.clear();
    const keep = this.state;
    const firstBeat = analysis.beatGrid.firstBeat;
    this.patch({
      ...emptySnapshot(this.index),
      tempoRange: keep.tempoRange,
      tempoSlider: keep.tempoSlider,
      rate: keep.rate,
      keyLock: keep.keyLock,
      isMaster: keep.isMaster,
      slip: keep.slip,
      quantize: keep.quantize,
      vinyl: keep.vinyl,
      tempoReset: keep.tempoReset,
      loaded: true,
      trackId: track.id,
      title: track.title,
      artist: track.artist ?? '',
      duration: this.player.duration,
      bpm: analysis.beatGrid.bpm,
      firstBeat,
      cuePoint: firstBeat,
      key: analysis.key ?? null,
      stems,
      waveform: analysis.waveform,
    });
    this.player.send({ type: 'rate', rate: this.state.rate });
    this.player.send({ type: 'key-lock', enabled: this.state.keyLock });
    this.player.send({ type: 'pitch', semitones: 0 });
    this.player.send({ type: 'reverse', enabled: false });
    this.player.send({ type: 'slip', enabled: this.state.slip });
    this.applyFxPart();
    this.player.seek(firstBeat);
  }

  /**
   * Restores saved deck state after `load()` (opening a project): cues, loop,
   * tempo, key, modes, stem levels and the playhead. Never starts playback.
   */
  restore(saved: {
    position: number;
    cuePoint: number;
    hotCues: DeckSnapshot['hotCues'];
    hotCuePage: 0 | 1;
    loop: DeckSnapshot['loop'];
    tempoSlider: number;
    tempoRange: TempoRange;
    rate: number;
    tempoReset: boolean;
    keyLock: boolean;
    keyShift: number;
    quantize: boolean;
    slip: boolean;
    vinyl: boolean;
    synced: boolean;
    mixPoint: number | null;
    stems: Pick<StemSlotState, 'gain' | 'muted' | 'soloed' | 'phaseInverted'>[];
    stemGroups: Record<StemGroup, boolean>;
  }): void {
    if (!this.state.loaded) return;
    const hotCues = Array.from({ length: HOT_CUE_COUNT }, (_, i) => saved.hotCues[i] ?? null);
    const stems = this.state.stems.map((s, i) => ({ ...s, ...(saved.stems[i] ?? {}) }));
    const loop = saved.loop && saved.loop.end > saved.loop.start ? saved.loop : null;
    this.patch({
      cuePoint: clamp(saved.cuePoint, 0, this.state.duration),
      hotCues,
      hotCuePage: saved.hotCuePage,
      loop: null,
      tempoRange: saved.tempoRange,
      tempoSlider: saved.tempoSlider,
      tempoReset: saved.tempoReset,
      quantize: saved.quantize,
      vinyl: saved.vinyl,
      synced: saved.synced,
      mixPoint: saved.mixPoint,
      stems,
      stemGroups: { ...saved.stemGroups },
    });
    this.setRate(saved.rate);
    this.setKeyLock(saved.keyLock);
    this.setSlip(saved.slip);
    this.setKeyShift(saved.keyShift);
    this.pushStemGains();
    if (loop) this.applyLoop(loop.start, loop.end);
    if (loop && !loop.active) this.exitLoop();
    this.seek(saved.position);
  }

  eject(): void {
    if (this.state.playing) return; // Pioneer behaviour: can't unload a playing deck
    this.player.unload();
    this.patch({ ...emptySnapshot(this.index), tempoRange: this.state.tempoRange, isMaster: false });
  }

  /** Copies another deck's track, position and state (instant double). */
  async instantDouble(source: Deck, track: LoadableTrack): Promise<void> {
    await this.load(track);
    const s = source.snapshot;
    this.patch({ hotCues: [...s.hotCues], cuePoint: s.cuePoint, loop: s.loop });
    this.setRate(s.rate);
    this.seek(source.getPosition());
    if (s.playing) this.play();
  }

  // -------------------------------------------------------------- transport
  /** Where the track would be without the current slip excursion (equals the position when not slipping). */
  getSlipPosition(): number {
    return this.state.slipping ? this.player.getSlipPosition() : this.player.getPosition();
  }

  getPosition(): number {
    return this.player.getPosition();
  }

  /** Effective tempo in BPM after the tempo slider / sync / tempo reset. */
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
    if (!this.state.quantize || this.state.bpm <= 0) return position;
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

  /** SHIFT + PLAY: stutter — restart from the cue point and keep playing. */
  stutter(): void {
    if (!this.state.loaded) return;
    this.seek(this.state.cuePoint);
    this.play();
  }

  /** SHIFT + CUE: back to the start of the track. */
  jumpToStart(): void {
    if (!this.state.loaded) return;
    this.seek(0);
    if (!this.state.playing) this.patch({ cuePoint: 0 });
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

  // ------------------------------------------------------------------- slip
  private setSlipHold(reason: string, active: boolean): void {
    const before = this.slipHolds.size > 0;
    if (active) this.slipHolds.add(reason);
    else this.slipHolds.delete(reason);
    const after = this.slipHolds.size > 0;
    if (before !== after) {
      this.player.send({ type: 'slip-hold', active: after });
      this.patch({ slipping: after && this.state.slip });
    }
  }

  setSlip(enabled: boolean): void {
    this.player.send({ type: 'slip', enabled });
    this.patch({ slip: enabled, slipping: enabled && this.slipHolds.size > 0 });
  }

  /** Reverse playback. With `slip`, it's a momentary censor that returns to the shadow playhead. */
  setReverse(enabled: boolean, slip = false): void {
    if (slip && enabled && !this.state.slip) {
      this.player.send({ type: 'slip', enabled: true });
    }
    this.player.send({ type: 'reverse', enabled });
    if (slip || this.state.slip) this.setSlipHold('reverse', enabled);
    if (slip && !enabled && !this.state.slip) this.player.send({ type: 'slip', enabled: false });
    this.patch({ reverse: enabled });
  }

  // ---------------------------------------------------------------- hot cues
  hotCueDown(slot: number): void {
    if (!this.state.loaded || slot < 0 || slot >= HOT_CUE_COUNT) return;
    const existing = this.state.hotCues[slot];
    if (!existing) {
      const hotCues = [...this.state.hotCues];
      hotCues[slot] = { position: this.quantizePosition(this.getPosition()), color: HOT_CUE_COLORS[slot]! };
      this.patch({ hotCues });
      return;
    }
    if (this.state.slip && this.state.playing) this.setSlipHold('hotcue', true);
    this.seek(existing.position);
    if (!this.state.playing) {
      this.hotCuePreview = slot;
      this.player.play();
      this.patch({ playing: true });
    }
  }

  hotCueUp(slot: number): void {
    this.setSlipHold('hotcue', false);
    if (this.hotCuePreview !== slot) return;
    const cue = this.state.hotCues[slot];
    this.hotCuePreview = null;
    this.pause();
    if (cue) this.seek(cue.position);
  }

  deleteHotCue(slot: number): void {
    const hotCues = [...this.state.hotCues];
    hotCues[slot] = null;
    const mixPoint = this.state.mixPoint === slot ? null : this.state.mixPoint;
    this.patch({ hotCues, mixPoint });
  }

  setHotCuePage(page: 0 | 1): void {
    this.patch({ hotCuePage: page });
  }

  /** CUE/LOOP CALL: halve/double an active loop, otherwise jump to the previous/next hot cue. */
  callCue(direction: -1 | 1): void {
    if (!this.state.loaded) return;
    if (this.state.loop?.active) {
      if (direction < 0) this.loopHalve();
      else this.loopDouble();
      return;
    }
    const position = this.getPosition();
    const cues = this.state.hotCues
      .filter((c): c is NonNullable<typeof c> => c !== null)
      .map((c) => c.position)
      .concat(this.state.cuePoint)
      .sort((a, b) => a - b);
    const target =
      direction < 0 ? [...cues].reverse().find((p) => p < position - 0.05) : cues.find((p) => p > position + 0.05);
    if (target === undefined) return;
    this.seek(target);
    if (!this.state.playing) this.patch({ cuePoint: target });
  }

  // ------------------------------------------------------------------ loops
  private applyLoop(start: number, end: number): void {
    const s = clamp(start, 0, this.state.duration);
    const e = clamp(end, s + 0.01, this.state.duration);
    this.player.send({ type: 'loop', start: s, end: e });
    this.patch({ loop: { start: s, end: e, active: true }, loopInPending: false });
    if (this.state.slip) this.setSlipHold('loop', true);
  }

  loopIn(): void {
    if (!this.state.loaded) return;
    this.pendingLoopIn = this.quantizePosition(this.getPosition());
    this.patch({ loopInPending: true });
  }

  loopOut(): void {
    if (!this.state.loaded) return;
    const start = this.pendingLoopIn ?? this.state.loop?.start;
    if (start === undefined) return;
    const end = this.quantizePosition(this.getPosition());
    if (end > start + 0.01) this.applyLoop(start, end);
    this.pendingLoopIn = null;
    this.patch({ loopInPending: false });
  }

  exitLoop(): void {
    const loop = this.state.loop;
    if (!loop?.active) return;
    this.player.send({ type: 'loop-exit' });
    this.patch({ loop: { ...loop, active: false } });
    this.setSlipHold('loop', false);
  }

  /** RELOOP/EXIT: exit an active loop, or re-enter the last loop (jumping to its start). */
  reloopExit(): void {
    const loop = this.state.loop;
    if (!loop) return;
    if (loop.active) {
      this.exitLoop();
    } else {
      this.applyLoop(loop.start, loop.end);
      this.seek(loop.start);
    }
  }

  autoLoop(beats: number): void {
    if (!this.state.loaded) return;
    const loop = this.state.loop;
    if (loop?.active && Math.abs(loop.end - loop.start - beats * this.beatLength) < 0.001) {
      this.exitLoop();
      return;
    }
    const position = this.getPosition();
    const start = this.state.quantize ? this.state.firstBeat + Math.floor(this.beatAt(position) + 1e-6) * this.beatLength : position;
    this.applyLoop(start, start + beats * this.beatLength);
  }

  /** Loop roll: momentary loop with slip, so the track carries on where it would have been. */
  loopRoll(beats: number, pressed: boolean): void {
    if (!this.state.loaded) return;
    if (pressed) {
      this.rollRestore = { loop: this.state.loop };
      this.player.send({ type: 'slip', enabled: true });
      this.setSlipHold('roll', true);
      const position = this.getPosition();
      const start = this.state.quantize ? this.state.firstBeat + Math.floor(this.beatAt(position) + 1e-6) * this.beatLength : position;
      const end = start + beats * this.beatLength;
      this.player.send({ type: 'loop', start, end });
      this.patch({ loop: { start, end, active: true } });
    } else if (this.rollRestore) {
      this.player.send({ type: 'loop-exit' });
      this.setSlipHold('roll', false);
      this.player.send({ type: 'slip', enabled: this.state.slip });
      this.patch({ loop: this.rollRestore.loop ? { ...this.rollRestore.loop, active: false } : null });
      this.rollRestore = null;
    }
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
    this.setTempoSlider(this.state.tempoSlider, true);
  }

  private sliderRate(slider = this.state.tempoSlider): number {
    return 1 + this.state.tempoRange * (2 * slider - 1);
  }

  /** Tempo slider 0..1, 0 = top (−range), 0.5 = centre, 1 = bottom (+range). */
  setTempoSlider(value: number, keepSync = false): void {
    const slider = clamp(value, 0, 1);
    this.patch({ tempoSlider: slider, synced: keepSync ? this.state.synced : false });
    if (!this.state.tempoReset) this.setRate(this.sliderRate(slider));
  }

  setRate(rate: number): void {
    const r = clamp(rate, 0.05, 4);
    this.player.send({ type: 'rate', rate: r });
    this.patch({ rate: r });
  }

  /** TEMPO RESET: toggle between 0% and the tempo slider. */
  toggleTempoReset(): void {
    const tempoReset = !this.state.tempoReset;
    this.patch({ tempoReset, synced: false });
    this.setRate(tempoReset ? 1 : this.sliderRate());
  }

  setKeyLock(enabled: boolean): void {
    this.player.send({ type: 'key-lock', enabled });
    this.patch({ keyLock: enabled });
  }

  setQuantize(enabled: boolean): void {
    this.patch({ quantize: enabled });
  }

  setVinyl(enabled: boolean): void {
    this.patch({ vinyl: enabled });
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
    this.patch({ synced: true, tempoSlider: slider, tempoReset: false });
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

  /** Tap tempo: re-derives the BPM from taps and puts a downbeat on the latest tap. */
  tap(timeMs: number): void {
    if (!this.state.loaded) return;
    const last = this.taps[this.taps.length - 1];
    if (last !== undefined && timeMs - last > TAP_TIMEOUT_MS) this.taps = [];
    this.taps = [...this.taps, timeMs].slice(-TAP_WINDOW);
    if (this.taps.length < 4) return;
    const intervals = this.taps.slice(1).map((t, i) => t - this.taps[i]!);
    const mean = intervals.reduce((a, b) => a + b, 0) / intervals.length;
    // Taps are in wall-clock time; convert to track time through the playback rate.
    const bpm = (60000 / mean) * (this.state.playing ? 1 / this.state.rate : 1);
    if (bpm < 40 || bpm > 250) return;
    const position = this.getPosition();
    const beatLen = 60 / bpm;
    const firstBeat = ((position % beatLen) + beatLen) % beatLen;
    this.patch({ bpm: Math.round(bpm * 100) / 100, firstBeat });
  }

  // -------------------------------------------------------------------- key
  /** Key shift in semitones (−12..+12). */
  setKeyShift(semitones: number): void {
    const s = clamp(Math.round(semitones), -12, 12);
    this.player.send({ type: 'pitch', semitones: s });
    this.patch({ keyShift: s, keySynced: false });
  }

  /** KEY SYNC: shift this deck so its key matches `targetKey` (relative minor/major counts as a match). */
  keySyncTo(targetKey: number | null): void {
    if (!this.state.key || !targetKey) return;
    const shift = semitonesToMatch(this.state.key, targetKey);
    this.player.send({ type: 'pitch', semitones: shift });
    this.patch({ keyShift: shift, keySynced: true });
  }

  /** Key the deck currently plays in (detected key + key shift; tempo changes count unless key lock is on). */
  get playingKey(): number | null {
    if (!this.state.key) return null;
    const tempoSemis = this.state.keyLock ? 0 : Math.round(12 * Math.log2(this.state.rate));
    return transposeKey(this.state.key, this.state.keyShift + tempoSemis);
  }

  // -------------------------------------------------------------------- jog
  jogTouch(touched: boolean): void {
    if (touched && !this.scratching) {
      this.scratching = true;
      this.player.send({ type: 'scratch-start' });
      if (this.state.slip) this.setSlipHold('scratch', true);
    } else if (!touched && this.scratching) {
      this.scratching = false;
      this.player.send({ type: 'scratch-end' });
      this.setSlipHold('scratch', false);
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

  // -------------------------------------------------------------- mix point
  /** Steps the mix point through the set hot cues. */
  selectMixPoint(direction: -1 | 1): void {
    const set = this.state.hotCues.map((c, i) => (c ? i : -1)).filter((i) => i >= 0);
    if (set.length === 0) {
      this.patch({ mixPoint: null });
      return;
    }
    const current = this.state.mixPoint === null ? -1 : set.indexOf(this.state.mixPoint);
    const next = current === -1 ? (direction > 0 ? 0 : set.length - 1) : (current + direction + set.length) % set.length;
    this.patch({ mixPoint: set[next]! });
  }

  setMixPointLink(armed: boolean): void {
    this.patch({ mixPointLink: armed });
  }

  get mixPointPosition(): number | null {
    return this.state.mixPoint === null ? null : (this.state.hotCues[this.state.mixPoint]?.position ?? null);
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

  /** FX PART SELECT: routes only this stem group through the channel's effects (null = whole track). */
  setFxPart(group: StemGroup | null): void {
    this.fxPart = group;
    this.applyFxPart();
  }

  private applyFxPart(): void {
    if (!this.fxPart || !this.hasStems) {
      this.player.send({ type: 'fx-part', mask: null });
      return;
    }
    this.player.send({ type: 'fx-part', mask: this.state.stems.map((s) => s.group === this.fxPart) });
  }
}

/** Sums a track's stems into one buffer for analysis. */
export async function mixdown(track: LoadableTrack): Promise<AudioBuffer> {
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
