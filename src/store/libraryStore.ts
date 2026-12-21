import { create } from 'zustand';
import type { TrackAnalysis } from '@/engine/analysis/trackAnalysis';
import type { LoadableTrack } from '@/engine/types';

/**
 * Global asset library shared by every workspace: imported tracks and stem
 * sets produced by the Decomposer. Audio lives in memory as AudioBuffers.
 */
export interface LibraryItem extends LoadableTrack {
  kind: 'track' | 'stems';
  sourcePath?: string;
  addedAt: number;
}

interface LibraryState {
  items: LibraryItem[];
  selectedIndex: number;
  add(item: Omit<LibraryItem, 'addedAt'>): LibraryItem;
  /** Replaces the whole library (opening a project). */
  replaceAll(items: LibraryItem[]): void;
  setAnalysis(id: string, analysis: TrackAnalysis): void;
  remove(id: string): void;
  select(index: number): void;
  moveSelection(delta: number): void;
  selected(): LibraryItem | null;
}

export const useLibraryStore = create<LibraryState>((set, get) => ({
  items: [],
  selectedIndex: 0,
  add(item) {
    const full: LibraryItem = { ...item, addedAt: Date.now() };
    set((state) => ({ items: [...state.items.filter((i) => i.id !== item.id), full] }));
    return full;
  },
  replaceAll(items) {
    set({ items, selectedIndex: 0 });
  },
  setAnalysis(id, analysis) {
    set((state) => ({ items: state.items.map((i) => (i.id === id ? { ...i, analysis } : i)) }));
  },
  remove(id) {
    set((state) => {
      const items = state.items.filter((i) => i.id !== id);
      return { items, selectedIndex: Math.min(state.selectedIndex, Math.max(0, items.length - 1)) };
    });
  },
  select(index) {
    const { items } = get();
    set({ selectedIndex: Math.max(0, Math.min(items.length - 1, index)) });
  },
  moveSelection(delta) {
    get().select(get().selectedIndex + delta);
  },
  selected() {
    const { items, selectedIndex } = get();
    return items[selectedIndex] ?? null;
  },
}));

let idCounter = 0;
export const newId = (prefix: string): string => `${prefix}-${Date.now().toString(36)}-${(idCounter++).toString(36)}`;
