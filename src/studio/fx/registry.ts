import { uid } from '../model';
import type { BaseEffect } from './BaseEffect';
import { CORE_EFFECT_DEFINITIONS, CORE_EFFECTS } from './effects';
import { KEYS_EFFECT_DEFINITIONS, KEYS_EFFECTS } from './keysEffects';
import type { AudioEffectNode, CoreEffectType, EffectDefinition, EffectState, EffectType, KeysEffectType } from './types';

/** Every insert effect, core mixer effects first, then the keys effects. */
export const EFFECT_DEFINITIONS: Record<EffectType, EffectDefinition> = { ...CORE_EFFECT_DEFINITIONS, ...KEYS_EFFECT_DEFINITIONS };
const CONSTRUCTORS: Record<EffectType, new (ctx: BaseAudioContext, id: string) => BaseEffect> = { ...CORE_EFFECTS, ...KEYS_EFFECTS };

export const CORE_EFFECT_TYPES = Object.keys(CORE_EFFECT_DEFINITIONS) as CoreEffectType[];
export const KEYS_EFFECT_TYPES = Object.keys(KEYS_EFFECT_DEFINITIONS) as KeysEffectType[];
export const EFFECT_TYPES = [...CORE_EFFECT_TYPES, ...KEYS_EFFECT_TYPES] as EffectType[];
/** The Piano FX strip menu: the keys effects plus the tempo-synced ping-pong delay. */
export const PIANO_STRIP_TYPES: EffectType[] = ['tape', 'keysVerb', 'ensemble', 'delay', 'envFilter', 'tremolo', 'shaper'];

export function defaultEffectState(type: EffectType, overrides: Record<string, number> = {}, bypass = false): EffectState {
  const params: Record<string, number> = {};
  for (const p of EFFECT_DEFINITIONS[type].params) params[p.key] = p.key in overrides ? overrides[p.key]! : p.default;
  return { id: uid('fx'), type, bypass, params };
}

export function createEffect(ctx: BaseAudioContext, state: EffectState, bpm: number): AudioEffectNode {
  const effect = new CONSTRUCTORS[state.type](ctx, state.id);
  effect.setTempo(bpm);
  effect.deserialize(state);
  return effect;
}

/** Fills in parameters added after a project was saved and drops unknown ones. */
export function normalizeEffectState(state: EffectState): EffectState | null {
  const definition = EFFECT_DEFINITIONS[state.type];
  if (!definition) return null;
  const params: Record<string, number> = {};
  for (const p of definition.params) {
    const v = state.params?.[p.key];
    params[p.key] = typeof v === 'number' && Number.isFinite(v) ? Math.min(p.max, Math.max(p.min, v)) : p.default;
  }
  return { id: state.id || uid('fx'), type: state.type, bypass: Boolean(state.bypass), params };
}

export const normalizeChain = (chain: EffectState[] | undefined): EffectState[] =>
  (chain ?? []).map(normalizeEffectState).filter((fx): fx is EffectState => fx !== null);
