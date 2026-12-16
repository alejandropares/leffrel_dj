/// <reference path="./worklet-env.d.ts" />
import { METER_PROCESSOR, type MeterReading } from './protocol';

/**
 * Sample-accurate peak / RMS meter. Has no outputs, so Chromium pulls it
 * automatically as long as something feeds its input.
 */
const REPORT_HZ = 40;

class PeakMeterProcessor extends AudioWorkletProcessor {
  private peakL = 0;
  private peakR = 0;
  private sumL = 0;
  private sumR = 0;
  private count = 0;
  private readonly reportEvery = Math.max(128, Math.round(sampleRate / REPORT_HZ));

  process(inputs: Float32Array[][]): boolean {
    const input = inputs[0];
    if (input && input.length > 0) {
      const left = input[0]!;
      const right = input[1] ?? left;
      for (let i = 0; i < left.length; i++) {
        const l = left[i]!;
        const r = right[i]!;
        const al = l < 0 ? -l : l;
        const ar = r < 0 ? -r : r;
        if (al > this.peakL) this.peakL = al;
        if (ar > this.peakR) this.peakR = ar;
        this.sumL += l * l;
        this.sumR += r * r;
      }
      this.count += left.length;
    } else {
      this.count += 128;
    }

    if (this.count >= this.reportEvery) {
      const reading: MeterReading = {
        peak: [this.peakL, this.peakR],
        rms: [Math.sqrt(this.sumL / this.count), Math.sqrt(this.sumR / this.count)],
      };
      this.port.postMessage(reading);
      this.peakL = this.peakR = this.sumL = this.sumR = 0;
      this.count = 0;
    }
    return true;
  }
}

registerProcessor(METER_PROCESSOR, PeakMeterProcessor);
