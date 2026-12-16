/** Anything that plays notes: the PolySynth and the DrumSampler. Times are AudioContext times (default: now). */
export interface Instrument {
  readonly output: AudioNode;
  noteOn(pitch: number, velocity: number, time?: number): void;
  noteOff(pitch: number, time?: number): void;
  /** Releases every sounding note (transport stop). */
  allNotesOff(time?: number): void;
  dispose(): void;
}

/** Cancels automation after `time`, holding the value the param has then (with a fallback for older engines). */
export function holdAt(param: AudioParam, time: number): void {
  const p = param as AudioParam & { cancelAndHoldAtTime?: (t: number) => AudioParam };
  if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(time);
  else {
    const value = param.value;
    param.cancelScheduledValues(time);
    param.setValueAtTime(value, time);
  }
}
