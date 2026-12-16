export type Wave = 'sine' | 'sawtooth' | 'square' | 'triangle';

export interface OscParams {
  wave: Wave;
  /** −2..+2 octaves */
  octave: number;
  /** −12..+12 semitones */
  semitone: number;
  /** Fine tune in cents, −50..+50 */
  detune: number;
  /** 0..1 */
  level: number;
}

export interface Adsr {
  attack: number;
  decay: number;
  /** 0..1 */
  sustain: number;
  release: number;
}

export type LfoTarget = 'pitch' | 'cutoff' | 'amp' | 'pan';

export interface SynthParams {
  osc1: OscParams;
  osc2: OscParams;
  /** Osc 2 frequency-modulates osc 1 (0 = off, 1 = deep). */
  fm: number;
  /** Sine one octave below osc 1, 0..1 */
  sub: number;
  /** White noise, 0..1 */
  noise: number;
  unison: { voices: number; detune: number; spread: number };
  filter: { type: BiquadFilterType; cutoff: number; resonance: number; slope: 12 | 24; envAmount: number; keyTrack: number };
  filterEnv: Adsr;
  ampEnv: Adsr;
  lfo: { wave: Wave; rate: number; depth: number; target: LfoTarget };
  /** Portamento time in seconds. */
  glide: number;
  /** Mono legato: one voice, new notes glide without retriggering. */
  mono: boolean;
  fx: { drive: number; chorus: number };
  /** Output level in dB. */
  gainDb: number;
  /** Polyphony limit. */
  voices: number;
}

export const INIT_PATCH: SynthParams = {
  osc1: { wave: 'sawtooth', octave: 0, semitone: 0, detune: 0, level: 0.8 },
  osc2: { wave: 'square', octave: 0, semitone: 0, detune: 7, level: 0 },
  fm: 0,
  sub: 0,
  noise: 0,
  unison: { voices: 1, detune: 12, spread: 0.6 },
  filter: { type: 'lowpass', cutoff: 6000, resonance: 0.8, slope: 12, envAmount: 0.2, keyTrack: 0.3 },
  filterEnv: { attack: 0.005, decay: 0.3, sustain: 0.4, release: 0.3 },
  ampEnv: { attack: 0.005, decay: 0.2, sustain: 0.8, release: 0.25 },
  lfo: { wave: 'sine', rate: 5, depth: 0, target: 'pitch' },
  glide: 0,
  mono: false,
  fx: { drive: 0, chorus: 0 },
  gainDb: -6,
  voices: 16,
};

export const cloneParams = (p: SynthParams): SynthParams => JSON.parse(JSON.stringify(p)) as SynthParams;

export const midiToHz = (pitch: number) => 440 * Math.pow(2, (pitch - 69) / 12);

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = (pitch: number) => `${NOTE_NAMES[((pitch % 12) + 12) % 12]}${Math.floor(pitch / 12) - 1}`;

/** Detune in cents of unison voice `i` of `n`, spread symmetrically over ±detune. */
export function unisonDetune(i: number, n: number, detune: number): number {
  if (n <= 1) return 0;
  return -detune + (2 * detune * i) / (n - 1);
}

/** Stereo position of unison voice `i` of `n`. */
export function unisonPan(i: number, n: number, spread: number): number {
  if (n <= 1) return 0;
  return (-1 + (2 * i) / (n - 1)) * spread;
}

/**
 * Polyphony bookkeeping: which voice plays which pitch, oldest-first
 * stealing when the limit is hit, and retriggering the same pitch
 * replaces its voice. Pure so it can be tested without audio.
 */
export class VoiceAllocator {
  private next = 1;
  /** voice id → { pitch, started order, released } */
  private readonly voices = new Map<number, { pitch: number; order: number; released: boolean }>();
  private order = 0;

  constructor(public limit: number) {}

  /** Returns the new voice id and the ids that must be stopped (stolen / retriggered). */
  noteOn(pitch: number): { id: number; stop: number[] } {
    const stop: number[] = [];
    for (const [id, v] of this.voices) if (v.pitch === pitch && !v.released) stop.push(id);
    stop.forEach((id) => this.voices.delete(id));
    while (this.voices.size >= Math.max(1, this.limit)) {
      // Steal released voices first, then the oldest held one.
      let victim: number | null = null;
      let best = Infinity;
      for (const [id, v] of this.voices) {
        const score = v.order + (v.released ? -1e9 : 0);
        if (score < best) {
          best = score;
          victim = id;
        }
      }
      if (victim === null) break;
      this.voices.delete(victim);
      stop.push(victim);
    }
    const id = this.next++;
    this.voices.set(id, { pitch, order: this.order++, released: false });
    return { id, stop };
  }

  /** Marks the held voice for `pitch` released; returns its id. */
  noteOff(pitch: number): number | null {
    for (const [id, v] of this.voices) {
      if (v.pitch === pitch && !v.released) {
        v.released = true;
        return id;
      }
    }
    return null;
  }

  /** The voice finished its release. */
  free(id: number): void {
    this.voices.delete(id);
  }

  held(): number[] {
    return [...this.voices.entries()].filter(([, v]) => !v.released).map(([id]) => id);
  }

  get size(): number {
    return this.voices.size;
  }

  clear(): void {
    this.voices.clear();
  }
}
