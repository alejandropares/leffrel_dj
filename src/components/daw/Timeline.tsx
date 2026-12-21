import { useEffect, useRef, useState } from 'react';
import type { WaveformData } from '@/engine/analysis/trackAnalysis';
import { capturePointer } from '@/lib/pointer';
import { fitCanvas, useAnimationFrame } from '@/lib/useAnimationFrame';
import { importDropped } from '@/services/audioImport';
import { findClip, useDawStore } from '@/store/dawStore';
import { useKeysStore } from '@/store/keysStore';
import {
  beatsToSeconds,
  clipEnd,
  clipLength,
  dbToFader,
  faderToDb,
  formatDb,
  secondsToBeats,
  snap,
  trimEnd,
  trimStart,
  type Beat,
  type Clip,
  type Track,
} from '@/studio/model';
import { StudioEngine } from '@/studio/StudioEngine';

export const HEADER_W = 236;
export const RULER_H = 34;
const LOOP_STRIP_H = 12;
export const TRACK_H = 74;
const CLIP_HEADER_H = 14;
const EDGE_PX = 7;

type Zone = 'move' | 'trimStart' | 'trimEnd' | 'fadeIn' | 'fadeOut';

interface Hit {
  track: Track;
  trackIndex: number;
  clip: Clip;
  zone: Zone;
}

/** `color` blended into `base` at `pct` %, as an rgb() string (canvas-safe). */
export function mix(color: string, pct: number, base = '#0f1118'): string {
  const parse = (hex: string) => {
    const h = hex.replace('#', '');
    const v = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
    return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16));
  };
  const a = parse(color);
  const b = parse(base);
  const t = pct / 100;
  return `rgb(${a.map((c, i) => Math.round(c * t + b[i]! * (1 - t))).join(',')})`;
}

/** Peak waveform of a seconds range of a clip's analysis into [x0, x1). */
function drawWave(ctx: CanvasRenderingContext2D, wf: WaveformData, x0: number, x1: number, y: number, h: number, secAt: (x: number) => number, color: string, gain: number) {
  const mid = y + h / 2;
  ctx.fillStyle = color;
  ctx.beginPath();
  for (let x = Math.floor(x0); x < x1; x++) {
    const t0 = secAt(x);
    const t1 = secAt(x + 1);
    const i0 = Math.max(0, Math.floor(t0 * wf.binsPerSecond));
    const i1 = Math.min(wf.peak.length, Math.max(i0 + 1, Math.floor(t1 * wf.binsPerSecond)));
    let v = 0;
    for (let i = i0; i < i1; i++) if (wf.peak[i]! > v) v = wf.peak[i]!;
    const a = Math.min(1, v * gain) * (h / 2 - 1);
    if (a > 0.4) ctx.rect(x, mid - a, 1, a * 2);
  }
  ctx.fill();
}

function TrackHeader({ track, index, selected }: { track: Track; index: number; selected: boolean }) {
  const s = useDawStore();
  const [editing, setEditing] = useState(false);
  const instrumentLabel = track.kind === 'audio' ? 'Audio' : track.instrument?.type === 'synth' ? 'Synth' : track.instrument?.type === 'keys' ? 'Keys' : 'Drums';
  const btn = (on: boolean, color: string, label: string, title: string, onClick: () => void) => (
    <button
      title={title}
      className="h-5 w-5 rounded text-[9px] font-bold"
      style={{ background: on ? color : 'transparent', color: on ? '#0d0e12' : '#7c8199', boxShadow: on ? `0 0 6px ${color}` : 'inset 0 0 0 1px #2a2e40' }}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      {label}
    </button>
  );
  return (
    <div
      className={`group absolute left-0 flex w-full gap-2 border-b border-edge/60 px-2 py-1.5 ${selected ? 'bg-panel-2' : 'bg-panel hover:bg-panel-2/50'}`}
      style={{ top: index * TRACK_H, height: TRACK_H }}
      onPointerDown={() => s.set({ selectedTrackId: track.id })}
    >
      <span className="w-1 shrink-0 rounded" style={{ background: track.color }} />
      <div className="flex min-w-0 flex-1 flex-col justify-between">
        <div className="flex items-center gap-1.5">
          {editing ? (
            <input
              autoFocus
              defaultValue={track.name}
              className="min-w-0 flex-1 rounded bg-bg px-1 text-[11px] text-text ring-1 ring-cyan"
              onBlur={(e) => {
                s.patchTrack(track.id, { name: e.target.value || track.name });
                setEditing(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                if (e.key === 'Escape') setEditing(false);
              }}
            />
          ) : (
            <span className="min-w-0 flex-1 truncate text-[11px] font-semibold text-text" onDoubleClick={() => setEditing(true)} title="Double-click to rename">
              {track.name}
            </span>
          )}
          {track.mixer.inserts.length > 0 && (
            <button
              className="rounded px-1 text-[8px] font-bold text-cyan ring-1 ring-cyan/40"
              title={`Inserts: ${track.mixer.inserts.map((e) => e.type + (e.bypass ? ' (bypassed)' : '')).join(' → ')} — open the mixer`}
              onClick={(e) => {
                e.stopPropagation();
                s.set({ view: 'mixer' });
              }}
            >
              FX {track.mixer.inserts.length}
            </button>
          )}
          <span className="rounded bg-bg px-1 text-[8px] font-bold uppercase tracking-wider text-muted">{instrumentLabel}</span>
          <button
            className="hidden text-[10px] text-muted hover:text-danger group-hover:block"
            title="Delete track"
            onClick={(e) => {
              e.stopPropagation();
              s.removeTrack(track.id);
            }}
          >
            ✕
          </button>
        </div>
        <div className="flex items-center gap-1">
          {btn(track.mixer.muted, '#ff3b5c', 'M', 'Mute', () => s.patchMixer(track.id, { muted: !track.mixer.muted }))}
          {btn(track.mixer.soloed, '#ffb020', 'S', 'Solo', () => s.patchMixer(track.id, { soloed: !track.mixer.soloed }))}
          {track.kind === 'instrument' && btn(track.armed, '#ff3b5c', '●', 'Arm for MIDI recording (and play it from the keyboard)', () => s.patchTrack(track.id, { armed: !track.armed }))}
          {track.kind === 'instrument' && (
            <button
              className={`rounded px-1.5 py-0.5 text-[9px] font-semibold ring-1 ${s.instrumentTrackId === track.id ? 'bg-cyan text-bg ring-cyan' : 'text-cyan ring-cyan/40 hover:bg-cyan/10'}`}
              onClick={(e) => {
                e.stopPropagation();
                s.set({ instrumentTrackId: s.instrumentTrackId === track.id ? null : track.id, editing: null, selectedTrackId: track.id });
              }}
            >
              {track.instrument?.type === 'synth' ? 'Synth' : track.instrument?.type === 'keys' ? 'Keys' : 'Kit'}
            </button>
          )}
          <input
            type="range"
            min={0}
            max={1}
            step={0.005}
            value={dbToFader(track.mixer.volumeDb)}
            onChange={(e) => s.patchMixer(track.id, { volumeDb: faderToDb(Number(e.target.value)) }, `vol:${track.id}`)}
            onDoubleClick={() => s.patchMixer(track.id, { volumeDb: 0 })}
            onPointerDown={(e) => e.stopPropagation()}
            className="ml-auto w-16 accent-cyan"
            title={`Volume ${formatDb(track.mixer.volumeDb)} dB (double-click: 0 dB)`}
          />
          <span className="w-9 text-right font-mono text-[9px] text-muted">{formatDb(track.mixer.volumeDb)}</span>
        </div>
      </div>
    </div>
  );
}

/**
 * Arrangement view: ruler with loop strip, track headers and one canvas for
 * every lane. Clips: drag to move (also between tracks), drag the edges to
 * trim, the top corners for fades, Shift-click to multi-select, double-click
 * a MIDI clip to edit it or an empty instrument lane to create one. Drop
 * audio files onto a lane. Ctrl+wheel zooms, Shift+wheel scrolls in time.
 */
export function Timeline() {
  const s = useDawStore();
  const project = s.project;
  const ppb = s.pxPerBeat;
  const lanesRef = useRef<HTMLCanvasElement>(null);
  const rulerRef = useRef<HTMLCanvasElement>(null);
  const [scrollBeat, setScrollBeat] = useState(0);
  const [scrollY, setScrollY] = useState(0);
  const [cursor, setCursor] = useState('default');
  const [dropHint, setDropHint] = useState(false);
  const drag = useRef<
    | null
    | { kind: 'clip'; zone: Zone; clipId: string; trackId: string; startX: number; orig: Clip; group: { id: string; trackId: string; start: Beat }[]; key: string; moved: boolean }
    | { kind: 'loop'; anchor: Beat; moved: boolean }
    | { kind: 'seek' }
  >(null);
  const follow = useRef(true);
  const stateRef = useRef({ scrollBeat, scrollY, ppb, project });
  stateRef.current = { scrollBeat, scrollY, ppb, project };

  const beatAt = (x: number) => scrollBeat + x / ppb;
  const xOf = (beat: Beat) => (beat - scrollBeat) * ppb;
  const trackAt = (y: number) => Math.floor((y + scrollY) / TRACK_H);

  const hitTest = (x: number, y: number): Hit | null => {
    const index = trackAt(y);
    const track = project.tracks[index];
    if (!track) return null;
    const top = index * TRACK_H - scrollY + 2;
    for (let i = track.clips.length - 1; i >= 0; i--) {
      const clip = track.clips[i]!;
      const cx = xOf(clip.start);
      const cw = clipLength(clip, project.bpm) * ppb;
      if (x < cx || x > cx + cw) continue;
      let zone: Zone = 'move';
      if (clip.kind === 'audio' && y - top < CLIP_HEADER_H) {
        const fi = cx + secondsToBeats(clip.fadeIn, project.bpm) * ppb;
        const fo = cx + cw - secondsToBeats(clip.fadeOut, project.bpm) * ppb;
        if (Math.abs(x - fi) < 6 && x < cx + cw / 2) zone = 'fadeIn';
        else if (Math.abs(x - fo) < 6 && x > cx + cw / 2) zone = 'fadeOut';
      }
      if (zone === 'move') {
        if (x - cx < EDGE_PX && cw > EDGE_PX * 3) zone = 'trimStart';
        else if (cx + cw - x < EDGE_PX && cw > EDGE_PX * 3) zone = 'trimEnd';
      }
      return { track, trackIndex: index, clip, zone };
    }
    return null;
  };

  // ---------------------------------------------------------------- drawing
  useAnimationFrame(() => {
    const lanes = lanesRef.current;
    const ruler = rulerRef.current;
    if (!lanes || !ruler) return;
    const { project: p, scrollBeat: sb, scrollY: sy, ppb: zoom } = stateRef.current;
    const state = useDawStore.getState();
    const playhead = StudioEngine.position();
    const ctx = fitCanvas(lanes);
    const rctx = fitCanvas(ruler);
    if (!ctx || !rctx) return;
    const w = lanes.clientWidth;
    const h = lanes.clientHeight;
    const toX = (b: Beat) => (b - sb) * zoom;
    const endBeat = sb + w / zoom;
    const bar = p.beatsPerBar;

    // Follow the playhead while playing.
    if (StudioEngine.playing && follow.current && (playhead > endBeat - (w / zoom) * 0.08 || playhead < sb)) {
      setScrollBeat(Math.max(0, playhead - (w / zoom) * 0.1));
    }

    ctx.fillStyle = '#0d0e13';
    ctx.fillRect(0, 0, w, h);
    p.tracks.forEach((t, i) => {
      const y = i * TRACK_H - sy;
      if (y > h || y + TRACK_H < 0) return;
      ctx.fillStyle = t.id === state.selectedTrackId ? '#141722' : i % 2 ? '#0f1117' : '#0d0e13';
      ctx.fillRect(0, y, w, TRACK_H);
    });

    // Grid
    const showBeats = zoom >= 6;
    const sub = state.grid > 0 && state.grid < 1 && zoom * state.grid >= 10 ? state.grid : 0;
    const step = sub || (showBeats ? 1 : bar);
    for (let b = Math.floor(sb / step) * step; b <= endBeat; b += step) {
      const x = Math.round(toX(b)) + 0.5;
      const isBar = Math.abs(b / bar - Math.round(b / bar)) < 1e-6;
      const isBeat = Math.abs(b - Math.round(b)) < 1e-6;
      ctx.strokeStyle = isBar ? '#262a3a' : isBeat ? '#191c27' : '#14161f';
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }

    // Loop region
    if (p.loop.enabled) {
      ctx.fillStyle = 'rgba(166,255,59,0.045)';
      ctx.fillRect(toX(p.loop.start), 0, (p.loop.end - p.loop.start) * zoom, h);
    }

    // Clips
    p.tracks.forEach((t, i) => {
      const top = i * TRACK_H - sy + 2;
      if (top > h || top + TRACK_H < 0) return;
      const ch = TRACK_H - 4;
      for (const clip of t.clips) {
        const cx = toX(clip.start);
        const cw = clipLength(clip, p.bpm) * zoom;
        if (cx > w || cx + cw < 0) continue;
        const selected = state.selectedClipIds.includes(clip.id);
        const editing = state.editing?.clipId === clip.id;
        ctx.fillStyle = mix(t.color, selected ? 26 : 15);
        ctx.fillRect(cx, top, cw, ch);
        ctx.fillStyle = mix(t.color, selected ? 70 : 45);
        ctx.fillRect(cx, top, cw, CLIP_HEADER_H);
        const vx0 = Math.max(cx, 0);
        const vx1 = Math.min(cx + cw, w);
        ctx.save();
        ctx.beginPath();
        ctx.rect(cx, top, cw, ch);
        ctx.clip();
        if (clip.kind === 'audio') {
          const secAt = (x: number) => clip.offset + beatsToSeconds((x - cx) / zoom, p.bpm);
          drawWave(ctx, clip.waveform, vx0, vx1, top + CLIP_HEADER_H, ch - CLIP_HEADER_H, secAt, t.color, clip.gain);
          // Fades
          const fi = secondsToBeats(clip.fadeIn, p.bpm) * zoom;
          const fo = secondsToBeats(clip.fadeOut, p.bpm) * zoom;
          ctx.strokeStyle = 'rgba(255,255,255,0.7)';
          ctx.fillStyle = 'rgba(0,0,0,0.35)';
          if (fi > 0) {
            ctx.beginPath();
            ctx.moveTo(cx, top + ch);
            ctx.lineTo(cx + fi, top + CLIP_HEADER_H);
            ctx.lineTo(cx, top + CLIP_HEADER_H);
            ctx.fill();
            ctx.beginPath();
            ctx.moveTo(cx, top + ch);
            ctx.lineTo(cx + fi, top + CLIP_HEADER_H);
            ctx.stroke();
          }
          if (fo > 0) {
            ctx.beginPath();
            ctx.moveTo(cx + cw, top + ch);
            ctx.lineTo(cx + cw - fo, top + CLIP_HEADER_H);
            ctx.lineTo(cx + cw, top + CLIP_HEADER_H);
            ctx.fill();
            ctx.beginPath();
            ctx.moveTo(cx + cw, top + ch);
            ctx.lineTo(cx + cw - fo, top + CLIP_HEADER_H);
            ctx.stroke();
          }
          if (selected) {
            ctx.fillStyle = '#fff';
            ctx.fillRect(cx + fi - 3, top + 1, 6, 6);
            ctx.fillRect(cx + cw - fo - 3, top + 1, 6, 6);
          }
        } else if (clip.notes.length) {
          let lo = 127;
          let hi = 0;
          for (const n of clip.notes) {
            lo = Math.min(lo, n.pitch);
            hi = Math.max(hi, n.pitch);
          }
          const range = Math.max(12, hi - lo + 1);
          const bodyH = ch - CLIP_HEADER_H - 4;
          const noteH = Math.max(1.5, Math.min(6, bodyH / range));
          ctx.fillStyle = t.color;
          for (const n of clip.notes) {
            if (n.start >= clip.length) continue;
            const nx = cx + n.start * zoom;
            const ny = top + CLIP_HEADER_H + 2 + (1 - (n.pitch - lo + 0.5) / range) * (bodyH - noteH);
            ctx.globalAlpha = 0.45 + (n.velocity / 127) * 0.55;
            ctx.fillRect(nx, ny, Math.max(1.5, Math.min(n.length, clip.length - n.start) * zoom - 1), noteH);
          }
          ctx.globalAlpha = 1;
        }
        ctx.fillStyle = '#eef0f6';
        ctx.font = '600 9px ui-sans-serif, system-ui';
        ctx.fillText(clip.name, cx + 4, top + 10);
        ctx.restore();
        ctx.strokeStyle = editing ? '#00e5ff' : selected ? '#ffffff' : mix(t.color, 70);
        ctx.lineWidth = selected || editing ? 1.5 : 1;
        ctx.strokeRect(cx + 0.5, top + 0.5, cw - 1, ch - 1);
        ctx.lineWidth = 1;
      }
    });

    // Playhead
    const px = toX(playhead);
    ctx.fillStyle = StudioEngine.recording ? '#ff3b5c' : '#ffffff';
    ctx.fillRect(Math.round(px), 0, 1.5, h);

    // ---- ruler
    const rw = ruler.clientWidth;
    rctx.fillStyle = '#11131a';
    rctx.fillRect(0, 0, rw, RULER_H);
    rctx.fillStyle = '#0b0c11';
    rctx.fillRect(0, 0, rw, LOOP_STRIP_H);
    if (p.loop.end > p.loop.start) {
      rctx.fillStyle = p.loop.enabled ? 'rgba(166,255,59,0.75)' : 'rgba(166,255,59,0.22)';
      rctx.fillRect(toX(p.loop.start), 1, (p.loop.end - p.loop.start) * zoom, LOOP_STRIP_H - 2);
    }
    rctx.font = '10px ui-monospace, monospace';
    const labelEvery = zoom * bar >= 46 ? 1 : zoom * bar >= 18 ? 4 : 8;
    for (let b = Math.floor(sb / bar) * bar; b <= endBeat; b += showBeats ? 1 : bar) {
      const x = Math.round(toX(b)) + 0.5;
      const isBar = b % bar === 0;
      rctx.strokeStyle = isBar ? '#4a5068' : '#2a2e40';
      rctx.beginPath();
      rctx.moveTo(x, isBar ? LOOP_STRIP_H : RULER_H - 6);
      rctx.lineTo(x, RULER_H);
      rctx.stroke();
      const barNumber = b / bar;
      if (isBar && barNumber % labelEvery === 0) {
        rctx.fillStyle = '#9aa0b8';
        rctx.fillText(String(barNumber + 1), x + 3, LOOP_STRIP_H + 12);
      }
    }
    rctx.fillStyle = StudioEngine.recording ? '#ff3b5c' : '#ffffff';
    rctx.beginPath();
    rctx.moveTo(px - 5, LOOP_STRIP_H);
    rctx.lineTo(px + 5, LOOP_STRIP_H);
    rctx.lineTo(px, LOOP_STRIP_H + 7);
    rctx.fill();
    rctx.fillRect(Math.round(px), LOOP_STRIP_H, 1.5, RULER_H - LOOP_STRIP_H);
  });

  // ---------------------------------------------------------------- interaction
  const local = (e: React.PointerEvent | React.DragEvent | React.WheelEvent | React.MouseEvent, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const snapBeat = (beat: Beat) => Math.max(0, snap(beat, useDawStore.getState().grid));

  const onLanesDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const { x, y } = local(e, e.currentTarget);
    const hit = hitTest(x, y);
    follow.current = false;
    if (!hit) {
      const track = project.tracks[trackAt(y)];
      s.set({ selectedClipIds: [], selectedTrackId: track?.id ?? s.selectedTrackId });
      if (!StudioEngine.playing) StudioEngine.seek(snapBeat(beatAt(x)));
      return;
    }
    capturePointer(e);
    let selection = s.selectedClipIds;
    if (e.shiftKey) selection = selection.includes(hit.clip.id) ? selection.filter((id) => id !== hit.clip.id) : [...selection, hit.clip.id];
    else if (!selection.includes(hit.clip.id)) selection = [hit.clip.id];
    s.set({ selectedClipIds: selection, selectedTrackId: hit.track.id });
    const group = selection
      .filter((id) => id !== hit.clip.id)
      .map((id) => findClip(project, id))
      .filter((f): f is NonNullable<typeof f> => Boolean(f))
      .map((f) => ({ id: f.clip.id, trackId: f.track.id, start: f.clip.start }));
    drag.current = { kind: 'clip', zone: hit.zone, clipId: hit.clip.id, trackId: hit.track.id, startX: x, orig: hit.clip, group, key: `drag:${hit.clip.id}:${performance.now()}`, moved: false };
  };

  const onLanesMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, y } = local(e, e.currentTarget);
    const d = drag.current;
    if (!d || d.kind !== 'clip') {
      const hit = hitTest(x, y);
      setCursor(!hit ? 'default' : hit.zone === 'move' ? 'grab' : hit.zone === 'trimStart' || hit.zone === 'trimEnd' ? 'ew-resize' : 'col-resize');
      return;
    }
    if (!d.moved && Math.abs(x - d.startX) < 3 && d.zone === 'move' && trackAt(y) === project.tracks.findIndex((t) => t.id === d.trackId)) return;
    d.moved = true;
    const bpm = project.bpm;
    const deltaBeats = (x - d.startX) / ppb;
    const orig = d.orig;
    switch (d.zone) {
      case 'move': {
        const start = snapBeat(orig.start + deltaBeats);
        const shift = start - orig.start;
        const target = project.tracks[Math.max(0, Math.min(project.tracks.length - 1, trackAt(y)))];
        const current = findClip(useDawStore.getState().project, d.clipId);
        if (!current) return;
        s.moveClip(current.track.id, d.clipId, d.group.length ? current.track.id : (target?.id ?? current.track.id), start, d.key);
        for (const other of d.group) s.moveClip(other.trackId, other.id, other.trackId, Math.max(0, other.start + shift), d.key);
        break;
      }
      case 'trimStart':
        s.replaceClip(d.trackId, trimStart(orig, snapBeat(orig.start + deltaBeats), bpm), d.key);
        break;
      case 'trimEnd':
        s.replaceClip(d.trackId, trimEnd(orig, snapBeat(clipEnd(orig, bpm) + deltaBeats), bpm), d.key);
        break;
      case 'fadeIn':
        if (orig.kind === 'audio') s.patchClip(d.trackId, d.clipId, { fadeIn: Math.max(0, Math.min(orig.duration - orig.fadeOut, orig.fadeIn + beatsToSeconds(deltaBeats, bpm))) }, d.key);
        break;
      case 'fadeOut':
        if (orig.kind === 'audio') s.patchClip(d.trackId, d.clipId, { fadeOut: Math.max(0, Math.min(orig.duration - orig.fadeIn, orig.fadeOut - beatsToSeconds(deltaBeats, bpm))) }, d.key);
        break;
    }
  };

  const onLanesUp = () => {
    drag.current = null;
  };

  const onLanesDouble = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const { x, y } = local(e, e.currentTarget);
    const hit = hitTest(x, y);
    if (hit?.clip.kind === 'midi') {
      s.set({ editing: { trackId: hit.track.id, clipId: hit.clip.id }, instrumentTrackId: null });
      return;
    }
    const track = project.tracks[trackAt(y)];
    if (!hit && track?.kind === 'instrument') {
      const bar = project.beatsPerBar;
      const start = Math.floor(beatAt(x) / bar) * bar;
      const clipId = s.addMidiClip(track.id, start, bar, [], track.instrument?.type === 'drums' ? 'Beat' : 'MIDI');
      s.set({ editing: { trackId: track.id, clipId }, instrumentTrackId: null });
    }
  };

  const onWheel = (e: React.WheelEvent) => {
    const el = lanesRef.current!;
    const { x } = local(e, el);
    if (e.ctrlKey || e.metaKey) {
      const anchor = beatAt(x);
      const next = Math.max(2, Math.min(400, ppb * Math.pow(1.0015, -e.deltaY)));
      s.set({ pxPerBeat: next });
      setScrollBeat(Math.max(0, anchor - x / next));
      return;
    }
    follow.current = false;
    const dx = e.shiftKey ? e.deltaY : e.deltaX;
    const dy = e.shiftKey ? 0 : e.deltaY;
    if (dx) setScrollBeat((b) => Math.max(0, b + dx / ppb));
    if (dy) setScrollY((v) => Math.max(0, Math.min(Math.max(0, project.tracks.length * TRACK_H - el.clientHeight + 40), v + dy)));
  };

  // Native wheel listener so Ctrl+wheel zoom doesn't also zoom the page.
  useEffect(() => {
    const el = lanesRef.current?.parentElement;
    if (!el) return;
    const prevent = (e: WheelEvent) => (e.ctrlKey || e.metaKey) && e.preventDefault();
    el.addEventListener('wheel', prevent, { passive: false });
    return () => el.removeEventListener('wheel', prevent);
  }, []);

  useEffect(() => {
    // Snap back to following when playback starts.
    return StudioEngine.onChange(() => {
      if (StudioEngine.playing) follow.current = true;
    });
  }, []);

  const onRulerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, y } = local(e, e.currentTarget);
    capturePointer(e);
    follow.current = true;
    if (y < LOOP_STRIP_H) drag.current = { kind: 'loop', anchor: snapBeat(beatAt(x)), moved: false };
    else {
      drag.current = { kind: 'seek' };
      StudioEngine.seek(snapBeat(beatAt(x)));
    }
  };
  const onRulerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    if (!d) return;
    const { x } = local(e, e.currentTarget);
    if (d.kind === 'loop') {
      const at = snapBeat(beatAt(x));
      if (Math.abs(at - d.anchor) < 1e-6) return;
      d.moved = true;
      const start = Math.min(at, d.anchor);
      const end = Math.max(at, d.anchor);
      s.update((p) => ({ ...p, loop: { enabled: true, start, end } }), 'loop-drag');
    } else if (d.kind === 'seek' && !StudioEngine.playing) StudioEngine.seek(Math.max(0, beatAt(x)));
  };
  const onRulerUp = () => {
    const d = drag.current;
    if (d?.kind === 'loop' && !d.moved) s.update((p) => ({ ...p, loop: { ...p.loop, enabled: !p.loop.enabled } }));
    drag.current = null;
  };

  const onDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDropHint(false);
    if (!e.dataTransfer.files.length) return;
    const { x, y } = local(e, lanesRef.current!);
    const start = snapBeat(beatAt(x));
    const target = project.tracks[trackAt(y)];
    const audios = await importDropped(e.dataTransfer.files);
    for (const [i, audio] of audios.entries()) {
      await s.addAudioClip(i === 0 && target?.kind === 'audio' ? target.id : null, audio.buffer, audio.name, start);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl bg-panel ring-1 ring-edge">
      <div className="flex shrink-0" style={{ height: RULER_H }}>
        <div className="flex shrink-0 items-end gap-1 border-r border-b border-edge px-2 pb-1" style={{ width: HEADER_W }}>
          <span className="text-[9px] uppercase tracking-widest text-muted">{project.tracks.length} tracks</span>
          <span className="ml-auto text-[9px] text-muted">Loop strip ↑ · seek ↓</span>
        </div>
        <canvas ref={rulerRef} className="min-w-0 flex-1 cursor-pointer border-b border-edge" onPointerDown={onRulerDown} onPointerMove={onRulerMove} onPointerUp={onRulerUp} onWheel={onWheel} title="Top strip: drag to set the loop, click to toggle it · below: click/drag to move the playhead" />
      </div>
      <div
        className="relative flex min-h-0 flex-1"
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes('Files')) return;
          e.preventDefault();
          setDropHint(true);
        }}
        onDragLeave={() => setDropHint(false)}
        onDrop={(e) => void onDrop(e)}
      >
        <div className="relative shrink-0 overflow-hidden border-r border-edge" style={{ width: HEADER_W }}>
          <div className="absolute inset-x-0 top-0" style={{ transform: `translateY(${-scrollY}px)` }}>
            {project.tracks.map((t, i) => (
              <TrackHeader key={t.id} track={t} index={i} selected={t.id === s.selectedTrackId} />
            ))}
            <div className="absolute inset-x-0 flex gap-1 p-2" style={{ top: project.tracks.length * TRACK_H }}>
              {(['audio', 'keys', 'synth', 'drums'] as const).map((kind) => (
                <button
                  key={kind}
                  className="flex-1 rounded px-1.5 py-1 text-[10px] font-semibold text-muted ring-1 ring-edge hover:bg-panel-2 hover:text-text"
                  title={kind === 'keys' ? 'Keys track with the Keys studio’s current patch and Piano FX' : undefined}
                  onClick={() => {
                    if (kind !== 'keys') return s.addTrack(kind);
                    const keys = useKeysStore.getState();
                    s.addTrack('keys', { name: keys.patch.name, patch: keys.patch, inserts: keys.chain });
                  }}
                >
                  + {kind === 'audio' ? 'Audio' : kind === 'keys' ? 'Keys' : kind === 'synth' ? 'Synth' : 'Drums'}
                </button>
              ))}
            </div>
          </div>
        </div>
        <canvas
          ref={lanesRef}
          className="min-w-0 flex-1 touch-none"
          style={{ cursor: drag.current?.kind === 'clip' && drag.current.zone === 'move' ? 'grabbing' : cursor }}
          onPointerDown={onLanesDown}
          onPointerMove={onLanesMove}
          onPointerUp={onLanesUp}
          onPointerCancel={onLanesUp}
          onDoubleClick={onLanesDouble}
          onWheel={onWheel}
        />
        {project.tracks.length === 0 && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center" style={{ left: HEADER_W }}>
            <div className="max-w-md rounded-xl bg-panel/90 p-5 text-center ring-1 ring-edge">
              <p className="text-sm text-text">Drop audio files here, or add a track</p>
              <p className="mt-1 text-[11px] leading-relaxed text-muted">Audio tracks hold clips; Synth and Drums tracks hold MIDI clips you draw in the piano roll or record from a keyboard. The Stem Decomposer's “Send to DAW” lands here as aligned tracks.</p>
            </div>
          </div>
        )}
        {dropHint && <div className="pointer-events-none absolute inset-0 rounded-b-xl ring-2 ring-inset ring-cyan" style={{ left: HEADER_W }} />}
      </div>
    </div>
  );
}

