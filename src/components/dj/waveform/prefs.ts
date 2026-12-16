import { create } from 'zustand';
import type { DragEvent } from 'react';
import { loadItemToDeck } from '@/store/controlRouter';
import { useLibraryStore } from '@/store/libraryStore';
import type { WaveformStyle } from './renderer';

const KEY = 'leffrel.dj.view.v1';

export const ZOOM_MIN = 2;
export const ZOOM_MAX = 64;

interface ViewPrefs {
  /** Seconds visible across a scrolling waveform. */
  zoom: number;
  style: WaveformStyle;
  libraryOpen: boolean;
  set(patch: Partial<Omit<ViewPrefs, 'set'>>): void;
}

function load(): Partial<ViewPrefs> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<ViewPrefs>;
  } catch {
    return {};
  }
}

export const useViewPrefs = create<ViewPrefs>((set, get) => ({
  zoom: 8,
  style: 'rgb',
  libraryOpen: true,
  ...load(),
  set(patch) {
    if (patch.zoom !== undefined) patch.zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, patch.zoom));
    set(patch);
    const { zoom, style, libraryOpen } = get();
    try {
      localStorage.setItem(KEY, JSON.stringify({ zoom, style, libraryOpen }));
    } catch {
      // Storage unavailable: preferences just don't persist.
    }
  },
}));

/** Multiplies the zoom by 2^steps (positive = zoom out). */
export const zoomBy = (steps: number) => useViewPrefs.getState().set({ zoom: useViewPrefs.getState().zoom * Math.pow(2, steps) });

// ------------------------------------------------------------- drag & drop
export const LIBRARY_MIME = 'application/x-leffrel-library-item';

/** Handlers that make an element a drop target for library tracks, loading them onto `deck`. */
export function deckDropTarget(deck: number, setHover?: (hover: boolean) => void) {
  return {
    onDragOver(e: DragEvent) {
      if (!e.dataTransfer.types.includes(LIBRARY_MIME)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      setHover?.(true);
    },
    onDragLeave() {
      setHover?.(false);
    },
    onDrop(e: DragEvent) {
      setHover?.(false);
      const id = e.dataTransfer.getData(LIBRARY_MIME);
      if (!id) return;
      e.preventDefault();
      const item = useLibraryStore.getState().items.find((i) => i.id === id);
      if (item) void loadItemToDeck(deck, item);
    },
  };
}
