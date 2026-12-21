import deckWorkletUrl from './worklets/deck-player.worklet.ts?worker&url';
import meterWorkletUrl from './worklets/peak-meter.worklet.ts?worker&url';
import recorderWorkletUrl from './worklets/recorder.worklet.ts?worker&url';
import { MidiControllerManager } from '../midi/MidiControllerManager';
import { CueOutput } from './CueOutput';
import { Deck } from './Deck';
import { clamp, rampParam, type CrossfaderCurve } from './dsp';
import { BeatFx } from './fx/BeatFx';
import { InsertPoint } from './InsertPoint';
import { MasterClock } from './MasterClock';
import { MeterTap } from './MeterTap';
import { MixerChannel } from './MixerChannel';
import { Sampler } from './Sampler';
import { StemPlayer } from './StemPlayer';
import { DECK_INDICES, type CrossfaderAssign, type DeckIndex, type StemGroup } from './types';

const SYNC_LOOP_MS = 25;

/** Audio buffer / latency preference (applies when the audio context is created, i.e. on the next start). */
export type LatencyChoice = 'interactive' | 'balanced' | 'playback' | '0.005' | '0.010' | '0.020';
export const LATENCY_KEY = 'leffrel.latencyHint';

export function storedLatencyChoice(): LatencyChoice {
  try {
    return (localStorage.getItem(LATENCY_KEY) as LatencyChoice | null) ?? 'interactive';
  } catch {
    return 'interactive';
  }
}

function storedLatencyHint(): AudioContextLatencyCategory | number {
  const choice = storedLatencyChoice();
  const seconds = Number(choice);
  return Number.isFinite(seconds) && seconds > 0 ? seconds : (choice as AudioContextLatencyCategory);
}

/** Where the Beat FX unit is inserted (FLX10 CH SELECT; FLX4 CH1 / CH2 / CH1&CH2 → master). */
export type BeatFxChannel = DeckIndex | 'master' | 'sampler' | 'mic';

/** Main output device state. */
export interface OutputStatus {
  deviceId: string;
  channels: number;
  /** Headphones on outputs 3/4 of the main device (DJ controller audio interface). */
  headphonesOn34: boolean;
}

/**
 * Global audio engine shared by all four workspaces (DAW, DJ, Decomposer,
 * Instruments): one AudioContext, the AudioWorklet modules, four decks with
 * their mixer channels, master bus + limiter + meters, the Beat FX insert,
 * headphone cue (separate device or outputs 3/4 of a controller), sampler,
 * the master tempo clock, mix-point automation and the Web MIDI manager.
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
  /** Sum of the DJ channels. */
  masterBus!: GainNode;
  /** Direct bus for the Decomposer / DAW / instruments, bypassing the DJ mixer. */
  studioBus!: GainNode;
  masterGain!: GainNode;
  limiter!: DynamicsCompressorNode;
  masterMeter!: MeterTap;
  beatFx!: BeatFx;
  cue!: CueOutput;
  sampler!: Sampler;
  samplerVolume!: GainNode;
  private samplerCueSend!: GainNode;
  private masterInsert!: InsertPoint;
  private samplerInsert!: InsertPoint;
  private outputMerger!: ChannelMergerNode;
  private hpSplit: ChannelSplitterNode | null = null;
  private outputStatus: OutputStatus = { deviceId: 'default', channels: 2, headphonesOn34: false };

  private initPromise: Promise<void> | null = null;
  private crossfader = 0.5;
  private crossfaderCurve: CrossfaderCurve = 'smooth';
  private smartFader = false;
  private beatFxChannel: BeatFxChannel = 'master';
  private fxPart: StemGroup | null = null;
  private syncTimer: ReturnType<typeof setInterval> | null = null;
  private eqKillDb = -26;
  private lastPositions: number[] = [0, 0, 0, 0];

  private constructor() {
    this.ctx = new AudioContext({ latencyHint: storedLatencyHint() });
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
    await Promise.all([ctx.audioWorklet.addModule(deckWorkletUrl), ctx.audioWorklet.addModule(meterWorkletUrl), ctx.audioWorklet.addModule(recorderWorkletUrl)]);

    this.beatFx = new BeatFx(ctx);
    this.beatFx.setBeatTimeProvider(() => this.clock.timeOfBeat(Math.ceil(this.clock.beat)));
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
    this.cue = new CueOutput(ctx);
    this.masterInsert = new InsertPoint(ctx, this.beatFx.input, this.beatFx.output);
    this.samplerInsert = new InsertPoint(ctx, this.beatFx.input, this.beatFx.output);

    this.sampler = new Sampler(ctx);
    this.samplerVolume = ctx.createGain();
    this.samplerCueSend = ctx.createGain();
    this.samplerCueSend.gain.value = 0;
    this.sampler.output.connect(this.samplerVolume).connect(this.samplerInsert.input);
    this.samplerInsert.output.connect(this.masterBus);
    this.samplerVolume.connect(this.samplerCueSend).connect(this.cue.cueInput);

    this.masterBus.connect(this.masterInsert.input);
    this.masterInsert.output.connect(this.masterGain);
    this.studioBus.connect(this.masterGain);
    this.masterGain.connect(this.limiter);
    this.limiter.connect(this.masterMeter.input);
    this.limiter.connect(this.cue.masterInput);

    // Outputs: channels 1/2 = master; 3/4 = headphones when the device has them.
    this.outputMerger = ctx.createChannelMerger(4);
    const masterSplit = ctx.createChannelSplitter(2);
    this.limiter.connect(masterSplit);
    masterSplit.connect(this.outputMerger, 0, 0);
    masterSplit.connect(this.outputMerger, 1, 1);
    this.outputMerger.connect(ctx.destination);
    this.configureDestination();

    this.decks = DECK_INDICES.map((i) => new Deck(ctx, i));
    this.channels = DECK_INDICES.map(() => new MixerChannel(ctx, this.beatFx.input, this.beatFx.output, this.eqKillDb));
    this.decks.forEach((deck, i) => {
      const channel = this.channels[i]!;
      deck.node.connect(channel.partIn, 0);
      deck.node.connect(channel.restIn, 1);
      channel.output.connect(this.masterBus);
      channel.cueSend.connect(this.cue.cueInput);
    });
    // Default crossfader assignment: decks 1/3 on A, 2/4 on B.
    this.setCrossfaderAssign(0, 'A');
    this.setCrossfaderAssign(1, 'B');
    this.setCrossfaderAssign(2, 'A');
    this.setCrossfaderAssign(3, 'B');
    this.setCrossfader(0.5);
    this.applyBeatFxRouting();

    this.clock.onTempo((bpm) => {
      this.beatFx.setBpm(bpm);
      this.channels.forEach((c) => c.setBpm(bpm));
    });
    this.clock.onTransport(() => this.alignToTransport());
    this.clock.start();
    this.syncTimer = setInterval(() => this.tick(), SYNC_LOOP_MS);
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
    player.connect(output);
    output.connect(this.studioBus);
    output.connect(meter.input);
    return { player, output, meter };
  }

  // ----------------------------------------------------------------- output
  private configureDestination(): void {
    const dest = this.ctx.destination;
    const channels = Math.max(2, Math.min(4, dest.maxChannelCount));
    dest.channelCount = channels;
    dest.channelCountMode = 'explicit';
    dest.channelInterpretation = channels >= 4 ? 'discrete' : 'speakers';
    const on34 = channels >= 4;
    if (on34 && !this.hpSplit) {
      const hpSplit = this.ctx.createChannelSplitter(2);
      this.cue.mixOutput.connect(hpSplit);
      hpSplit.connect(this.outputMerger, 0, 2);
      hpSplit.connect(this.outputMerger, 1, 3);
      this.hpSplit = hpSplit;
    } else if (!on34 && this.hpSplit) {
      this.cue.mixOutput.disconnect(this.hpSplit);
      this.hpSplit = null;
    }
    this.cue.useControllerOutputs(on34);
    this.outputStatus = { ...this.outputStatus, channels, headphonesOn34: on34 };
  }

  get output(): OutputStatus {
    return this.outputStatus;
  }

  /**
   * Picks the main output device (e.g. the DDJ's built-in audio interface).
   * With a ≥ 4-channel device, master plays on 1/2 and headphones on 3/4.
   */
  async setOutputDevice(deviceId: string): Promise<OutputStatus> {
    const ctx = this.ctx as AudioContext & { setSinkId?: (id: string) => Promise<void> };
    if (!ctx.setSinkId) throw new Error('This runtime cannot switch the output device');
    await ctx.setSinkId(deviceId === 'default' ? '' : deviceId);
    this.outputStatus = { ...this.outputStatus, deviceId };
    this.configureDestination();
    return this.outputStatus;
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

  setCrossfaderCurve(curve: CrossfaderCurve): void {
    this.crossfaderCurve = curve;
    this.channels.forEach((c) => c.setCrossfaderCurve(curve));
  }

  get currentCrossfaderCurve(): CrossfaderCurve {
    return this.crossfaderCurve;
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
    if (this.smartFader && Math.abs(this.crossfader - 0.5) > 0.02) {
      const incomingSide: CrossfaderAssign = this.crossfader > 0.5 ? 'B' : 'A';
      const outgoing = this.decks.find((d, i) => d.snapshot.playing && this.channels[i]!.crossfaderAssign !== incomingSide);
      this.decks.forEach((d, i) => {
        if (outgoing && d !== outgoing && this.channels[i]!.crossfaderAssign === incomingSide && d.snapshot.loaded && !d.snapshot.synced) {
          d.syncTo(outgoing.currentBpm, outgoing.snapshot.playing ? outgoing.beatAt() : null);
        }
      });
    }
  }

  setMasterLevel(value: number): void {
    rampParam(this.masterGain.gain, clamp(value, 0, 1) ** 2 * 1.4, this.ctx);
  }

  setSamplerVolume(value: number): void {
    rampParam(this.samplerVolume.gain, clamp(value, 0, 1) ** 2 * 1.4, this.ctx);
  }

  setSamplerCue(enabled: boolean): void {
    rampParam(this.samplerCueSend.gain, enabled ? 1 : 0, this.ctx);
  }

  // ---------------------------------------------------------------- beat fx
  /** Moves the Beat FX insert (and applies FX PART SELECT for channel inserts). */
  setBeatFxChannel(channel: BeatFxChannel): void {
    this.beatFxChannel = channel;
    this.applyBeatFxRouting();
  }

  /** FX PART SELECT: Color FX and the channel Beat FX act only on this stem group (null = whole track). */
  setFxPart(part: StemGroup | null): void {
    this.fxPart = part;
    this.decks.forEach((d) => d.setFxPart(part));
    this.applyBeatFxRouting();
  }

  get currentFxPart(): StemGroup | null {
    return this.fxPart;
  }

  private applyBeatFxRouting(): void {
    const target = this.beatFxChannel;
    const engage = new Set<InsertPoint>();
    if (target === 'master') engage.add(this.masterInsert);
    if (target === 'sampler') engage.add(this.samplerInsert);
    this.channels.forEach((c, i) => {
      if (target !== i) return;
      // With stems and a part selected, the effect only hears that part (pre-fader);
      // otherwise it sits post-fader so echo tails outlive a fader pull.
      const partMode = this.fxPart !== null && this.decks[i]!.hasStems;
      engage.add(partMode ? c.partInsert : c.postInsert);
    });
    const all = [this.masterInsert, this.samplerInsert, ...this.channels.flatMap((c) => [c.partInsert, c.postInsert])];
    // Disengage first so two inserts are never connected at once (that would form a cycle).
    all.filter((p) => !engage.has(p)).forEach((p) => p.setEngaged(false));
    engage.forEach((p) => p.setEngaged(true));
  }

  get currentBeatFxChannel(): BeatFxChannel {
    return this.beatFxChannel;
  }

  // ------------------------------------------------------------------- tick
  /** Picks a master deck, keeps synced decks locked to the clock, and runs mix-point links. */
  private tick(): void {
    const clock = this.clock;
    if (clock.selection === 'auto') {
      const current = clock.master;
      if (!current || !current.snapshot.loaded || (!current.snapshot.playing && this.decks.some((d) => d.snapshot.playing))) {
        const candidate = this.decks.find((d) => d.snapshot.playing && d.snapshot.bpm > 0) ?? null;
        if (candidate && candidate !== current) clock.setMasterDeck(candidate);
      }
    } else if (clock.master !== this.decks[clock.selection]) {
      clock.setMasterDeck(this.decks[clock.selection] ?? null);
    }

    // In DAW mode every SYNCed deck (the master one too) follows the clock tempo;
    // otherwise SYNCed decks follow the master deck.
    const master = clock.mode === 'daw' ? null : clock.master;
    const referenceBpm = clock.mode === 'daw' ? clock.bpm : master && master.snapshot.bpm > 0 ? master.currentBpm : 0;
    if (referenceBpm > 0) {
      for (const deck of this.decks) {
        if (deck === master || !deck.snapshot.synced || !deck.snapshot.loaded) continue;
        // Re-lock tempo when the reference moves (phase is aligned on SYNC and on DAW play / seek).
        let target = referenceBpm;
        while (target / deck.snapshot.bpm > 1.5) target /= 2;
        while (target / deck.snapshot.bpm < 0.67) target *= 2;
        if (Math.abs(deck.currentBpm - target) > 0.005) deck.syncTo(referenceBpm, null);
      }
    }
    this.runMixPointLinks();
  }

  /** DAW mode: when the DAW starts or jumps, SYNCed playing decks snap to its beat phase. */
  private alignToTransport(): void {
    if (this.clock.mode !== 'daw' || !this.clock.running) return;
    for (const deck of this.decks) {
      if (deck.snapshot.synced && deck.snapshot.playing) deck.syncTo(this.clock.bpm, this.clock.beat);
    }
  }

  /**
   * MIX POINT LINK: when a playing deck crosses its mix point, every other
   * deck with LINK armed starts from its own mix point, tempo-synced.
   */
  private runMixPointLinks(): void {
    this.decks.forEach((outgoing, i) => {
      const position = outgoing.getPosition();
      const previous = this.lastPositions[i]!;
      this.lastPositions[i] = position;
      const mixOut = outgoing.mixPointPosition;
      if (!outgoing.snapshot.playing || mixOut === null) return;
      if (!(previous < mixOut && position >= mixOut && position - previous < 0.5)) return;
      for (const incoming of this.decks) {
        if (incoming === outgoing || !incoming.snapshot.mixPointLink || incoming.snapshot.playing) continue;
        const mixIn = incoming.mixPointPosition;
        if (mixIn === null) continue;
        incoming.syncTo(outgoing.currentBpm, null);
        incoming.seek(mixIn);
        incoming.play();
        incoming.setMixPointLink(false);
      }
    });
  }

  /** SYNC button: lock tempo and phase to the clock (DAW mode) or to the master deck (or become master). */
  syncDeck(index: number): void {
    const deck = this.deck(index);
    if (this.clock.mode === 'daw') {
      deck.syncTo(this.clock.bpm, this.clock.running ? this.clock.beat : null);
      return;
    }
    const master = this.clock.master;
    if (master && master !== deck && master.snapshot.loaded) {
      deck.syncTo(master.currentBpm, master.snapshot.playing ? master.beatAt() : null);
    } else {
      this.clock.setMasterDeck(deck);
      deck.setSynced(true);
    }
  }

  /** KEY SYNC: match this deck's key to the master deck's playing key. */
  keySyncDeck(index: number): void {
    const deck = this.deck(index);
    const master = this.clock.master;
    const reference = master && master !== deck ? master : this.decks.find((d) => d !== deck && d.snapshot.playing && d.snapshot.key);
    deck.keySyncTo(reference?.playingKey ?? null);
  }

  /** MASTER button. With a fixed deck-master selection, the selection moves to this deck. */
  setMasterDeck(index: number): void {
    if (this.clock.selection !== 'auto') this.clock.setSelection(index as DeckIndex);
    this.clock.setMasterDeck(this.deck(index));
  }

  dispose(): void {
    if (this.syncTimer) clearInterval(this.syncTimer);
    this.clock.stop();
    this.midi.allOff();
    void this.ctx.close();
    AudioEngine.instance = null;
  }
}

export const getAudioEngine = (): AudioEngine => AudioEngine.get();
