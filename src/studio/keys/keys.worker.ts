/// <reference lib="webworker" />
import { renderZone, type ModelParams } from './models';

export interface ZoneRequest {
  id: number;
  params: ModelParams;
  root: number;
  layer: number;
  sampleRate: number;
}
export interface ZoneResponse {
  id: number;
  data: Float32Array<ArrayBuffer>;
}

/** Renders procedural keys zones off the main thread. */
const ctx = self as unknown as DedicatedWorkerGlobalScope;
ctx.onmessage = (event: MessageEvent<ZoneRequest>) => {
  const { id, params, root, layer, sampleRate } = event.data;
  const data = renderZone(params, root, layer, sampleRate);
  ctx.postMessage({ id, data } satisfies ZoneResponse, [data.buffer]);
};
