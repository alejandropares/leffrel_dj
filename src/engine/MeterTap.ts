import { METER_PROCESSOR, type MeterReading } from './worklets/protocol';

const PEAK_HOLD_MS = 1200;
const DECAY_DB_PER_SECOND = 24;

export interface MeterLevel {
  /** Current level in dBFS per channel (decaying ballistics). */
  db: [number, number];
  /** Held peak in dBFS per channel. */
  holdDb: [number, number];
  /** True when a sample hit or exceeded 0 dBFS within the hold window. */
  clip: boolean;
}

const toDb = (v: number) => (v <= 1e-6 ? -120 : 20 * Math.log10(v));

/**
 * Feeds a `peak-meter` AudioWorklet and keeps meter ballistics (fast attack,
 * 24 dB/s release, 1.2 s peak hold) so UI components only need to read it.
 */
export class MeterTap {
  readonly input: GainNode;
  private readonly node: AudioWorkletNode;
  private level: MeterLevel = { db: [-120, -120], holdDb: [-120, -120], clip: false };
  private lastUpdate = performance.now();
  private holdUntil: [number, number] = [0, 0];
  private clipUntil = 0;

  constructor(ctx: AudioContext) {
    this.input = ctx.createGain();
    this.node = new AudioWorkletNode(ctx, METER_PROCESSOR, { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit' });
    this.input.connect(this.node);
    this.node.port.onmessage = (event: MessageEvent<MeterReading>) => this.ingest(event.data);
  }

  private ingest(reading: MeterReading): void {
    const now = performance.now();
    const dt = (now - this.lastUpdate) / 1000;
    this.lastUpdate = now;
    const db: [number, number] = [-120, -120];
    const holdDb: [number, number] = [...this.level.holdDb];
    for (let c = 0; c < 2; c++) {
      const peakDb = toDb(reading.peak[c]!);
      const decayed = this.level.db[c]! - DECAY_DB_PER_SECOND * dt;
      db[c] = Math.max(peakDb, decayed);
      if (peakDb >= holdDb[c]! || now > this.holdUntil[c]!) {
        holdDb[c] = peakDb;
        this.holdUntil[c] = now + PEAK_HOLD_MS;
      }
      if (reading.peak[c]! >= 0.999) this.clipUntil = now + PEAK_HOLD_MS;
    }
    this.level = { db, holdDb, clip: now < this.clipUntil };
  }

  read(): MeterLevel {
    return this.level;
  }
}
