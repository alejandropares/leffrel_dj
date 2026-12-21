/**
 * Message protocol between the main thread (Deck / StemPlayer) and the
 * `deck-player` AudioWorkletProcessor. All positions are in seconds.
 *
 * The processor has two stereo outputs:
 *   output 0  "part"  — stems selected by `fx-part` (all stems when none is selected)
 *   output 1  "rest"  — every other stem
 * so FX PART SELECT can send only the vocals / drums / instruments through
 * the channel's effects.
 */

export const DECK_PROCESSOR = 'deck-player';
export const METER_PROCESSOR = 'peak-meter';
export const MAX_STEMS = 16;

export type DeckCommand =
  | {
      type: 'load';
      /** stems[stemIndex][channel] — always 2 channels (mono is duplicated). */
      stems: Float32Array[][];
      sampleRate: number;
      /** Initial per-stem gains; may be negative (phase invert). */
      gains: number[];
    }
  | { type: 'unload' }
  | { type: 'play' }
  | { type: 'pause' }
  | { type: 'seek'; position: number }
  /** Tempo multiplier from the tempo slider / sync (1 = original speed). */
  | { type: 'rate'; rate: number }
  /** Temporary rate offset from the jog wheel outer ring (pitch bend). */
  | { type: 'bend'; amount: number }
  | { type: 'scratch-start' }
  /** Playback velocity while scratching, in multiples of normal speed (negative = backwards). */
  | { type: 'scratch-velocity'; velocity: number }
  | { type: 'scratch-end' }
  | { type: 'loop'; start: number; end: number }
  | { type: 'loop-exit' }
  | { type: 'stem-gain'; index: number; gain: number }
  | { type: 'key-lock'; enabled: boolean }
  /** Key shift in semitones, independent of tempo. */
  | { type: 'pitch'; semitones: number }
  | { type: 'reverse'; enabled: boolean }
  /** Slip mode: a shadow playhead keeps running underneath scratches, loops, reverse and hot-cue holds. */
  | { type: 'slip'; enabled: boolean }
  /** While held, the audible playhead may wander; on release it jumps to the shadow playhead. */
  | { type: 'slip-hold'; active: boolean }
  /** Which stems go to output 0 (true) vs output 1. `null` = all stems to output 0. */
  | { type: 'fx-part'; mask: boolean[] | null };

export type DeckEvent =
  | {
      type: 'position';
      position: number;
      /** Shadow playhead while slipping (equals position otherwise). */
      slipPosition: number;
      playing: boolean;
      rate: number;
      contextTime: number;
    }
  | { type: 'ended' }
  | { type: 'loaded'; duration: number };

export interface MeterReading {
  /** Peak absolute sample value per channel since the last reading. */
  peak: [number, number];
  /** RMS per channel over the last reading window. */
  rms: [number, number];
}

// ---------------------------------------------------------------- recorder
export const RECORDER_PROCESSOR = 'pcm-recorder';

/** Main thread → recorder. `at`: context time to start / stop (sample-accurate). */
export type RecorderCommand = { type: 'start'; at: number } | { type: 'stop'; at: number };

/** Recorder → main thread: PCM blocks while recording, then `done` with the first frame recorded. */
export type RecorderMessage = { type: 'chunk'; left: Float32Array; right: Float32Array } | { type: 'done'; startFrame: number; frames: number };
