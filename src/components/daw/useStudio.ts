import { useSyncExternalStore } from 'react';
import { StudioEngine } from '@/studio/StudioEngine';

/** Re-renders on transport state changes (play / stop / record / seek). */
export function useTransport(): { playing: boolean; recording: boolean; cursor: number } {
  const key = useSyncExternalStore(
    (cb) => StudioEngine.onChange(cb),
    () => `${StudioEngine.playing}|${StudioEngine.recording}|${StudioEngine.cursor}`,
  );
  const [playing, recording, cursor] = key.split('|');
  return { playing: playing === 'true', recording: recording === 'true', cursor: Number(cursor) };
}

export const GRID_OPTIONS: { value: number; label: string }[] = [
  { value: 0, label: 'Off' },
  { value: 4, label: '1 bar' },
  { value: 2, label: '1/2' },
  { value: 1, label: '1/4' },
  { value: 0.5, label: '1/8' },
  { value: 0.25, label: '1/16' },
  { value: 0.125, label: '1/32' },
];
