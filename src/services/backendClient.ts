import { useAppStore } from '@/store/appStore';

/** Client for the local FastAPI stem server (backend/separator_service.py). */

export type SeparationEngine = 'demucs' | 'bs_roformer' | 'mel_roformer';
export type JobStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled';
export type OutputFormat = 'wav24' | 'wav32f' | 'wav16';

export interface SeparationOptions {
  engine: SeparationEngine;
  splitVocals: boolean;
  splitDrums: boolean;
  outputFormat: OutputFormat;
  shifts: number;
}

export interface StageSnapshot {
  id: string;
  label: string;
  /** Share of the whole job, 0..1 (all stages sum to 1). */
  weight: number;
  status: 'pending' | 'running' | 'done';
  progress: number;
}

export interface JobSnapshot {
  id: string;
  status: JobStatus;
  progress: number;
  /** Current activity, e.g. "Demucs htdemucs_6s: segment 3/7 on cuda". */
  stage: string;
  stage_id: string | null;
  stages: StageSnapshot[];
  /** Sub-status line, e.g. a checkpoint download. */
  detail: string | null;
  /** True while the current stage reports nothing and the bar follows a time estimate. */
  estimated: boolean;
  message: string | null;
  stems: string[];
  sample_rate: number | null;
  duration: number | null;
  input_name: string;
  engine: SeparationEngine;
  engine_label: string;
  options: { engine: SeparationEngine; split_vocals: boolean; split_drums: boolean; output_format: OutputFormat; shifts: number };
  device: string;
  created_at: number;
  started_at: number | null;
  finished_at: number | null;
  elapsed: number | null;
  eta: number | null;
  /** Audio seconds processed per wall-clock second. */
  speed: number | null;
  /** Served from an earlier identical separation. */
  cached: boolean;
  out_dir: string;
}

export const isTerminal = (status: JobStatus) => status === 'done' || status === 'error' || status === 'cancelled';

export interface BackendHealth {
  status: string;
  version: string;
  device: string;
  device_detail: string;
  torch: string | null;
  engines: { demucs: boolean; audio_separator: boolean };
  test_mode?: boolean;
}

export interface ModelsInfo {
  engines: { id: SeparationEngine; label: string; requires: string; downloaded: boolean | null }[];
  options: Record<'split_vocals' | 'split_drums', { model: string; requires: string; downloaded: boolean }>;
  demucs_model: string;
  models_dir: string;
}

/** Base URL: from Electron's backend manager, or VITE_BACKEND_URL / :8765 when running the UI in a browser. */
export function backendUrl(): string | null {
  const status = useAppStore.getState().backend;
  if (status.url) return status.url;
  if (!window.leffrel) return (import.meta.env.VITE_BACKEND_URL as string | undefined) ?? 'http://127.0.0.1:8765';
  return null;
}

function requireUrl(): string {
  const url = backendUrl();
  if (!url) throw new Error('The stem server is not running yet');
  return url;
}

async function parse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let detail = response.statusText;
    try {
      const body = (await response.json()) as { detail?: unknown };
      if (body.detail) detail = typeof body.detail === 'string' ? body.detail : JSON.stringify(body.detail);
    } catch {
      // keep status text
    }
    throw new Error(detail);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

export async function getHealth(): Promise<BackendHealth> {
  return parse(await fetch(`${requireUrl()}/health`));
}

export async function getModels(): Promise<ModelsInfo> {
  return parse(await fetch(`${requireUrl()}/models`));
}

export async function listJobs(): Promise<JobSnapshot[]> {
  return parse(await fetch(`${requireUrl()}/jobs`));
}

/**
 * Starts a job from a file on this machine (Electron) or by uploading it
 * (browser). An identical earlier separation comes back immediately with
 * `cached: true` unless `force` is set.
 */
export async function startSeparation(source: { path?: string; file?: File }, options: SeparationOptions, force = false): Promise<JobSnapshot> {
  const url = requireUrl();
  if (source.path) {
    return parse(
      await fetch(`${url}/jobs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: source.path,
          engine: options.engine,
          split_vocals: options.splitVocals,
          split_drums: options.splitDrums,
          output_format: options.outputFormat,
          shifts: options.shifts,
          force,
        }),
      }),
    );
  }
  if (!source.file) throw new Error('Nothing to separate');
  const form = new FormData();
  form.append('file', source.file);
  form.append('engine', options.engine);
  form.append('split_vocals', String(options.splitVocals));
  form.append('split_drums', String(options.splitDrums));
  form.append('output_format', options.outputFormat);
  form.append('shifts', String(options.shifts));
  form.append('force', String(force));
  return parse(await fetch(`${url}/jobs/upload`, { method: 'POST', body: form }));
}

export async function cancelSeparation(jobId: string): Promise<JobSnapshot> {
  return parse(await fetch(`${requireUrl()}/jobs/${jobId}`, { method: 'DELETE' }));
}

/** Removes a job and its stem files from the server. */
export async function deleteJob(jobId: string): Promise<void> {
  return parse(await fetch(`${requireUrl()}/jobs/${jobId}/files`, { method: 'DELETE' }));
}

export async function fetchStem(jobId: string, stem: string): Promise<ArrayBuffer> {
  const response = await fetch(`${requireUrl()}/jobs/${jobId}/stems/${encodeURIComponent(stem)}`);
  if (!response.ok) throw new Error(`Could not download stem ${stem}`);
  return response.arrayBuffer();
}

/** The original audio of a job (to reopen a finished separation with its mix). */
export async function fetchInput(jobId: string): Promise<ArrayBuffer> {
  const response = await fetch(`${requireUrl()}/jobs/${jobId}/input`);
  if (!response.ok) throw new Error('The original file is no longer available');
  return response.arrayBuffer();
}

// ------------------------------------------------------------------ live job feed

export type FeedMessage = { type: 'snapshot'; jobs: JobSnapshot[] } | { type: 'job'; job: JobSnapshot } | { type: 'removed'; id: string };
export type FeedState = 'connecting' | 'live' | 'polling' | 'offline';

/** Applies one feed message to a job table (pure; used by the store and tests). */
export function applyFeedMessage(jobs: Record<string, JobSnapshot>, message: FeedMessage): Record<string, JobSnapshot> {
  switch (message.type) {
    case 'snapshot':
      return Object.fromEntries(message.jobs.map((j) => [j.id, j]));
    case 'job': {
      const previous = jobs[message.job.id];
      // Never let a late, stale update move a job's bar backwards.
      if (previous && previous.status === message.job.status && message.job.progress < previous.progress) {
        return { ...jobs, [message.job.id]: { ...message.job, progress: previous.progress } };
      }
      return { ...jobs, [message.job.id]: message.job };
    }
    case 'removed': {
      const next = { ...jobs };
      delete next[message.id];
      return next;
    }
  }
}

/**
 * All-jobs feed over the `/ws/jobs` WebSocket. Reconnects with backoff;
 * after repeated failures it polls `GET /jobs` once a second while it keeps
 * retrying the socket.
 */
export class JobFeed {
  private socket: WebSocket | null = null;
  private failures = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(
    private readonly onMessage: (message: FeedMessage) => void,
    private readonly onState: (state: FeedState) => void,
  ) {}

  start(): void {
    this.closed = false;
    this.connect();
  }

  stop(): void {
    this.closed = true;
    this.socket?.close();
    this.socket = null;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.stopPolling();
  }

  private connect(): void {
    const url = backendUrl();
    if (!url || this.closed) {
      this.scheduleRetry();
      return;
    }
    this.onState(this.pollTimer ? 'polling' : 'connecting');
    let socket: WebSocket;
    try {
      socket = new WebSocket(`${url.replace(/^http/, 'ws')}/ws/jobs`);
    } catch {
      this.fail();
      return;
    }
    this.socket = socket;
    socket.onopen = () => {
      this.failures = 0;
      this.stopPolling();
      this.onState('live');
    };
    socket.onmessage = (event) => {
      try {
        this.onMessage(JSON.parse(event.data as string) as FeedMessage);
      } catch {
        // ignore malformed frames
      }
    };
    socket.onclose = () => {
      if (this.socket === socket) this.socket = null;
      if (!this.closed) this.fail();
    };
  }

  private fail(): void {
    this.failures++;
    if (this.failures >= 3) this.startPolling();
    else this.onState('connecting');
    this.scheduleRetry();
  }

  private scheduleRetry(): void {
    if (this.closed || this.retryTimer) return;
    const delay = Math.min(15000, 500 * 2 ** Math.min(this.failures, 5));
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  private startPolling(): void {
    if (this.pollTimer) return;
    const poll = async () => {
      try {
        this.onMessage({ type: 'snapshot', jobs: await listJobs() });
        this.onState('polling');
      } catch {
        this.onState('offline');
      }
    };
    void poll();
    this.pollTimer = setInterval(() => void poll(), 1000);
  }

  private stopPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }
}

// ------------------------------------------------------------------ formatting

/** "42s", "3:07", "1:02:05". */
export function formatSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return '—';
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = (s % 60).toString().padStart(2, '0');
  return h > 0 ? `${h}:${m.toString().padStart(2, '0')}:${r}` : `${m}:${r}`;
}
