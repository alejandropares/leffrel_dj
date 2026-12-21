import type { WaveformData } from '@/engine/analysis/trackAnalysis';
import type { DrumKitConfig } from './drums/kit';
import type { EffectState } from './fx/types';
import type { KeysPatch } from './keys/patch';
import type { SynthParams } from './synth/params';

/**
 * Project model for the DAW. Positions are in beats (quarter notes) so
 * MIDI and grid editing stay musical; audio clips keep their real duration
 * in seconds (no time-stretch), placed at a beat. Everything here is plain
 * data plus pure helpers, so it is easy to test and to keep in undo history.
 */

export type Beat = number;

export interface Note {
  id: string;
  pitch: number;
  /** Relative to the clip start. */
  start: Beat;
  length: Beat;
  /** 1..127 */
  velocity: number;
}

export interface AudioClip {
  kind: 'audio';
  id: string;
  name: string;
  start: Beat;
  buffer: AudioBuffer;
  waveform: WaveformData;
  /** Seconds into the buffer where the clip begins (trimmed start). */
  offset: number;
  /** Seconds of audio the clip plays. */
  duration: number;
  /** Linear clip gain. */
  gain: number;
  fadeIn: number;
  fadeOut: number;
}

export interface MidiClip {
  kind: 'midi';
  id: string;
  name: string;
  start: Beat;
  length: Beat;
  notes: Note[];
}

export type Clip = AudioClip | MidiClip;

export interface MixerSettings {
  /** Fader level in dB (−Infinity = off). */
  volumeDb: number;
  /** −1 (left) .. 1 (right). */
  pan: number;
  muted: boolean;
  soloed: boolean;
  /** Shelf/bell gains in dB. */
  eq: { low: number; mid: number; high: number };
  comp: { enabled: boolean; threshold: number; ratio: number };
  /** Post-fader send levels to the reverb (0) and delay (1) returns, 0..1. */
  sends: [number, number];
  /** Insert effects after EQ and compressor, in signal order. */
  inserts: EffectState[];
}

export type InstrumentConfig = { type: 'synth'; params: SynthParams } | { type: 'drums'; kit: DrumKitConfig } | { type: 'keys'; patch: KeysPatch };

export interface Track {
  id: string;
  name: string;
  color: string;
  kind: 'audio' | 'instrument';
  instrument?: InstrumentConfig;
  clips: Clip[];
  mixer: MixerSettings;
  /** Record-armed (instrument tracks record MIDI from the keyboard). */
  armed: boolean;
}

export interface Project {
  name: string;
  bpm: number;
  beatsPerBar: number;
  tracks: Track[];
  loop: { enabled: boolean; start: Beat; end: Beat };
  returns: {
    reverb: { levelDb: number; seconds: number };
    delay: { levelDb: number; beats: number; feedback: number };
  };
  master: { volumeDb: number };
  metronome: boolean;
}

// ---------------------------------------------------------------- ids, defaults

let counter = 0;
export const uid = (prefix: string) => `${prefix}_${Date.now().toString(36)}_${(counter++).toString(36)}`;

export const TRACK_COLORS = ['#00e5ff', '#ff2bd6', '#ffb020', '#a6ff3b', '#5b8cff', '#ff3b5c', '#c86bff', '#fff06b'];

export const defaultMixer = (): MixerSettings => ({
  volumeDb: 0,
  pan: 0,
  muted: false,
  soloed: false,
  eq: { low: 0, mid: 0, high: 0 },
  comp: { enabled: false, threshold: -18, ratio: 4 },
  sends: [0, 0],
  inserts: [],
});

export const emptyProject = (): Project => ({
  name: 'Untitled',
  bpm: 124,
  beatsPerBar: 4,
  tracks: [],
  loop: { enabled: false, start: 0, end: 16 },
  returns: { reverb: { levelDb: -6, seconds: 2.4 }, delay: { levelDb: -8, beats: 0.75, feedback: 0.38 } },
  master: { volumeDb: 0 },
  metronome: false,
});

// ---------------------------------------------------------------- time

export const secondsPerBeat = (bpm: number) => 60 / bpm;
export const beatsToSeconds = (beats: Beat, bpm: number) => (beats * 60) / bpm;
export const secondsToBeats = (seconds: number, bpm: number) => (seconds * bpm) / 60;

export function clipLength(clip: Clip, bpm: number): Beat {
  return clip.kind === 'midi' ? clip.length : secondsToBeats(clip.duration, bpm);
}

export const clipEnd = (clip: Clip, bpm: number): Beat => clip.start + clipLength(clip, bpm);

/** Snaps to a grid in beats (0 = no snap). */
export function snap(beat: Beat, grid: Beat): Beat {
  if (grid <= 0) return beat;
  return Math.round(beat / grid) * grid;
}

/** Last beat that holds anything, rounded up to a whole bar. */
export function projectEnd(project: Project): Beat {
  let end = 0;
  for (const track of project.tracks) for (const clip of track.clips) end = Math.max(end, clipEnd(clip, project.bpm));
  return Math.ceil(end / project.beatsPerBar) * project.beatsPerBar;
}

/** "bar.beat.sixteenth", 1-based like every DAW. */
export function formatPosition(beat: Beat, beatsPerBar = 4): string {
  const b = Math.max(0, beat);
  const bar = Math.floor(b / beatsPerBar) + 1;
  const inBar = Math.floor(b % beatsPerBar) + 1;
  const sixteenth = Math.floor((b % 1) * 4) + 1;
  return `${bar}.${inBar}.${sixteenth}`;
}

// ---------------------------------------------------------------- mixer maths

export const dbToGain = (db: number) => (db === -Infinity || db <= -100 ? 0 : Math.pow(10, db / 20));
/** Fader position 0..1 → dB (0.708 ≈ 0 dB, top = +6 dB). */
export const faderToDb = (p: number) => (p <= 0.001 ? -Infinity : 6 + 40 * Math.log10(p));
export const dbToFader = (db: number) => (db === -Infinity ? 0 : Math.min(1, Math.pow(10, (db - 6) / 40)));
export const formatDb = (db: number) => (db === -Infinity ? '−∞' : `${db > 0 ? '+' : ''}${db.toFixed(1)}`);

/** Whether a track is heard, given mute and solo across the project. */
export function isAudible(track: Track, tracks: Track[]): boolean {
  const anySolo = tracks.some((t) => t.mixer.soloed);
  return anySolo ? track.mixer.soloed : !track.mixer.muted;
}

// ---------------------------------------------------------------- clip editing (pure)

/** Splits a clip at a timeline beat. Returns null when the beat isn't strictly inside it. */
export function splitClip(clip: Clip, at: Beat, bpm: number): [Clip, Clip] | null {
  const end = clipEnd(clip, bpm);
  if (at <= clip.start + 1e-6 || at >= end - 1e-6) return null;
  const leftBeats = at - clip.start;
  if (clip.kind === 'audio') {
    const leftSeconds = beatsToSeconds(leftBeats, bpm);
    return [
      { ...clip, duration: leftSeconds, fadeOut: Math.min(clip.fadeOut, leftSeconds) },
      { ...clip, id: uid('clip'), start: at, offset: clip.offset + leftSeconds, duration: clip.duration - leftSeconds, fadeIn: 0 },
    ];
  }
  const left: Note[] = [];
  const right: Note[] = [];
  for (const note of clip.notes) {
    if (note.start < leftBeats) left.push({ ...note, length: Math.min(note.length, leftBeats - note.start) });
    else right.push({ ...note, id: uid('note'), start: note.start - leftBeats });
  }
  return [
    { ...clip, length: leftBeats, notes: left },
    { ...clip, id: uid('clip'), start: at, length: clip.length - leftBeats, notes: right },
  ];
}

/** Moves the clip's left edge to `newStart`, keeping the audio/notes where they are in time. */
export function trimStart(clip: Clip, newStart: Beat, bpm: number): Clip {
  const end = clipEnd(clip, bpm);
  const minLen = clip.kind === 'midi' ? 0.25 : secondsToBeats(0.02, bpm);
  let start = Math.min(newStart, end - minLen);
  const delta = start - clip.start;
  if (clip.kind === 'audio') {
    let offset = clip.offset + beatsToSeconds(delta, bpm);
    if (offset < 0) {
      start -= secondsToBeats(offset, bpm);
      offset = 0;
    }
    const realDelta = start - clip.start;
    return { ...clip, start, offset, duration: clip.duration - beatsToSeconds(realDelta, bpm), fadeIn: Math.min(clip.fadeIn, clip.duration) };
  }
  return {
    ...clip,
    start,
    length: clip.length - delta,
    notes: clip.notes.map((n) => ({ ...n, start: n.start - delta })).filter((n) => n.start + n.length > 0 && n.start < clip.length - delta),
  };
}

/** Moves the clip's right edge to `newEnd`. */
export function trimEnd(clip: Clip, newEnd: Beat, bpm: number): Clip {
  const minLen = clip.kind === 'midi' ? 0.25 : secondsToBeats(0.02, bpm);
  const length = Math.max(minLen, newEnd - clip.start);
  if (clip.kind === 'audio') {
    const maxDuration = clip.buffer.duration - clip.offset;
    const duration = Math.min(maxDuration, beatsToSeconds(length, bpm));
    return { ...clip, duration, fadeOut: Math.min(clip.fadeOut, duration) };
  }
  return { ...clip, length, notes: clip.notes.filter((n) => n.start < length) };
}

// ---------------------------------------------------------------- playback events

export type PlaybackEvent =
  | { type: 'audio'; trackId: string; clip: AudioClip; at: Beat; offset: number; duration: number }
  | { type: 'note'; trackId: string; pitch: number; velocity: number; on: Beat; off: Beat };

/**
 * Everything that starts in [from, to). With `ongoing`, audio clips already
 * sounding at `from` start there mid-clip (play from the middle of a clip).
 * `until` cuts audio and note-offs at a beat (the loop end).
 */
export function collectEvents(project: Project, from: Beat, to: Beat, options: { ongoing?: boolean; until?: Beat } = {}): PlaybackEvent[] {
  const { bpm } = project;
  const events: PlaybackEvent[] = [];
  const until = options.until ?? Infinity;
  for (const track of project.tracks) {
    for (const clip of track.clips) {
      const end = clipEnd(clip, bpm);
      if (end <= from || clip.start >= to) continue;
      if (clip.kind === 'audio') {
        let at = clip.start;
        let offset = clip.offset;
        let duration = clip.duration;
        if (clip.start < from) {
          if (!options.ongoing) continue;
          const skipped = beatsToSeconds(from - clip.start, bpm);
          at = from;
          offset += skipped;
          duration -= skipped;
        }
        const clampedEnd = Math.min(end, until);
        duration = Math.min(duration, beatsToSeconds(clampedEnd - at, bpm));
        if (duration > 1e-4) events.push({ type: 'audio', trackId: track.id, clip, at, offset, duration });
      } else {
        for (const note of clip.notes) {
          const on = clip.start + note.start;
          if (on < from || on >= to || note.start >= clip.length) continue;
          const off = Math.min(on + note.length, end, until);
          if (off > on) events.push({ type: 'note', trackId: track.id, pitch: note.pitch, velocity: note.velocity, on, off });
        }
      }
    }
  }
  return events;
}
