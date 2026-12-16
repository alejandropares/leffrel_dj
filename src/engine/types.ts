import type { TrackAnalysis, WaveformData } from './analysis/trackAnalysis';

export type DeckIndex = 0 | 1 | 2 | 3;
export const DECK_INDICES: readonly DeckIndex[] = [0, 1, 2, 3];

/** Stem names produced by the separator. */
export type StemName =
  | 'vocals'
  | 'vocals_lead'
  | 'vocals_backing'
  | 'drums'
  | 'kick'
  | 'snare'
  | 'hihat_cymbals'
  | 'toms'
  | 'bass'
  | 'guitar'
  | 'piano'
  | 'other'
  | 'instrumental'
  | 'mix';

/** FLX10 Part ISO / Stem Control groups. */
export type StemGroup = 'vocals' | 'drums' | 'inst';
export const STEM_GROUPS: readonly StemGroup[] = ['vocals', 'drums', 'inst'];

export function stemGroupOf(name: StemName): StemGroup {
  if (name === 'vocals' || name === 'vocals_lead' || name === 'vocals_backing') return 'vocals';
  if (name === 'drums' || name === 'kick' || name === 'snare' || name === 'hihat_cymbals' || name === 'toms') return 'drums';
  return 'inst';
}

export interface StemSource {
  name: StemName;
  buffer: AudioBuffer;
}

/** A track ready to load on a deck: either a full mix or a set of phase-aligned stems. */
export interface LoadableTrack {
  id: string;
  title: string;
  artist?: string;
  stems: StemSource[];
  analysis?: TrackAnalysis;
}

export interface StemSlotState {
  name: StemName;
  group: StemGroup;
  /** Linear gain, 0..2. */
  gain: number;
  muted: boolean;
  soloed: boolean;
  phaseInverted: boolean;
}

export interface HotCue {
  position: number;
  color: string;
}

export interface LoopState {
  start: number;
  end: number;
  active: boolean;
}

export type TempoRange = 0.06 | 0.1 | 0.16 | 1;
export const TEMPO_RANGES: readonly TempoRange[] = [0.06, 0.1, 0.16, 1];

/** Snapshot of a deck's state for the UI (position is read separately at frame rate). */
export interface DeckSnapshot {
  index: DeckIndex;
  loaded: boolean;
  trackId: string | null;
  title: string;
  artist: string;
  duration: number;
  playing: boolean;
  /** Original track tempo. */
  bpm: number;
  firstBeat: number;
  /** Tempo multiplier from the slider / sync. */
  rate: number;
  /** Slider position 0..1, 0 = top (minus). */
  tempoSlider: number;
  tempoRange: TempoRange;
  keyLock: boolean;
  synced: boolean;
  isMaster: boolean;
  cuePoint: number;
  /** 16 hot cues: A–H on page 1, I–P on page 2 (FLX10 PAGE buttons). */
  hotCues: (HotCue | null)[];
  hotCuePage: 0 | 1;
  loop: LoopState | null;
  /** LOOP IN pressed, waiting for LOOP OUT. */
  loopInPending: boolean;
  /** Slip mode armed. */
  slip: boolean;
  /** Currently slipping (shadow playhead running). */
  slipping: boolean;
  reverse: boolean;
  quantize: boolean;
  /** Vinyl mode: jog top scratches (on) or bends (off). */
  vinyl: boolean;
  /** TEMPO RESET engaged: plays at 0% regardless of the slider. */
  tempoReset: boolean;
  /** Detected key (Mixxx numbering), null when unknown. */
  key: number | null;
  /** Key shift in semitones (KEY SHIFT pads / KEY SYNC). */
  keyShift: number;
  keySynced: boolean;
  /** Hot cue index used as this deck's mix point (FLX10 MIX POINT SELECT). */
  mixPoint: number | null;
  /** MIX POINT LINK armed: start automatically when the master reaches its mix point. */
  mixPointLink: boolean;
  stems: StemSlotState[];
  /** Part ISO state per group: true = group audible. */
  stemGroups: Record<StemGroup, boolean>;
  waveform: WaveformData | null;
}

export type CrossfaderAssign = 'A' | 'THRU' | 'B';

export const HOT_CUE_COUNT = 16;
export const HOT_CUE_COLORS = [
  '#ff2d55', '#ff9500', '#ffd60a', '#30d158', '#00e5ff', '#0a84ff', '#bf5af2', '#ff3bd4',
  '#ff6b6b', '#ffb86b', '#fff06b', '#6bff8a', '#6bf3ff', '#6ba6ff', '#d38cff', '#ff8ce8',
];
