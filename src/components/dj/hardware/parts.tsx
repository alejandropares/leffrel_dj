import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { HwButton } from '@/components/controls/HwButton';
import { capturePointer } from '@/lib/pointer';
import { profileById } from '@/midi/profiles';
import type { ControlId, MidiBinding, PadMode } from '@/midi/types';
import { useHeld } from '@/store/controlActivity';
import { ui } from '@/store/controlRouter';
import { useDjStore } from '@/store/djStore';

const hex = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
const msg = (b: MidiBinding) => `${hex((b.kind === 'note' ? 0x90 : 0xb0) | b.channel)} ${hex(b.number)}`;

/** "MIDI 90 0B · SHIFT 90 0E" for the active controller profile, for tooltips. */
export function midiHint(control: ControlId, deck?: number, index?: number, padMode?: PadMode): string {
  const profile = profileById(useDjStore.getState().controller);
  const matches = profile.bindings.filter(
    (b) => b.control === control && b.deck === deck && (index === undefined || b.index === undefined || b.index === index) && (!padMode || b.padMode === padMode),
  );
  const plain = matches.find((b) => !b.shift);
  const shifted = matches.find((b) => b.shift);
  if (!plain && !shifted) return '';
  return ['MIDI', plain && msg(plain), shifted && `· SHIFT ${msg(shifted)}`].filter(Boolean).join(' ');
}

type ButtonColor = 'cyan' | 'amber' | 'magenta' | 'lime' | 'danger' | 'white';

interface BtnProps {
  control: ControlId;
  deck?: number;
  index?: number;
  padMode?: PadMode;
  lit?: boolean;
  color?: ButtonColor;
  className?: string;
  title?: string;
  shape?: 'pill' | 'round' | 'pad';
  /** Send only the press (toggle-style controls whose release is ignored). */
  pressOnly?: boolean;
  children: ReactNode;
}

/**
 * A controller button: sends the same control event as the hardware,
 * looks pressed while the real button is held, and shows its MIDI address.
 */
export function Btn({ control, deck, index, padMode, lit, color = 'cyan', className = 'px-2 py-1', title, shape, pressOnly, children }: BtnProps) {
  const held = useHeld(control, deck, index);
  useDjStore((s) => s.controller); // refresh the MIDI hint when the controller changes
  const hint = midiHint(control, deck, index, padMode);
  return (
    <HwButton
      className={className}
      color={color}
      lit={lit}
      shape={shape}
      pressed={held}
      title={[title, hint].filter(Boolean).join('\n')}
      onPress={(v) => {
        if (pressOnly && !v) return;
        ui(control, v, deck, index, padMode ? { padMode } : undefined);
      }}
    >
      {children}
    </HwButton>
  );
}

/** Silk-screened section outline with a small label, like the controller's top plate. */
export function Section({ label, children, className = '' }: { label?: string; children: ReactNode; className?: string }) {
  return (
    <div className={`relative rounded-lg border border-[#262a3a] px-2.5 pb-2 pt-3 ${className}`}>
      {label && (
        <span className="absolute -top-[7px] left-2 bg-[#14161f] px-1 text-[8px] font-bold uppercase tracking-[0.18em] text-[#6d7390]">{label}</span>
      )}
      {children}
    </div>
  );
}

/** Small printed label under or above a control. */
export const Silk = ({ children, className = '' }: { children: ReactNode; className?: string }) => (
  <span className={`text-[8px] font-semibold uppercase tracking-[0.14em] text-[#6d7390] ${className}`}>{children}</span>
);

/**
 * Lays out a controller at its design width and scales it to fit the width
 * and the height left in the nearest `[data-scroll-root]` (never above
 * `maxScale`, never below `minScale` — below that the page scrolls).
 */
export function ScaledChassis({ designWidth, maxScale = 1.2, minScale = 0.62, children }: { designWidth: number; maxScale?: number; minScale?: number; children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState({ scale: 1, height: undefined as number | undefined, offset: 0 });
  useLayoutEffect(() => {
    const o = outer.current;
    const i = inner.current;
    if (!o || !i) return;
    const root = o.closest<HTMLElement>('[data-scroll-root]');
    const update = () => {
      let scale = Math.min(maxScale, o.clientWidth / designWidth);
      if (root) {
        const top = o.getBoundingClientRect().top - root.getBoundingClientRect().top + root.scrollTop;
        const available = root.clientHeight - top - 4;
        if (available > 0) scale = Math.max(Math.min(scale, available / i.offsetHeight), Math.min(scale, minScale));
      }
      setLayout({ scale, height: i.offsetHeight * scale, offset: Math.max(0, (o.clientWidth - designWidth * scale) / 2) });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(o);
    observer.observe(i);
    if (root) observer.observe(root);
    return () => observer.disconnect();
  }, [designWidth, maxScale, minScale]);
  return (
    <div ref={outer} className="w-full shrink-0 overflow-hidden" style={{ height: layout.height }}>
      <div ref={inner} className="origin-top-left" style={{ width: designWidth, transform: `translateX(${layout.offset}px) scale(${layout.scale})` }}>
        <div className="rounded-[22px] border border-[#2a2e40] bg-[linear-gradient(180deg,#191c27,#11131a)] p-4 shadow-[0_20px_50px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.05)]">
          {children}
        </div>
      </div>
    </div>
  );
}

/**
 * Rotary BROWSE encoder: drag or scroll to move the library selection,
 * click to push (load into the focused deck / open), like the hardware.
 */
export function BrowseEncoder({ size = 46 }: { size?: number }) {
  const drag = useRef<{ y: number; moved: boolean } | null>(null);
  const [angle, setAngle] = useState(0);
  const held = useHeld('browsePush');
  const step = (n: number) => {
    setAngle((a) => a + n * 18);
    ui('browse', n);
  };
  return (
    <div className="flex flex-col items-center gap-1" title={`BROWSE: drag or scroll to select, click to push\n${midiHint('browse')}`}>
      <svg
        width={size}
        height={size}
        className="cursor-ns-resize touch-none"
        onPointerDown={(e) => {
          capturePointer(e);
          drag.current = { y: e.clientY, moved: false };
        }}
        onPointerMove={(e) => {
          const g = drag.current;
          if (!g) return;
          const steps = Math.trunc((e.clientY - g.y) / 10);
          if (steps !== 0) {
            g.y += steps * 10;
            g.moved = true;
            step(steps);
          }
        }}
        onPointerUp={() => {
          if (drag.current && !drag.current.moved) {
            ui('browsePush', 1);
            ui('browsePush', 0);
          }
          drag.current = null;
        }}
        onWheel={(e) => step(Math.sign(e.deltaY))}
      >
        <circle cx={size / 2} cy={size / 2} r={size / 2 - 1} fill="#0b0c11" stroke={held ? '#e6e8f0' : '#2a2e40'} />
        <g transform={`rotate(${angle} ${size / 2} ${size / 2})`}>
          {Array.from({ length: 20 }, (_, i) => (
            <line
              key={i}
              x1={size / 2}
              y1={3}
              x2={size / 2}
              y2={7}
              stroke="#2f3448"
              strokeWidth={2}
              transform={`rotate(${i * 18} ${size / 2} ${size / 2})`}
            />
          ))}
          <circle cx={size / 2} cy={size / 2} r={size / 2 - 9} fill="url(#browse-grad)" />
          <line x1={size / 2} y1={10} x2={size / 2} y2={size / 2 - 6} stroke="#e6e8f0" strokeWidth={2} strokeLinecap="round" />
        </g>
        <defs>
          <radialGradient id="browse-grad" cx="0.45" cy="0.35">
            <stop offset="0" stopColor="#3a3f55" />
            <stop offset="1" stopColor="#171a24" />
          </radialGradient>
        </defs>
      </svg>
      <Silk>Browse</Silk>
    </div>
  );
}
