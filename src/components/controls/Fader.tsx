import { useRef } from 'react';
import { capturePointer } from '@/lib/pointer';

interface FaderProps {
  value: number;
  onChange(value: number): void;
  orientation?: 'vertical' | 'horizontal';
  length?: number;
  label?: string;
  /** For tempo sliders: draw a centre detent mark. */
  centerMark?: boolean;
  defaultValue?: number;
  color?: string;
  /** For vertical faders, value 1 is at the top unless inverted (tempo: 0 = top). */
  invert?: boolean;
}

/** Linear fader / slider with a cap you can grab or click-to-jump. */
export function Fader({
  value,
  onChange,
  orientation = 'vertical',
  length = 140,
  label,
  centerMark = false,
  defaultValue,
  color = 'var(--color-cyan)',
  invert = false,
}: FaderProps) {
  const trackRef = useRef<HTMLDivElement>(null);
  const vertical = orientation === 'vertical';

  const valueFromPointer = (clientX: number, clientY: number) => {
    const rect = trackRef.current!.getBoundingClientRect();
    let t = vertical ? (clientY - rect.top) / rect.height : (clientX - rect.left) / rect.width;
    t = Math.min(1, Math.max(0, t));
    if (vertical && !invert) t = 1 - t;
    return t;
  };
  const position = vertical && !invert ? 1 - value : value; // 0..1 from top/left

  return (
    <div className={`flex ${vertical ? 'flex-col' : 'flex-row'} items-center gap-1`}>
      <div
        ref={trackRef}
        className="relative cursor-pointer touch-none rounded bg-[#0b0c11] ring-1 ring-edge"
        style={vertical ? { width: 22, height: length } : { width: length, height: 22 }}
        onPointerDown={(e) => {
          capturePointer(e);
          onChange(valueFromPointer(e.clientX, e.clientY));
        }}
        onPointerMove={(e) => {
          if (e.buttons & 1) onChange(valueFromPointer(e.clientX, e.clientY));
        }}
        onDoubleClick={() => defaultValue !== undefined && onChange(defaultValue)}
      >
        <div
          className="absolute rounded-full bg-[#262a3a]"
          style={vertical ? { left: 10, width: 2, top: 6, bottom: 6 } : { top: 10, height: 2, left: 6, right: 6 }}
        />
        {centerMark && (
          <div className="absolute bg-amber/70" style={vertical ? { left: 2, right: 2, top: '50%', height: 1 } : { top: 2, bottom: 2, left: '50%', width: 1 }} />
        )}
        <div
          className="absolute rounded-sm border border-white/20 bg-gradient-to-b from-[#3a3f55] to-[#1f2232]"
          style={
            vertical
              ? { left: 1, width: 20, height: 14, top: `calc(${position * 100}% - ${position * 14}px)` }
              : { top: 1, height: 20, width: 14, left: `calc(${position * 100}% - ${position * 14}px)` }
          }
        >
          <div className="absolute inset-x-1 top-1/2 h-px -translate-y-1/2" style={{ background: color }} />
        </div>
      </div>
      {label && <span className="text-[9px] uppercase tracking-wider text-muted">{label}</span>}
    </div>
  );
}
