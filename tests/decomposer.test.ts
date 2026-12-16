import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { JobSnapshot } from '@/services/backendClient';

let client: typeof import('@/services/backendClient');

beforeAll(async () => {
  // backendUrl() reads window.leffrel (absent in browser mode → default :8765).
  (globalThis as Record<string, unknown>).window = {};
  client = await import('@/services/backendClient');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  (globalThis as Record<string, unknown>).window = {};
});

const job = (id: string, patch: Partial<JobSnapshot> = {}): JobSnapshot => ({
  id,
  status: 'running',
  progress: 0.5,
  stage: 'Demucs',
  stage_id: 'demucs',
  stages: [],
  detail: null,
  estimated: false,
  message: null,
  stems: [],
  sample_rate: 44100,
  duration: 200,
  input_name: 'Song.wav',
  engine: 'demucs',
  engine_label: 'Demucs htdemucs_6s',
  options: { engine: 'demucs', split_vocals: false, split_drums: false, output_format: 'wav24', shifts: 1 },
  device: 'cpu',
  created_at: 0,
  started_at: 0,
  finished_at: null,
  elapsed: 10,
  eta: 10,
  speed: 10,
  cached: false,
  out_dir: '/tmp/x',
  ...patch,
});

describe('job feed reducer', () => {
  it('replaces the table on snapshot, upserts jobs and removes deleted ones', () => {
    let jobs = client.applyFeedMessage({}, { type: 'snapshot', jobs: [job('a'), job('b')] });
    expect(Object.keys(jobs)).toEqual(['a', 'b']);
    jobs = client.applyFeedMessage(jobs, { type: 'job', job: job('c', { status: 'queued', progress: 0 }) });
    expect(jobs.c!.status).toBe('queued');
    jobs = client.applyFeedMessage(jobs, { type: 'removed', id: 'a' });
    expect(Object.keys(jobs).sort()).toEqual(['b', 'c']);
  });

  it('never moves a running bar backwards on a late update', () => {
    const jobs = client.applyFeedMessage({ a: job('a', { progress: 0.6 }) }, { type: 'job', job: job('a', { progress: 0.55, stage: 'later' }) });
    expect(jobs.a!.progress).toBe(0.6);
    expect(jobs.a!.stage).toBe('later');
    // A new status (e.g. a re-run) may start from zero.
    const rerun = client.applyFeedMessage(jobs, { type: 'job', job: job('a', { status: 'queued', progress: 0 }) });
    expect(rerun.a!.progress).toBe(0);
  });
});

describe('formatSeconds', () => {
  it('formats short, minute and hour spans', () => {
    expect(client.formatSeconds(null)).toBe('—');
    expect(client.formatSeconds(42.4)).toBe('42s');
    expect(client.formatSeconds(187)).toBe('3:07');
    expect(client.formatSeconds(3725)).toBe('1:02:05');
  });
});

describe('JobFeed', () => {
  class FakeSocket {
    static instances: FakeSocket[] = [];
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onmessage: ((e: { data: string }) => void) | null = null;
    constructor(public url: string) {
      FakeSocket.instances.push(this);
    }
    close() {
      this.onclose?.();
    }
  }

  it('streams messages over the WebSocket feed', () => {
    vi.useFakeTimers();
    FakeSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeSocket);
    const messages: unknown[] = [];
    const states: string[] = [];
    const feed = new client.JobFeed((m) => messages.push(m), (s) => states.push(s));
    feed.start();
    const socket = FakeSocket.instances[0]!;
    expect(socket.url).toBe('ws://127.0.0.1:8765/ws/jobs');
    socket.onopen!();
    socket.onmessage!({ data: JSON.stringify({ type: 'snapshot', jobs: [] }) });
    expect(states.at(-1)).toBe('live');
    expect(messages).toEqual([{ type: 'snapshot', jobs: [] }]);
    feed.stop();
  });

  it('falls back to polling after repeated socket failures, and back to live when the socket returns', async () => {
    vi.useFakeTimers();
    FakeSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeSocket);
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => [job('a')] }));
    vi.stubGlobal('fetch', fetchMock);
    const messages: { type: string }[] = [];
    const states: string[] = [];
    const feed = new client.JobFeed((m) => messages.push(m), (s) => states.push(s));
    feed.start();
    for (let i = 0; i < 3; i++) {
      FakeSocket.instances.at(-1)!.onclose!(); // connection refused
      await vi.advanceTimersByTimeAsync(20_000);
    }
    expect(fetchMock).toHaveBeenCalled();
    expect(states).toContain('polling');
    expect(messages.some((m) => m.type === 'snapshot')).toBe(true);
    // The socket comes back: polling stops.
    FakeSocket.instances.at(-1)!.onopen!();
    expect(states.at(-1)).toBe('live');
    const calls = fetchMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(fetchMock.mock.calls.length).toBe(calls);
    feed.stop();
  });
});
