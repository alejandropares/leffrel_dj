import { useRef } from 'react';
import type { WaveformData } from '@/engine/analysis/trackAnalysis';
import { drawMonoWaveform } from '@/components/dj/waveformDraw';
import { fitCanvas, useAnimationFrame } from '@/lib/useAnimationFrame';
import { getAuditionPlayer, STEM_COLORS, STEM_LABELS, useDecomposerStore } from '@/store/decomposerStore';

interface LaneProps {
  label: string;
  color: string;
  waveform: WaveformData;
  duration: number;
  dimmed: boolean;
  gain: number;
  controls?: React.ReactNode;
  view: { start: number; end: number };
}

function Lane({ label, color, waveform, duration, dimmed, gain, controls, view }: LaneProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useAnimationFrame(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = fitCanvas(canvas);
    if (!ctx) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    ctx.fillStyle = '#0a0b10';
    ctx.fillRect(0, 0, w, h);
    ctx.globalAlpha = dimmed ? 0.25 : 1;
    drawMonoWaveform(ctx, waveform, 0, 2, w, h - 4, view.start, view.end, color, Math.max(0.05, Math.abs(gain)), true);
    ctx.globalAlpha = 1;
    const position = getAuditionPlayer().getPosition();
    const x = ((position - view.start) / (view.end - view.start)) * w;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x - 0.5, 0, 1.5, h);
  });
  return (
    <div className="flex items-stretch gap-2">
      <div className="flex w-72 shrink-0 items-center gap-2 rounded-l-lg bg-panel-2 px-2 ring-1 ring-edge">
        <span className="h-8 w-1 rounded" style={{ background: color }} />
        <span className="min-w-0 flex-1 truncate text-[11px] font-semibold text-text">{label}</span>
        {controls}
      </div>
      <canvas
        ref={canvasRef}
        className="h-14 min-w-0 flex-1 cursor-pointer rounded-r-lg ring-1 ring-edge"
        onPointerDown={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const t = view.start + ((e.clientX - rect.left) / rect.width) * (view.end - view.start);
          getAuditionPlayer().seek(Math.max(0, Math.min(duration, t)));
        }}
      />
    </div>
  );
}

const Toggle = ({ on, onClick, children, color, title }: { on: boolean; onClick(): void; children: React.ReactNode; color: string; title: string }) => (
  <button
    title={title}
    className="h-6 w-6 rounded text-[10px] font-bold ring-1"
    style={{ background: on ? color : 'transparent', color: on ? '#0d0e12' : '#7c8199', borderColor: color, boxShadow: on ? `0 0 8px ${color}` : undefined }}
    onClick={onClick}
  >
    {children}
  </button>
);

/** Stacked, phase-aligned stem waveforms sharing one playhead and timeline. */
export function StemWaveformStack({ view }: { view: { start: number; end: number } }) {
  const source = useDecomposerStore((s) => s.source);
  const stems = useDecomposerStore((s) => s.stems);
  const playOriginal = useDecomposerStore((s) => s.playOriginal);
  const updateStem = useDecomposerStore((s) => s.updateStem);
  const setPlayOriginal = useDecomposerStore((s) => s.setPlayOriginal);
  if (!source) return null;
  const anySolo = stems.some((s) => s.soloed);
  const duration = source.buffer.duration;

  return (
    <div className="flex flex-col gap-1.5">
      <Lane
        label={STEM_LABELS.mix!}
        color={STEM_COLORS.mix!}
        waveform={source.waveform}
        duration={duration}
        dimmed={stems.length > 0 && !playOriginal}
        gain={1}
        view={view}
        controls={
          stems.length > 0 ? (
            <Toggle on={playOriginal} onClick={() => setPlayOriginal(!playOriginal)} color="#e6e8f0" title="Audition the original mix (A/B)">
              A
            </Toggle>
          ) : undefined
        }
      />
      {stems.map((stem, i) => {
        const color = STEM_COLORS[stem.name] ?? '#00e5ff';
        const audible = !playOriginal && (anySolo ? stem.soloed : !stem.muted);
        return (
          <Lane
            key={stem.name}
            label={STEM_LABELS[stem.name] ?? stem.name}
            color={color}
            waveform={stem.waveform}
            duration={duration}
            dimmed={!audible}
            gain={stem.gain}
            view={view}
            controls={
              <div className="flex items-center gap-1">
                <Toggle on={stem.soloed} onClick={() => updateStem(i, { soloed: !stem.soloed })} color="#ffb020" title="Solo">
                  S
                </Toggle>
                <Toggle on={stem.muted} onClick={() => updateStem(i, { muted: !stem.muted })} color="#ff3b5c" title="Mute">
                  M
                </Toggle>
                <Toggle on={stem.phaseInverted} onClick={() => updateStem(i, { phaseInverted: !stem.phaseInverted })} color="#00e5ff" title="Phase invert">
                  Ø
                </Toggle>
                <input
                  type="range"
                  min={0}
                  max={2}
                  step={0.01}
                  value={stem.gain}
                  title={`Gain ${(20 * Math.log10(Math.max(stem.gain, 1e-4))).toFixed(1)} dB`}
                  onChange={(e) => updateStem(i, { gain: Number(e.target.value) })}
                  onDoubleClick={() => updateStem(i, { gain: 1 })}
                  className="w-14 accent-cyan"
                />
              </div>
            }
          />
        );
      })}
    </div>
  );
}
