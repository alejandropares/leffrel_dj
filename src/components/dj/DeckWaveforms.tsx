import { useRef, useState } from 'react';
import { AudioEngine } from '@/engine/AudioEngine';
import { fitCanvas, formatTime, useAnimationFrame } from '@/lib/useAnimationFrame';
import { useDjStore } from '@/store/djStore';
import { drawRgbWaveform } from './waveformDraw';

const DECK_COLORS = ['#00e5ff', '#ffb020', '#ff2bd6', '#a6ff3b'];

interface ScrollingWaveformProps {
  deck: number;
  height?: number;
  /** Visible window in seconds. */
  zoom: number;
}

/** High-FPS scrolling RGB waveform centred on the playhead, with beatgrid, cues and loop. */
export function ScrollingWaveform({ deck, height = 86, zoom }: ScrollingWaveformProps) {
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
    const engine = AudioEngine.get();
    if (!engine.ready) return;
    const d = engine.deck(deck);
    const snap = d.snapshot;
    const color = DECK_COLORS[deck]!;
    if (!snap.loaded || !snap.waveform) {
      ctx.fillStyle = '#3a3f55';
      ctx.font = '11px ui-sans-serif, system-ui';
      ctx.fillText(`DECK ${deck + 1} — load a track`, 10, h / 2 + 4);
      return;
    }
    const position = d.getPosition();
    const start = position - zoom / 2;
    const end = position + zoom / 2;
    const toX = (t: number) => ((t - start) / zoom) * w;

    // Loop region
    if (snap.loop) {
      ctx.fillStyle = snap.loop.active ? 'rgba(166,255,59,0.16)' : 'rgba(166,255,59,0.06)';
      ctx.fillRect(toX(snap.loop.start), 0, toX(snap.loop.end) - toX(snap.loop.start), h);
    }
    drawRgbWaveform(ctx, snap.waveform, 0, 4, w, h - 8, start, end);

    // Beatgrid: bars brighter than beats.
    if (snap.bpm > 0) {
      const beatLen = 60 / snap.bpm;
      const firstBeat = Math.ceil((start - snap.firstBeat) / beatLen);
      const lastBeat = Math.floor((end - snap.firstBeat) / beatLen);
      for (let b = firstBeat; b <= lastBeat; b++) {
        const x = Math.round(toX(snap.firstBeat + b * beatLen)) + 0.5;
        const downbeat = ((b % 4) + 4) % 4 === 0;
        ctx.strokeStyle = downbeat ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.18)';
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, downbeat ? h : 8);
        ctx.moveTo(x, h - (downbeat ? 0 : 8));
        ctx.lineTo(x, h);
        ctx.stroke();
      }
    }
    // Memory cue + hot cues
    ctx.fillStyle = '#ff3b5c';
    const cueX = toX(snap.cuePoint);
    ctx.beginPath();
    ctx.moveTo(cueX - 5, 0);
    ctx.lineTo(cueX + 5, 0);
    ctx.lineTo(cueX, 7);
    ctx.fill();
    snap.hotCues.forEach((cue, i) => {
      if (!cue) return;
      const x = toX(cue.position);
      ctx.fillStyle = cue.color;
      ctx.fillRect(x, 0, 2, h);
      ctx.fillRect(x, h - 12, 12, 12);
      ctx.fillStyle = '#0d0e12';
      ctx.font = 'bold 9px ui-monospace, monospace';
      ctx.fillText(String.fromCharCode(65 + i), x + 3, h - 3);
    });
    // Playhead
    ctx.fillStyle = color;
    ctx.fillRect(w / 2 - 1, 0, 2, h);
    ctx.fillStyle = '#e6e8f0';
    ctx.font = '600 10px ui-monospace, monospace';
    ctx.fillText(`${deck + 1}`, 6, 14);
  });
  return <canvas ref={canvasRef} className="block w-full rounded" style={{ height }} />;
}

/** Whole-track overview with playhead; click to seek. */
export function OverviewWaveform({ deck, height = 34 }: { deck: number; height?: number }) {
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
    const engine = AudioEngine.get();
    if (!engine.ready) return;
    const d = engine.deck(deck);
    const snap = d.snapshot;
    if (!snap.loaded || !snap.waveform) return;
    drawRgbWaveform(ctx, snap.waveform, 0, 2, w, h - 4, 0, snap.duration, false);
    const position = d.getPosition();
    ctx.fillStyle = 'rgba(13,14,18,0.55)';
    ctx.fillRect(0, 0, (position / snap.duration) * w, h);
    snap.hotCues.forEach((cue) => {
      if (!cue) return;
      ctx.fillStyle = cue.color;
      ctx.fillRect((cue.position / snap.duration) * w, 0, 2, h);
    });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect((position / snap.duration) * w - 1, 0, 2, h);
  });
  return (
    <canvas
      ref={canvasRef}
      className="block w-full cursor-pointer rounded"
      style={{ height }}
      onPointerDown={(e) => {
        const engine = AudioEngine.get();
        if (!engine.ready) return;
        const d = engine.deck(deck);
        const rect = e.currentTarget.getBoundingClientRect();
        d.seek(((e.clientX - rect.left) / rect.width) * d.snapshot.duration);
      }}
    />
  );
}

/** Deck info strip: title, BPM, key-lock, time. */
export function DeckHeader({ deck }: { deck: number }) {
  const snap = useDjStore((s) => s.decks[deck]);
  const [remaining, setRemaining] = useState('0:00.0');
  useAnimationFrame(() => {
    const engine = AudioEngine.get();
    if (!engine.ready || !snap?.loaded) return;
    const text = `-${formatTime(snap.duration - engine.deck(deck).getPosition())}`;
    if (text !== remaining) setRemaining(text);
  });
  const color = DECK_COLORS[deck]!;
  return (
    <div className="flex items-center gap-3 px-1 text-xs">
      <span className="rounded px-1.5 py-0.5 font-mono text-[10px] font-bold text-bg" style={{ background: color }}>
        {deck + 1}
      </span>
      <div className="min-w-0 flex-1 truncate">
        <span className="text-text">{snap?.loaded ? snap.title : 'Empty deck'}</span>
        {snap?.artist && <span className="text-muted"> — {snap.artist}</span>}
      </div>
      {snap?.isMaster && <span className="rounded bg-amber/20 px-1 text-[9px] font-bold text-amber">MASTER</span>}
      {snap?.synced && <span className="rounded bg-cyan/20 px-1 text-[9px] font-bold text-cyan">SYNC</span>}
      {snap?.keyLock && <span className="rounded bg-magenta/20 px-1 text-[9px] font-bold text-magenta">KEY</span>}
      <span className="font-mono text-text">{snap?.loaded ? (snap.bpm * snap.rate).toFixed(2) : '--.--'}</span>
      <span className="font-mono text-muted">{snap?.loaded ? `${((snap.rate - 1) * 100).toFixed(1)}%` : ''}</span>
      <span className="w-16 text-right font-mono text-muted">{snap?.loaded ? remaining : ''}</span>
    </div>
  );
}

export { DECK_COLORS };
