import { cloneParams, INIT_PATCH, type SynthParams } from './params';

type Patch = { name: string; category: 'Lead' | 'Bass' | 'Pad' | 'Pluck' | 'Keys' | 'Init'; params: SynthParams };

const patch = (name: string, category: Patch['category'], edit: (p: SynthParams) => void): Patch => {
  const params = cloneParams(INIT_PATCH);
  edit(params);
  return { name, category, params };
};

/** Factory presets. Each one is a full parameter set, so loading one never inherits from the previous patch. */
export const SYNTH_PRESETS: Patch[] = [
  patch('Init Saw', 'Init', () => {}),
  patch('Supersaw Lead', 'Lead', (p) => {
    p.osc1 = { wave: 'sawtooth', octave: 0, semitone: 0, detune: 0, level: 0.7 };
    p.osc2 = { wave: 'sawtooth', octave: 1, semitone: 0, detune: 4, level: 0.35 };
    p.unison = { voices: 7, detune: 22, spread: 0.9 };
    p.filter = { type: 'lowpass', cutoff: 5200, resonance: 1.2, slope: 12, envAmount: 0.25, keyTrack: 0.4 };
    p.ampEnv = { attack: 0.01, decay: 0.3, sustain: 0.85, release: 0.35 };
    p.fx = { drive: 0.1, chorus: 0.35 };
    p.gainDb = -10;
  }),
  patch('Deep Sub Bass', 'Bass', (p) => {
    p.osc1 = { wave: 'sine', octave: -1, semitone: 0, detune: 0, level: 0.9 };
    p.osc2 = { wave: 'triangle', octave: 0, semitone: 0, detune: 0, level: 0.25 };
    p.filter = { type: 'lowpass', cutoff: 900, resonance: 0.7, slope: 24, envAmount: 0.1, keyTrack: 0.2 };
    p.ampEnv = { attack: 0.004, decay: 0.2, sustain: 0.9, release: 0.12 };
    p.mono = true;
    p.glide = 0.04;
    p.fx = { drive: 0.2, chorus: 0 };
    p.gainDb = -4;
  }),
  patch('Acid Line', 'Bass', (p) => {
    p.osc1 = { wave: 'sawtooth', octave: -1, semitone: 0, detune: 0, level: 0.9 };
    p.filter = { type: 'lowpass', cutoff: 420, resonance: 14, slope: 24, envAmount: 0.75, keyTrack: 0.3 };
    p.filterEnv = { attack: 0.002, decay: 0.22, sustain: 0.05, release: 0.1 };
    p.ampEnv = { attack: 0.003, decay: 0.25, sustain: 0.7, release: 0.08 };
    p.mono = true;
    p.glide = 0.06;
    p.fx = { drive: 0.45, chorus: 0 };
    p.gainDb = -9;
  }),
  patch('Glass Pluck', 'Pluck', (p) => {
    p.osc1 = { wave: 'square', octave: 0, semitone: 0, detune: 0, level: 0.6 };
    p.osc2 = { wave: 'sawtooth', octave: 1, semitone: 0, detune: 6, level: 0.3 };
    p.unison = { voices: 3, detune: 10, spread: 0.7 };
    p.filter = { type: 'lowpass', cutoff: 700, resonance: 3, slope: 12, envAmount: 0.7, keyTrack: 0.6 };
    p.filterEnv = { attack: 0.001, decay: 0.28, sustain: 0, release: 0.2 };
    p.ampEnv = { attack: 0.001, decay: 0.4, sustain: 0, release: 0.3 };
    p.fx = { drive: 0, chorus: 0.4 };
    p.gainDb = -8;
  }),
  patch('Warm Pad', 'Pad', (p) => {
    p.osc1 = { wave: 'sawtooth', octave: 0, semitone: 0, detune: 0, level: 0.55 };
    p.osc2 = { wave: 'triangle', octave: 1, semitone: 0, detune: -5, level: 0.4 };
    p.unison = { voices: 5, detune: 15, spread: 1 };
    p.filter = { type: 'lowpass', cutoff: 1800, resonance: 1, slope: 12, envAmount: 0.3, keyTrack: 0.3 };
    p.filterEnv = { attack: 1.2, decay: 1.5, sustain: 0.6, release: 1.8 };
    p.ampEnv = { attack: 0.9, decay: 1, sustain: 0.85, release: 2.2 };
    p.lfo = { wave: 'sine', rate: 0.3, depth: 0.25, target: 'cutoff' };
    p.fx = { drive: 0, chorus: 0.6 };
    p.gainDb = -12;
  }),
  patch('FM Bell', 'Keys', (p) => {
    p.osc1 = { wave: 'sine', octave: 0, semitone: 0, detune: 0, level: 0.8 };
    p.osc2 = { wave: 'sine', octave: 1, semitone: 7, detune: 0, level: 0 };
    p.fm = 0.45;
    p.filter = { type: 'lowpass', cutoff: 12000, resonance: 0.5, slope: 12, envAmount: 0, keyTrack: 0 };
    p.ampEnv = { attack: 0.002, decay: 1.6, sustain: 0, release: 1.2 };
    p.fx = { drive: 0, chorus: 0.25 };
    p.gainDb = -8;
  }),
  patch('Electric Keys', 'Keys', (p) => {
    p.osc1 = { wave: 'triangle', octave: 0, semitone: 0, detune: 0, level: 0.8 };
    p.osc2 = { wave: 'sine', octave: 2, semitone: 0, detune: 0, level: 0 };
    p.fm = 0.18;
    p.filter = { type: 'lowpass', cutoff: 4000, resonance: 0.6, slope: 12, envAmount: 0.15, keyTrack: 0.5 };
    p.ampEnv = { attack: 0.003, decay: 1.1, sustain: 0.25, release: 0.5 };
    p.lfo = { wave: 'sine', rate: 4.5, depth: 0.2, target: 'amp' };
    p.fx = { drive: 0.08, chorus: 0.3 };
    p.gainDb = -7;
  }),
  patch('Wobble Bass', 'Bass', (p) => {
    p.osc1 = { wave: 'sawtooth', octave: -1, semitone: 0, detune: 0, level: 0.8 };
    p.osc2 = { wave: 'square', octave: -1, semitone: 0, detune: -8, level: 0.6 };
    p.sub = 0.5;
    p.filter = { type: 'lowpass', cutoff: 500, resonance: 6, slope: 24, envAmount: 0, keyTrack: 0.2 };
    p.lfo = { wave: 'sine', rate: 2.07, depth: 0.7, target: 'cutoff' };
    p.mono = true;
    p.glide = 0.03;
    p.fx = { drive: 0.5, chorus: 0 };
    p.gainDb = -10;
  }),
];
