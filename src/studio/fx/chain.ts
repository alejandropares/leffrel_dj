import { defaultEffectState, EFFECT_DEFINITIONS } from './registry';
import type { EffectState, EffectType } from './types';

/** Pure edits on an insert chain (the DAW keeps chains as data, so undo and saving come for free). */

export function addInsert(chain: EffectState[], type: EffectType, index = chain.length): EffectState[] {
  const next = [...chain];
  next.splice(Math.max(0, Math.min(index, chain.length)), 0, defaultEffectState(type));
  return next;
}

export function removeInsert(chain: EffectState[], id: string): EffectState[] {
  return chain.filter((e) => e.id !== id);
}

/** Moves an effect to `to` (index in the resulting chain). */
export function moveInsert(chain: EffectState[], id: string, to: number): EffectState[] {
  const from = chain.findIndex((e) => e.id === id);
  if (from < 0) return chain;
  const target = Math.max(0, Math.min(chain.length - 1, to));
  if (target === from) return chain;
  const next = [...chain];
  const [item] = next.splice(from, 1);
  next.splice(target, 0, item!);
  return next;
}

export function setInsertParam(chain: EffectState[], id: string, key: string, value: number): EffectState[] {
  return chain.map((e) => {
    if (e.id !== id) return e;
    const spec = EFFECT_DEFINITIONS[e.type].params.find((p) => p.key === key);
    if (!spec) return e;
    let v = Math.min(spec.max, Math.max(spec.min, value));
    if (spec.step || spec.unit === 'enum') v = Math.round(v / (spec.step ?? 1)) * (spec.step ?? 1);
    return { ...e, params: { ...e.params, [key]: v } };
  });
}

export function toggleInsertBypass(chain: EffectState[], id: string): EffectState[] {
  return chain.map((e) => (e.id === id ? { ...e, bypass: !e.bypass } : e));
}

/** Formats a parameter value for display. */
export function formatParam(type: EffectType, key: string, value: number): string {
  const spec = EFFECT_DEFINITIONS[type].params.find((p) => p.key === key);
  if (!spec) return String(value);
  switch (spec.unit) {
    case 'enum':
      return spec.options?.[Math.round(value)] ?? String(value);
    case 'pct':
      return spec.min < 0 ? `${value > 0 ? '+' : ''}${Math.round(value * 100)}%` : `${Math.round(value * 100)}%`;
    case 'hz':
      return value >= 1000 ? `${(value / 1000).toFixed(value >= 10000 ? 0 : 1)}k` : `${Math.round(value)}Hz`;
    case 'ms':
      return `${Math.round(value)}ms`;
    case 'sec':
      return `${value.toFixed(value < 1 ? 2 : 1)}s`;
    case 'db':
      return `${value > 0 ? '+' : ''}${value.toFixed(1)}dB`;
    case 'x':
      return value.toFixed(1);
    default:
      return value.toFixed(2);
  }
}
