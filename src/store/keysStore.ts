import { create } from 'zustand';
import type { EffectState } from '@/studio/fx/types';
import type { Note } from '@/studio/model';
import { clonePatch, normalizeChain, normalizePatch, type KeysPatch } from '@/studio/keys/patch';
import { DEFAULT_PRESET_ID, findPreset, freshChain, FX_PRESETS, KEYS_PRESETS, type FxChainPreset } from '@/studio/keys/presets';

/** A captured MIDI performance (beats are absolute DAW positions; sustain already baked into lengths). */
export interface KeysTake {
  notes: Note[];
  startBeat: number;
  lengthBeats: number;
  bpm: number;
}

export interface CaptureSettings {
  quantize: boolean;
  /** Quantize grid in beats. */
  grid: number;
  /** Merge into an overlapping clip instead of adding a new one. */
  overdub: boolean;
}

export interface BounceSettings {
  source: 'selection' | 'take';
  /** Keep the release / reverb tail (otherwise exactly the loop length). */
  tail: boolean;
  slot: number;
  deck: number;
}

export type MonitorMode = 'tab' | 'always' | 'off';

export interface KeysState {
  patch: KeysPatch;
  chain: EffectState[];
  presetId: string | null;
  fxPresetId: string | null;
  /** Keep the current FX chain when switching sound presets. */
  lockFx: boolean;
  userFxPresets: FxChainPreset[];
  monitor: MonitorMode;
  capture: CaptureSettings;
  bounce: BounceSettings;
  /** DAW track that receives captures (created on first capture). */
  captureTrackId: string | null;
  lastTake: KeysTake | null;
  octaveShift: number;

  loadPreset(id: string): void;
  setPatch(patch: KeysPatch): void;
  updatePatch(fn: (p: KeysPatch) => KeysPatch): void;
  setChain(chain: EffectState[]): void;
  loadFxPreset(id: string): void;
  saveUserFxPreset(name: string): void;
  deleteUserFxPreset(id: string): void;
  set(patch: Partial<Pick<KeysState, 'lockFx' | 'monitor' | 'capture' | 'bounce' | 'captureTrackId' | 'lastTake' | 'octaveShift'>>): void;
  /** Replaces the persisted state (opening a project). */
  replaceAll(state: PersistedKeys): void;
}

export type PersistedKeys = Pick<KeysState, 'patch' | 'chain' | 'presetId' | 'fxPresetId' | 'lockFx' | 'userFxPresets' | 'monitor' | 'capture' | 'bounce' | 'captureTrackId'>;

const USER_PRESETS_KEY = 'leffrel.keys.userFxPresets';

function loadUserPresets(): FxChainPreset[] {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(USER_PRESETS_KEY) : null;
    const list = raw ? (JSON.parse(raw) as FxChainPreset[]) : [];
    return list.map((p) => ({ ...p, user: true, chain: normalizeChain(p.chain) }));
  } catch {
    return [];
  }
}

function persistUserPresets(list: FxChainPreset[]): void {
  try {
    localStorage.setItem(USER_PRESETS_KEY, JSON.stringify(list));
  } catch {
    // storage unavailable
  }
}

const initial = findPreset(DEFAULT_PRESET_ID) ?? KEYS_PRESETS[0]!;

export const DEFAULT_CAPTURE: CaptureSettings = { quantize: false, grid: 0.25, overdub: false };
export const DEFAULT_BOUNCE: BounceSettings = { source: 'take', tail: false, slot: 0, deck: 0 };

export const useKeysStore = create<KeysState>((set, get) => ({
  patch: clonePatch(initial.patch),
  chain: freshChain(initial.fx),
  presetId: initial.id,
  fxPresetId: null,
  lockFx: false,
  userFxPresets: loadUserPresets(),
  monitor: 'tab',
  capture: { ...DEFAULT_CAPTURE },
  bounce: { ...DEFAULT_BOUNCE },
  captureTrackId: null,
  lastTake: null,
  octaveShift: 0,

  loadPreset(id) {
    const preset = findPreset(id);
    if (!preset) return;
    const { lockFx } = get();
    set({ patch: clonePatch(preset.patch), presetId: id, ...(lockFx ? {} : { chain: freshChain(preset.fx), fxPresetId: null }) });
  },
  setPatch: (patch) => set({ patch: clonePatch(patch) }),
  updatePatch: (fn) => set({ patch: fn(clonePatch(get().patch)) }),
  setChain: (chain) => set({ chain }),
  loadFxPreset(id) {
    const preset = [...FX_PRESETS, ...get().userFxPresets].find((p) => p.id === id);
    if (preset) set({ chain: freshChain(preset.chain), fxPresetId: id });
  },
  saveUserFxPreset(name) {
    const preset: FxChainPreset = { id: `user-${Date.now().toString(36)}`, name: name.trim() || 'My chain', description: 'User preset', chain: freshChain(get().chain), user: true };
    const list = [...get().userFxPresets, preset];
    persistUserPresets(list);
    set({ userFxPresets: list, fxPresetId: preset.id });
  },
  deleteUserFxPreset(id) {
    const list = get().userFxPresets.filter((p) => p.id !== id);
    persistUserPresets(list);
    set({ userFxPresets: list, fxPresetId: get().fxPresetId === id ? null : get().fxPresetId });
  },
  set: (patch) => set(patch),
  replaceAll(state) {
    // Project user presets merge with this machine's, so a project opened elsewhere brings its chains along.
    const merged = [...get().userFxPresets];
    for (const p of state.userFxPresets ?? []) if (!merged.some((m) => m.id === p.id)) merged.push({ ...p, user: true, chain: normalizeChain(p.chain) });
    persistUserPresets(merged);
    set({
      patch: normalizePatch(state.patch, initial.patch),
      chain: normalizeChain(state.chain),
      presetId: state.presetId ?? null,
      fxPresetId: state.fxPresetId ?? null,
      lockFx: Boolean(state.lockFx),
      userFxPresets: merged,
      monitor: state.monitor ?? 'tab',
      capture: { ...DEFAULT_CAPTURE, ...state.capture },
      bounce: { ...DEFAULT_BOUNCE, ...state.bounce },
      captureTrackId: state.captureTrackId ?? null,
      lastTake: null,
    });
  },
}));

export function persistedKeys(): PersistedKeys {
  const s = useKeysStore.getState();
  return { patch: s.patch, chain: s.chain, presetId: s.presetId, fxPresetId: s.fxPresetId, lockFx: s.lockFx, userFxPresets: s.userFxPresets, monitor: s.monitor, capture: s.capture, bounce: s.bounce, captureTrackId: s.captureTrackId };
}
