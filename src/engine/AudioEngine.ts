import deckWorkletUrl from './worklets/deck-player.worklet.ts?worker&url';
import meterWorkletUrl from './worklets/peak-meter.worklet.ts?worker&url';
import { MidiControllerManager } from '../midi/MidiControllerManager';
import { CueOutput } from './CueOutput';
import { Deck } from './Deck';
import { clamp, rampParam } from './dsp';
import { BeatFx } from './fx/BeatFx';
import { MasterClock } from './MasterClock';
import { MeterTap } from './MeterTap';
import { MixerChannel } from './MixerChannel';
import { Sampler } from './Sampler';
import { StemPlayer } from './StemPlayer';
import { DECK_INDICES, type CrossfaderAssign, type DeckIndex } from './types';

const SYNC_LOOP_MS = 50;

/** Which mixer channel feeds the Beat FX unit (FLX10 CH SELECT). */
export type BeatFxChannel = DeckIndex | 'master';

/**
 * Global audio engine shared by all four workspaces (DAW, DJ, Decomposer,
 * Instruments): one AudioContext, the AudioWorklet modules, four decks with
 * their mixer channels, master bus + limiter + meters, Beat FX, headphone
 * cue output, the master tempo clock and the Web MIDI controller manager.
 */
export class AudioEngine {
  private static instance: AudioEngine | null = null;

  static get(): AudioEngine {
    if (!AudioEngine.instance) AudioEngine.instance = new AudioEngine();
    return AudioEngine.instance;
  }

  readonly ctx: AudioContext;
  readonly clock: MasterClock;
  readonly midi = new MidiControllerManager();
  decks: Deck[] = [];
  channels: MixerChannel[] = [];
  /** Sum of all DJ channels (and other module outputs) before Beat FX return and master gain. */
  masterBus!: GainNode;
  /** Direct bus for the Decomposer / DAW / instruments, bypassing the DJ mixer. */
  studioBus!: GainNode;
  masterGain!: GainNode;
  limiter!: DynamicsCompressorNode;
  masterMeter!: MeterTap;
  beatFx!: BeatFx;
  cue!: CueOutput;
  sampler!: Sampler;

  private initPromise: Promise<void> | null = null;
  private crossfader = 0.5;
  private smartFader = false;
  private beatFxChannel: BeatFxChannel = 'master';
  private masterFxSend!: GainNode;
  private syncTimer: ReturnType<typeof setInterval> | null = null;
  private eqKillDb = -26;

  private constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive' });
    this.clock = new MasterClock(this.ctx);
  }

  get ready(): boolean {
    return this.decks.length > 0;
  }

  /** Loads worklets and builds the graph. Safe to call repeatedly. */
  init(): Promise<void> {
    if (!this.initPromise) this.initPromise = this.build();
    return this.initPromise;
  }

  private async build(): Promise<void> {
    const ctx = this.ctx;
    await Promise.all([ctx.audioWorklet.addModule(deckWorkletUrl), ctx.audioWorklet.addModule(meterWorkletUrl)]);

    this.masterBus = ctx.createGain();
    this.studioBus = ctx.createGain();
    this.masterGain = ctx.createGain();
    this.limiter = ctx.createDynamicsCompressor();
    // Brick-wall-ish safety limiter on the master.
    this.limiter.threshold.value = -0.5;
    this.limiter.knee.value = 0;
    this.limiter.ratio.value = 20;
    this.limiter.attack.value = 0.001;
    this.limiter.release.value = 0.08;
    this.masterMeter = new MeterTap(ctx);
    this.beatFx = new BeatFx(ctx);
    this.cue = new CueOutput(ctx);
    this.masterFxSend = ctx.createGain();
    this.masterFxSend.gain.value = 1;
    this.sampler = new Sampler(ctx);
    this.sampler.output.connect(this.masterBus);

    this.masterBus.connect(this.masterGain);
    this.studioBus.connect(this.masterGain);
    this.beatFx.output.connect(this.masterGain);
    this.masterBus.connect(this.masterFxSend).connect(this.beatFx.input);
    this.masterGain.connect(this.limiter);
    this.limiter.connect(ctx.destination);
    this.limiter.connect(this.masterMeter.input);
    this.limiter.connect(this.cue.masterInput);

    this.decks = DECK_INDICES.map((i) => new Deck(ctx, i));
    this.channels = DECK_INDICES.map(() => new MixerChannel(ctx, this.eqKillDb));
    this.decks.forEach((deck, i) => {
      const channel = this.channels[i]!;
      deck.output.connect(channel.input);
      channel.output.connect(this.masterBus);
      channel.cueSend.connect(this.cue.cueInput);
      channel.beatFxSend.connect(this.beatFx.input);
    });
    // Default crossfader assignment: decks 1/3 on A, 2/4 on B (Pioneer default is THRU; A/B makes the fader useful out of the box).
    this.setCrossfaderAssign(0, 'A');
    this.setCrossfaderAssign(1, 'B');
    this.setCrossfaderAssign(2, 'A');
    this.setCrossfaderAssign(3, 'B');
    this.setCrossfader(0.5);

    this.clock.onTempo((bpm) => {
      this.beatFx.setBpm(bpm);
      this.channels.forEach((c) => c.setBpm(bpm));
    });
    this.clock.start();
    this.syncTimer = setInterval(() => this.syncLoop(), SYNC_LOOP_MS);
    await this.midi.init();
  }

  async resume(): Promise<void> {
    if (this.ctx.state !== 'running') await this.ctx.resume();
  }

  async decode(data: ArrayBuffer): Promise<AudioBuffer> {
    return this.ctx.decodeAudioData(data);
  }

  /** A standalone stem player on the studio bus (Decomposer audition, DAW previews). */
  createStemPlayer(): { player: StemPlayer; output: GainNode; meter: MeterTap } {
    const player = new StemPlayer(this.ctx);
    const output = this.ctx.createGain();
    const meter = new MeterTap(this.ctx);
    player.node.connect(output);
    output.connect(this.studioBus);
    output.connect(meter.input);
    return { player, output, meter };
  }

  // ------------------------------------------------------------------ mixer
  deck(index: number): Deck {
    const deck = this.decks[index];
    if (!deck) throw new Error(`No deck ${index}`);
    return deck;
  }

  channel(index: number): MixerChannel {
    const channel = this.channels[index];
    if (!channel) throw new Error(`No channel ${index}`);
    return channel;
  }

  setEqKillDepth(db: number): void {
    this.eqKillDb = db;
    this.channels.forEach((c) => c.setEqKillDb(db));
  }

  setCrossfader(position: number): void {
    this.crossfader = clamp(position, 0, 1);
    this.channels.forEach((c) => c.setCrossfaderPosition(this.crossfader));
    this.applySmartFader();
  }

  setCrossfaderAssign(index: number, assign: CrossfaderAssign): void {
    this.channel(index).setCrossfaderAssign(assign);
    this.channel(index).setCrossfaderPosition(this.crossfader);
  }

  setSmartFader(enabled: boolean): void {
    this.smartFader = enabled;
    this.applySmartFader();
  }

  /**
   * Smart Fader: as the crossfader moves past centre toward one side, the
   * outgoing side's bass is swapped out automatically and the incoming deck
   * is tempo-synced to the outgoing one.
   */
  private applySmartFader(): void {
    const toB = clamp((this.crossfader - 0.5) * 2, 0, 1);
    const toA = clamp((0.5 - this.crossfader) * 2, 0, 1);
    this.channels.forEach((channel) => {
      const assign = channel.crossfaderAssign;
      let cut = 0;
      if (this.smartFader && assign === 'A') cut = toB;
      if (this.smartFader && assign === 'B') cut = toA;
      channel.setSmartBassCut(cut);
    });
  }

  setMasterLevel(value: number): void {
    rampParam(this.masterGain.gain, clamp(value, 0, 1) ** 2 * 1.4, this.ctx);
  }

  setBeatFxChannel(channel: BeatFxChannel): void {
    this.beatFxChannel = channel;
    rampParam(this.masterFxSend.gain, channel === 'master' ? 1 : 0, this.ctx);
    this.channels.forEach((c, i) => c.setBeatFxSend(channel === i));
  }

  get currentBeatFxChannel(): BeatFxChannel {
    return this.beatFxChannel;
  }

  // ------------------------------------------------------------------- sync
  /** Picks a master deck (first playing deck if none) and keeps synced decks locked to it. */
  private syncLoop(): void {
    const current = this.clock.master;
    if (!current || !current.snapshot.loaded || (!current.snapshot.playing && this.decks.some((d) => d.snapshot.playing))) {
      const candidate = this.decks.find((d) => d.snapshot.playing && d.snapshot.bpm > 0) ?? null;
      if (candidate && candidate !== current) this.clock.setMasterDeck(candidate);
    }
    const master = this.clock.master;
    if (!master || master.snapshot.bpm <= 0) return;
    const masterBpm = master.currentBpm;
    for (const deck of this.decks) {
      if (deck === master || !deck.snapshot.synced || !deck.snapshot.loaded) continue;
      // Re-lock tempo when the master's tempo moves (phase is aligned on the SYNC press).
      let target = masterBpm;
      while (target / deck.snapshot.bpm > 1.5) target /= 2;
      while (target / deck.snapshot.bpm < 0.67) target *= 2;
      if (Math.abs(deck.currentBpm - target) > 0.005) deck.syncTo(masterBpm, null);
    }
  }

  /** SYNC button: lock tempo and phase to the master deck (or the clock). */
  syncDeck(index: number): void {
    const deck = this.deck(index);
    const master = this.clock.master;
    if (master && master !== deck && master.snapshot.loaded) {
      deck.syncTo(master.currentBpm, master.snapshot.playing ? master.beatAt() : null);
    } else if (!master || master === deck) {
      // Nothing else to follow: this deck becomes master.
      this.clock.setMasterDeck(deck);
      deck.setSynced(true);
    }
  }

  setMasterDeck(index: number): void {
    this.clock.setMasterDeck(this.deck(index));
  }

  dispose(): void {
    if (this.syncTimer) clearInterval(this.syncTimer);
    this.clock.stop();
    void this.ctx.close();
    AudioEngine.instance = null;
  }
}

export const getAudioEngine = (): AudioEngine => AudioEngine.get();
