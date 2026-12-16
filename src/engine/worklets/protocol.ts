/**
 * Message protocol between the main thread (Deck / StemPlayer) and the
 * `deck-player` AudioWorkletProcessor. All positions are in seconds.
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
  | { type: 'key-lock'; enabled: boolean };

export type DeckEvent =
  | { type: 'position'; position: number; playing: boolean; rate: number; contextTime: number }
  | { type: 'ended' }
  | { type: 'loaded'; duration: number };

export interface MeterReading {
  /** Peak absolute sample value per channel since the last reading. */
  peak: [number, number];
  /** RMS per channel over the last reading window. */
  rms: [number, number];
}
