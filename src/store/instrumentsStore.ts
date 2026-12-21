import { create } from 'zustand';
import { cloneKit, defaultKit, type DrumKitConfig } from '@/studio/drums/kit';
import { resizePattern, starterPattern, type DrumPattern } from '@/studio/drums/pattern';
import { cloneParams, type SynthParams } from '@/studio/synth/params';
import { SYNTH_PRESETS } from '@/studio/synth/presets';

export type RackTab = 'synth' | 'drums' | 'keys';

interface InstrumentsState {
  tab: RackTab;
  synth: SynthParams;
  kit: DrumKitConfig;
  pattern: DrumPattern;
  selectedPad: number;
  setTab(tab: RackTab): void;
  setSynth(params: SynthParams): void;
  setKit(kit: DrumKitConfig): void;
  setPattern(pattern: DrumPattern): void;
  toggleStep(pad: number, step: number, accent: boolean): void;
  setSteps(steps: 16 | 32): void;
  clearPattern(): void;
  selectPad(pad: number): void;
  /** Replaces the rack state (opening a project). */
  replaceAll(state: Pick<InstrumentsState, 'tab' | 'synth' | 'kit' | 'pattern' | 'selectedPad'>): void;
}

/** The Instruments workspace's own rack (separate from the instruments on DAW tracks). */
export const useInstrumentsStore = create<InstrumentsState>((set, get) => ({
  tab: 'keys',
  synth: cloneParams(SYNTH_PRESETS[1]!.params),
  kit: defaultKit(),
  pattern: starterPattern(),
  selectedPad: 0,
  setTab: (tab) => set({ tab }),
  setSynth: (synth) => set({ synth: cloneParams(synth) }),
  setKit: (kit) => set({ kit: cloneKit(kit) }),
  setPattern: (pattern) => set({ pattern }),
  toggleStep(pad, step, accent) {
    const pattern = get().pattern;
    const grid = pattern.grid.map((row) => [...row]);
    const current = grid[pad]![step]!;
    grid[pad]![step] = accent ? (current === 127 ? 0 : 127) : current > 0 ? 0 : 96;
    set({ pattern: { ...pattern, grid } });
  },
  setSteps: (steps) => set({ pattern: resizePattern(get().pattern, steps) }),
  clearPattern: () => set({ pattern: { ...get().pattern, grid: get().pattern.grid.map((row) => row.map(() => 0)) } }),
  selectPad: (selectedPad) => set({ selectedPad }),
  replaceAll: (state) => set({ ...state, synth: cloneParams(state.synth), kit: cloneKit(state.kit) }),
}));
