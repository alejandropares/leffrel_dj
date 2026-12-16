import { analyzeTrack, computeWaveform, toMono, type TrackAnalysis, type WaveformData } from './trackAnalysis';

export type AnalysisRequest =
  | { id: number; kind: 'track'; channels: Float32Array[]; sampleRate: number }
  | { id: number; kind: 'waveform'; channels: Float32Array[]; sampleRate: number; normalize: boolean };

export type AnalysisResponse =
  | { id: number; kind: 'track'; result: TrackAnalysis }
  | { id: number; kind: 'waveform'; result: WaveformData }
  | { id: number; kind: 'error'; message: string };

const ctx = self as unknown as {
  onmessage: ((event: MessageEvent<AnalysisRequest>) => void) | null;
  postMessage(message: AnalysisResponse, transfer: Transferable[]): void;
};

const transferables = (w: WaveformData): Transferable[] => [w.low.buffer, w.mid.buffer, w.high.buffer, w.peak.buffer];

ctx.onmessage = (event) => {
  const request = event.data;
  try {
    if (request.kind === 'track') {
      const result = analyzeTrack(request.channels, request.sampleRate);
      ctx.postMessage({ id: request.id, kind: 'track', result }, transferables(result.waveform));
    } else {
      const result = computeWaveform(toMono(request.channels), request.sampleRate, undefined, request.normalize);
      ctx.postMessage({ id: request.id, kind: 'waveform', result }, transferables(result));
    }
  } catch (error) {
    ctx.postMessage({ id: request.id, kind: 'error', message: error instanceof Error ? error.message : String(error) }, []);
  }
};
