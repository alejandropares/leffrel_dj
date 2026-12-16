import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { noteInput } from '@/studio/NoteInput';
import { noteName } from '@/studio/synth/params';

const BLACK = new Set([1, 3, 6, 8, 10]);

/** Held notes from every source (MIDI keyboard, computer keys, mouse). */
function useHeldNotes(): Set<number> {
  const [held, setHeld] = useState<Set<number>>(new Set());
  useEffect(
    () =>
      noteInput.subscribe((pitch, _v, on) =>
        setHeld((s) => {
          const next = new Set(s);
          if (on) next.add(pitch);
          else next.delete(pitch);
          return next;
        }),
      ),
    [],
  );
  return held;
}

/**
 * Playable keyboard. Mouse/touch notes go through the shared note input, so
 * they reach exactly what a MIDI keyboard would. Drag across keys to glide.
 */
export function PianoKeyboard({ octaves = 3, height = 92 }: { octaves?: number; height?: number }) {
  const held = useHeldNotes();
  const state = useSyncExternalStore(
    (cb) => noteInput.onState(cb),
    () => `${noteInput.octave}|${noteInput.velocity}|${noteInput.midiInputs.join(',')}`,
  );
  const [octave, velocity, inputs] = state.split('|') as [string, string, string];
  const base = 12 * (Number(octave) + 1) - 12; // one octave below the computer-keyboard octave
  const mouseNote = useRef<number | null>(null);
  const whites: number[] = [];
  for (let p = base; p < base + octaves * 12 + 1; p++) if (!BLACK.has(p % 12)) whites.push(p);
  const whiteWidth = 100 / whites.length;

  const press = (pitch: number) => {
    if (mouseNote.current === pitch) return;
    if (mouseNote.current !== null) noteInput.emit(mouseNote.current, 0, false);
    mouseNote.current = pitch;
    noteInput.emit(pitch, noteInput.velocity, true);
  };
  const release = () => {
    if (mouseNote.current !== null) noteInput.emit(mouseNote.current, 0, false);
    mouseNote.current = null;
  };
  useEffect(() => release, []);

  const keyProps = (pitch: number) => ({
    onPointerDown: (e: React.PointerEvent) => {
      e.preventDefault();
      (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
      press(pitch);
    },
    onPointerEnter: (e: React.PointerEvent) => {
      if (e.buttons & 1) press(pitch);
    },
    onPointerUp: release,
    title: noteName(pitch),
  });

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-3 text-[10px] text-muted">
        <span>
          Octave <b className="text-text">{octave}</b> <span className="text-[9px]">(Z / X)</span>
        </span>
        <span>
          Velocity <b className="text-text">{velocity}</b> <span className="text-[9px]">(C / V)</span>
        </span>
        <span>
          Keys <b className="text-text">A–;</b> play, <b className="text-text">W E T Y U O P</b> black keys
        </span>
        <span className="ml-auto">{inputs ? `MIDI: ${inputs}` : 'No MIDI keyboard connected'}</span>
      </div>
      <div className="relative select-none touch-none" style={{ height }} onPointerLeave={release}>
        {whites.map((p, i) => (
          <div
            key={p}
            {...keyProps(p)}
            className={`absolute top-0 bottom-0 rounded-b-md border border-[#1a1c25] ${held.has(p) ? 'bg-cyan' : 'bg-[#e8eaf2] hover:bg-white'}`}
            style={{ left: `${i * whiteWidth}%`, width: `${whiteWidth}%` }}
          >
            {p % 12 === 0 && <span className="absolute bottom-1 left-1 text-[8px] text-[#555a70]">{noteName(p)}</span>}
          </div>
        ))}
        {whites.map((p, i) =>
          BLACK.has((p + 1) % 12) && i < whites.length - 1 ? (
            <div
              key={`b${p}`}
              {...keyProps(p + 1)}
              className={`absolute top-0 z-10 rounded-b ${held.has(p + 1) ? 'bg-cyan' : 'bg-[#15171f] hover:bg-[#2a2e40]'}`}
              style={{ left: `${(i + 0.68) * whiteWidth}%`, width: `${whiteWidth * 0.64}%`, height: '62%' }}
            />
          ) : null,
        )}
      </div>
    </div>
  );
}
