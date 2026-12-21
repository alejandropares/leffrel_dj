import { defaultEffectState } from '../fx/registry';
import type { EffectState, EffectType } from '../fx/types';
import { uid } from '../model';
import { defaultModel, makePatch, modelLayer, synthLayer, type KeysPatch, type KeysPreset } from './patch';

const fx = (type: EffectType, params: Record<string, number> = {}, bypass = false) => defaultEffectState(type, params, bypass);

/**
 * Output level per preset (dB), measured so every preset plays a mid-velocity
 * chord at about the same loudness (≈ −25 dB RMS) through its own FX, with
 * peaks below −1.5 dBFS.
 */
const LEVELS: Record<string, number> = {
  'concert-grand': 1,
  'felt-upright': -9,
  'bright-studio': -8.5,
  'honky-tonk': -2,
  prepared: 0.5,
  'suitcase-rhodes': 1.5,
  'stage-ep': -4.5,
  'tremolo-wurly': 0.5,
  'fm-bell-keys': 0,
  'clavi-pluck': 7,
  'tape-lofi': -11.5,
  'ambient-shimmer': -1.5,
  'glass-keys': 2,
  'sub-club': -15.5,
  'synth-pad-piano': 0,
};

const preset = (id: string, name: string, category: KeysPreset['category'], description: string, patch: KeysPatch, chain: EffectState[]): KeysPreset => ({
  id,
  name,
  category,
  description,
  patch: { ...patch, name, presetId: id, volumeDb: LEVELS[id] ?? patch.volumeDb },
  fx: chain,
});

/** 15 factory presets; each is playable immediately (procedural models, no sample files needed). */
export const KEYS_PRESETS: KeysPreset[] = [
  // ------------------------------------------------------------ acoustic grands & uprights
  preset(
    'concert-grand',
    'Concert Grand',
    'Acoustic',
    'Nine-foot grand: three strings per note, long sustain, full sympathetic resonance',
    makePatch('', modelLayer(defaultModel('acoustic', { brightness: 0.6, hardness: 0.65, decay: 1.15, body: 0.45, detune: 1.1 })), {
      articulation: { releaseNoise: 0.2, hammerNoise: 0.25, sympathetic: 0.35, damperResonance: 0.6, width: 0.7, brightness: 0, dynamics: 34 },
    }),
    [fx('keysVerb', { kind: 2, decay: 2.6, preDelay: 24, mix: 0.22 })],
  ),
  preset(
    'felt-upright',
    'Felt / Intimate Upright',
    'Acoustic',
    'Felt strip down: soft, muffled and close, with lots of mechanism noise',
    makePatch('', modelLayer(defaultModel('acoustic', { brightness: 0.2, hardness: 0.2, decay: 0.7, damping: 0.45, body: 0.6, strings: 2, detune: 1.6, attackNoise: 0.25 })), {
      articulation: { releaseNoise: 0.6, hammerNoise: 0.7, sympathetic: 0.15, damperResonance: 0.35, width: 0.35, brightness: -0.2, dynamics: 26 },
    }),
    [fx('shaper', { attack: -0.2, tilt: -1.5, threshold: -24, ratio: 2.5, makeup: 3 }), fx('keysVerb', { kind: 1, decay: 1.4, mix: 0.18 })],
  ),
  preset(
    'bright-studio',
    'Bright Studio Piano',
    'Acoustic',
    'Pop / rock grand with hard hammers that cuts through a mix',
    makePatch('', modelLayer(defaultModel('acoustic', { brightness: 0.85, hardness: 0.9, decay: 0.95, body: 0.3, detune: 1.4, attackNoise: 0.25 })), {
      articulation: { releaseNoise: 0.15, hammerNoise: 0.2, sympathetic: 0.25, damperResonance: 0.45, width: 0.55, brightness: 0.3, dynamics: 28 },
    }),
    [fx('shaper', { attack: 0.3, tilt: 1.5, threshold: -20, ratio: 3, makeup: 4 }), fx('keysVerb', { kind: 1, decay: 1.6, mix: 0.16 })],
  ),
  preset(
    'honky-tonk',
    'Honky-Tonk / Tack Piano',
    'Acoustic',
    'Saloon upright: strings out of tune with each other and tacks on the hammers',
    makePatch('', modelLayer(defaultModel('acoustic', { brightness: 0.8, hardness: 0.85, decay: 0.75, detune: 14, strings: 3, body: 0.5, attackNoise: 0.85 })), {
      articulation: { releaseNoise: 0.35, hammerNoise: 0.5, sympathetic: 0.2, damperResonance: 0.4, width: 0.4, brightness: 0.2, dynamics: 24 },
    }),
    [fx('keysVerb', { kind: 0, decay: 1.2, mix: 0.18 })],
  ),
  preset(
    'prepared',
    'Prepared / Muted Piano',
    'Acoustic',
    'Bolts and felt between the strings: muted, percussive, with odd ringing partials',
    makePatch('', modelLayer(defaultModel('acoustic', { brightness: 0.5, hardness: 0.7, decay: 0.6, damping: 0.65, character: 0.75, strings: 2, attackNoise: 0.4 })), {
      articulation: { releaseNoise: 0.3, hammerNoise: 0.6, sympathetic: 0.1, damperResonance: 0.2, width: 0.5, brightness: 0, dynamics: 30 },
    }),
    [fx('keysVerb', { kind: 1, decay: 1.1, mix: 0.14 })],
  ),

  // ------------------------------------------------------------ electric & rhodes-style keys
  preset(
    'suitcase-rhodes',
    'Suitcase Rhodes',
    'Electric',
    'Mellow tine piano with the suitcase amp’s stereo vibrato (auto-pan)',
    makePatch('', modelLayer(defaultModel('tine', { brightness: 0.35, character: 0.35, decay: 1.1 }), { release: 0.8 }), {
      articulation: { releaseNoise: 0.15, hammerNoise: 0.1, sympathetic: 0, damperResonance: 0.1, width: 0.25, brightness: 0, dynamics: 30 },
    }),
    [fx('tremolo', { rate: 4.8, depth: 0.55, pan: 1 }), fx('keysVerb', { kind: 0, decay: 1.6, mix: 0.16 })],
  ),
  preset(
    'stage-ep',
    'Stage EP',
    'Electric',
    'Stage-model tine piano: dry, with growling bark when you dig in',
    makePatch('', modelLayer(defaultModel('tine', { brightness: 0.6, character: 0.8, hardness: 0.8 }), { release: 0.7 }), {
      articulation: { releaseNoise: 0.2, hammerNoise: 0.15, sympathetic: 0, damperResonance: 0.1, width: 0.2, brightness: 0.1, dynamics: 28 },
    }),
    [fx('tape', { drive: 6, warmth: 0.45, driftDepth: 0.08, flutter: 0.05 }), fx('ensemble', { mode: 1, rate: 0.35, depth: 0.45, stages: 1, feedback: 0.25, mix: 0.4 })],
  ),
  preset(
    'tremolo-wurly',
    'Tremolo Wurly',
    'Electric',
    'Reed piano with its built-in amplitude tremolo; barks when played hard',
    makePatch('', modelLayer(defaultModel('reed', { brightness: 0.55, character: 0.65 }), { release: 0.6 }), {
      articulation: { releaseNoise: 0.2, hammerNoise: 0.1, sympathetic: 0, damperResonance: 0.05, width: 0.15, brightness: 0, dynamics: 26 },
    }),
    [fx('tremolo', { rate: 5.5, depth: 0.5, pan: 0, shape: 0 }), fx('keysVerb', { kind: 0, decay: 1.2, mix: 0.12 })],
  ),
  preset(
    'fm-bell-keys',
    'FM DX Bell Keys',
    'Electric',
    'Classic two-operator FM electric piano: glassy tine on top of a clean body',
    makePatch('', modelLayer(defaultModel('fm', { character: 0.45, hardness: 0.8, brightness: 0.5 }), { release: 0.9 }), {
      articulation: { releaseNoise: 0, hammerNoise: 0, sympathetic: 0, damperResonance: 0.05, width: 0.3, brightness: 0, dynamics: 24 },
    }),
    [fx('ensemble', { mode: 0, rate: 0.6, depth: 0.4, mix: 0.4 }), fx('keysVerb', { kind: 1, decay: 2, mix: 0.2 })],
  ),
  preset(
    'clavi-pluck',
    'Clavi / Harpsichord Pluck',
    'Electric',
    'Plucked string with a short, funky decay; the 4′ octave string gives a harpsichord edge',
    makePatch('', modelLayer(defaultModel('pluck', { brightness: 0.75, character: 0.15, strings: 2, body: 0.45, decay: 0.8 }), { release: 0.4 }), {
      articulation: { releaseNoise: 0.4, hammerNoise: 0, sympathetic: 0, damperResonance: 0, width: 0.3, brightness: 0.1, dynamics: 22 },
    }),
    [fx('envFilter', { mode: 1, base: 450, range: 0.5, sensitivity: 0.55, resonance: 4, response: 0.25 })],
  ),

  // ------------------------------------------------------------ modern & hybrid
  preset(
    'tape-lofi',
    'Tape / Lo-Fi Piano',
    'Modern',
    'Soft upright on a worn cassette: wobble, hiss and rolled-off highs',
    makePatch('', modelLayer(defaultModel('acoustic', { brightness: 0.35, hardness: 0.35, damping: 0.25, body: 0.5, strings: 2, detune: 2.5 })), {
      articulation: { releaseNoise: 0.45, hammerNoise: 0.5, sympathetic: 0.2, damperResonance: 0.4, width: 0.3, brightness: -0.3, dynamics: 22 },
    }),
    [fx('tape', { drive: 9, warmth: 0.8, driftRate: 0.45, driftDepth: 0.6, flutter: 0.35, hiss: 0.35 }), fx('keysVerb', { kind: 1, decay: 1.8, mix: 0.2 })],
  ),
  preset(
    'ambient-shimmer',
    'Ambient Shimmer Piano',
    'Modern',
    'Grand piano into a huge octave-shimmer hall',
    makePatch('', modelLayer(defaultModel('acoustic', { brightness: 0.5, hardness: 0.45, decay: 1.3, body: 0.35 })), {
      articulation: { releaseNoise: 0.1, hammerNoise: 0.1, sympathetic: 0.45, damperResonance: 0.7, width: 0.85, brightness: -0.1, dynamics: 30 },
    }),
    [fx('keysVerb', { kind: 2, decay: 8, preDelay: 60, shimmer: 0.55, damping: 0.3, mix: 0.45 }), fx('delay', { division: 6, feedback: 0.45, mix: 0.2 })],
  ),
  preset(
    'glass-keys',
    'Glass / Crystal Keys',
    'Modern',
    'Struck-glass bars: bell-like inharmonic shimmer with a soft chorus',
    makePatch('', modelLayer(defaultModel('glass', { character: 0.1, brightness: 0.65, decay: 1.1 }), { release: 1.5 }), {
      articulation: { releaseNoise: 0, hammerNoise: 0, sympathetic: 0, damperResonance: 0.05, width: 0.7, brightness: 0.1, dynamics: 24 },
    }),
    [fx('ensemble', { mode: 2, rate: 0.4, depth: 0.5, mix: 0.45 }), fx('keysVerb', { kind: 2, decay: 3.5, mix: 0.3 })],
  ),
  preset(
    'sub-club',
    'Sub-Layered Club Piano',
    'Modern',
    'House piano: bright stab with a sine sub one octave down, compressed and punchy',
    makePatch(
      '',
      modelLayer(defaultModel('acoustic', { brightness: 0.9, hardness: 0.95, decay: 0.7, body: 0.25, attackNoise: 0.3 })),
      {
        layer: synthLayer(
          (p) => {
            p.osc1 = { wave: 'sine', octave: 0, semitone: 0, detune: 0, level: 0.9 };
            p.osc2 = { ...p.osc2, level: 0 };
            p.filter = { ...p.filter, cutoff: 400, envAmount: 0, keyTrack: 0 };
            p.ampEnv = { attack: 0.003, decay: 0.35, sustain: 0.55, release: 0.12 };
            p.gainDb = -4;
          },
          { transpose: -12, levelDb: -4 },
        ),
        blend: 0.42,
        articulation: { releaseNoise: 0.1, hammerNoise: 0.15, sympathetic: 0.1, damperResonance: 0.2, width: 0.45, brightness: 0.35, dynamics: 18 },
      },
    ),
    [fx('shaper', { attack: 0.55, sustain: -0.25, tilt: 1, threshold: -22, ratio: 4, makeup: 5 }), fx('delay', { division: 6, feedback: 0.3, mix: 0.12 })],
  ),
  preset(
    'synth-pad-piano',
    'Synth-Pad Layered Piano',
    'Modern',
    'Grand piano over a slow, wide supersaw pad (mod wheel blends toward the pad)',
    makePatch(
      '',
      modelLayer(defaultModel('acoustic', { brightness: 0.55, decay: 1.1 })),
      {
        layer: synthLayer(
          (p) => {
            p.osc1 = { wave: 'sawtooth', octave: 0, semitone: 0, detune: 0, level: 0.6 };
            p.osc2 = { wave: 'sawtooth', octave: 1, semitone: 0, detune: 6, level: 0.25 };
            p.unison = { voices: 5, detune: 18, spread: 0.9 };
            p.filter = { type: 'lowpass', cutoff: 2200, resonance: 0.6, slope: 24, envAmount: 0.15, keyTrack: 0.3 };
            p.ampEnv = { attack: 0.6, decay: 1.2, sustain: 0.8, release: 1.6 };
            p.fx = { drive: 0, chorus: 0.5 };
            p.gainDb = -12;
          },
          { levelDb: -6, velocitySens: 0.3 },
        ),
        blend: 0.45,
        modTarget: 'blend',
        articulation: { releaseNoise: 0.15, hammerNoise: 0.15, sympathetic: 0.3, damperResonance: 0.5, width: 0.75, brightness: 0, dynamics: 28 },
      },
    ),
    [fx('ensemble', { mode: 2, rate: 0.3, depth: 0.35, mix: 0.25 }), fx('keysVerb', { kind: 2, decay: 4.5, preDelay: 40, mix: 0.3 })],
  ),
];

export const DEFAULT_PRESET_ID = 'concert-grand';
export const findPreset = (id: string | null | undefined) => KEYS_PRESETS.find((p) => p.id === id);

export interface FxChainPreset {
  id: string;
  name: string;
  description: string;
  chain: EffectState[];
  user?: boolean;
}

/** One-click Piano FX chains. */
export const FX_PRESETS: FxChainPreset[] = [
  {
    id: 'late-night-felt',
    name: 'Late-Night Felt',
    description: 'Warm tape, soft transients, a small dark plate',
    chain: [fx('tape', { drive: 5, warmth: 0.75, driftDepth: 0.2, flutter: 0.1, hiss: 0.12 }), fx('shaper', { attack: -0.35, sustain: 0.2, tilt: -2, threshold: -26, ratio: 2.5, makeup: 4 }), fx('keysVerb', { kind: 1, decay: 1.8, damping: 0.7, mix: 0.22 })],
  },
  {
    id: 'neo-soul-rhodes',
    name: 'Neo-Soul Rhodes',
    description: 'Phaser, gentle auto-pan, a little tape and spring',
    chain: [fx('ensemble', { mode: 1, rate: 0.3, depth: 0.5, stages: 1, feedback: 0.35, spread: 0.8, mix: 0.45 }), fx('tremolo', { sync: 1, division: 4, depth: 0.35, pan: 1 }), fx('tape', { drive: 4, warmth: 0.5, driftDepth: 0.1, flutter: 0.05 }), fx('keysVerb', { kind: 0, decay: 1.4, mix: 0.16 })],
  },
  {
    id: 'warehouse-stab',
    name: 'Warehouse Chord Stab',
    description: 'Hard transients, bright tilt, heavy compression and a dotted-eighth delay',
    chain: [fx('shaper', { attack: 0.7, sustain: -0.45, tilt: 2.5, threshold: -24, ratio: 6, makeup: 6 }), fx('envFilter', { mode: 0, base: 900, range: 0.55, sensitivity: 0.7, resonance: 3, response: 0.15 }), fx('delay', { division: 6, feedback: 0.35, highCut: 5000, mix: 0.18 }), fx('keysVerb', { kind: 1, decay: 1.2, mix: 0.12 })],
  },
  {
    id: 'cinematic-shimmer',
    name: 'Cinematic Shimmer',
    description: 'Slow ensemble into a giant octave-shimmer hall',
    chain: [fx('ensemble', { mode: 2, rate: 0.25, depth: 0.4, mix: 0.3 }), fx('keysVerb', { kind: 2, decay: 9, preDelay: 70, shimmer: 0.65, damping: 0.25, mix: 0.5 })],
  },
  {
    id: 'dubby-tape-echo',
    name: 'Dubby Tape Echo',
    description: 'Saturated tape into a long, dark, wobbling ping-pong echo and spring',
    chain: [fx('tape', { drive: 10, warmth: 0.65, driftRate: 0.35, driftDepth: 0.45, flutter: 0.2 }), fx('delay', { division: 6, feedback: 0.68, highCut: 2400, wow: 0.55, pingPong: 1, mix: 0.38 }), fx('keysVerb', { kind: 0, decay: 2.2, mix: 0.2 })],
  },
];

/** A copy of a chain with fresh effect ids (so two strips never share live nodes by id). */
export const freshChain = (chain: EffectState[]): EffectState[] => chain.map((e) => ({ ...e, id: uid('fx'), params: { ...e.params } }));
