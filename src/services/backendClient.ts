import { useAppStore } from '@/store/appStore';

/** Client for the local FastAPI stem server (separator_service.py). */

export type SeparationEngine = 'demucs' | 'bs_roformer' | 'mel_roformer';
export type JobStatus = 'queued' | 'running' | 'done' | 'error' | 'cancelled';

export interface SeparationOptions {
  engine: SeparationEngine;
  splitVocals: boolean;
  splitDrums: boolean;
  outputFormat: 'wav24' | 'wav32f' | 'wav16';
  shifts: number;
}

export interface JobSnapshot {
  id: string;
  status: JobStatus;
  progress: number;
  stage: string;
  message: string | null;
  stems: string[];
  sample_rate: number | null;
  duration: number | null;
  input_name: string;
  engine: SeparationEngine;
}

export interface BackendHealth {
  status: string;
  device: string;
  device_detail: string;
  torch: string | null;
  engines: { demucs: boolean; audio_separator: boolean };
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
  return (await response.json()) as T;
}

export async function getHealth(): Promise<BackendHealth> {
  return parse(await fetch(`${requireUrl()}/health`));
}

/** Starts a job from a file on this machine (Electron) or by uploading it (browser). */
export async function startSeparation(source: { path?: string; file?: File }, options: SeparationOptions): Promise<JobSnapshot> {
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
  return parse(await fetch(`${url}/jobs/upload`, { method: 'POST', body: form }));
}

export async function cancelSeparation(jobId: string): Promise<JobSnapshot> {
  return parse(await fetch(`${requireUrl()}/jobs/${jobId}`, { method: 'DELETE' }));
}

/**
 * Streams job progress over Server-Sent Events. Resolves with the final
 * snapshot; `onProgress` sees every update.
 */
export function followJob(jobId: string, onProgress: (snapshot: JobSnapshot) => void): { done: Promise<JobSnapshot>; close(): void } {
  const source = new EventSource(`${requireUrl()}/jobs/${jobId}/events`);
  let settle!: (snapshot: JobSnapshot) => void;
  let fail!: (error: Error) => void;
  const done = new Promise<JobSnapshot>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  source.addEventListener('progress', (event) => {
    const snapshot = JSON.parse((event as MessageEvent<string>).data) as JobSnapshot;
    onProgress(snapshot);
    if (snapshot.status === 'done' || snapshot.status === 'error' || snapshot.status === 'cancelled') {
      source.close();
      settle(snapshot);
    }
  });
  source.onerror = () => {
    if (source.readyState === EventSource.CLOSED) fail(new Error('Lost connection to the stem server'));
  };
  return { done, close: () => source.close() };
}

export async function fetchStem(jobId: string, stem: string): Promise<ArrayBuffer> {
  const response = await fetch(`${requireUrl()}/jobs/${jobId}/stems/${encodeURIComponent(stem)}`);
  if (!response.ok) throw new Error(`Could not download stem ${stem}`);
  return response.arrayBuffer();
}
