import type { ZoneRequest, ZoneResponse } from './keys.worker';
import { HIGHEST_NOTE, LOWEST_NOTE, modelKey, renderZone, VELOCITY_LAYERS, ZONE_STEP, type ModelParams } from './models';

/**
 * Cache of rendered procedural zones as AudioBuffers (context-independent,
 * so the live engine and offline bounces share them). Zones are rendered in
 * a Web Worker in the background when a preset is chosen (`prewarm`), and
 * synchronously only if a note needs one that isn't ready yet. Least
 * recently used zones are evicted above a memory budget.
 */

const BUDGET_BYTES = 240 * 1024 * 1024;

interface Entry {
  buffer: AudioBuffer;
  bytes: number;
  used: number;
}

const entries = new Map<string, Entry>();
let totalBytes = 0;
let clock = 0;
const listeners = new Set<() => void>();
const progress = new Map<string, { done: number; total: number }>();

export const zoneKey = (params: ModelParams, root: number, layer: number, sampleRate: number) => `${modelKey(params)}#${sampleRate}#${root}#${layer}`;

/** Every zone root, middle register first (what gets played most is ready first). */
export function zoneOrder(): number[] {
  const roots: number[] = [];
  for (let r = LOWEST_NOTE; r <= HIGHEST_NOTE; r += ZONE_STEP) roots.push(r);
  return roots.sort((a, b) => Math.abs(a - 60) - Math.abs(b - 60));
}

function toBuffer(data: Float32Array<ArrayBuffer>, sampleRate: number): AudioBuffer {
  const buffer = new AudioBuffer({ length: data.length, numberOfChannels: 1, sampleRate });
  buffer.copyToChannel(data, 0);
  return buffer;
}

function store(key: string, buffer: AudioBuffer): void {
  const bytes = buffer.length * 4;
  entries.set(key, { buffer, bytes, used: ++clock });
  totalBytes += bytes;
  if (totalBytes <= BUDGET_BYTES) return;
  const victims = [...entries.entries()].sort((a, b) => a[1].used - b[1].used);
  for (const [k, e] of victims) {
    if (totalBytes <= BUDGET_BYTES * 0.85) break;
    entries.delete(k);
    totalBytes -= e.bytes;
  }
}

/** A zone's buffer; renders it now (blocking) when `render` is set and it isn't cached. */
export function getZone(params: ModelParams, root: number, layer: number, sampleRate: number, render = true): AudioBuffer | null {
  const key = zoneKey(params, root, layer, sampleRate);
  const hit = entries.get(key);
  if (hit) {
    hit.used = ++clock;
    return hit.buffer;
  }
  if (!render) return null;
  const buffer = toBuffer(renderZone(params, root, layer, sampleRate), sampleRate);
  store(key, buffer);
  return buffer;
}

// ---------------------------------------------------------------- background rendering

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, (data: Float32Array<ArrayBuffer>) => void>();
let queue: { key: string; request: Omit<ZoneRequest, 'id'>; model: string }[] = [];
let busy = false;

function getWorker(): Worker | null {
  if (worker) return worker;
  if (typeof Worker === 'undefined') return null;
  worker = new Worker(new URL('./keys.worker.ts', import.meta.url), { type: 'module' });
  worker.onmessage = (event: MessageEvent<ZoneResponse>) => {
    const resolve = pending.get(event.data.id);
    pending.delete(event.data.id);
    resolve?.(event.data.data);
  };
  return worker;
}

function pump(): void {
  if (busy) return;
  const job = queue.shift();
  if (!job) return;
  if (entries.has(job.key)) {
    bump(job.model);
    pump();
    return;
  }
  const w = getWorker();
  if (!w) return;
  busy = true;
  const id = nextId++;
  pending.set(id, (data) => {
    busy = false;
    if (!entries.has(job.key)) store(job.key, toBuffer(data, job.request.sampleRate));
    bump(job.model);
    pump();
  });
  w.postMessage({ id, ...job.request } satisfies ZoneRequest);
}

function bump(model: string): void {
  const p = progress.get(model);
  if (p) {
    p.done = Math.min(p.total, p.done + 1);
    if (p.done >= p.total) progress.delete(model);
  }
  listeners.forEach((l) => l());
}

/** Queues every zone of a model for background rendering (newest request first). */
export function prewarm(params: ModelParams, sampleRate: number): void {
  const model = `${modelKey(params)}#${sampleRate}`;
  const jobs: typeof queue = [];
  for (const root of zoneOrder()) {
    for (let layer = VELOCITY_LAYERS - 1; layer >= 0; layer--) {
      const key = zoneKey(params, root, layer, sampleRate);
      if (!entries.has(key)) jobs.push({ key, model, request: { params, root, layer, sampleRate } });
    }
  }
  if (jobs.length === 0) return;
  // The newest model jumps the queue; only the two models before it stay queued (knob drags create many).
  const keep = [...new Set(queue.map((j) => j.model))].filter((m) => m !== model).slice(0, 2);
  for (const m of progress.keys()) if (m !== model && !keep.includes(m)) progress.delete(m);
  queue = [...jobs, ...queue.filter((j) => keep.includes(j.model))];
  progress.set(model, { done: 0, total: jobs.length });
  listeners.forEach((l) => l());
  pump();
}

/** Background rendering progress of a model (null when fully ready). */
export function prewarmProgress(params: ModelParams, sampleRate: number): { done: number; total: number } | null {
  return progress.get(`${modelKey(params)}#${sampleRate}`) ?? null;
}

export function onZonesChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const zoneCacheBytes = () => totalBytes;
