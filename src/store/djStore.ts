import { create } from 'zustand';
import type { CrossfaderCurve } from '@/engine/dsp';
import type { BeatFxType } from '@/engine/fx/BeatFx';
import type { ColorFxType } from '@/engine/fx/ColorFx';
import type { CrossfaderAssign, DeckSnapshot } from '@/engine/types';
import type { ControllerModel } from '@/midi/profiles';
import type { MidiPortInfo, PadMode } from '@/midi/types';

export interface ChannelUiState {
  trim: number;
  eqHigh: number;
  eqMid: number;
  eqLow: number;
  colorFx: number;
  fader: number;
  cue: boolean;
  assign: CrossfaderAssign;
  /** False when the hardware INPUT SELECT is not on the PC (the deck is muted). */
  inputIsPc: boolean;
}

/** Beat FX target: 0..3 = CH1..CH4, 4 = MASTER, 5 = MIC, 6 = SAMPLER (FLX10 CH SELECT order). */
export const BEAT_FX_TARGETS = ['CH1', 'CH2', 'CH3', 'CH4', 'MASTER', 'MIC', 'SAMPLER'] as const;

export interface BeatFxUiState {
  type: BeatFxType;
  beatsIndex: number;
  level: number;
  enabled: boolean;
  channel: number;
}

const defaultChannel = (assign: CrossfaderAssign): ChannelUiState => ({
  trim: 0.5,
  eqHigh: 0.5,
  eqMid: 0.5,
  eqLow: 0.5,
  colorFx: 0.5,
  fader: 0.8,
  cue: false,
  assign,
  inputIsPc: true,
});

export interface DjState {
  controller: ControllerModel;
  decks: DeckSnapshot[];
  channels: ChannelUiState[];
  crossfader: number;
  crossfaderCurve: CrossfaderCurve;
  masterLevel: number;
  masterCue: boolean;
  boothLevel: number;
  headphoneMix: number;
  headphoneLevel: number;
  samplerVolume: number;
  samplerCue: boolean;
  mic: { level: number; eqHigh: number; eqLow: number; on: boolean };
  colorFxType: ColorFxType;
  smartCfx: boolean;
  smartFader: boolean;
  /** FX PART SELECT: 0 vocal, 1 drums, 2 inst, null = whole track. */
  fxPart: number | null;
  beatFx: BeatFxUiState;
  padMode: PadMode[];
  shift: boolean[];
  /** FLX10 deck layer per side: left shows deck 0 or 2, right shows 1 or 3. */
  layer: { left: 0 | 2; right: 1 | 3 };
  mono: boolean;
  midi: { supported: boolean; inputs: MidiPortInfo[]; connected: string | null; error: string | null };
  /** Pad index currently held, per deck. */
  heldPads: (number | null)[];
  set(partial: Partial<DjState>): void;
  patchChannel(index: number, patch: Partial<ChannelUiState>): void;
  patchBeatFx(patch: Partial<BeatFxUiState>): void;
  setDeck(snapshot: DeckSnapshot): void;
}

export const useDjStore = create<DjState>((set) => ({
  controller: 'DDJ-FLX4',
  decks: [],
  channels: [defaultChannel('A'), defaultChannel('B'), defaultChannel('A'), defaultChannel('B')],
  crossfader: 0.5,
  crossfaderCurve: 'smooth',
  masterLevel: 0.8,
  masterCue: false,
  boothLevel: 0.7,
  headphoneMix: 0.5,
  headphoneLevel: 0.7,
  samplerVolume: 0.8,
  samplerCue: false,
  mic: { level: 0, eqHigh: 0.5, eqLow: 0.5, on: false },
  colorFxType: 'filter',
  smartCfx: false,
  smartFader: false,
  fxPart: null,
  beatFx: { type: 'echo', beatsIndex: 3, level: 0.5, enabled: false, channel: 4 },
  padMode: ['hotCue', 'hotCue', 'hotCue', 'hotCue'],
  shift: [false, false, false, false],
  layer: { left: 0, right: 1 },
  mono: false,
  midi: { supported: false, inputs: [], connected: null, error: null },
  heldPads: [null, null, null, null],
  set: (partial) => set(partial),
  patchChannel: (index, patch) =>
    set((s) => ({ channels: s.channels.map((c, i) => (i === index ? { ...c, ...patch } : c)) })),
  patchBeatFx: (patch) => set((s) => ({ beatFx: { ...s.beatFx, ...patch } })),
  setDeck: (snapshot) =>
    set((s) => {
      const decks = [...s.decks];
      decks[snapshot.index] = snapshot;
      return { decks };
    }),
}));
