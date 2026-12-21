import { create } from 'zustand';
import type { EffectState } from '@/studio/fx/types';
import { clonePatch, type KeysPatch } from '@/studio/keys/patch';
import { freshChain, KEYS_PRESETS } from '@/studio/keys/presets';
import { analyzer } from '@/engine/analysis/analyzer';
import type { WaveformData } from '@/engine/analysis/trackAnalysis';
import { defaultKit, type DrumKitConfig } from '@/studio/drums/kit';
import { patternToNotes, STEP_BEATS, type DrumPattern } from '@/studio/drums/pattern';
import {
  clipEnd,
  defaultMixer,
  emptyProject,
  secondsToBeats,
  splitClip,
  TRACK_COLORS,
  uid,
  type AudioClip,
  type Beat,
  type Clip,
  type InstrumentConfig,
  type MidiClip,
  type MixerSettings,
  type Note,
  type Project,
  type Track,
} from '@/studio/model';
import { cloneParams, INIT_PATCH, type SynthParams } from '@/studio/synth/params';

const HISTORY_LIMIT = 100;
const MERGE_WINDOW_MS = 1200;

export type DawView = 'arrange' | 'mixer';

interface DawState {
  project: Project;
  past: Project[];
  future: Project[];
  selectedTrackId: string | null;
  selectedClipIds: string[];
  /** MIDI clip open in the piano roll. */
  editing: { trackId: string; clipId: string } | null;
  /** Track whose instrument editor is open. */
  instrumentTrackId: string | null;
  view: DawView;
  /** Snap grid in beats (0 = off). */
  grid: Beat;
  pxPerBeat: number;

  /** True while the master clock drives the project tempo (Deck master mode): undo / redo keep the live tempo. */
  tempoExternal: boolean;
  /** Tempo pushed by the master clock: no undo step. */
  setTempoFromClock(bpm: number): void;
  /** Replaces the whole project (opening a file): clears history and selection. */
  replaceProject(project: Project, view?: Partial<Pick<DawState, 'grid' | 'pxPerBeat'>>): void;
  /** Applies a project change. Changes sharing `mergeKey` within ~1 s are one undo step (drags, knobs). */
  update(fn: (p: Project) => Project, mergeKey?: string): void;
  undo(): void;
  redo(): void;
  set(patch: Partial<Pick<DawState, 'selectedTrackId' | 'selectedClipIds' | 'editing' | 'instrumentTrackId' | 'view' | 'grid' | 'pxPerBeat'>>): void;

  addTrack(kind: 'audio' | 'synth' | 'drums' | 'keys', options?: { name?: string; params?: SynthParams; kit?: DrumKitConfig; patch?: KeysPatch; inserts?: EffectState[] }): string;
  removeTrack(id: string): void;
  patchTrack(id: string, patch: Partial<Pick<Track, 'name' | 'color' | 'armed'>>): void;
  patchMixer(id: string, patch: Partial<MixerSettings>, mergeKey?: string): void;
  setInstrument(id: string, config: InstrumentConfig, mergeKey?: string): void;

  addAudioClip(trackId: string | null, buffer: AudioBuffer, name: string, start: Beat, waveform?: WaveformData): Promise<string>;
  addAlignedTracks(group: string, items: { name: string; color: string; buffer: AudioBuffer; waveform: WaveformData }[], start?: Beat): void;
  addMidiClip(trackId: string, start: Beat, length: Beat, notes?: Note[], name?: string): string;
  addDrumPatternTrack(pattern: DrumPattern, kit: DrumKitConfig, bars: number): void;
  patchClip(trackId: string, clipId: string, patch: Partial<AudioClip> | Partial<MidiClip>, mergeKey?: string): void;
  replaceClip(trackId: string, clip: Clip, mergeKey?: string): void;
  moveClip(fromTrackId: string, clipId: string, toTrackId: string, start: Beat, mergeKey?: string): void;
  deleteClips(ids: string[]): void;
  duplicateClips(ids: string[]): void;
  splitClipsAt(ids: string[], beat: Beat): void;
  setNotes(trackId: string, clipId: string, notes: Note[], mergeKey?: string): void;
}

const mapTrack = (p: Project, id: string, fn: (t: Track) => Track): Project => ({ ...p, tracks: p.tracks.map((t) => (t.id === id ? fn(t) : t)) });
const mapClip = (p: Project, trackId: string, clipId: string, fn: (c: Clip) => Clip): Project =>
  mapTrack(p, trackId, (t) => ({ ...t, clips: t.clips.map((c) => (c.id === clipId ? fn(c) : c)) }));

export function findClip(p: Project, clipId: string): { track: Track; clip: Clip } | null {
  for (const track of p.tracks) {
    const clip = track.clips.find((c) => c.id === clipId);
    if (clip) return { track, clip };
  }
  return null;
}

let lastMerge: { key: string; at: number } | null = null;

export const useDawStore = create<DawState>((set, get) => {
  const nextColor = () => TRACK_COLORS[get().project.tracks.length % TRACK_COLORS.length]!;
  const newTrack = (kind: Track['kind'], name: string, instrument?: InstrumentConfig, color = nextColor()): Track => ({
    id: uid('trk'),
    name,
    color,
    kind,
    instrument,
    clips: [],
    mixer: defaultMixer(),
    armed: false,
  });

  return {
    project: emptyProject(),
    past: [],
    future: [],
    selectedTrackId: null,
    selectedClipIds: [],
    editing: null,
    instrumentTrackId: null,
    view: 'arrange',
    grid: 1,
    pxPerBeat: 32,
    tempoExternal: false,

    setTempoFromClock(bpm) {
      const project = get().project;
      if (Math.abs(project.bpm - bpm) < 1e-6) return;
      set({ project: { ...project, bpm } });
    },
    replaceProject(project, view = {}) {
      lastMerge = null;
      set({ project, past: [], future: [], selectedTrackId: null, selectedClipIds: [], editing: null, instrumentTrackId: null, ...view });
    },

    update(fn, mergeKey) {
      const before = get().project;
      const after = fn(before);
      if (after === before) return;
      const now = performance.now();
      const merge = mergeKey && lastMerge && lastMerge.key === mergeKey && now - lastMerge.at < MERGE_WINDOW_MS;
      lastMerge = mergeKey ? { key: mergeKey, at: now } : null;
      set((s) => ({
        project: after,
        past: merge ? s.past : [...s.past.slice(-HISTORY_LIMIT + 1), before],
        future: [],
      }));
    },
    undo() {
      const { past, project, future } = get();
      const previous = past.at(-1);
      if (!previous) return;
      lastMerge = null;
      const restored = get().tempoExternal ? { ...previous, bpm: project.bpm } : previous;
      set({ project: restored, past: past.slice(0, -1), future: [project, ...future] });
    },
    redo() {
      const { past, project, future } = get();
      const next = future[0];
      if (!next) return;
      lastMerge = null;
      const restored = get().tempoExternal ? { ...next, bpm: project.bpm } : next;
      set({ project: restored, past: [...past, project], future: future.slice(1) });
    },
    set(patch) {
      set(patch);
    },


    addTrack(kind, options = {}) {
      const count = get().project.tracks.filter((t) => (kind === 'audio' ? t.kind === 'audio' : t.instrument?.type === kind)).length + 1;
      const track =
        kind === 'audio'
          ? newTrack('audio', options.name ?? `Audio ${count}`)
          : kind === 'synth'
            ? newTrack('instrument', options.name ?? `Synth ${count}`, { type: 'synth', params: cloneParams(options.params ?? INIT_PATCH) })
            : kind === 'keys'
              ? newTrack('instrument', options.name ?? `Keys ${count}`, { type: 'keys', patch: clonePatch(options.patch ?? KEYS_PRESETS[0]!.patch) })
              : newTrack('instrument', options.name ?? `Drums ${count}`, { type: 'drums', kit: options.kit ?? defaultKit() });
      if (options.inserts) track.mixer = { ...track.mixer, inserts: freshChain(options.inserts) };
      get().update((p) => ({ ...p, tracks: [...p.tracks, track] }));
      set({ selectedTrackId: track.id });
      return track.id;
    },
    removeTrack(id) {
      get().update((p) => ({ ...p, tracks: p.tracks.filter((t) => t.id !== id) }));
      set((s) => ({
        selectedTrackId: s.selectedTrackId === id ? null : s.selectedTrackId,
        editing: s.editing?.trackId === id ? null : s.editing,
        instrumentTrackId: s.instrumentTrackId === id ? null : s.instrumentTrackId,
      }));
    },
    patchTrack(id, patch) {
      get().update((p) => {
        // Arming is exclusive: one record target at a time.
        const tracks = patch.armed ? p.tracks.map((t) => ({ ...t, armed: t.id === id })) : p.tracks;
        return mapTrack({ ...p, tracks }, id, (t) => ({ ...t, ...patch }));
      });
    },
    patchMixer(id, patch, mergeKey) {
      get().update((p) => mapTrack(p, id, (t) => ({ ...t, mixer: { ...t.mixer, ...patch } })), mergeKey);
    },
    setInstrument(id, config, mergeKey) {
      get().update((p) => mapTrack(p, id, (t) => ({ ...t, instrument: config })), mergeKey);
    },

    async addAudioClip(trackId, buffer, name, start, waveform) {
      const wf = waveform ?? (await analyzer.waveform(buffer, false));
      const clip: AudioClip = { kind: 'audio', id: uid('clip'), name, start, buffer, waveform: wf, offset: 0, duration: buffer.duration, gain: 1, fadeIn: 0, fadeOut: 0 };
      let target = trackId;
      get().update((p) => {
        if (target && p.tracks.some((t) => t.id === target && t.kind === 'audio')) return mapTrack(p, target, (t) => ({ ...t, clips: [...t.clips, clip] }));
        const track = { ...newTrack('audio', name.replace(/\.[^.]+$/, '')), clips: [clip] };
        target = track.id;
        return { ...p, tracks: [...p.tracks, track] };
      });
      set({ selectedClipIds: [clip.id], selectedTrackId: target });
      return clip.id;
    },
    addAlignedTracks(group, items, start = 0) {
      get().update((p) => ({
        ...p,
        tracks: [
          ...p.tracks,
          ...items.map((item) => ({
            ...newTrack('audio', `${group} · ${item.name}`, undefined, item.color),
            clips: [
              { kind: 'audio', id: uid('clip'), name: item.name, start, buffer: item.buffer, waveform: item.waveform, offset: 0, duration: item.buffer.duration, gain: 1, fadeIn: 0, fadeOut: 0 } satisfies AudioClip,
            ],
          })),
        ],
      }));
    },
    addMidiClip(trackId, start, length, notes = [], name) {
      const clip: MidiClip = { kind: 'midi', id: uid('clip'), name: name ?? 'MIDI', start, length, notes };
      get().update((p) => mapTrack(p, trackId, (t) => ({ ...t, clips: [...t.clips, clip] })));
      set({ selectedClipIds: [clip.id], selectedTrackId: trackId });
      return clip.id;
    },
    addDrumPatternTrack(pattern, kit, bars) {
      const patternBars = (pattern.steps * STEP_BEATS) / get().project.beatsPerBar;
      const repeats = Math.max(1, Math.round(bars / patternBars));
      const trackId = get().addTrack('drums', { kit });
      get().addMidiClip(trackId, 0, repeats * pattern.steps * STEP_BEATS, patternToNotes(pattern, repeats), 'Beat');
    },
    patchClip(trackId, clipId, patch, mergeKey) {
      get().update((p) => mapClip(p, trackId, clipId, (c) => ({ ...c, ...patch }) as Clip), mergeKey);
    },
    replaceClip(trackId, clip, mergeKey) {
      get().update((p) => mapClip(p, trackId, clip.id, () => clip), mergeKey);
    },
    moveClip(fromTrackId, clipId, toTrackId, start, mergeKey) {
      get().update((p) => {
        const found = findClip(p, clipId);
        if (!found) return p;
        const target = p.tracks.find((t) => t.id === toTrackId);
        // Audio clips go on audio tracks, MIDI clips on instrument tracks.
        const compatible = target && (found.clip.kind === 'audio') === (target.kind === 'audio');
        const destination = compatible ? toTrackId : fromTrackId;
        const moved = { ...found.clip, start: Math.max(0, start) };
        const without = mapTrack(p, fromTrackId, (t) => ({ ...t, clips: t.clips.filter((c) => c.id !== clipId) }));
        return mapTrack(without, destination, (t) => ({ ...t, clips: [...t.clips, moved] }));
      }, mergeKey);
    },
    deleteClips(ids) {
      if (ids.length === 0) return;
      get().update((p) => ({ ...p, tracks: p.tracks.map((t) => ({ ...t, clips: t.clips.filter((c) => !ids.includes(c.id)) })) }));
      set((s) => ({ selectedClipIds: [], editing: s.editing && ids.includes(s.editing.clipId) ? null : s.editing }));
    },
    duplicateClips(ids) {
      if (ids.length === 0) return;
      const copies: string[] = [];
      get().update((p) => {
        const bpm = p.bpm;
        return {
          ...p,
          tracks: p.tracks.map((t) => {
            const extra = t.clips
              .filter((c) => ids.includes(c.id))
              .map((c) => {
                const copy = { ...c, id: uid('clip'), start: clipEnd(c, bpm) } as Clip;
                if (copy.kind === 'midi') copy.notes = copy.notes.map((n) => ({ ...n, id: uid('note') }));
                copies.push(copy.id);
                return copy;
              });
            return extra.length ? { ...t, clips: [...t.clips, ...extra] } : t;
          }),
        };
      });
      set({ selectedClipIds: copies });
    },
    splitClipsAt(ids, beat) {
      get().update((p) => ({
        ...p,
        tracks: p.tracks.map((t) => ({
          ...t,
          clips: t.clips.flatMap((c) => (ids.length === 0 || ids.includes(c.id) ? (splitClip(c, beat, p.bpm) ?? [c]) : [c])),
        })),
      }));
    },
    setNotes(trackId, clipId, notes, mergeKey) {
      get().update((p) => mapClip(p, trackId, clipId, (c) => (c.kind === 'midi' ? { ...c, notes } : c)), mergeKey);
    },
  };
});

/** Length in beats an audio buffer occupies at the project tempo. */
export const bufferBeats = (buffer: AudioBuffer) => secondsToBeats(buffer.duration, useDawStore.getState().project.bpm);
