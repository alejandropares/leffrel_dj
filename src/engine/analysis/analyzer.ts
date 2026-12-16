import type { AnalysisRequest, AnalysisResponse } from './analysis.worker';
import type { TrackAnalysis, WaveformData } from './trackAnalysis';

/** Promise wrapper around the analysis Web Worker. */
class Analyzer {
  private worker: Worker | null = null;
  private nextId = 1;
  private readonly pending = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();

  private getWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(new URL('./analysis.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (event: MessageEvent<AnalysisResponse>) => {
        const response = event.data;
        const entry = this.pending.get(response.id);
        if (!entry) return;
        this.pending.delete(response.id);
        if (response.kind === 'error') entry.reject(new Error(response.message));
        else entry.resolve(response.result as never);
      };
    }
    return this.worker;
  }

  private request<T>(kind: AnalysisRequest['kind'], buffer: AudioBuffer, normalize = true): Promise<T> {
    // Copies, so the AudioBuffer the decks play from stays intact.
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c).slice());
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: never) => void, reject });
      this.getWorker().postMessage(
        (kind === 'track' ? { id, kind, channels, sampleRate: buffer.sampleRate } : { id, kind, channels, sampleRate: buffer.sampleRate, normalize }) satisfies AnalysisRequest,
        channels.map((c) => c.buffer),
      );
    });
  }

  analyzeTrack(buffer: AudioBuffer): Promise<TrackAnalysis> {
    return this.request<TrackAnalysis>('track', buffer);
  }

  /** Waveform only. Pass normalize=false to keep absolute levels (stem comparisons). */
  waveform(buffer: AudioBuffer, normalize = true): Promise<WaveformData> {
    return this.request<WaveformData>('waveform', buffer, normalize);
  }
}

export const analyzer = new Analyzer();
