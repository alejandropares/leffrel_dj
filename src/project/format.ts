import type { CrossfaderCurve } from '@/engine/dsp';
import type { ColorFxType } from '@/engine/fx/ColorFx';
import type { BeatGrid } from '@/engine/analysis/trackAnalysis';
import type { ClockMode, DeckMasterSelection } from '@/engine/MasterClock';
import type { HotCue, LoopState, StemGroup, StemName, StemSlotState, TempoRange } from '@/engine/types';
import type { ControllerModel } from '@/midi/profiles';
import type { PadMode } from '@/midi/types';
import type { RackTab } from '@/store/instrumentsStore';
import type { BeatFxUiState, ChannelUiState } from '@/store/djStore';
import type { DrumKitConfig } from '@/studio/drums/kit';
import type { DrumPattern } from '@/studio/drums/pattern';
import type { AudioClip, Clip, MidiClip, Project, Track } from '@/studio/model';
import type { SynthParams } from '@/studio/synth/params';
import type { PersistedKeys } from '@/store/keysStore';

/**
 * project.json — everything needed to reopen a session exactly: the DAW
 * arrangement (clips, mixer, FX chains, instruments), the library, the DJ
 * decks and mixer, the DJ sampler, the Instruments rack and the clock.
 * Audio is never inlined: it is referenced by asset id and stored as
 * uncompressed WAV files in the project's audio/ folder.
 */

export const PROJECT_FORMAT = 'leffrel-project';
export const PROJECT_VERSION = 1;

export interface AssetEntry {
  /** File name inside audio/. */
  file: string;
  name: string;
  sampleRate: number;
  channels: number;
  /** Length in sample frames. */
  length: number;
}

/** An audio clip with its buffer replaced by an asset reference (waveforms are recomputed on load). */
export type StoredAudioClip = Omit<AudioClip, 'buffer' | 'waveform'> & { asset: string };
export type StoredClip = StoredAudioClip | MidiClip;
export type StoredTrack = Omit<Track, 'clips'> & { clips: StoredClip[] };
export type StoredDawProject = Omit<Project, 'tracks'> & { tracks: StoredTrack[] };

export interface StoredLibraryItem {
  id: string;
  kind: 'track' | 'stems';
  title: string;
  artist?: string;
  sourcePath?: string;
  addedAt: number;
  stems: { name: StemName; asset: string }[];
  /** Beat grid and key (the waveform is recomputed). */
  analysis?: { beatGrid: BeatGrid; key: number | null };
}

export interface StoredDeck {
  index: number;
  /** Library item on the deck (null = empty). */
  itemId: string | null;
  position: number;
  cuePoint: number;
  hotCues: (HotCue | null)[];
  hotCuePage: 0 | 1;
  loop: LoopState | null;
  tempoSlider: number;
  tempoRange: TempoRange;
  rate: number;
  tempoReset: boolean;
  keyLock: boolean;
  keyShift: number;
  quantize: boolean;
  slip: boolean;
  vinyl: boolean;
  synced: boolean;
  mixPoint: number | null;
  stems: Pick<StemSlotState, 'gain' | 'muted' | 'soloed' | 'phaseInverted'>[];
  stemGroups: Record<StemGroup, boolean>;
}

export interface StoredDjMixer {
  controller: ControllerModel;
  channels: ChannelUiState[];
  crossfader: number;
  crossfaderCurve: CrossfaderCurve;
  masterLevel: number;
  boothLevel: number;
  headphoneMix: number;
  headphoneLevel: number;
  samplerVolume: number;
  colorFxType: ColorFxType;
  fxPart: number | null;
  beatFx: BeatFxUiState;
  padMode: PadMode[];
  layer: { left: 0 | 2; right: 1 | 3 };
}

export interface ProjectFile {
  format: typeof PROJECT_FORMAT;
  version: number;
  name: string;
  savedAt: string;
  app: { name: 'Leffrel DJ'; version: string };
  clock: { mode: ClockMode; selection: DeckMasterSelection; bpm: number };
  daw: { project: StoredDawProject; view: { grid: number; pxPerBeat: number } };
  library: StoredLibraryItem[];
  dj: { decks: StoredDeck[]; mixer: StoredDjMixer; sampler: ({ name: string; asset: string } | null)[] };
  instruments: { tab: RackTab; synth: SynthParams; kit: DrumKitConfig; pattern: DrumPattern; selectedPad: number };
  /** Keys studio: patch (engine, layers, articulations), Piano FX chain, presets, capture / bounce settings. */
  keys?: PersistedKeys;
  /** Multisample sets used by keys patches (studio or DAW tracks); each zone is an audio asset. */
  sampleSets?: { id: string; name: string; zones: { root: number; velocity: number; file: string; asset: string }[] }[];
  /** User samples referenced by drum kits (built-in kit sounds are regenerated, not stored). */
  samples: { id: string; name: string; asset: string }[];
  assets: Record<string, AssetEntry>;
}

export const isStoredAudioClip = (clip: StoredClip | Clip): clip is StoredAudioClip => clip.kind === 'audio';
