import { create } from 'zustand';
import type { RecentProject } from '@shared/ipc';
import { AudioEngine } from '@/engine/AudioEngine';
import type { DeckSnapshot } from '@/engine/types';
import { notify } from '@/store/appStore';
import { useDawStore } from '@/store/dawStore';
import { useDjStore, type DjState } from '@/store/djStore';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import { useLibraryStore } from '@/store/libraryStore';
import { useKeysStore } from '@/store/keysStore';
import { AssetCollector, encodeAsset } from './assets';
import { applyProject, collectProject, parseProject } from './serialize';
import { defaultStorage, type ProjectLocation, type ProjectStorage } from './storage';

/**
 * Project lifecycle: name / location, unsaved-changes tracking, save,
 * save as, open and the recent list. Saving writes only the audio the
 * folder doesn't have yet, then project.json last.
 */

export interface ProjectBusy {
  kind: 'saving' | 'loading';
  label: string;
  fraction: number;
}

interface ProjectState {
  name: string;
  location: ProjectLocation | null;
  dirty: boolean;
  /** Set while saving / loading; the overlay shows it after 100 ms. */
  busy: ProjectBusy | null;
  recent: RecentProject[];
  /** False when this environment can't write folders (very old browsers). */
  available: boolean;
}

export const useProjectStore = create<ProjectState>(() => ({
  name: 'Untitled',
  location: null,
  dirty: false,
  busy: null,
  recent: [],
  available: false,
}));

let storage: ProjectStorage | null = null;
/** While > 0, store changes come from loading a project and don't mark it dirty. */
let hydrating = 0;

const setState = (patch: Partial<ProjectState>) => {
  useProjectStore.setState(patch);
  const { dirty, name } = useProjectStore.getState();
  void window.leffrel?.project?.setDirty(dirty, `${dirty ? '• ' : ''}${name} — Leffrel DJ`);
  document.title = `${dirty ? '* ' : ''}${name} — Leffrel DJ`;
};

export function markDirty(): void {
  if (hydrating > 0 || useProjectStore.getState().dirty) return;
  setState({ dirty: true });
}

export function useStorage(next: ProjectStorage | null): void {
  storage = next;
  useProjectStore.setState({ available: Boolean(next) });
  void refreshRecent();
}

export async function refreshRecent(): Promise<void> {
  useProjectStore.setState({ recent: storage ? await storage.recent().catch(() => []) : [] });
}

// ---------------------------------------------------------------- save

let saving: Promise<boolean> | null = null;

async function writeTo(location: ProjectLocation): Promise<boolean> {
  const s = storage!;
  const progress = (label: string, fraction: number) => useProjectStore.setState({ busy: { kind: 'saving', label, fraction } });
  try {
    progress('Preparing project', 0);
    const { file, assets } = await collectProject(location.name, (label, f) => progress(label, f * 0.4));
    const present = new Set(await s.listAssets(location));
    const missing = assets.filter((a) => !present.has(a.entry.file));
    for (const [i, asset] of missing.entries()) {
      progress(`Writing audio ${i + 1}/${missing.length}`, 0.4 + (i / missing.length) * 0.55);
      await s.writeAsset(location, asset.entry.file, asset.data ?? encodeAsset(asset.buffer));
    }
    progress('Writing project.json', 0.97);
    await s.writeProject(location, JSON.stringify(file, null, 1), assets.map((a) => a.entry.file));
    setState({ location, name: location.name, dirty: false });
    void refreshRecent();
    return true;
  } catch (error) {
    notify('error', `Could not save the project: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  } finally {
    useProjectStore.setState({ busy: null });
  }
}

function serialized(task: () => Promise<boolean>): Promise<boolean> {
  if (saving) return saving;
  saving = task().finally(() => (saving = null));
  return saving;
}

export function saveProjectAs(): Promise<boolean> {
  return serialized(async () => {
    if (!storage) {
      notify('error', 'Saving projects needs the desktop app or a Chromium browser');
      return false;
    }
    const location = await storage.chooseSaveLocation(useProjectStore.getState().name);
    return location ? writeTo(location) : false;
  });
}

export function saveProject(): Promise<boolean> {
  const { location } = useProjectStore.getState();
  if (!location) return saveProjectAs();
  return serialized(() => writeTo(location));
}

/**
 * Writes one buffer into the open project's audio/ folder now, with the same
 * content-addressed name a save would give it (so the next save skips it).
 * Returns the file name, or null when the project has no folder yet (the
 * audio is then written on the first save, as long as something uses it).
 */
export async function storeAudioAsset(buffer: AudioBuffer, name: string): Promise<string | null> {
  const { location } = useProjectStore.getState();
  if (!storage || !location) return null;
  const collector = new AssetCollector();
  collector.add(buffer, name);
  const { assets } = await collector.prepare();
  const asset = assets[0]!;
  const present = await storage.listAssets(location);
  if (!present.includes(asset.entry.file)) await storage.writeAsset(location, asset.entry.file, asset.data ?? encodeAsset(buffer));
  return asset.entry.file;
}

// ---------------------------------------------------------------- open

export async function openProject(path?: string): Promise<boolean> {
  if (!storage) {
    notify('error', 'Opening projects needs the desktop app or a Chromium browser');
    return false;
  }
  if (useProjectStore.getState().busy) return false;
  if (useProjectStore.getState().dirty && !window.confirm('Discard unsaved changes to the current project?')) return false;
  const s = storage;
  const progress = (label: string, fraction: number) => useProjectStore.setState({ busy: { kind: 'loading', label, fraction } });
  hydrating++;
  try {
    const opened = await s.open(path);
    if (!opened) return false;
    progress('Reading project', 0);
    const file = parseProject(opened.json);
    await applyProject(file, (name) => s.readAsset(opened.location, name), progress);
    // Let subscribers settle (deck snapshots, mixer echoes) before tracking edits again.
    await new Promise((r) => setTimeout(r, 50));
    setState({ location: opened.location, name: opened.location.name, dirty: false });
    void refreshRecent();
    return true;
  } catch (error) {
    notify('error', `Could not open the project: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  } finally {
    hydrating--;
    useProjectStore.setState({ busy: null });
  }
}

// ---------------------------------------------------------------- dirty tracking

const DJ_FIELDS: (keyof DjState)[] = [
  'controller',
  'channels',
  'crossfader',
  'crossfaderCurve',
  'masterLevel',
  'boothLevel',
  'headphoneMix',
  'headphoneLevel',
  'samplerVolume',
  'colorFxType',
  'fxPart',
  'beatFx',
  'padMode',
];

/** Deck fields saved in the project (not the playhead, levels or meters, which change constantly). */
const deckKey = (d: DeckSnapshot) =>
  [d.trackId, d.cuePoint, d.hotCues, d.loop?.start, d.loop?.end, d.tempoSlider, d.tempoRange, d.keyLock, d.keyShift, d.quantize, d.slip, d.vinyl, d.synced, d.mixPoint, d.stemGroups, d.stems.map((s) => [s.gain, s.muted, s.soloed, s.phaseInverted])];

/** Starts tracking unsaved changes and the desktop close prompt. Returns a disposer. */
export function initProjects(customStorage?: ProjectStorage | null): () => void {
  useStorage(customStorage === undefined ? defaultStorage() : customStorage);
  setState({});
  const offs: (() => void)[] = [];
  // A tempo pushed by a master deck isn't an edit of its own (the deck's tempo fader is tracked below).
  offs.push(useDawStore.subscribe((s, p) => s.project !== p.project && !(s.tempoExternal && s.project.tracks === p.project.tracks && s.project.bpm !== p.project.bpm) && markDirty()));
  offs.push(useDjStore.subscribe((s, p) => DJ_FIELDS.some((k) => s[k] !== p[k]) && markDirty()));
  offs.push(
    useDjStore.subscribe((s, p) => {
      if (s.decks === p.decks) return;
      if (s.decks.some((d, i) => !p.decks[i] || JSON.stringify(deckKey(d)) !== JSON.stringify(deckKey(p.decks[i]!)))) markDirty();
    }),
  );
  offs.push(useInstrumentsStore.subscribe((s, p) => (s.synth !== p.synth || s.kit !== p.kit || s.pattern !== p.pattern) && markDirty()));
  offs.push(useLibraryStore.subscribe((s, p) => s.items !== p.items && markDirty()));
  offs.push(
    useKeysStore.subscribe(
      (s, p) => (s.patch !== p.patch || s.chain !== p.chain || s.lockFx !== p.lockFx || s.monitor !== p.monitor || s.capture !== p.capture || s.bounce !== p.bounce || s.userFxPresets !== p.userFxPresets) && markDirty(),
    ),
  );
  const e = AudioEngine.get();
  let slots = [...e.sampler.getSlots()];
  offs.push(
    e.sampler.subscribe(() => {
      const next = [...e.sampler.getSlots()];
      if (next.some((slot, i) => slot !== slots[i])) markDirty();
      slots = next;
    }),
  );
  let clockKey = `${e.clock.mode}/${e.clock.selection}`;
  offs.push(
    e.clock.onChange(() => {
      const next = `${e.clock.mode}/${e.clock.selection}`;
      if (next !== clockKey) markDirty();
      clockKey = next;
    }),
  );

  // Desktop: "Save" in the close prompt saves, then lets the window close.
  const offClose = window.leffrel?.project?.onSaveBeforeClose(() => {
    void saveProject().then((ok) => {
      if (ok) void window.leffrel!.project.confirmClose();
    });
  });
  if (offClose) offs.push(offClose);

  // Browser: the native leave-page prompt.
  const beforeUnload = (event: BeforeUnloadEvent) => {
    if (!window.leffrel && useProjectStore.getState().dirty) event.preventDefault();
  };
  window.addEventListener('beforeunload', beforeUnload);
  offs.push(() => window.removeEventListener('beforeunload', beforeUnload));

  // Shortcuts: Cmd/Ctrl+S, Cmd/Ctrl+Shift+S, Cmd/Ctrl+O.
  const onKey = (event: KeyboardEvent) => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === 's') {
      event.preventDefault();
      void (event.shiftKey ? saveProjectAs() : saveProject());
    } else if (key === 'o' && !event.shiftKey) {
      event.preventDefault();
      void openProject();
    }
  };
  window.addEventListener('keydown', onKey, true);
  offs.push(() => window.removeEventListener('keydown', onKey, true));

  return () => offs.forEach((off) => off());
}
