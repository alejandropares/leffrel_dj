import { useEffect, useRef, useState } from 'react';
import { capturePointer } from '@/lib/pointer';
import { fitCanvas, useAnimationFrame } from '@/lib/useAnimationFrame';
import { useDawStore } from '@/store/dawStore';
import { PAD_BASE_NOTE } from '@/studio/drums/kit';
import { snap, uid, type Beat, type MidiClip, type Note } from '@/studio/model';
import { StudioEngine } from '@/studio/StudioEngine';
import { noteName } from '@/studio/synth/params';
import { mix } from './Timeline';

const KEYS_W = 64;
const VEL_H = 64;
const BLACK = new Set([1, 3, 6, 8, 10]);

type Drag =
  | { kind: 'move'; startX: number; startY: number; orig: Note[]; anchor: Note; key: string; lastPitch: number }
  | { kind: 'resize'; startX: number; orig: Note[]; key: string }
  | { kind: 'draw'; id: string; start: Beat; key: string }
  | { kind: 'velocity'; key: string; ids: string[] };

function preview(trackId: string, pitch: number, velocity = 100) {
  const instrument = StudioEngine.getGraph()?.instrument(trackId);
  if (!instrument) return;
  instrument.noteOn(pitch, velocity);
  setTimeout(() => instrument.noteOff(pitch), 220);
}

/**
 * MIDI clip editor. Click an empty cell to draw a note (drag to set its
 * length), drag notes to move them, drag a note's right edge to resize,
 * double-click or right-click to delete. Keys: Delete, Ctrl+A, ↑/↓
 * (Shift = octave), ←/→ by the grid, Ctrl+D duplicate, Q quantize.
 * The lane at the bottom sets velocity.
 */
export function PianoRoll({ trackId, clipId }: { trackId: string; clipId: string }) {
  const s = useDawStore();
  const track = s.project.tracks.find((t) => t.id === trackId);
  const clip = track?.clips.find((c) => c.id === clipId) as MidiClip | undefined;
  const drums = track?.instrument?.type === 'drums';
  const gridRef = useRef<HTMLCanvasElement>(null);
  const keysRef = useRef<HTMLCanvasElement>(null);
  const velRef = useRef<HTMLCanvasElement>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [rowH, setRowH] = useState(drums ? 18 : 12);
  const [ppb, setPpb] = useState(64);
  const [scrollBeat, setScrollBeat] = useState(0);
  const [topPitch, setTopPitch] = useState(() => {
    if (drums) return PAD_BASE_NOTE + 15;
    const pitches = clip?.notes.map((n) => n.pitch) ?? [];
    return pitches.length ? Math.min(127, Math.max(...pitches) + 6) : 76;
  });
  const [cursor, setCursor] = useState('crosshair');
  const drag = useRef<Drag | null>(null);
  const lastLength = useRef<Beat>(1);
  const grid = s.grid > 0 ? Math.min(s.grid, 1) : 0;
  const view = useRef({ ppb, rowH, scrollBeat, topPitch, selected, clip, grid });
  view.current = { ppb, rowH, scrollBeat, topPitch, selected, clip, grid };

  // Fit the clip to the width when it opens.
  useEffect(() => {
    const el = gridRef.current;
    if (el && clip) setPpb(Math.max(16, Math.min(160, (el.clientWidth - 20) / Math.max(4, clip.length))));
    setScrollBeat(0);
    setSelected(new Set());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clipId]);

  const kitNames = track?.instrument?.type === 'drums' ? track.instrument.kit.pads.map((p) => p.name) : null;
  const label = (pitch: number) => (kitNames && pitch >= PAD_BASE_NOTE && pitch < PAD_BASE_NOTE + 16 ? kitNames[pitch - PAD_BASE_NOTE]! : noteName(pitch));

  // ---------------------------------------------------------------- drawing
  useAnimationFrame(() => {
    const { ppb: zoom, rowH: rh, scrollBeat: sb, topPitch: top, selected: sel, clip: c } = view.current;
    const g = gridRef.current;
    const k = keysRef.current;
    const v = velRef.current;
    if (!g || !k || !v || !c || !track) return;
    const ctx = fitCanvas(g);
    const kctx = fitCanvas(k);
    const vctx = fitCanvas(v);
    if (!ctx || !kctx || !vctx) return;
    const w = g.clientWidth;
    const h = g.clientHeight;
    const rows = Math.ceil(h / rh) + 1;
    const toX = (b: Beat) => (b - sb) * zoom;
    const toY = (pitch: number) => (top - pitch) * rh;

    for (let r = 0; r < rows; r++) {
      const pitch = top - r;
      ctx.fillStyle = BLACK.has(((pitch % 12) + 12) % 12) && !drums ? '#0c0d12' : '#11131a';
      ctx.fillRect(0, r * rh, w, rh);
      if (((pitch % 12) + 12) % 12 === 0 || drums) {
        ctx.fillStyle = '#1b1e29';
        ctx.fillRect(0, r * rh + rh - 1, w, 1);
      }
    }
    const project = useDawStore.getState().project;
    const sub = view.current.grid || 0.25;
    for (let b = Math.floor(sb / sub) * sub; b < sb + w / zoom; b += sub) {
      const x = Math.round(toX(b)) + 0.5;
      const isBar = Math.abs(b / project.beatsPerBar - Math.round(b / project.beatsPerBar)) < 1e-6;
      const isBeat = Math.abs(b - Math.round(b)) < 1e-6;
      if (!isBeat && zoom * sub < 8) continue;
      ctx.strokeStyle = isBar ? '#2e3346' : isBeat ? '#1f2330' : '#171a23';
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
      ctx.stroke();
    }
    // Beyond the clip end
    const endX = toX(c.length);
    if (endX < w) {
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(Math.max(0, endX), 0, w, h);
      ctx.fillStyle = track.color;
      ctx.fillRect(endX - 1, 0, 2, h);
    }
    // Playhead (relative to the clip)
    const playhead = StudioEngine.position() - c.start;
    if (playhead >= 0 && playhead <= c.length) {
      ctx.fillStyle = '#fff';
      ctx.fillRect(toX(playhead), 0, 1, h);
    }
    // Notes
    for (const n of c.notes) {
      const x = toX(n.start);
      const y = toY(n.pitch);
      const nw = Math.max(3, n.length * zoom - 1);
      if (x > w || x + nw < 0 || y > h || y + rh < 0) continue;
      const isSel = sel.has(n.id);
      ctx.fillStyle = mix(track.color, 40 + (n.velocity / 127) * 60, '#0d0e12');
      ctx.globalAlpha = n.start >= c.length ? 0.35 : 1;
      ctx.fillRect(x, y + 1, nw, rh - 2);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = isSel ? '#ffffff' : mix(track.color, 90, '#000000');
      ctx.lineWidth = isSel ? 1.5 : 1;
      ctx.strokeRect(x + 0.5, y + 1.5, nw - 1, rh - 3);
      ctx.lineWidth = 1;
      if (rh >= 12 && nw > 26) {
        ctx.fillStyle = '#0d0e12';
        ctx.font = '600 8px ui-monospace, monospace';
        ctx.fillText(drums ? '' : noteName(n.pitch), x + 3, y + rh - 4);
      }
    }

    // Keys
    const kw = k.clientWidth;
    for (let r = 0; r < rows; r++) {
      const pitch = top - r;
      const black = BLACK.has(((pitch % 12) + 12) % 12);
      kctx.fillStyle = drums ? (r % 2 ? '#181b25' : '#1d2030') : black ? '#16181f' : '#d9dce6';
      kctx.fillRect(0, r * rh, kw, rh - 0.5);
      kctx.fillStyle = drums ? '#c7cbe0' : black ? '#7c8199' : '#30354a';
      kctx.font = `${drums ? 600 : 500} ${Math.min(10, rh - 3)}px ui-sans-serif, system-ui`;
      if (drums || ((pitch % 12) + 12) % 12 === 0 || rh >= 14) kctx.fillText(label(pitch).slice(0, 10), 4, r * rh + rh - 3);
    }

    // Velocity lane
    const vw = v.clientWidth;
    const vh = v.clientHeight;
    vctx.fillStyle = '#0c0d12';
    vctx.fillRect(0, 0, vw, vh);
    for (const n of c.notes) {
      const x = toX(n.start);
      if (x < -4 || x > vw) continue;
      const bar = (n.velocity / 127) * (vh - 6);
      vctx.fillStyle = sel.has(n.id) ? '#ffffff' : track.color;
      vctx.fillRect(x, vh - bar, 3, bar);
      vctx.fillRect(x - 1, vh - bar - 2, 5, 3);
    }
  });

  if (!track || !clip) return null;

  // ---------------------------------------------------------------- editing helpers
  const commit = (notes: Note[], key?: string) => {
    // Notes drawn past the end grow the clip to the next bar.
    const end = Math.max(...notes.map((n) => n.start + n.length), 0);
    const bar = s.project.beatsPerBar;
    if (end > clip.length + 1e-6) s.replaceClip(trackId, { ...clip, notes, length: Math.ceil(end / bar) * bar }, key);
    else s.setNotes(trackId, clipId, notes, key);
  };
  const at = (e: React.PointerEvent | React.MouseEvent) => {
    const rect = gridRef.current!.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    return { x, y, beat: scrollBeat + x / ppb, pitch: Math.round(topPitch - Math.floor(y / rowH)) };
  };
  const noteAt = (x: number, y: number): { note: Note; edge: boolean } | null => {
    const pitch = topPitch - Math.floor(y / rowH);
    for (let i = clip.notes.length - 1; i >= 0; i--) {
      const n = clip.notes[i]!;
      if (n.pitch !== pitch) continue;
      const nx = (n.start - scrollBeat) * ppb;
      const nw = Math.max(3, n.length * ppb);
      if (x >= nx && x <= nx + nw) return { note: n, edge: nx + nw - x < 6 && nw > 10 };
    }
    return null;
  };
  const snapDown = (beat: Beat) => (grid ? Math.floor(beat / grid) * grid : beat);

  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, y, beat, pitch } = at(e);
    gridRef.current!.parentElement?.focus();
    if (e.button === 2) {
      const hit = noteAt(x, y);
      if (hit) commit(clip.notes.filter((n) => n.id !== hit.note.id));
      return;
    }
    capturePointer(e);
    const key = `pr:${performance.now()}`;
    const hit = noteAt(x, y);
    if (hit) {
      let sel = selected;
      if (e.shiftKey) {
        sel = new Set(sel);
        if (sel.has(hit.note.id)) sel.delete(hit.note.id);
        else sel.add(hit.note.id);
      } else if (!sel.has(hit.note.id)) sel = new Set([hit.note.id]);
      setSelected(sel);
      const orig = clip.notes.filter((n) => sel.has(n.id));
      lastLength.current = hit.note.length;
      if (hit.edge) drag.current = { kind: 'resize', startX: x, orig, key };
      else {
        drag.current = { kind: 'move', startX: x, startY: y, orig, anchor: hit.note, key, lastPitch: hit.note.pitch };
        preview(trackId, hit.note.pitch, hit.note.velocity);
      }
      return;
    }
    if (pitch < 0 || pitch > 127) return;
    const start = Math.max(0, snapDown(beat));
    const note: Note = { id: uid('note'), pitch, start, length: drums ? Math.max(grid || 0.25, 0.25) : lastLength.current, velocity: 100 };
    setSelected(new Set([note.id]));
    commit([...clip.notes, note], key);
    preview(trackId, pitch);
    drag.current = { kind: 'draw', id: note.id, start, key };
  };

  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, y, beat, pitch } = at(e);
    const d = drag.current;
    if (!d) {
      const hit = noteAt(x, y);
      setCursor(hit ? (hit.edge ? 'ew-resize' : 'grab') : 'crosshair');
      return;
    }
    const current = useDawStore.getState().project.tracks.find((t) => t.id === trackId)?.clips.find((c) => c.id === clipId) as MidiClip | undefined;
    if (!current) return;
    if (d.kind === 'draw') {
      const end = Math.max(d.start + (grid || 0.0625), grid ? Math.ceil(beat / grid) * grid : beat);
      lastLength.current = end - d.start;
      commit(current.notes.map((n) => (n.id === d.id ? { ...n, length: end - d.start } : n)), d.key);
    } else if (d.kind === 'move') {
      const deltaBeat = grid ? snap((x - d.startX) / ppb, grid) : (x - d.startX) / ppb;
      const deltaPitch = Math.round((d.startY - y) / rowH);
      const ids = new Set(d.orig.map((n) => n.id));
      const moved = new Map(d.orig.map((n) => [n.id, { ...n, start: Math.max(0, n.start + deltaBeat), pitch: Math.max(0, Math.min(127, n.pitch + deltaPitch)) }]));
      commit(current.notes.map((n) => (ids.has(n.id) ? moved.get(n.id)! : n)), d.key);
      const anchorPitch = d.anchor.pitch + deltaPitch;
      if (anchorPitch !== d.lastPitch) {
        d.lastPitch = anchorPitch;
        preview(trackId, anchorPitch, d.anchor.velocity);
      }
    } else if (d.kind === 'resize') {
      const delta = (x - d.startX) / ppb;
      const ids = new Map(d.orig.map((n) => [n.id, n]));
      commit(
        current.notes.map((n) => {
          const o = ids.get(n.id);
          if (!o) return n;
          const end = grid ? snap(o.start + o.length + delta, grid) : o.start + o.length + delta;
          return { ...n, length: Math.max(grid || 0.0625, end - o.start) };
        }),
        d.key,
      );
    }
    void pitch;
  };

  const onUp = () => {
    drag.current = null;
  };

  const onDouble = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const { x, y } = at(e);
    const hit = noteAt(x, y);
    if (hit) {
      commit(clip.notes.filter((n) => n.id !== hit.note.id));
      setSelected(new Set());
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    const sel = clip.notes.filter((n) => selected.has(n.id));
    const mod = e.ctrlKey || e.metaKey;
    const transform = (fn: (n: Note) => Note) => commit(clip.notes.map((n) => (selected.has(n.id) ? fn(n) : n)));
    if (e.key === 'Delete' || e.key === 'Backspace') {
      commit(clip.notes.filter((n) => !selected.has(n.id)));
      setSelected(new Set());
    } else if (mod && e.key.toLowerCase() === 'a') setSelected(new Set(clip.notes.map((n) => n.id)));
    else if (mod && e.key.toLowerCase() === 'd' && sel.length) {
      const span = Math.max(...sel.map((n) => n.start + n.length)) - Math.min(...sel.map((n) => n.start));
      const copies = sel.map((n) => ({ ...n, id: uid('note'), start: n.start + span }));
      commit([...clip.notes, ...copies]);
      setSelected(new Set(copies.map((n) => n.id)));
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const d = (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 12 : 1);
      transform((n) => ({ ...n, pitch: Math.max(0, Math.min(127, n.pitch + d)) }));
      if (sel[0]) preview(trackId, Math.max(0, Math.min(127, sel[0].pitch + d)));
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const d = (e.key === 'ArrowRight' ? 1 : -1) * (grid || 0.25);
      transform((n) => ({ ...n, start: Math.max(0, n.start + d) }));
    } else if (e.key.toLowerCase() === 'q' && !mod) {
      quantize();
    } else if (e.key === 'Escape') setSelected(new Set());
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const quantize = () => {
    const q = grid || 0.25;
    const targets = selected.size ? selected : new Set(clip.notes.map((n) => n.id));
    commit(clip.notes.map((n) => (targets.has(n.id) ? { ...n, start: Math.max(0, snap(n.start, q)) } : n)));
  };

  const onWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) {
      if (e.shiftKey) setRowH((r) => Math.max(8, Math.min(28, r - Math.sign(e.deltaY))));
      else setPpb((v) => Math.max(8, Math.min(400, v * Math.pow(1.0015, -e.deltaY))));
    } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) setScrollBeat((b) => Math.max(0, b + (e.deltaX || e.deltaY) / ppb));
    else setTopPitch((p) => Math.max(10, Math.min(127, p - Math.sign(e.deltaY) * 2)));
  };

  const onVelocity = (e: React.PointerEvent<HTMLCanvasElement>, start: boolean) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const velocity = Math.max(1, Math.min(127, Math.round((1 - y / rect.height) * 127)));
    if (start) {
      capturePointer(e);
      // The note under the pointer; if it is selected, the whole selection follows.
      const hit = clip.notes.find((n) => Math.abs((n.start - scrollBeat) * ppb - x) < 5);
      if (!hit) return;
      drag.current = { kind: 'velocity', key: `vel:${performance.now()}`, ids: selected.has(hit.id) ? [...selected] : [hit.id] };
    }
    const d = drag.current;
    if (d?.kind !== 'velocity') return;
    const ids = new Set(d.ids);
    commit(clip.notes.map((n) => (ids.has(n.id) ? { ...n, velocity } : n)), d.key);
  };

  return (
    <div data-pianoroll className="flex h-full flex-col outline-none" tabIndex={0} onKeyDown={onKey}>
      <div className="flex shrink-0 items-center gap-3 border-b border-edge px-3 py-1.5">
        <span className="h-3 w-3 rounded-sm" style={{ background: track.color }} />
        <input
          className="w-40 rounded bg-transparent px-1 text-[12px] font-semibold text-text ring-1 ring-transparent hover:ring-edge focus:ring-cyan"
          value={clip.name}
          onChange={(e) => s.patchClip(trackId, clipId, { name: e.target.value }, `name:${clipId}`)}
        />
        <span className="text-[10px] text-muted">
          {track.name} · {clip.notes.length} notes · {clip.length} beats
        </span>
        <button className="rounded px-2 py-0.5 text-[10px] text-text ring-1 ring-edge hover:bg-panel-2" onClick={quantize} title="Snap note starts to the grid (Q)">
          Quantize
        </button>
        <span className="text-[10px] text-muted">Draw: click · Move: drag · Length: drag right edge · Delete: double-click · ↑↓ transpose · Ctrl+wheel zoom</span>
        <button className="ml-auto rounded px-2 py-0.5 text-[11px] text-muted hover:text-text" onClick={() => s.set({ editing: null })} title="Close the piano roll">
          ✕
        </button>
      </div>
      <div className="flex min-h-0 flex-1" onWheel={onWheel} onContextMenu={(e) => e.preventDefault()}>
        <canvas
          ref={keysRef}
          className="shrink-0 cursor-pointer"
          style={{ width: KEYS_W }}
          onPointerDown={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            preview(trackId, topPitch - Math.floor((e.clientY - rect.top) / rowH));
          }}
        />
        <canvas ref={gridRef} className="min-w-0 flex-1 touch-none" style={{ cursor }} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onDoubleClick={onDouble} />
      </div>
      <div className="flex shrink-0 border-t border-edge" style={{ height: VEL_H }}>
        <div className="flex shrink-0 items-center justify-center text-[9px] uppercase tracking-widest text-muted" style={{ width: KEYS_W }}>
          Velocity
        </div>
        <canvas ref={velRef} className="min-w-0 flex-1 cursor-ns-resize touch-none" onPointerDown={(e) => onVelocity(e, true)} onPointerMove={(e) => e.buttons & 1 && onVelocity(e, false)} onPointerUp={onUp} />
      </div>
    </div>
  );
}
