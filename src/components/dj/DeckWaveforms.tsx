import { useEffect, useRef, useState } from 'react';
import { AudioEngine } from '@/engine/AudioEngine';
import { camelot, keyName, transposeKey } from '@/engine/analysis/keyDetection';
import type { Deck } from '@/engine/Deck';
import { capturePointer } from '@/lib/pointer';
import { fitCanvas, formatTime, useAnimationFrame } from '@/lib/useAnimationFrame';
import { profileById } from '@/midi/profiles';
import { dispatchControl } from '@/store/controlRouter';
import { useDjStore } from '@/store/djStore';
import { blitOverview, blitScrolling, WAVEFORM_STYLES } from './waveform/renderer';
import { deckDropTarget, useViewPrefs, zoomBy, ZOOM_MAX, ZOOM_MIN } from './waveform/prefs';

export const DECK_COLORS = ['#00e5ff', '#ffb020', '#ff2bd6', '#a6ff3b'];
const RPS_33 = 100 / 3 / 60;
/** Remaining time below which a playing deck's overview flashes (CDJ end-of-track warning). */
const END_WARNING_SECONDS = 30;

const masterDeck = (): Deck | null => {
  const engine = AudioEngine.get();
  return engine.ready ? (engine.decks.find((d) => d.snapshot.isMaster && d.snapshot.loaded) ?? null) : null;
};

interface ScrollingWaveformProps {
  deck: number;
  height?: number;
}

/**
 * Scrolling waveform centred on the playhead. Drag it to scratch or nudge
 * (same path as touching the jog), scroll to zoom. Draws beatgrid with bar
 * numbers, phrase lines every 16 beats, loop, cues, mix point and the slip
 * shadow playhead.
 */
export function ScrollingWaveform({ deck, height = 86 }: ScrollingWaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; pending: number; lastSend: number } | null>(null);
  const [hover, setHover] = useState(false);
  const zoom = useViewPrefs((s) => s.zoom);
  const style = useViewPrefs((s) => s.style);

  useAnimationFrame(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = fitCanvas(canvas);
    if (!ctx) return;
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const pps = w / zoom;
    ctx.fillStyle = '#08090d';
    ctx.fillRect(0, 0, w, h);
    const engine = AudioEngine.get();
    if (!engine.ready) return;
    const d = engine.deck(deck);
    const snap = d.snapshot;
    const color = DECK_COLORS[deck]!;

    // Drag-to-scratch: send the hand's movement once per frame, zero when it holds still.
    const g = drag.current;
    if (g) {
      const now = performance.now();
      const seconds = -g.pending / pps;
      const ticks = seconds * RPS_33 * profileById(useDjStore.getState().controller).jogTicksPerRevolution;
      dispatchControl({ control: 'jogScratch', deck, value: ticks, source: 'ui', time: now });
      g.pending = 0;
      g.lastSend = now;
    }

    if (!snap.loaded || !snap.waveform) {
      ctx.fillStyle = '#3a3f55';
      ctx.font = '11px ui-sans-serif, system-ui';
      ctx.fillText(`DECK ${deck + 1} — drop a track here or press LOAD`, 10, h / 2 + 4);
      return;
    }
    const position = d.getPosition();
    const cx = w / 2;
    const toX = (t: number) => cx + (t - position) * pps;
    const start = position - cx / pps;
    const end = position + (w - cx) / pps;

    // Loop
    if (snap.loop) {
      ctx.fillStyle = snap.loop.active ? 'rgba(166,255,59,0.14)' : 'rgba(166,255,59,0.05)';
      ctx.fillRect(toX(snap.loop.start), 0, toX(snap.loop.end) - toX(snap.loop.start), h);
      ctx.fillStyle = snap.loop.active ? '#a6ff3b' : '#4c6b2a';
      ctx.fillRect(toX(snap.loop.start), 0, 1.5, h);
      ctx.fillRect(toX(snap.loop.end) - 1.5, 0, 1.5, h);
    }

    blitScrolling(ctx, snap.waveform, style, position, cx, pps, w, 6, h - 12, dpr);

    // Played part dimmed
    ctx.fillStyle = 'rgba(8,9,13,0.38)';
    ctx.fillRect(0, 0, cx, h);

    // Beatgrid: tick marks top and bottom, bar numbers, phrase lines every 16 beats.
    if (snap.bpm > 0) {
      const beatLen = 60 / snap.bpm;
      const first = Math.ceil((start - snap.firstBeat) / beatLen);
      const last = Math.floor((end - snap.firstBeat) / beatLen);
      const step = pps * beatLen < 4 ? 4 : 1; // thin out when zoomed far out
      ctx.font = '600 8px ui-monospace, monospace';
      for (let b = first; b <= last; b++) {
        const inBar = ((b % 4) + 4) % 4;
        if (step === 4 && inBar !== 0) continue;
        const x = Math.round(toX(snap.firstBeat + b * beatLen)) + 0.5;
        const phrase = ((b % 16) + 16) % 16 === 0;
        ctx.strokeStyle = phrase ? 'rgba(255,59,92,0.75)' : inBar === 0 ? 'rgba(255,255,255,0.6)' : 'rgba(255,255,255,0.22)';
        ctx.lineWidth = phrase ? 1.5 : 1;
        const tick = inBar === 0 ? 7 : 4;
        ctx.beginPath();
        if (phrase) {
          ctx.moveTo(x, 0);
          ctx.lineTo(x, h);
        } else {
          ctx.moveTo(x, 0);
          ctx.lineTo(x, tick);
          ctx.moveTo(x, h - tick);
          ctx.lineTo(x, h);
        }
        ctx.stroke();
        if (inBar === 0 && b >= 0 && pps * beatLen * 4 > 28) {
          ctx.fillStyle = phrase ? '#ff8aa0' : 'rgba(255,255,255,0.45)';
          ctx.fillText(String(Math.floor(b / 4) + 1), x + 2, h - 2);
        }
      }
    }

    // Memory cue
    const cueX = toX(snap.cuePoint);
    ctx.fillStyle = '#ff3b5c';
    ctx.beginPath();
    ctx.moveTo(cueX - 5, 0);
    ctx.lineTo(cueX + 5, 0);
    ctx.lineTo(cueX, 7);
    ctx.fill();

    // Hot cues: line + lettered flag
    ctx.font = 'bold 9px ui-monospace, monospace';
    snap.hotCues.forEach((cue, i) => {
      if (!cue) return;
      const x = toX(cue.position);
      if (x < -14 || x > w + 2) return;
      ctx.fillStyle = cue.color;
      ctx.globalAlpha = 0.8;
      ctx.fillRect(x, 0, 1.5, h);
      ctx.globalAlpha = 1;
      ctx.fillRect(x, 0, 12, 11);
      ctx.fillStyle = '#0d0e12';
      ctx.fillText(String.fromCharCode(65 + i), x + 3, 9);
      if (snap.mixPoint === i) {
        ctx.fillStyle = '#ffb020';
        ctx.fillRect(x + 13, 0, 18, 11);
        ctx.fillStyle = '#0d0e12';
        ctx.fillText('MP', x + 15, 9);
      }
    });

    // Slip shadow playhead
    if (snap.slipping) {
      const sx = toX(d.getSlipPosition());
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(255,255,255,0.8)';
      ctx.beginPath();
      ctx.moveTo(sx + 0.5, 0);
      ctx.lineTo(sx + 0.5, h);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Playhead
    ctx.fillStyle = color;
    ctx.shadowColor = color;
    ctx.shadowBlur = 8;
    ctx.fillRect(cx - 1, 0, 2, h);
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#e6e8f0';
    ctx.font = '600 10px ui-monospace, monospace';
    ctx.fillText(`${deck + 1}`, 6, 16);
    if (snap.reverse) {
      ctx.fillStyle = '#ff3b5c';
      ctx.fillText('REV', 18, 16);
    }
  });

  return (
    <canvas
      ref={canvasRef}
      className={`block w-full touch-none rounded ${hover ? 'ring-2 ring-cyan' : ''} cursor-grab active:cursor-grabbing`}
      style={{ height }}
      title="Drag to scratch / nudge · scroll to zoom · drop a library track to load"
      onPointerDown={(e) => {
        const engine = AudioEngine.get();
        if (!engine.ready || !engine.deck(deck).snapshot.loaded) return;
        capturePointer(e);
        drag.current = { x: e.clientX, pending: 0, lastSend: performance.now() };
        dispatchControl({ control: 'jogTouch', deck, value: 1, source: 'ui', time: performance.now() });
      }}
      onPointerMove={(e) => {
        const g = drag.current;
        if (!g) return;
        // Pointer pixels are in transformed (scaled) space; the canvas draws in CSS pixels.
        const scale = e.currentTarget.getBoundingClientRect().width / e.currentTarget.clientWidth || 1;
        g.pending += (e.clientX - g.x) / scale;
        g.x = e.clientX;
      }}
      onPointerUp={() => {
        if (!drag.current) return;
        drag.current = null;
        dispatchControl({ control: 'jogTouch', deck, value: 0, source: 'ui', time: performance.now() });
      }}
      onPointerCancel={() => {
        if (!drag.current) return;
        drag.current = null;
        dispatchControl({ control: 'jogTouch', deck, value: 0, source: 'ui', time: performance.now() });
      }}
      onWheel={(e) => zoomBy(Math.sign(e.deltaY) * 0.25)}
      {...deckDropTarget(deck, setHover)}
    />
  );
}

/** Whole-track overview: drag to seek; flashes red near the end of a playing track. */
export function OverviewWaveform({ deck, height = 34 }: { deck: number; height?: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const seeking = useRef(false);
  const style = useViewPrefs((s) => s.style);
  useAnimationFrame((time) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = fitCanvas(canvas);
    if (!ctx) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    ctx.fillStyle = '#08090d';
    ctx.fillRect(0, 0, w, h);
    const engine = AudioEngine.get();
    if (!engine.ready) return;
    const d = engine.deck(deck);
    const snap = d.snapshot;
    if (!snap.loaded || !snap.waveform || snap.duration <= 0) return;
    const x = (t: number) => (t / snap.duration) * w;
    blitOverview(ctx, snap.waveform, style, w, h, window.devicePixelRatio || 1);
    const position = d.getPosition();
    ctx.fillStyle = 'rgba(8,9,13,0.6)';
    ctx.fillRect(0, 0, x(position), h);
    if (snap.loop) {
      ctx.fillStyle = 'rgba(166,255,59,0.35)';
      ctx.fillRect(x(snap.loop.start), 0, Math.max(2, x(snap.loop.end) - x(snap.loop.start)), h);
    }
    // Bar ticks every 16 bars
    if (snap.bpm > 0) {
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      const phrase = (60 / snap.bpm) * 64;
      for (let t = snap.firstBeat; t < snap.duration; t += phrase) ctx.fillRect(Math.round(x(t)), h - 3, 1, 3);
    }
    snap.hotCues.forEach((cue) => {
      if (!cue) return;
      ctx.fillStyle = cue.color;
      ctx.fillRect(x(cue.position), 0, 2, h);
    });
    ctx.fillStyle = '#ff3b5c';
    ctx.fillRect(x(snap.cuePoint), 0, 1, 4);
    const remaining = snap.duration - position;
    if (snap.playing && remaining < END_WARNING_SECONDS && Math.floor(time / 400) % 2 === 0) {
      ctx.strokeStyle = '#ff3b5c';
      ctx.lineWidth = 2;
      ctx.strokeRect(1, 1, w - 2, h - 2);
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(x(position) - 1, 0, 2, h);
  });
  const seekTo = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const engine = AudioEngine.get();
    if (!engine.ready) return;
    const d = engine.deck(deck);
    if (!d.snapshot.loaded) return;
    const rect = e.currentTarget.getBoundingClientRect();
    d.seek(Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)) * d.snapshot.duration);
  };
  return (
    <canvas
      ref={canvasRef}
      className="block w-full cursor-pointer touch-none rounded"
      style={{ height }}
      title="Click or drag to seek"
      onPointerDown={(e) => {
        capturePointer(e);
        seeking.current = true;
        seekTo(e);
      }}
      onPointerMove={(e) => seeking.current && seekTo(e)}
      onPointerUp={() => (seeking.current = false)}
      onPointerCancel={() => (seeking.current = false)}
    />
  );
}

/**
 * Phase meter (CDJ style): four bar cells show the beat within the bar, and
 * a small bar shows this deck's offset from the master's beat in ms.
 */
export function PhaseMeter({ deck }: { deck: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useAnimationFrame(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = fitCanvas(canvas);
    if (!ctx) return;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    ctx.clearRect(0, 0, w, h);
    const engine = AudioEngine.get();
    if (!engine.ready) return;
    const d = engine.deck(deck);
    const snap = d.snapshot;
    const color = DECK_COLORS[deck]!;
    const cells = 4;
    const cw = (w - 3 * 2) / cells;
    const beat = snap.loaded && snap.bpm > 0 ? d.beatAt(d.getPosition()) : null;
    const inBar = beat === null ? -1 : ((Math.floor(beat) % 4) + 4) % 4;
    for (let i = 0; i < cells; i++) {
      ctx.fillStyle = i === inBar ? (i === 0 ? '#ff3b5c' : color) : '#1f2433';
      ctx.fillRect(i * (cw + 2), 0, cw, h * 0.55);
    }
    const master = masterDeck();
    if (beat !== null && master && master !== d && master.snapshot.bpm > 0) {
      let diff = beat - master.beatAt(master.getPosition());
      diff -= Math.round(diff);
      const ms = diff * d.beatLength * 1000;
      const mid = w / 2;
      ctx.fillStyle = '#1f2433';
      ctx.fillRect(0, h * 0.7, w, h * 0.3);
      ctx.fillStyle = Math.abs(ms) < 10 ? '#a6ff3b' : Math.abs(ms) < 40 ? '#ffb020' : '#ff3b5c';
      const span = Math.max(-mid, Math.min(mid, (diff / 0.5) * mid));
      ctx.fillRect(Math.min(mid, mid + span), h * 0.7, Math.max(2, Math.abs(span)), h * 0.3);
      ctx.fillStyle = '#e6e8f0';
      ctx.fillRect(mid - 0.5, h * 0.65, 1, h * 0.35);
    }
  });
  return <canvas ref={canvasRef} className="block h-3.5 w-16" title="Beat in bar · phase offset from the master deck" />;
}

/** Deck info strip: title, key, BPM and tempo, phase meter, remaining time. */
export function DeckHeader({ deck }: { deck: number }) {
  const snap = useDjStore((s) => s.decks[deck]);
  const [remaining, setRemaining] = useState('');
  useAnimationFrame(() => {
    const engine = AudioEngine.get();
    if (!engine.ready || !snap?.loaded) return;
    const text = `-${formatTime(snap.duration - engine.deck(deck).getPosition())}`;
    if (text !== remaining) setRemaining(text);
  });
  const color = DECK_COLORS[deck]!;
  const key = snap?.key ? (snap.keyShift ? transposeKey(snap.key, snap.keyShift) : snap.key) : null;
  return (
    <div className="flex items-center gap-2.5 px-1 text-xs">
      <span className="rounded px-1.5 py-0.5 font-mono text-[10px] font-bold text-bg" style={{ background: color }}>
        {deck + 1}
      </span>
      <div className="min-w-0 flex-1 truncate">
        <span className="text-text">{snap?.loaded ? snap.title : 'Empty deck'}</span>
        {snap?.artist && <span className="text-muted"> — {snap.artist}</span>}
      </div>
      {snap?.isMaster && <span className="rounded bg-amber/20 px-1 text-[9px] font-bold text-amber">MASTER</span>}
      {snap?.synced && <span className="rounded bg-cyan/20 px-1 text-[9px] font-bold text-cyan">SYNC</span>}
      {snap?.keyLock && <span className="rounded bg-magenta/20 px-1 text-[9px] font-bold text-magenta">KEY LOCK</span>}
      {snap?.slip && <span className="rounded bg-white/10 px-1 text-[9px] font-bold text-text">SLIP</span>}
      {snap?.loaded && <PhaseMeter deck={deck} />}
      <span className="w-14 text-right font-mono text-magenta" title={key ? `${keyName(key)}${snap?.keyShift ? ` (shifted ${snap.keyShift > 0 ? '+' : ''}${snap.keyShift})` : ''}` : 'Key unknown'}>
        {snap?.loaded ? camelot(key) : ''}
      </span>
      <span className="w-14 text-right font-mono text-text">{snap?.loaded ? (snap.bpm * snap.rate).toFixed(2) : '--.--'}</span>
      <span className="w-12 text-right font-mono text-muted">{snap?.loaded ? `${snap.rate >= 1 ? '+' : ''}${((snap.rate - 1) * 100).toFixed(1)}%` : ''}</span>
      <span className="w-16 text-right font-mono text-muted">{snap?.loaded ? remaining : ''}</span>
    </div>
  );
}

/** All decks' waveforms stacked in phase, with shared zoom and colour style. */
export function WaveformStack({ decks }: { decks: number[] }) {
  const zoom = useViewPrefs((s) => s.zoom);
  const style = useViewPrefs((s) => s.style);
  const set = useViewPrefs((s) => s.set);
  const four = decks.length > 2;
  const [, setTick] = useState(0);
  useEffect(() => {
    // Re-render when the window resizes so heights follow the layout.
    const onResize = () => setTick((n) => n + 1);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return (
    <div className="flex flex-col gap-1.5 rounded-xl bg-panel p-2 ring-1 ring-edge">
      <div className="flex items-center gap-2 text-[9px] text-muted">
        <span className="font-bold uppercase tracking-widest">Waveforms</span>
        <div className="flex overflow-hidden rounded ring-1 ring-edge">
          {WAVEFORM_STYLES.map((s) => (
            <button key={s.id} title={s.title} className={`px-1.5 py-0.5 ${style === s.id ? 'bg-cyan text-bg' : 'hover:text-text'}`} onClick={() => set({ style: s.id })}>
              {s.label}
            </button>
          ))}
        </div>
        <div className="flex-1" />
        <span>Zoom</span>
        <button className="rounded px-1.5 ring-1 ring-edge hover:text-text disabled:opacity-40" disabled={zoom <= ZOOM_MIN} onClick={() => zoomBy(-1)} title="Zoom in">
          +
        </button>
        <span className="w-8 text-center font-mono text-text">{zoom < 10 ? zoom.toFixed(1) : Math.round(zoom)}s</span>
        <button className="rounded px-1.5 ring-1 ring-edge hover:text-text disabled:opacity-40" disabled={zoom >= ZOOM_MAX} onClick={() => zoomBy(1)} title="Zoom out">
          −
        </button>
      </div>
      {decks.map((d) => (
        <div key={d} className="flex flex-col gap-0.5">
          <DeckHeader deck={d} />
          <ScrollingWaveform deck={d} height={four ? 44 : 64} />
          <OverviewWaveform deck={d} height={four ? 12 : 16} />
        </div>
      ))}
    </div>
  );
}
