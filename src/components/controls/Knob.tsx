import { useRef } from 'react';
import { capturePointer } from '@/lib/pointer';

interface KnobProps {
  value: number;
  onChange(value: number): void;
  label?: string;
  size?: number;
  /** Value restored on double-click. */
  defaultValue?: number;
  /** Draw the arc from the centre (EQ, filter) instead of from the minimum. */
  bipolar?: boolean;
  color?: string;
  title?: string;
}

const SWEEP = 270;

/** Rotary knob: vertical drag (shift = fine), wheel, double-click to reset. */
export function Knob({ value, onChange, label, size = 44, defaultValue = 0.5, bipolar = false, color = 'var(--color-cyan)', title }: KnobProps) {
  const drag = useRef<{ y: number; value: number } | null>(null);
  const clamp = (v: number) => Math.min(1, Math.max(0, v));

  const angle = -SWEEP / 2 + value * SWEEP;
  const r = size / 2 - 4;
  const c = size / 2;
  const polar = (deg: number) => {
    const rad = ((deg - 90) * Math.PI) / 180;
    return [c + r * Math.cos(rad), c + r * Math.sin(rad)] as const;
  };
  const arc = (from: number, to: number) => {
    const [x1, y1] = polar(from);
    const [x2, y2] = polar(to);
    const large = Math.abs(to - from) > 180 ? 1 : 0;
    const sweep = to > from ? 1 : 0;
    return `M ${x1} ${y1} A ${r} ${r} 0 ${large} ${sweep} ${x2} ${y2}`;
  };
  const start = bipolar ? 0 : -SWEEP / 2;

  return (
    <div className="flex flex-col items-center gap-1" title={title ?? label}>
      <svg
        width={size}
        height={size}
        className="cursor-ns-resize touch-none"
        onPointerDown={(e) => {
          capturePointer(e);
          drag.current = { y: e.clientY, value };
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          const sensitivity = e.shiftKey ? 0.0015 : 0.006;
          onChange(clamp(drag.current.value + (drag.current.y - e.clientY) * sensitivity));
        }}
        onPointerUp={() => (drag.current = null)}
        onDoubleClick={() => onChange(defaultValue)}
        onWheel={(e) => onChange(clamp(value - Math.sign(e.deltaY) * 0.02))}
      >
        <circle cx={c} cy={c} r={r + 2} fill="#0b0c11" stroke="#2a2e40" />
        <path d={arc(-SWEEP / 2, SWEEP / 2 - 0.01)} stroke="#262a3a" strokeWidth={3} fill="none" strokeLinecap="round" />
        {Math.abs(angle - start) > 0.5 && (
          <path d={arc(Math.min(start, angle), Math.max(start, angle))} stroke={color} strokeWidth={3} fill="none" strokeLinecap="round" />
        )}
        <line x1={c} y1={c} x2={polar(angle)[0]} y2={polar(angle)[1]} stroke="#e6e8f0" strokeWidth={2} strokeLinecap="round" />
      </svg>
      {label && <span className="text-[9px] uppercase tracking-wider text-muted">{label}</span>}
    </div>
  );
}
