import { uid, type Note } from '../model';
import { PAD_BASE_NOTE, PAD_COUNT } from './kit';

/** A step pattern: 16 or 32 sixteenth-note steps per pad; 0 = off, else velocity 1..127. */
export interface DrumPattern {
  steps: 16 | 32;
  /** 0..0.75: how late every second sixteenth is played (MPC-style swing). */
  swing: number;
  grid: number[][];
}

export const ACCENT_VELOCITY = 127;
export const NORMAL_VELOCITY = 96;
export const STEP_BEATS = 0.25;

export function emptyPattern(steps: 16 | 32 = 16): DrumPattern {
  return { steps, swing: 0, grid: Array.from({ length: PAD_COUNT }, () => Array<number>(steps).fill(0)) };
}

/** A basic house groove on the default kit: kick, clap, closed / open hats, shaker. */
export function starterPattern(): DrumPattern {
  const p = emptyPattern(16);
  const set = (pad: number, steps: number[], velocity = NORMAL_VELOCITY) => steps.forEach((s) => (p.grid[pad]![s] = velocity));
  set(0, [0, 4, 8, 12], ACCENT_VELOCITY);
  set(2, [4, 12]);
  set(3, [0, 2, 4, 6, 8, 10, 12, 14], 70);
  set(4, [2, 6, 10, 14], 88);
  set(12, [1, 3, 5, 7, 9, 11, 13, 15], 54);
  p.swing = 0.12;
  return p;
}

/** Changes the length, keeping existing steps (16 → 32 repeats the bar). */
export function resizePattern(pattern: DrumPattern, steps: 16 | 32): DrumPattern {
  return {
    ...pattern,
    steps,
    grid: pattern.grid.map((row) => Array.from({ length: steps }, (_, i) => row[i] ?? row[i % pattern.steps] ?? 0)),
  };
}

/** Start of step `i` in beats, with swing on the off-beat sixteenths. */
export function stepTime(step: number, swing: number): number {
  return step * STEP_BEATS + (step % 2 === 1 ? swing * STEP_BEATS : 0);
}

/** MIDI notes for a DAW drum clip (pad i → note 36 + i), repeated `bars` times. */
export function patternToNotes(pattern: DrumPattern, repeats = 1): Note[] {
  const notes: Note[] = [];
  const patternBeats = pattern.steps * STEP_BEATS;
  for (let r = 0; r < repeats; r++) {
    pattern.grid.forEach((row, pad) =>
      row.forEach((velocity, step) => {
        if (velocity > 0) {
          notes.push({ id: uid('note'), pitch: PAD_BASE_NOTE + pad, start: r * patternBeats + stepTime(step, pattern.swing), length: STEP_BEATS * 0.9, velocity });
        }
      }),
    );
  }
  return notes.sort((a, b) => a.start - b.start);
}
