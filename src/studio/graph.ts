import { MeterTap } from '@/engine/MeterTap';
import { DrumSampler } from './drums/DrumSampler';
import type { Instrument } from './instrument';
import { ChannelStrip, DelayReturn, ReverbReturn } from './mixer';
import { beatsToSeconds, dbToGain, isAudible, type AudioClip, type InstrumentConfig, type PlaybackEvent, type Project, type Track } from './model';
import { PianoEngine } from './keys/PianoEngine';
import { PolySynth } from './synth/PolySynth';

export function createInstrument(ctx: BaseAudioContext, config: InstrumentConfig): Instrument {
  if (config.type === 'keys') return new PianoEngine(ctx, config.patch);
  return config.type === 'synth' ? new PolySynth(ctx, config.params) : new DrumSampler(ctx, config.kit);
}

function updateInstrument(instrument: Instrument, config: InstrumentConfig): boolean {
  if (config.type === 'synth' && instrument instanceof PolySynth) instrument.setParams(config.params);
  else if (config.type === 'drums' && instrument instanceof DrumSampler) instrument.setKit(config.kit);
  else if (config.type === 'keys' && instrument instanceof PianoEngine) instrument.setPatch(config.patch);
  else return false;
  return true;
}

interface TrackNodes {
  strip: ChannelStrip;
  instrument: Instrument | null;
  instrumentConfig: InstrumentConfig | undefined;
}

/**
 * The audio graph for a project on any context (live AudioContext or an
 * OfflineAudioContext for export): channel strips, instruments, reverb and
 * delay returns and the master. `sync(project)` brings it in line with the
 * current project data; `schedule()` plays events at context times.
 */
export class ProjectGraph {
  readonly master: GainNode;
  readonly masterMeter: MeterTap | null;
  readonly reverb: ReverbReturn;
  readonly delay: DelayReturn;
  private readonly tracks = new Map<string, TrackNodes>();
  private readonly sources = new Set<{ source: AudioBufferSourceNode; gain: GainNode }>();
  private project: Project | null = null;

  constructor(readonly ctx: BaseAudioContext, destination: AudioNode) {
    this.master = ctx.createGain();
    this.master.connect(destination);
    this.masterMeter = ctx instanceof AudioContext ? new MeterTap(ctx) : null;
    if (this.masterMeter) this.master.connect(this.masterMeter.input);
    this.reverb = new ReverbReturn(ctx, this.master);
    this.delay = new DelayReturn(ctx, this.master);
  }

  strip(trackId: string): ChannelStrip | undefined {
    return this.tracks.get(trackId)?.strip;
  }

  instrument(trackId: string): Instrument | null {
    return this.tracks.get(trackId)?.instrument ?? null;
  }

  sync(project: Project): void {
    this.project = project;
    const seen = new Set<string>();
    for (const track of project.tracks) {
      seen.add(track.id);
      let nodes = this.tracks.get(track.id);
      if (!nodes) {
        nodes = { strip: new ChannelStrip(this.ctx, this.master, this.reverb.input, this.delay.input), instrument: null, instrumentConfig: undefined };
        this.tracks.set(track.id, nodes);
      }
      this.syncInstrument(nodes, track);
      nodes.strip.apply(track.mixer, isAudible(track, project.tracks), project.bpm);
    }
    for (const [id, nodes] of this.tracks) {
      if (seen.has(id)) continue;
      nodes.instrument?.dispose();
      nodes.strip.dispose();
      this.tracks.delete(id);
    }
    this.reverb.apply(project.returns.reverb);
    this.delay.apply(project.returns.delay, project.bpm);
    const gain = dbToGain(project.master.volumeDb);
    if (this.ctx instanceof OfflineAudioContext) this.master.gain.value = gain;
    else this.master.gain.setTargetAtTime(gain, this.ctx.currentTime, 0.015);
  }

  private syncInstrument(nodes: TrackNodes, track: Track): void {
    const config = track.kind === 'instrument' ? track.instrument : undefined;
    if (config === nodes.instrumentConfig) return;
    if (config && nodes.instrument && updateInstrument(nodes.instrument, config)) {
      nodes.instrumentConfig = config;
      return;
    }
    nodes.instrument?.dispose();
    nodes.instrument = config ? createInstrument(this.ctx, config) : null;
    nodes.instrument?.output.connect(nodes.strip.input);
    nodes.instrumentConfig = config;
  }

  /** Plays one event; `at` is the context time of the event's beat. */
  schedule(event: PlaybackEvent, at: number, offAt?: number): void {
    const nodes = this.tracks.get(event.trackId);
    if (!nodes) return;
    if (event.type === 'audio') this.playAudio(nodes.strip, event.clip, event.offset, event.duration, at);
    else {
      nodes.instrument?.noteOn(event.pitch, event.velocity, at);
      if (offAt !== undefined) nodes.instrument?.noteOff(event.pitch, offAt);
    }
  }

  private playAudio(strip: ChannelStrip, clip: AudioClip, offset: number, duration: number, at: number): void {
    const ctx = this.ctx;
    const source = ctx.createBufferSource();
    source.buffer = clip.buffer;
    const gain = ctx.createGain();
    const g = clip.gain;
    const position = offset - clip.offset; // seconds into the clip where playback starts
    const p = gain.gain;
    // Fade in (possibly already part-way through it)
    if (clip.fadeIn > 0 && position < clip.fadeIn) {
      p.setValueAtTime(g * (position / clip.fadeIn), at);
      p.linearRampToValueAtTime(g, at + (clip.fadeIn - position));
    } else p.setValueAtTime(g, at);
    // Fade out, or a 4 ms de-click when the event is cut short (loop end)
    const end = at + duration;
    const clipEndsHere = Math.abs(position + duration - clip.duration) < 1e-3;
    if (clipEndsHere && clip.fadeOut > 0) {
      const fadeInEnd = at + Math.max(0, clip.fadeIn - position);
      const foStart = Math.max(fadeInEnd, end - clip.fadeOut);
      p.setValueAtTime(g * Math.min(1, (end - foStart) / clip.fadeOut), foStart);
      p.linearRampToValueAtTime(0, end);
    } else if (!clipEndsHere) {
      p.setValueAtTime(g, Math.max(at, end - 0.004));
      p.linearRampToValueAtTime(0, end);
    }
    source.connect(gain).connect(strip.input);
    const entry = { source, gain };
    this.sources.add(entry);
    source.onended = () => {
      this.sources.delete(entry);
      gain.disconnect();
    };
    source.start(at, offset, duration);
  }

  /** Stops every scheduled clip and releases all notes (5 ms fade). */
  stopAll(): void {
    const t = this.ctx.currentTime;
    for (const { source, gain } of this.sources) {
      gain.gain.cancelScheduledValues(t);
      gain.gain.setValueAtTime(gain.gain.value, t);
      gain.gain.linearRampToValueAtTime(0, t + 0.005);
      try {
        source.stop(t + 0.01);
      } catch {
        // not started yet / already stopped
      }
    }
    this.sources.clear();
    for (const nodes of this.tracks.values()) {
      nodes.instrument?.allNotesOff(t);
      if (nodes.instrument instanceof DrumSampler) nodes.instrument.stopAll(t);
    }
  }

  dispose(): void {
    this.stopAll();
    for (const nodes of this.tracks.values()) {
      nodes.instrument?.dispose();
      nodes.strip.dispose();
    }
    this.tracks.clear();
    this.master.disconnect();
  }

  /** Context time for a beat offset from `anchorBeat` at `anchorTime`. */
  timeOf(beat: number, anchorBeat: number, anchorTime: number): number {
    return anchorTime + beatsToSeconds(beat - anchorBeat, this.project?.bpm ?? 120);
  }
}
