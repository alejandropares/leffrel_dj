import { useEffect, useMemo, useRef, useState } from 'react';
import { AudioEngine } from '@/engine/AudioEngine';
import { MAX_STEMS } from '@/engine/worklets/protocol';
import type { StemPlayer } from '@/engine/StemPlayer';
import { drawMonoWaveform } from '@/components/dj/waveformDraw';
import { fitCanvas, formatTime, useAnimationFrame } from '@/lib/useAnimationFrame';
import { useDawStore, type DawTrack } from '@/store/dawStore';

let arrangePlayer: StemPlayer | null = null;
const getPlayer = () => (arrangePlayer ??= AudioEngine.get().createStemPlayer().player);

function trackGains(tracks: DawTrack[]): number[] {
  const anySolo = tracks.some((t) => t.soloed);
  return tracks.map((t) => ((anySolo ? t.soloed : !t.muted) ? t.volume * t.volume * 1.25 : 0));
}

function Lane({ track, pxPerSecond }: { track: DawTrack; pxPerSecond: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const clip = track.clips[0]!;
  useAnimationFrame(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = fitCanvas(canvas);
    if (!ctx) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    ctx.clearRect(0, 0, w, h);
    const x = clip.start * pxPerSecond;
    const cw = clip.buffer.duration * pxPerSecond;
    ctx.fillStyle = `color-mix(in srgb, ${track.color} 14%, #10121a)`;
    ctx.fillRect(x, 2, cw, h - 4);
    ctx.strokeStyle = track.color;
    ctx.strokeRect(x + 0.5, 2.5, cw - 1, h - 5);
    drawMonoWaveform(ctx, clip.waveform, x, 4, cw, h - 8, 0, clip.buffer.duration, track.color);
    const playhead = getPlayer().getPosition() * pxPerSecond;
    ctx.fillStyle = '#fff';
    ctx.fillRect(playhead, 0, 1.5, h);
  });
  return <canvas ref={ref} className="h-14 w-full" />;
}

/**
 * Module 1 (first slice): the arrangement receives stems from the
 * Decomposer as sample-aligned tracks with volume / mute / solo and plays
 * them in sync. Clip editing, MIDI tracks, the insert-FX mixer and project
 * save/export land in the next build phase.
 */
export function ArrangeWorkspace() {
  const tracks = useDawStore((s) => s.tracks);
  const patchTrack = useDawStore((s) => s.patchTrack);
  const removeTrack = useDawStore((s) => s.removeTrack);
  const [pxPerSecond, setPxPerSecond] = useState(12);
  const [time, setTime] = useState('0:00.0');
  const usable = useMemo(() => tracks.slice(0, MAX_STEMS), [tracks]);
  const signature = usable.map((t) => t.id).join('|');

  useEffect(() => {
    const player = getPlayer();
    if (usable.length === 0) {
      player.unload();
      return;
    }
    player.load(
      usable.map((t) => ({ name: 'mix', buffer: t.clips[0]!.buffer })),
      trackGains(usable),
    );
  }, [signature]);

  useEffect(() => {
    trackGains(usable).forEach((g, i) => getPlayer().setStemGain(i, g));
  }, [usable]);

  useAnimationFrame(() => {
    const t = formatTime(getPlayer().getPosition());
    if (t !== time) setTime(t);
  });

  const longest = Math.max(30, ...usable.map((t) => t.clips[0]!.start + t.clips[0]!.buffer.duration));

  return (
    <div className="flex h-full flex-col gap-3 p-4">
      <div className="flex items-center gap-3 rounded-xl bg-panel px-4 py-2 ring-1 ring-edge">
        <button className="h-8 w-8 rounded-full bg-lime/90 text-xs font-bold text-bg" onClick={() => (getPlayer().playing ? getPlayer().pause() : getPlayer().play())} disabled={usable.length === 0}>
          ▶❚❚
        </button>
        <button className="h-8 w-8 rounded-full bg-panel-2 text-xs ring-1 ring-edge" onClick={() => { getPlayer().pause(); getPlayer().seek(0); }}>
          ■
        </button>
        <span className="font-mono text-sm">{time}</span>
        <span className="text-[10px] text-muted">Zoom</span>
        <input type="range" min={2} max={80} value={pxPerSecond} onChange={(e) => setPxPerSecond(Number(e.target.value))} className="w-32 accent-cyan" />
        {tracks.length > MAX_STEMS && <span className="text-[10px] text-amber">Playing the first {MAX_STEMS} tracks</span>}
      </div>
      {tracks.length === 0 ? (
        <div className="flex flex-1 items-center justify-center rounded-xl border-2 border-dashed border-edge text-sm text-muted">
          Use “Send to DAW” in the Stem Decomposer to drop aligned stems onto the timeline.
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-auto rounded-xl bg-panel ring-1 ring-edge">
          <div className="sticky left-0 z-10 w-56 shrink-0 bg-panel">
            {tracks.map((t) => (
              <div key={t.id} className="flex h-14 items-center gap-1.5 border-b border-edge/50 px-2">
                <span className="h-8 w-1 rounded" style={{ background: t.color }} />
                <span className="min-w-0 flex-1 truncate text-[11px]">{t.name}</span>
                <button className={`h-5 w-5 rounded text-[9px] font-bold ${t.muted ? 'bg-danger text-bg' : 'text-muted ring-1 ring-edge'}`} onClick={() => patchTrack(t.id, { muted: !t.muted })}>M</button>
                <button className={`h-5 w-5 rounded text-[9px] font-bold ${t.soloed ? 'bg-amber text-bg' : 'text-muted ring-1 ring-edge'}`} onClick={() => patchTrack(t.id, { soloed: !t.soloed })}>S</button>
                <input type="range" min={0} max={1} step={0.01} value={t.volume} onChange={(e) => patchTrack(t.id, { volume: Number(e.target.value) })} className="w-12 accent-cyan" />
                <button className="text-[10px] text-muted hover:text-danger" onClick={() => removeTrack(t.id)} title="Remove track">✕</button>
              </div>
            ))}
          </div>
          <div style={{ width: longest * pxPerSecond }} className="shrink-0">
            {tracks.map((t) => (
              <div key={t.id} className="border-b border-edge/50">
                <Lane track={t} pxPerSecond={pxPerSecond} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
