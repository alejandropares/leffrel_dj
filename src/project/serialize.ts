import { analyzer } from '@/engine/analysis/analyzer';
import { AudioEngine } from '@/engine/AudioEngine';
import { mixdown } from '@/engine/Deck';
import { SAMPLER_SLOTS } from '@/engine/Sampler';
import type { DeckIndex } from '@/engine/types';
import { applyDjState, loadItemToDeck } from '@/store/controlRouter';
import { useDawStore } from '@/store/dawStore';
import { useDjStore } from '@/store/djStore';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import { useLibraryStore, type LibraryItem } from '@/store/libraryStore';
import { persistedKeys, useKeysStore } from '@/store/keysStore';
import { normalizePatch } from '@/studio/keys/patch';
import { KEYS_PRESETS } from '@/studio/keys/presets';
import { getSampleSet, registerSampleSet } from '@/studio/keys/sampleSets';
import { getSample, isBuiltinSample, restoreSample } from '@/studio/drums/kit';
import { normalizeEffectState } from '@/studio/fx/registry';
import type { EffectState } from '@/studio/fx/types';
import { defaultMixer, type Clip, type Project, type Track } from '@/studio/model';
import { Rack } from '@/studio/Rack';
import { StudioEngine } from '@/studio/StudioEngine';
import { KeysRack } from '@/studio/keys/KeysRack';
import { AssetCollector, decodeAsset, type PreparedAsset } from './assets';
import { PROJECT_FORMAT, PROJECT_VERSION, type ProjectFile, type StoredClip, type StoredDeck, type StoredLibraryItem, type StoredTrack } from './format';

const APP_VERSION = '0.1.0';
const engine = () => AudioEngine.get();

export type ProgressFn = (label: string, fraction: number) => void;

// =================================================================== collect

export interface CollectedProject {
  file: ProjectFile;
  assets: PreparedAsset[];
}

/** Drum sample ids referenced by DAW drum tracks and the Instruments rack. */
function referencedSampleIds(project: Project): string[] {
  const ids = new Set<string>();
  const kits = [useInstrumentsStore.getState().kit, ...project.tracks.flatMap((t) => (t.instrument?.type === 'drums' ? [t.instrument.kit] : []))];
  for (const kit of kits) for (const pad of kit.pads) if (pad.sampleId && !isBuiltinSample(pad.sampleId)) ids.add(pad.sampleId);
  return [...ids];
}

/** Snapshot of the whole session; audio buffers become asset references. */
export async function collectProject(name: string, progress?: ProgressFn): Promise<CollectedProject> {
  const assets = new AssetCollector();
  const daw = useDawStore.getState();
  const dj = useDjStore.getState();
  const instruments = useInstrumentsStore.getState();
  const library = useLibraryStore.getState().items;
  const clock = engine().clock;

  const tracks: StoredTrack[] = daw.project.tracks.map((track) => ({
    ...track,
    clips: track.clips.map((clip): StoredClip => {
      if (clip.kind === 'midi') return clip;
      const { buffer, waveform: _waveform, ...rest } = clip;
      return { ...rest, asset: assets.add(buffer, clip.name) };
    }),
  }));

  const storedLibrary: StoredLibraryItem[] = library.map((item) => ({
    id: item.id,
    kind: item.kind,
    title: item.title,
    artist: item.artist,
    sourcePath: item.sourcePath,
    addedAt: item.addedAt,
    stems: item.stems.map((stem) => ({ name: stem.name, asset: assets.add(stem.buffer, `${item.title} ${stem.name}`) })),
    analysis: item.analysis ? { beatGrid: item.analysis.beatGrid, key: item.analysis.key } : undefined,
  }));
  const libraryIds = new Set(library.map((i) => i.id));

  const decks: StoredDeck[] = engine().decks.map((deck) => {
    const s = deck.snapshot;
    return {
      index: deck.index,
      itemId: s.loaded && s.trackId && libraryIds.has(s.trackId) ? s.trackId : null,
      position: deck.getPosition(),
      cuePoint: s.cuePoint,
      hotCues: s.hotCues,
      hotCuePage: s.hotCuePage,
      loop: s.loop,
      tempoSlider: s.tempoSlider,
      tempoRange: s.tempoRange,
      rate: s.rate,
      tempoReset: s.tempoReset,
      keyLock: s.keyLock,
      keyShift: s.keyShift,
      quantize: s.quantize,
      slip: s.slip,
      vinyl: s.vinyl,
      synced: s.synced,
      mixPoint: s.mixPoint,
      stems: s.stems.map(({ gain, muted, soloed, phaseInverted }) => ({ gain, muted, soloed, phaseInverted })),
      stemGroups: { ...s.stemGroups },
    };
  });

  const sampler = engine()
    .sampler.getSlots()
    .map((slot) => (slot ? { name: slot.name, asset: assets.add(slot.buffer, slot.name) } : null));

  const samples = referencedSampleIds(daw.project).flatMap((id) => {
    const entry = getSample(id);
    return entry ? [{ id, name: entry.name, asset: assets.add(entry.buffer, entry.name) }] : [];
  });

  const keys = persistedKeys();
  const setIds = new Set<string>();
  for (const patch of [keys.patch, ...daw.project.tracks.flatMap((t) => (t.instrument?.type === 'keys' ? [t.instrument.patch] : []))]) {
    for (const layer of [patch.main, patch.layer]) if (layer?.source.engine === 'model' && layer.source.sampleSetId) setIds.add(layer.source.sampleSetId);
  }
  const sampleSets = [...setIds].flatMap((id) => {
    const set = getSampleSet(id);
    return set ? [{ id: set.id, name: set.name, zones: set.zones.map((z) => ({ root: z.root, velocity: z.velocity, file: z.file, asset: assets.add(z.buffer, `${set.name} ${z.file}`) })) }] : [];
  });

  const { assets: prepared, ids } = await assets.prepare((done, total) => progress?.('Preparing audio', done / Math.max(1, total)));
  const resolve = (key: string) => ids.get(key)!;
  for (const track of tracks) for (const clip of track.clips) if (clip.kind === 'audio') clip.asset = resolve(clip.asset);
  for (const item of storedLibrary) for (const stem of item.stems) stem.asset = resolve(stem.asset);
  for (const slot of sampler) if (slot) slot.asset = resolve(slot.asset);
  for (const sample of samples) sample.asset = resolve(sample.asset);
  for (const set of sampleSets) for (const zone of set.zones) zone.asset = resolve(zone.asset);

  const file: ProjectFile = {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    name,
    savedAt: new Date().toISOString(),
    app: { name: 'Leffrel DJ', version: APP_VERSION },
    clock: { mode: clock.mode, selection: clock.selection, bpm: clock.bpm },
    daw: { project: { ...daw.project, tracks }, view: { grid: daw.grid, pxPerBeat: daw.pxPerBeat } },
    library: storedLibrary,
    dj: {
      decks,
      mixer: {
        controller: dj.controller,
        channels: dj.channels,
        crossfader: dj.crossfader,
        crossfaderCurve: dj.crossfaderCurve,
        masterLevel: dj.masterLevel,
        boothLevel: dj.boothLevel,
        headphoneMix: dj.headphoneMix,
        headphoneLevel: dj.headphoneLevel,
        samplerVolume: dj.samplerVolume,
        colorFxType: dj.colorFxType,
        fxPart: dj.fxPart,
        beatFx: dj.beatFx,
        padMode: dj.padMode,
        layer: dj.layer,
      },
      sampler,
    },
    instruments: { tab: instruments.tab, synth: instruments.synth, kit: instruments.kit, pattern: instruments.pattern, selectedPad: instruments.selectedPad },
    keys,
    sampleSets,
    samples,
    assets: Object.fromEntries(prepared.map((a) => [a.id, a.entry])),
  };
  return { file, assets: prepared };
}

// =================================================================== validate / parse

export function parseProject(json: string): ProjectFile {
  const data = JSON.parse(json) as Partial<ProjectFile>;
  if (data.format !== PROJECT_FORMAT) throw new Error('Not a Leffrel project file');
  if (typeof data.version !== 'number' || data.version > PROJECT_VERSION) throw new Error(`Project version ${String(data.version)} is newer than this app supports`);
  if (!data.daw?.project || !data.assets || !data.dj || !data.instruments) throw new Error('Project file is incomplete');
  const referenced = new Set<string>();
  for (const track of data.daw.project.tracks) for (const clip of track.clips) if (clip.kind === 'audio') referenced.add(clip.asset);
  for (const item of data.library ?? []) for (const stem of item.stems) referenced.add(stem.asset);
  for (const slot of data.dj.sampler ?? []) if (slot) referenced.add(slot.asset);
  for (const sample of data.samples ?? []) referenced.add(sample.asset);
  for (const set of data.sampleSets ?? []) for (const zone of set.zones) referenced.add(zone.asset);
  for (const id of referenced) if (!data.assets[id]) throw new Error(`Project references missing audio asset ${id}`);
  return data as ProjectFile;
}

/** Fills defaults for fields added after a project was written (older files keep opening). */
function normalizeTrack(track: Track): Track {
  if (track.instrument?.type === 'keys') track = { ...track, instrument: { type: 'keys', patch: normalizePatch(track.instrument.patch, KEYS_PRESETS[0]!.patch) } };
  return { ...track, mixer: { ...defaultMixer(), ...track.mixer, inserts: (track.mixer?.inserts ?? []).map(normalizeEffectState).filter((fx): fx is EffectState => fx !== null) } };
}

// =================================================================== apply

/** Stops every sound source so the new project starts from silence. */
export function teardownPlayback(): void {
  StudioEngine.stop();
  KeysRack.panic();
  Rack.stop();
  const e = engine();
  for (const deck of e.decks) if (deck.snapshot.playing) deck.pause();
  for (let slot = 0; slot < SAMPLER_SLOTS; slot++) e.sampler.stop(slot);
}

/**
 * Restores a project into the running app. `readAsset` fetches one audio file
 * by name; progress covers decoding (the slow part) and waveform analysis.
 */
export async function applyProject(file: ProjectFile, readAsset: (file: string) => Promise<ArrayBuffer>, progress?: ProgressFn): Promise<void> {
  teardownPlayback();
  const e = engine();

  // 1. Audio assets → AudioBuffers.
  const buffers = new Map<string, AudioBuffer>();
  const entries = Object.entries(file.assets);
  for (const [i, [id, entry]] of entries.entries()) {
    progress?.(`Loading audio ${i + 1}/${entries.length}`, (i / Math.max(1, entries.length)) * 0.7);
    buffers.set(id, decodeAsset(id, entry, await readAsset(entry.file)));
  }
  const buffer = (id: string) => {
    const b = buffers.get(id);
    if (!b) throw new Error(`Missing audio asset ${id}`);
    return b;
  };

  // 2. User drum samples, under their original ids so kits keep pointing at them.
  for (const sample of file.samples ?? []) restoreSample(sample.id, sample.name, buffer(sample.asset));

  // 2b. Multisample sets for keys patches (before any keys instrument is created).
  for (const set of file.sampleSets ?? []) {
    registerSampleSet({ id: set.id, name: set.name, zones: set.zones.map((z) => ({ root: z.root, velocity: z.velocity, file: z.file, buffer: buffer(z.asset) })) });
  }

  // 3. Library (waveforms are recomputed: they are derived data).
  progress?.('Analyzing library', 0.72);
  const library: LibraryItem[] = [];
  for (const item of file.library ?? []) {
    const stems = item.stems.map((s) => ({ name: s.name, buffer: buffer(s.asset) }));
    const base = { id: item.id, kind: item.kind, title: item.title, artist: item.artist, sourcePath: item.sourcePath, addedAt: item.addedAt, stems };
    const analysis = item.analysis ? { ...item.analysis, waveform: await analyzer.waveform(await mixdown(base)) } : undefined;
    library.push({ ...base, analysis });
  }
  useLibraryStore.getState().replaceAll(library);

  // 4. Clock mode first, so the DAW tempo lands in the right place.
  e.clock.setSelection(file.clock?.selection ?? 'auto');
  e.clock.setMode(file.clock?.mode ?? 'deck');

  // 5. DAW arrangement (clip waveforms recomputed).
  progress?.('Building arrangement', 0.8);
  const tracks: Track[] = [];
  for (const stored of file.daw.project.tracks) {
    const clips: Clip[] = [];
    for (const clip of stored.clips) {
      if (clip.kind === 'midi') clips.push(clip);
      else {
        const { asset, ...rest } = clip;
        const b = buffer(asset);
        clips.push({ ...rest, buffer: b, waveform: await analyzer.waveform(b, false) });
      }
    }
    tracks.push(normalizeTrack({ ...stored, clips }));
  }
  useDawStore.getState().replaceProject({ ...file.daw.project, tracks }, file.daw.view);

  // 6. Instruments rack and Keys studio (older projects get the default keys state).
  useInstrumentsStore.getState().replaceAll(file.instruments);
  if (file.keys) useKeysStore.getState().replaceAll(file.keys);
  else useKeysStore.getState().replaceAll({ patch: KEYS_PRESETS[0]!.patch, chain: KEYS_PRESETS[0]!.fx, presetId: KEYS_PRESETS[0]!.id, fxPresetId: null, lockFx: false, userFxPresets: [], monitor: 'tab', capture: { quantize: false, grid: 0.25, overdub: false }, bounce: { source: 'take', tail: false, slot: 0, deck: 0 }, captureTrackId: null });

  // 7. DJ mixer, then decks (load + saved cues / loops / tempo / stems), then sampler.
  progress?.('Loading decks', 0.9);
  const mixer = file.dj.mixer;
  useDjStore.getState().set({ ...mixer, channels: mixer.channels.map((c) => ({ ...c })) });
  applyDjState();
  for (const deck of e.decks) if (deck.snapshot.loaded) deck.eject();
  for (const saved of file.dj.decks) {
    if (saved.index < 0 || saved.index >= e.decks.length) continue;
    const deck = e.deck(saved.index as DeckIndex);
    const item = saved.itemId ? library.find((i) => i.id === saved.itemId) : undefined;
    if (!item) continue;
    await loadItemToDeck(saved.index, item);
    deck.restore(saved);
  }
  for (let slot = 0; slot < SAMPLER_SLOTS; slot++) {
    const saved = file.dj.sampler[slot];
    if (saved) e.sampler.load(slot, { name: saved.name, buffer: buffer(saved.asset) });
    else e.sampler.clear(slot);
  }

  // 8. The clock tempo (after decks: in Deck mode the master deck's tempo wins).
  if (file.clock && e.clock.mode !== 'deck') e.clock.setBpm(file.clock.bpm, 'user');
  progress?.('Done', 1);
}
