import type { ReactNode } from 'react';
import { capturePointer } from '@/lib/pointer';

interface HwButtonProps {
  children: ReactNode;
  /** Momentary press/release handler (value 1 on press, 0 on release). */
  onPress(value: 0 | 1): void;
  lit?: boolean;
  color?: 'cyan' | 'amber' | 'magenta' | 'lime' | 'danger' | 'white';
  className?: string;
  title?: string;
  shape?: 'pill' | 'round' | 'pad';
}

const COLORS: Record<NonNullable<HwButtonProps['color']>, string> = {
  cyan: 'var(--color-cyan)',
  amber: 'var(--color-amber)',
  magenta: 'var(--color-magenta)',
  lime: 'var(--color-lime)',
  danger: 'var(--color-danger)',
  white: '#e6e8f0',
};

/**
 * Hardware-style button that reports press and release separately, so
 * momentary controls (CUE, hot-cue preview, Pad FX) behave like the
 * controller's.
 */
export function HwButton({ children, onPress, lit = false, color = 'cyan', className = '', title, shape = 'pill' }: HwButtonProps) {
  const c = COLORS[color];
  const radius = shape === 'round' ? 'rounded-full' : shape === 'pad' ? 'rounded-md' : 'rounded';
  return (
    <button
      type="button"
      title={title}
      className={`${radius} touch-none border text-[10px] font-semibold uppercase tracking-wide transition-[background,box-shadow] duration-75 select-none ${className}`}
      style={{
        borderColor: lit ? c : '#2a2e40',
        color: lit ? '#0d0e12' : c,
        background: lit ? c : 'linear-gradient(#1f2232, #151722)',
        boxShadow: lit ? `0 0 12px ${c}` : undefined,
      }}
      onPointerDown={(e) => {
        capturePointer(e);
        onPress(1);
      }}
      onPointerUp={() => onPress(0)}
      onPointerCancel={() => onPress(0)}
    >
      {children}
    </button>
  );
}
