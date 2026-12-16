import { Knob } from '@/components/controls/Knob';

interface ParamKnobProps {
  label: string;
  value: number;
  min: number;
  max: number;
  /** 'log' for frequencies and times. */
  scale?: 'lin' | 'log';
  onChange(value: number): void;
  format?(value: number): string;
  defaultValue?: number;
  bipolar?: boolean;
  step?: number;
  size?: number;
  color?: string;
}

const toNorm = (v: number, min: number, max: number, scale: 'lin' | 'log') =>
  scale === 'log' ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min);
const fromNorm = (n: number, min: number, max: number, scale: 'lin' | 'log') => (scale === 'log' ? min * Math.pow(max / min, n) : min + n * (max - min));

export const fmtHz = (hz: number) => (hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 0 : 1)}k` : `${Math.round(hz)}`);
export const fmtSec = (s: number) => (s >= 1 ? `${s.toFixed(2)}s` : `${Math.round(s * 1000)}ms`);
export const fmtPct = (v: number) => `${Math.round(v * 100)}%`;
export const fmtDb = (db: number) => `${db > 0 ? '+' : ''}${db.toFixed(1)}dB`;

/** A knob in real units (Hz, seconds, dB…) with its value printed under it. */
export function ParamKnob({ label, value, min, max, scale = 'lin', onChange, format, defaultValue, bipolar, step, size = 34, color }: ParamKnobProps) {
  const norm = Math.min(1, Math.max(0, toNorm(Math.max(scale === 'log' ? min : -Infinity, value), min, max, scale)));
  return (
    <div className="flex w-[52px] flex-col items-center gap-0.5">
      <Knob
        value={norm}
        size={size}
        bipolar={bipolar}
        color={color}
        defaultValue={defaultValue === undefined ? norm : toNorm(defaultValue, min, max, scale)}
        title={`${label}: ${format ? format(value) : value.toFixed(2)} — drag, scroll, double-click to reset`}
        onChange={(n) => {
          let v = fromNorm(n, min, max, scale);
          if (step) v = Math.round(v / step) * step;
          onChange(Math.min(max, Math.max(min, v)));
        }}
      />
      <span className="text-[8px] font-semibold uppercase tracking-wider text-muted">{label}</span>
      <span className="font-mono text-[9px] text-text">{format ? format(value) : value.toFixed(2)}</span>
    </div>
  );
}

/** Small segmented selector. */
export function Segmented<T extends string | number>({ value, options, onChange, title }: { value: T; options: { value: T; label: string; title?: string }[]; onChange(v: T): void; title?: string }) {
  return (
    <div className="flex overflow-hidden rounded ring-1 ring-edge" title={title}>
      {options.map((o) => (
        <button
          key={String(o.value)}
          title={o.title}
          className={`px-1.5 py-0.5 text-[9px] font-semibold ${o.value === value ? 'bg-cyan text-bg' : 'text-muted hover:text-text'}`}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
