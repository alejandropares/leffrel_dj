import { create } from 'zustand';
import { analyzer } from '@/engine/analysis/analyzer';
import type { WaveformData } from '@/engine/analysis/trackAnalysis';
import { AudioEngine } from '@/engine/AudioEngine';
import type { StemPlayer } from '@/engine/StemPlayer';
import type { StemName } from '@/engine/types';
import {
  applyFeedMessage,
  cancelSeparation,
  deleteJob,
  fetchInput,
  fetchStem,
  getHealth,
  getModels,
  isTerminal,
  JobFeed,
  startSeparation,
  type BackendHealth,
  type FeedState,
  type JobSnapshot,
  type ModelsInfo,
  type SeparationOptions,
} from '@/services/backendClient';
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
  /** Every job the server knows about (live over the job feed). */
  jobs: Record<string, JobSnapshot>;
  feed: FeedState;
  health: BackendHealth | null;
  models: ModelsInfo | null;
  options: SeparationOptions;

  /** The track open in the studio and its stems. */
  source: DecomposerSource | null;
  /** Job whose stems the studio shows, or is waiting for. */
  studioJobId: string | null;
  stems: StemLane[];
  /** Stem download progress while opening a job. */
  loading: { done: number; total: number } | null;
  playOriginal: boolean;

  ensureFeed(): void;
  refreshServerInfo(): Promise<void>;
  setOptions(patch: Partial<SeparationOptions>): void;
  setSource(audio: ImportedAudio): Promise<void>;
  separate(force?: boolean): Promise<void>;
  enqueue(audios: ImportedAudio[]): Promise<void>;
  open(jobId: string): Promise<void>;
  cancel(jobId?: string): Promise<void>;
  remove(jobId: string): Promise<void>;
  updateStem(index: number, patch: Partial<Pick<StemLane, 'gain' | 'muted' | 'soloed' | 'phaseInverted'>>): void;
  setPlayOriginal(value: boolean): void;
  reset(): void;
}

let audition: { player: StemPlayer } | null = null;
let feed: JobFeed | null = null;
/** Audio this client already has decoded for a job, so opening it needs no download of the mix. */
const localSources = new Map<string, ImportedAudio>();
/** Jobs started from this window (we notify about their outcome). */
const startedHere = new Set<string>();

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

const sortStems = (stems: StemLane[]) => stems.sort((a, b) => STEM_ORDER.indexOf(a.name) - STEM_ORDER.indexOf(b.name));

export const useDecomposerStore = create<DecomposerState>((set, get) => {
  const onJobUpdate = (job: JobSnapshot, previous: JobSnapshot | undefined) => {
    if (!isTerminal(job.status) || (previous && isTerminal(previous.status))) return;
    if (startedHere.has(job.id)) {
      startedHere.delete(job.id);
      if (job.status === 'error') notify('error', `Separation of ${job.input_name} failed: ${job.message ?? 'unknown error'}`);
      if (job.status === 'done' && get().studioJobId !== job.id) notify('success', `${job.input_name}: ${job.stems.length} stems ready`);
    }
    // The studio was waiting for this job: open its stems.
    if (job.status === 'done' && get().studioJobId === job.id && get().stems.length === 0 && !get().loading) void get().open(job.id);
  };

  return {
    jobs: {},
    feed: 'offline',
    health: null,
    models: null,
    options: { engine: 'demucs', splitVocals: false, splitDrums: false, outputFormat: 'wav24', shifts: 1 },
    source: null,
    studioJobId: null,
    stems: [],
    loading: null,
    playOriginal: false,

    ensureFeed() {
      if (feed) return;
      feed = new JobFeed(
        (message) => {
          const before = get().jobs;
          const jobs = applyFeedMessage(before, message);
          set({ jobs });
          if (message.type === 'job') onJobUpdate(jobs[message.job.id]!, before[message.job.id]);
          if (message.type === 'snapshot') for (const job of Object.values(jobs)) onJobUpdate(job, before[job.id]);
        },
        (state) => {
          const wasOffline = get().feed !== 'live';
          set({ feed: state });
          if (state === 'live' && wasOffline) void get().refreshServerInfo();
        },
      );
      feed.start();
    },

    async refreshServerInfo() {
      try {
        const [health, models] = await Promise.all([getHealth(), getModels()]);
        set({ health, models });
      } catch {
        // The status card shows the feed state; nothing else to do.
      }
    },

    setOptions(patch) {
      set((s) => ({ options: { ...s.options, ...patch } }));
    },

    async setSource(audio) {
      const waveform = await analyzer.waveform(audio.buffer, false);
      const source = { ...audio, waveform };
      set({ source, stems: [], studioJobId: null, loading: null, playOriginal: false });
      loadAudition({ source, stems: [], playOriginal: false });
    },

    async separate(force = false) {
      const { source, options } = get();
      if (!source) return;
      try {
        const job = await startSeparation({ path: source.path, file: source.file }, options, force);
        localSources.set(job.id, source);
        startedHere.add(job.id);
        set((s) => ({ jobs: { ...s.jobs, [job.id]: job }, studioJobId: job.id, stems: [] }));
        if (job.cached) notify('info', `Using the earlier separation of ${source.name} — Re-run to separate again`);
        if (job.status === 'done') await get().open(job.id);
      } catch (error) {
        notify('error', error instanceof Error ? error.message : String(error));
      }
    },

    async enqueue(audios) {
      const { options } = get();
      for (const audio of audios) {
        try {
          const job = await startSeparation({ path: audio.path, file: audio.file }, options);
          localSources.set(job.id, audio);
          startedHere.add(job.id);
          set((s) => ({ jobs: { ...s.jobs, [job.id]: job } }));
        } catch (error) {
          notify('error', `${audio.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (audios.length > 1) notify('info', `Queued ${audios.length} tracks for separation`);
    },

    async open(jobId) {
      const job = get().jobs[jobId];
      if (!job || job.status !== 'done') return;
      const engine = AudioEngine.get();
      set({ studioJobId: jobId, stems: [], loading: { done: 0, total: job.stems.length + 1 } });
      try {
        const step = () => set((s) => ({ loading: s.loading ? { ...s.loading, done: s.loading.done + 1 } : null }));
        // The mix: what we already decoded, else the server's copy of the original.
        let source = get().source;
        const local = localSources.get(jobId);
        if (local && source?.buffer !== local.buffer) source = { ...local, waveform: await analyzer.waveform(local.buffer, false) };
        else if (!local) {
          const bytes = await fetchInput(jobId);
          const name = job.input_name.replace(/^[0-9a-f]{8}_/, '');
          // Keep the bytes as a File: re-separating uploads them, and the server's content hash finds the cached result.
          const file = new File([bytes.slice(0)], name);
          const buffer = await engine.decode(bytes);
          source = { name, file, buffer, waveform: await analyzer.waveform(buffer, false) };
          localSources.set(jobId, source);
        }
        step();
        const stems = await Promise.all(
          job.stems.map(async (name) => {
            const buffer = await engine.decode(await fetchStem(jobId, name));
            const waveform = await analyzer.waveform(buffer, false);
            step();
            return { name: name as StemName, buffer, waveform, gain: 1, muted: false, soloed: false, phaseInverted: false };
          }),
        );
        if (get().studioJobId !== jobId) return; // another job was opened meanwhile
        sortStems(stems);
        set({ source, stems, loading: null, playOriginal: false });
        loadAudition(get());
      } catch (error) {
        set({ loading: null });
        notify('error', error instanceof Error ? error.message : String(error));
      }
    },

    async cancel(jobId = get().studioJobId ?? undefined) {
      if (jobId) await cancelSeparation(jobId).catch((error: Error) => notify('error', error.message));
    },

    async remove(jobId) {
      try {
        await deleteJob(jobId);
        localSources.delete(jobId);
        set((s) => {
          const jobs = { ...s.jobs };
          delete jobs[jobId];
          return { jobs, ...(s.studioJobId === jobId ? { studioJobId: null } : {}) };
        });
      } catch (error) {
        notify('error', error instanceof Error ? error.message : String(error));
      }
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
      getAuditionPlayer().unload();
      set({ source: null, stems: [], studioJobId: null, loading: null, playOriginal: false });
    },
  };
});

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
