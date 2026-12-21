import { uid, type MidiClip, type Note } from '../model';

/** One captured performance event at a DAW beat. */
export type TakeEvent = { kind: 'on'; pitch: number; velocity: number; beat: number } | { kind: 'off'; pitch: number; beat: number } | { kind: 'pedal'; down: boolean; beat: number };

export interface BakedNote {
  pitch: number;
  velocity: number;
  /** Absolute beats. */
  start: number;
  end: number;
}

const MIN_LENGTH = 1 / 64;

/**
 * Turns note and pedal events into notes whose lengths include the sustain
 * pedal (DAW MIDI clips carry notes only): a key released while the pedal is
 * down ends when the pedal comes up, or when the same key is struck again.
 * Notes still open at the end close at `endBeat`. With a loop, an end that
 * wrapped before its start is clamped to the loop end.
 */
export function bakeTake(events: TakeEvent[], endBeat: number, loopEnd?: number): BakedNote[] {
  const out: BakedNote[] = [];
  const open = new Map<number, { start: number; velocity: number; released: boolean }>();
  let pedal = false;
  const close = (pitch: number, beat: number) => {
    const n = open.get(pitch);
    if (!n) return;
    open.delete(pitch);
    let end = beat;
    if (end < n.start) end = loopEnd !== undefined && loopEnd > n.start ? loopEnd : n.start + MIN_LENGTH;
    out.push({ pitch, velocity: n.velocity, start: n.start, end: Math.max(n.start + MIN_LENGTH, end) });
  };
  for (const e of events) {
    if (e.kind === 'on') {
      close(e.pitch, e.beat);
      open.set(e.pitch, { start: e.beat, velocity: Math.max(1, Math.min(127, e.velocity)), released: false });
    } else if (e.kind === 'off') {
      const n = open.get(e.pitch);
      if (!n) continue;
      if (pedal) n.released = true;
      else close(e.pitch, e.beat);
    } else if (e.down) pedal = true;
    else {
      pedal = false;
      for (const [pitch, n] of [...open]) if (n.released) close(pitch, e.beat);
    }
  }
  for (const pitch of [...open.keys()]) close(pitch, endBeat);
  return out.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}

/** Moves note starts to the grid, keeping each note's length. */
export function quantizeNotes(notes: BakedNote[], grid: number): BakedNote[] {
  if (!(grid > 0)) return notes;
  return notes.map((n) => {
    const start = Math.max(0, Math.round(n.start / grid) * grid);
    return { ...n, start, end: start + (n.end - n.start) };
  });
}

/** Bar-aligned clip range around the notes. */
export function takeRange(notes: BakedNote[], beatsPerBar: number): { start: number; end: number } {
  const first = Math.min(...notes.map((n) => n.start));
  const last = Math.max(...notes.map((n) => n.end));
  const start = Math.max(0, Math.floor(first / beatsPerBar) * beatsPerBar);
  const end = Math.max(start + beatsPerBar, Math.ceil(last / beatsPerBar - 1e-9) * beatsPerBar);
  return { start, end };
}

/** Clip-relative DAW notes. */
export const toClipNotes = (notes: BakedNote[], clipStart: number): Note[] =>
  notes.map((n) => ({ id: uid('note'), pitch: n.pitch, start: n.start - clipStart, length: n.end - n.start, velocity: n.velocity }));

/** Overdub: adds the take to an existing clip, extending it (to whole bars) if the take runs past either end. */
export function mergeIntoClip(clip: MidiClip, notes: BakedNote[], beatsPerBar: number): MidiClip {
  const range = takeRange(notes, beatsPerBar);
  const start = Math.min(clip.start, range.start);
  const end = Math.max(clip.start + clip.length, range.end);
  const shift = clip.start - start;
  return {
    ...clip,
    start,
    length: end - start,
    notes: [...clip.notes.map((n) => ({ ...n, start: n.start + shift })), ...toClipNotes(notes, start)].sort((a, b) => a.start - b.start),
  };
}

/** The first MIDI clip on a track overlapping [start, end). */
export function overlappingClip(clips: readonly { kind: string; start: number; length?: number }[], start: number, end: number): number {
  return clips.findIndex((c) => c.kind === 'midi' && c.start < end && c.start + (c.length ?? 0) > start);
}
