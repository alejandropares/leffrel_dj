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
  /** Shown physically pressed (mirrors the hardware button being held). */
  pressed?: boolean;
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
export function HwButton({ children, onPress, lit = false, color = 'cyan', className = '', title, shape = 'pill', pressed = false }: HwButtonProps) {
  const c = COLORS[color];
  const radius = shape === 'round' ? 'rounded-full' : shape === 'pad' ? 'rounded-md' : 'rounded';
  return (
    <button
      type="button"
      title={title}
      className={`${radius} touch-none border text-[10px] font-semibold uppercase tracking-wide transition-[background,box-shadow,transform] duration-75 select-none active:translate-y-px ${pressed ? 'translate-y-px' : ''} ${className}`}
      style={{
        borderColor: pressed ? '#e6e8f0' : lit ? c : '#2a2e40',
        color: lit ? '#0d0e12' : c,
        background: lit ? c : pressed ? '#2b3045' : 'linear-gradient(#1f2232, #151722)',
        boxShadow: [lit ? `0 0 12px ${c}` : '', pressed ? 'inset 0 2px 4px rgba(0,0,0,0.6), 0 0 0 1px rgba(255,255,255,0.35)' : '0 1px 0 rgba(0,0,0,0.5)']
          .filter(Boolean)
          .join(', '),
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
