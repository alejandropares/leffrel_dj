/// <reference path="./worklet-env.d.ts" />
import { RECORDER_PROCESSOR, type RecorderCommand, type RecorderMessage } from './protocol';

const CHUNK = 8192;

/**
 * Sample-accurate stereo PCM recorder: starts and stops on exact context
 * frames and streams the audio to the main thread in 8192-frame blocks.
 * Passes its input through, so it can sit inline.
 */
class PcmRecorderProcessor extends AudioWorkletProcessor {
  private startFrame = -1;
  private stopFrame = Infinity;
  private recording = false;
  private firstFrame = -1;
  private frames = 0;
  private left = new Float32Array(CHUNK);
  private right = new Float32Array(CHUNK);
  private fill = 0;

  constructor() {
    super();
    this.port.onmessage = (event: MessageEvent<RecorderCommand>) => {
      const command = event.data;
      if (command.type === 'start') {
        this.startFrame = Math.round(command.at * sampleRate);
        this.stopFrame = Infinity;
        this.recording = true;
        this.firstFrame = -1;
        this.frames = 0;
        this.fill = 0;
      } else this.stopFrame = Math.round(command.at * sampleRate);
    };
  }

  private flush(): void {
    if (this.fill === 0) return;
    const message: RecorderMessage = { type: 'chunk', left: this.left.slice(0, this.fill), right: this.right.slice(0, this.fill) };
    this.port.postMessage(message, [message.left.buffer, message.right.buffer]);
    this.fill = 0;
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0];
    const output = outputs[0];
    const inL = input?.[0];
    const inR = input?.[1] ?? inL;
    if (output) {
      output.forEach((channel, c) => {
        const src = c === 0 ? inL : inR;
        if (src) channel.set(src);
        else channel.fill(0);
      });
    }
    if (!this.recording) return true;
    const n = output?.[0]?.length ?? 128;
    for (let i = 0; i < n; i++) {
      const frame = currentFrame + i;
      if (frame < this.startFrame) continue;
      if (frame >= this.stopFrame) {
        this.recording = false;
        this.flush();
        const done: RecorderMessage = { type: 'done', startFrame: this.firstFrame < 0 ? this.startFrame : this.firstFrame, frames: this.frames };
        this.port.postMessage(done);
        return true;
      }
      if (this.firstFrame < 0) this.firstFrame = frame;
      this.left[this.fill] = inL ? inL[i]! : 0;
      this.right[this.fill] = inR ? inR[i]! : 0;
      this.fill++;
      this.frames++;
      if (this.fill === CHUNK) this.flush();
    }
    return true;
  }
}

registerProcessor(RECORDER_PROCESSOR, PcmRecorderProcessor);
