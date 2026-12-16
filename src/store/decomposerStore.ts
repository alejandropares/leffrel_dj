import { create } from 'zustand';
import { analyzer } from '@/engine/analysis/analyzer';
import type { WaveformData } from '@/engine/analysis/trackAnalysis';
import { AudioEngine } from '@/engine/AudioEngine';
import type { StemPlayer } from '@/engine/StemPlayer';
import type { StemName } from '@/engine/types';
import { cancelSeparation, fetchStem, followJob, startSeparation, type JobSnapshot, type SeparationOptions } from '@/services/backendClient';
import type { ImportedAudio } from '@/services/audioImport';
import { notify } from './appStore';

export interface StemLane {
  name: StemName;
  buffer: AudioBuffer;
  waveform: WaveformData;
  gain: number;
  muted: boolean;
  soloed: boolean;
  phaseInverted: boolean;
}

export interface DecomposerSource extends ImportedAudio {
  waveform: WaveformData;
}

interface DecomposerState {
  source: DecomposerSource | null;
  options: SeparationOptions;
  job: JobSnapshot | null;
  busy: boolean;
  stems: StemLane[];
  /** Audition the original mix instead of the stems. */
  playOriginal: boolean;
  setSource(audio: ImportedAudio): Promise<void>;
  setOptions(patch: Partial<SeparationOptions>): void;
  separate(): Promise<void>;
  cancel(): Promise<void>;
  updateStem(index: number, patch: Partial<Pick<StemLane, 'gain' | 'muted' | 'soloed' | 'phaseInverted'>>): void;
  setPlayOriginal(value: boolean): void;
  reset(): void;
}

let audition: { player: StemPlayer } | null = null;
let activeFollow: { close(): void } | null = null;

/** The Decomposer's audition player: index 0 = original mix, 1.. = stems. */
export function getAuditionPlayer(): StemPlayer {
  if (!audition) audition = { player: AudioEngine.get().createStemPlayer().player };
  return audition.player;
}

function stemGains(state: Pick<DecomposerState, 'stems' | 'playOriginal'>): number[] {
  const anySolo = state.stems.some((s) => s.soloed);
  const stemGain = (s: StemLane) => {
    if (state.playOriginal) return 0;
    const audible = anySolo ? s.soloed : !s.muted;
    return audible ? s.gain * (s.phaseInverted ? -1 : 1) : 0;
  };
  return [state.playOriginal || state.stems.length === 0 ? 1 : 0, ...state.stems.map(stemGain)];
}

function loadAudition(state: Pick<DecomposerState, 'source' | 'stems' | 'playOriginal'>): void {
  if (!state.source) return;
  const player = getAuditionPlayer();
  player.pause();
  const sources = [{ name: 'mix' as StemName, buffer: state.source.buffer }, ...state.stems.map((s) => ({ name: s.name, buffer: s.buffer }))];
  // Stems come back at 44.1 kHz from the server; decodeAudioData resamples everything to the context rate.
  player.load(sources, stemGains(state));
}

export const useDecomposerStore = create<DecomposerState>((set, get) => ({
  source: null,
  options: { engine: 'demucs', splitVocals: false, splitDrums: false, outputFormat: 'wav24', shifts: 1 },
  job: null,
  busy: false,
  stems: [],
  playOriginal: false,

  async setSource(audio) {
    activeFollow?.close();
    const waveform = await analyzer.waveform(audio.buffer, false);
    const source = { ...audio, waveform };
    set({ source, stems: [], job: null, busy: false, playOriginal: false });
    loadAudition({ source, stems: [], playOriginal: false });
  },

  setOptions(patch) {
    set((s) => ({ options: { ...s.options, ...patch } }));
  },

  async separate() {
    const { source, options } = get();
    if (!source) return;
    set({ busy: true, job: null, stems: [] });
    try {
      const job = await startSeparation({ path: source.path, file: source.file }, options);
      set({ job });
      const follow = followJob(job.id, (snapshot) => set({ job: snapshot }));
      activeFollow = follow;
      const final = await follow.done;
      if (final.status !== 'done') {
        if (final.status === 'error') notify('error', `Separation failed: ${final.message ?? 'unknown error'}`);
        set({ busy: false });
        return;
      }
      set({ job: { ...final, stage: 'Downloading stems' } });
      const engine = AudioEngine.get();
      const stems: StemLane[] = [];
      for (const name of final.stems) {
        const buffer = await engine.decode(await fetchStem(final.id, name));
        const waveform = await analyzer.waveform(buffer, false);
        stems.push({ name: name as StemName, buffer, waveform, gain: 1, muted: false, soloed: false, phaseInverted: false });
      }
      stems.sort((a, b) => STEM_ORDER.indexOf(a.name) - STEM_ORDER.indexOf(b.name));
      set({ stems, busy: false, job: { ...final, stage: 'Done' } });
      loadAudition(get());
      notify('success', `Separated ${source.name} into ${stems.length} stems`);
    } catch (error) {
      set({ busy: false });
      notify('error', error instanceof Error ? error.message : String(error));
    }
  },

  async cancel() {
    const { job } = get();
    if (job) await cancelSeparation(job.id).catch(() => undefined);
  },

  updateStem(index, patch) {
    const stems = get().stems.map((s, i) => (i === index ? { ...s, ...patch } : s));
    set({ stems });
    stemGains({ stems, playOriginal: get().playOriginal }).forEach((g, i) => getAuditionPlayer().setStemGain(i, g));
  },

  setPlayOriginal(playOriginal) {
    set({ playOriginal });
    stemGains({ stems: get().stems, playOriginal }).forEach((g, i) => getAuditionPlayer().setStemGain(i, g));
  },

  reset() {
    activeFollow?.close();
    getAuditionPlayer().unload();
    set({ source: null, stems: [], job: null, busy: false, playOriginal: false });
  },
}));

export const STEM_ORDER: StemName[] = [
  'vocals',
  'vocals_lead',
  'vocals_backing',
  'drums',
  'kick',
  'snare',
  'toms',
  'hihat_cymbals',
  'bass',
  'guitar',
  'piano',
  'other',
  'instrumental',
];

export const STEM_COLORS: Record<string, string> = {
  mix: '#7c8199',
  vocals: '#ff2bd6',
  vocals_lead: '#ff2bd6',
  vocals_backing: '#c86bff',
  drums: '#ffb020',
  kick: '#ff8a00',
  snare: '#ffd23f',
  toms: '#ffb020',
  hihat_cymbals: '#fff3a8',
  bass: '#ff3b5c',
  guitar: '#a6ff3b',
  piano: '#00e5ff',
  other: '#5b8cff',
  instrumental: '#00e5ff',
};

export const STEM_LABELS: Record<string, string> = {
  mix: 'Original',
  vocals: 'Vocals',
  vocals_lead: 'Lead Vocals',
  vocals_backing: 'Backing Vocals',
  drums: 'Drums',
  kick: 'Kick',
  snare: 'Snare',
  toms: 'Toms',
  hihat_cymbals: 'Hi-Hat / Cymbals',
  bass: 'Bass',
  guitar: 'Guitar',
  piano: 'Piano / Keys',
  other: 'Synths / Other',
  instrumental: 'Instrumental',
};
