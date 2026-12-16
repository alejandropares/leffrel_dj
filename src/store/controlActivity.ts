import { useSyncExternalStore } from 'react';
import type { ControlEvent, ControlId } from '@/midi/types';

/**
 * Which hardware buttons are physically held right now, so the on-screen
 * controller can mirror the real one (a pressed button looks pressed).
 * Continuous controls are skipped: their values already show in the UI.
 */
const CONTINUOUS = new Set<ControlId>([
  'fader', 'tempo', 'trim', 'eqHigh', 'eqMid', 'eqLow', 'colorFx', 'crossfader', 'masterLevel', 'boothLevel',
  'headphoneMix', 'headphoneLevel', 'samplerVolume', 'beatFxLevel', 'micLevel', 'micEqHigh', 'micEqLow',
  'jogScratch', 'jogBend', 'jogSearch', 'browse',
]);

const held = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

export const activityKey = (control: ControlId, deck?: number, index?: number) => `${control}|${deck ?? ''}|${index ?? ''}`;

/** Called by the router for every hardware event. */
export function reportActivity(event: ControlEvent): void {
  if (event.source !== 'midi' || CONTINUOUS.has(event.control)) return;
  const key = activityKey(event.control, event.deck, event.index);
  const changed = event.value > 0 ? !held.has(key) && Boolean(held.add(key)) : held.delete(key);
  if (!changed) return;
  version++;
  listeners.forEach((l) => l());
}

/** Clears everything (controller unplugged). */
export function resetActivity(): void {
  if (held.size === 0) return;
  held.clear();
  version++;
  listeners.forEach((l) => l());
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

/** True while the hardware control is held (non-React read). */
export const isHeld = (control: ControlId, deck?: number, index?: number): boolean => held.has(activityKey(control, deck, index));

/** True while the hardware control is held. */
export function useHeld(control: ControlId, deck?: number, index?: number): boolean {
  const key = activityKey(control, deck, index);
  return useSyncExternalStore(subscribe, () => held.has(key) && version >= 0);
}
