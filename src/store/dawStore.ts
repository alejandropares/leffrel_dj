import { create } from 'zustand';
import type { WaveformData } from '@/engine/analysis/trackAnalysis';
import { newId } from './libraryStore';

export interface DawClip {
  id: string;
  name: string;
  buffer: AudioBuffer;
  waveform: WaveformData;
  /** Timeline start in seconds. */
  start: number;
}

export interface DawTrack {
  id: string;
  name: string;
  color: string;
  kind: 'audio' | 'midi';
  clips: DawClip[];
  volume: number;
  muted: boolean;
  soloed: boolean;
}

interface DawState {
  tracks: DawTrack[];
  bpm: number;
  /** Adds one aligned audio track per stem, all starting at `start`. */
  addAlignedTracks(group: string, items: { name: string; color: string; buffer: AudioBuffer; waveform: WaveformData }[], start?: number): void;
  removeTrack(id: string): void;
  patchTrack(id: string, patch: Partial<Pick<DawTrack, 'volume' | 'muted' | 'soloed' | 'name'>>): void;
}

export const useDawStore = create<DawState>((set) => ({
  tracks: [],
  bpm: 120,
  addAlignedTracks(group, items, start = 0) {
    const tracks: DawTrack[] = items.map((item) => ({
      id: newId('trk'),
      name: `${group} · ${item.name}`,
      color: item.color,
      kind: 'audio',
      volume: 0.8,
      muted: false,
      soloed: false,
      clips: [{ id: newId('clip'), name: item.name, buffer: item.buffer, waveform: item.waveform, start }],
    }));
    set((s) => ({ tracks: [...s.tracks, ...tracks] }));
  },
  removeTrack: (id) => set((s) => ({ tracks: s.tracks.filter((t) => t.id !== id) })),
  patchTrack: (id, patch) => set((s) => ({ tracks: s.tracks.map((t) => (t.id === id ? { ...t, ...patch } : t)) })),
}));
