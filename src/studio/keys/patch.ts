import { normalizeChain } from '../fx/registry';
import type { EffectState } from '../fx/types';
import { cloneParams, INIT_PATCH, type SynthParams } from '../synth/params';
import type { ModelKind, ModelParams } from './models';

/** What a layer plays: a procedural / multisampled model, or a PolySynth patch (pads, sub). */
export type LayerSource = { engine: 'model'; model: ModelParams; sampleSetId: string | null } | { engine: 'synth'; synth: SynthParams };

export interface KeysLayer {
  source: LayerSource;
  /** Semitones (−24..24): e.g. −12 for a sub layer. */
  transpose: number;
  /** Fine tune in cents. */
  tune: number;
  levelDb: number;
  /** Release-time multiplier (0.2..4). */
  release: number;
  /** Attack in seconds (0 = the sample's own attack). */
  attack: number;
  /** 0: every note at full level, 1: full velocity response. */
  velocitySens: number;
}

export type ModTarget = 'vibrato' | 'brightness' | 'blend';

export interface Articulation {
  /** Key-off / damper noise, 0..1. */
  releaseNoise: number;
  /** Hammer / mechanical thump, 0..1. */
  hammerNoise: number;
  /** Always-on sympathetic string resonance, 0..1. */
  sympathetic: number;
  /** Extra resonance (and pedal noise) while the sustain pedal is down, 0..1. */
  damperResonance: number;
  /** Stereo width of the keyboard image (low notes left, high right), 0..1. */
  width: number;
  /** Tone tilt, −1 dark .. +1 bright. */
  brightness: number;
  /** Dynamic range in dB between velocity 1 and 127. */
  dynamics: number;
}

export interface KeysPatch {
  name: string;
  /** Factory preset the patch started from. */
  presetId: string | null;
  /** Layer A. */
  main: KeysLayer;
  /** Layer B (null = off). */
  layer: KeysLayer | null;
  /** A/B balance: 0 = A only, 0.5 = both at full level, 1 = B only. */
  blend: number;
  articulation: Articulation;
  /** Pitch-bend range in semitones. */
  bendRange: number;
  modTarget: ModTarget;
  volumeDb: number;
  /** Voices per layer. */
  polyphony: number;
}

export type PresetCategory = 'Acoustic' | 'Electric' | 'Modern';

export interface KeysPreset {
  id: string;
  name: string;
  category: PresetCategory;
  description: string;
  patch: KeysPatch;
  /** The preset's suggested Piano FX chain (loaded unless the FX are locked). */
  fx: EffectState[];
}

export const clonePatch = (p: KeysPatch): KeysPatch => JSON.parse(JSON.stringify(p)) as KeysPatch;

/** A/B gains for a blend value (equal level at 0.5). */
export function blendGains(blend: number): [number, number] {
  const b = Math.min(1, Math.max(0, blend));
  return [Math.min(1, 2 * (1 - b)), Math.min(1, 2 * b)];
}

const MODEL_DEFAULTS: Record<ModelKind, ModelParams> = {
  acoustic: { kind: 'acoustic', brightness: 0.55, hardness: 0.6, decay: 1, strings: 3, detune: 1.2, inharmonicity: 1, body: 0.4, damping: 0, character: 0, attackNoise: 0.15 },
  tine: { kind: 'tine', brightness: 0.4, hardness: 0.6, decay: 1, strings: 1, detune: 0, inharmonicity: 0, body: 0, damping: 0, character: 0.4, attackNoise: 0.1 },
  reed: { kind: 'reed', brightness: 0.5, hardness: 0.5, decay: 1, strings: 1, detune: 0, inharmonicity: 0, body: 0, damping: 0, character: 0.5, attackNoise: 0.1 },
  fm: { kind: 'fm', brightness: 0.5, hardness: 0.6, decay: 1, strings: 1, detune: 0, inharmonicity: 0, body: 0, damping: 0, character: 0.5, attackNoise: 0 },
  pluck: { kind: 'pluck', brightness: 0.6, hardness: 0.7, decay: 1, strings: 1, detune: 0, inharmonicity: 0, body: 0.3, damping: 0, character: 0.2, attackNoise: 0.2 },
  glass: { kind: 'glass', brightness: 0.6, hardness: 0.5, decay: 1, strings: 1, detune: 0, inharmonicity: 0, body: 0, damping: 0, character: 0.15, attackNoise: 0.1 },
};

export const defaultModel = (kind: ModelKind, overrides: Partial<ModelParams> = {}): ModelParams => ({ ...MODEL_DEFAULTS[kind], ...overrides, kind });

export const modelLayer = (model: ModelParams, overrides: Partial<KeysLayer> = {}): KeysLayer => ({
  source: { engine: 'model', model, sampleSetId: null },
  transpose: 0,
  tune: 0,
  levelDb: 0,
  release: 1,
  attack: 0,
  velocitySens: 1,
  ...overrides,
});

export const synthLayer = (edit: (p: SynthParams) => void, overrides: Partial<KeysLayer> = {}): KeysLayer => {
  const synth = cloneParams(INIT_PATCH);
  edit(synth);
  return { source: { engine: 'synth', synth }, transpose: 0, tune: 0, levelDb: 0, release: 1, attack: 0, velocitySens: 0.6, ...overrides };
};

export const DEFAULT_ARTICULATION: Articulation = { releaseNoise: 0.25, hammerNoise: 0.3, sympathetic: 0.25, damperResonance: 0.5, width: 0.6, brightness: 0, dynamics: 30 };

export function makePatch(name: string, main: KeysLayer, extra: Partial<KeysPatch> = {}): KeysPatch {
  return {
    name,
    presetId: null,
    main,
    layer: null,
    blend: 0.5,
    articulation: { ...DEFAULT_ARTICULATION, ...extra.articulation },
    bendRange: 2,
    modTarget: 'vibrato',
    volumeDb: -3,
    polyphony: 64,
    ...extra,
    ...(extra.articulation ? { articulation: { ...DEFAULT_ARTICULATION, ...extra.articulation } } : {}),
  };
}

/** Fills fields added after a patch was saved and clamps numbers, so old projects keep loading. */
export function normalizePatch(raw: Partial<KeysPatch> | null | undefined, fallback: KeysPatch): KeysPatch {
  if (!raw || !raw.main) return clonePatch(fallback);
  const layer = (l: Partial<KeysLayer> | null | undefined): KeysLayer | null => {
    if (!l?.source) return null;
    const source: LayerSource =
      l.source.engine === 'synth' ? { engine: 'synth', synth: { ...INIT_PATCH, ...l.source.synth } } : { engine: 'model', model: { ...MODEL_DEFAULTS[l.source.model?.kind ?? 'acoustic'], ...l.source.model }, sampleSetId: l.source.sampleSetId ?? null };
    return { source, transpose: l.transpose ?? 0, tune: l.tune ?? 0, levelDb: l.levelDb ?? 0, release: l.release ?? 1, attack: l.attack ?? 0, velocitySens: l.velocitySens ?? 1 };
  };
  return {
    name: raw.name ?? fallback.name,
    presetId: raw.presetId ?? null,
    main: layer(raw.main) ?? clonePatch(fallback).main,
    layer: layer(raw.layer),
    blend: raw.blend ?? 0.5,
    articulation: { ...DEFAULT_ARTICULATION, ...raw.articulation },
    bendRange: raw.bendRange ?? 2,
    modTarget: raw.modTarget ?? 'vibrato',
    volumeDb: raw.volumeDb ?? -3,
    polyphony: raw.polyphony ?? 64,
  };
}

export { normalizeChain };
