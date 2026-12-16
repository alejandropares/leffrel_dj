import { describe, expect, it } from 'vitest';
import { patternToNotes, resizePattern, starterPattern, stepTime } from '@/studio/drums/pattern';
import { detectOnsets } from '@/studio/drums/slicer';
import {
  clipEnd,
  collectEvents,
  dbToFader,
  defaultMixer,
  emptyProject,
  faderToDb,
  formatPosition,
  isAudible,
  projectEnd,
  snap,
  splitClip,
  trimEnd,
  trimStart,
  type AudioClip,
  type MidiClip,
  type Project,
  type Track,
} from '@/studio/model';
import { keyToPitch, parseNoteMessage } from '@/studio/NoteInput';
import { unisonDetune, unisonPan, VoiceAllocator } from '@/studio/synth/params';
import { SYNTH_PRESETS } from '@/studio/synth/presets';
import { windows, wrapBeat } from '@/studio/StudioEngine';

const fakeBuffer = (seconds: number) => ({ duration: seconds, length: Math.round(seconds * 48000), sampleRate: 48000, numberOfChannels: 2 }) as unknown as AudioBuffer;
const waveform = { binsPerSecond: 1, low: new Float32Array(), mid: new Float32Array(), high: new Float32Array(), peak: new Float32Array() };

const audioClip = (start: number, seconds: number, patch: Partial<AudioClip> = {}): AudioClip => ({
  kind: 'audio', id: `a${start}`, name: 'clip', start, buffer: fakeBuffer(seconds), waveform, offset: 0, duration: seconds, gain: 1, fadeIn: 0, fadeOut: 0, ...patch,
});
const midiClip = (start: number, length: number, notes: [number, number, number][]): MidiClip => ({
  kind: 'midi', id: `m${start}`, name: 'midi', start, length, notes: notes.map(([pitch, s, l], i) => ({ id: `n${i}`, pitch, start: s, length: l, velocity: 100 })),
});
const track = (id: string, clips: (AudioClip | MidiClip)[], kind: Track['kind'] = 'audio'): Track => ({ id, name: id, color: '#fff', kind, clips, mixer: defaultMixer(), armed: false });
const project = (tracks: Track[], bpm = 120): Project => ({ ...emptyProject(), bpm, tracks });

describe('project model', () => {
  it('converts between beats and audio time', () => {
    // 2 s of audio at 120 BPM = 4 beats
    expect(clipEnd(audioClip(4, 2), 120)).toBe(8);
    expect(projectEnd(project([track('t', [audioClip(4, 2.2)])]))).toBe(12); // rounded up to a bar
    expect(formatPosition(0)).toBe('1.1.1');
    expect(formatPosition(5.5)).toBe('2.2.3');
    expect(snap(1.37, 0.25)).toBe(1.25);
    expect(snap(1.37, 0)).toBe(1.37);
  });

  it('maps fader travel to dB with 0 dB at about 70 %', () => {
    expect(faderToDb(1)).toBeCloseTo(6);
    expect(faderToDb(dbToFader(0))).toBeCloseTo(0);
    expect(dbToFader(0)).toBeCloseTo(0.708, 2);
    expect(faderToDb(0)).toBe(-Infinity);
  });

  it('applies mute and solo', () => {
    const a = track('a', []);
    const b = { ...track('b', []), mixer: { ...defaultMixer(), soloed: true } };
    const c = { ...track('c', []), mixer: { ...defaultMixer(), muted: true } };
    expect([a, b, c].map((t) => isAudible(t, [a, b, c]))).toEqual([false, true, false]);
    expect([a, c].map((t) => isAudible(t, [a, c]))).toEqual([true, false]);
  });

  it('splits audio clips keeping the audio in place', () => {
    const [left, right] = splitClip(audioClip(2, 4, { fadeOut: 0.5 }), 4, 120) as [AudioClip, AudioClip];
    expect([left.start, left.duration, left.offset]).toEqual([2, 1, 0]);
    expect([right.start, right.duration, right.offset]).toEqual([4, 3, 1]);
    expect(right.fadeOut).toBe(0.5);
    expect(splitClip(audioClip(2, 4), 2, 120)).toBeNull();
  });

  it('splits MIDI clips, shortening notes that cross the cut', () => {
    const [left, right] = splitClip(midiClip(0, 8, [[60, 0, 1], [62, 3, 2], [64, 5, 1]]), 4, 120) as [MidiClip, MidiClip];
    expect(left.notes.map((n) => [n.pitch, n.start, n.length])).toEqual([[60, 0, 1], [62, 3, 1]]);
    expect(right.notes.map((n) => [n.pitch, n.start, n.length])).toEqual([[64, 1, 1]]);
    expect([right.start, right.length]).toEqual([4, 4]);
  });

  it('trims edges without moving the content', () => {
    const t = trimStart(audioClip(4, 4, { offset: 1, duration: 3 }), 5, 120) as AudioClip;
    expect([t.start, t.offset, t.duration]).toEqual([5, 1.5, 2.5]);
    // Can't reveal audio before the buffer start
    const early = trimStart(audioClip(4, 4), 2, 120) as AudioClip;
    expect([early.start, early.offset]).toEqual([4, 0]);
    // Can't extend past the end of the buffer
    expect((trimEnd(audioClip(0, 4), 100, 120) as AudioClip).duration).toBe(4);
    const m = trimStart(midiClip(0, 8, [[60, 0, 1], [62, 3, 1]]), 2, 120) as MidiClip;
    expect(m.notes.map((n) => n.start)).toEqual([1]);
  });
});

describe('playback events', () => {
  const p = project([track('a', [audioClip(0, 4)]), track('s', [midiClip(4, 4, [[60, 0, 1], [64, 3.5, 2]])], 'instrument')]);

  it('collects clips and notes starting in the window', () => {
    const events = collectEvents(p, 0, 16);
    expect(events.map((e) => (e.type === 'audio' ? ['audio', e.at, e.duration] : ['note', e.pitch, e.on, e.off]))).toEqual([
      ['audio', 0, 4],
      ['note', 60, 4, 5],
      ['note', 64, 7.5, 8], // cut at the clip end
    ]);
  });

  it('starts an audio clip mid-way when playback starts inside it', () => {
    expect(collectEvents(p, 2, 3)).toEqual([]);
    const [e] = collectEvents(p, 2, 3, { ongoing: true });
    expect(e).toMatchObject({ type: 'audio', at: 2, offset: 1, duration: 3 });
  });

  it('cuts audio and note-offs at the loop end', () => {
    const events = collectEvents(p, 0, 6, { until: 6 });
    expect(events.find((e) => e.type === 'audio')).toMatchObject({ duration: 3 });
    const long = collectEvents(project([track('s', [midiClip(0, 8, [[60, 4, 4]])], 'instrument')]), 0, 6, { until: 6 });
    expect(long[0]).toMatchObject({ on: 4, off: 6 });
  });

  it('wraps the playhead and splits scheduling windows at the loop end', () => {
    const loop = { start: 4, end: 8 };
    expect(wrapBeat(6, 1, loop)).toBe(7);
    expect(wrapBeat(6, 2, loop)).toBe(4);
    expect(wrapBeat(6, 7, loop)).toBe(5);
    expect(wrapBeat(10, 3, loop)).toBe(13); // started after the loop: no wrap
    expect(windows(6, 0, 3, loop)).toEqual([
      { e: 0, from: 6, to: 8, ongoing: true },
      { e: 2, from: 4, to: 5, ongoing: true },
    ]);
    expect(windows(0, 1, 2, null)).toEqual([{ e: 1, from: 1, to: 2, ongoing: false }]);
  });
});

describe('synth', () => {
  it('steals the oldest voice when polyphony runs out, released voices first', () => {
    const v = new VoiceAllocator(2);
    const a = v.noteOn(60);
    const b = v.noteOn(64);
    expect(a.stop).toEqual([]);
    const c = v.noteOn(67);
    expect(c.stop).toEqual([a.id]);
    v.noteOff(67);
    const d = v.noteOn(72);
    expect(d.stop).toEqual([c.id]); // released before held
    expect(v.held()).toEqual([b.id, d.id]);
  });

  it('retriggering a held pitch replaces its voice', () => {
    const v = new VoiceAllocator(8);
    const a = v.noteOn(60);
    expect(v.noteOn(60).stop).toEqual([a.id]);
    expect(v.size).toBe(1);
  });

  it('spreads unison symmetrically', () => {
    expect([0, 1, 2].map((i) => unisonDetune(i, 3, 20))).toEqual([-20, 0, 20]);
    expect([0, 1, 2].map((i) => unisonPan(i, 3, 0.5))).toEqual([-0.5, 0, 0.5]);
    expect(unisonDetune(0, 1, 20)).toBe(0);
  });

  it('ships presets that are complete and valid', () => {
    expect(SYNTH_PRESETS.length).toBeGreaterThanOrEqual(8);
    for (const preset of SYNTH_PRESETS) {
      const p = preset.params;
      expect(p.unison.voices).toBeGreaterThanOrEqual(1);
      expect(p.unison.voices).toBeLessThanOrEqual(7);
      expect(p.filter.cutoff).toBeGreaterThan(20);
      expect([12, 24]).toContain(p.filter.slope);
      expect(p.ampEnv.sustain).toBeLessThanOrEqual(1);
    }
  });
});

describe('drum patterns', () => {
  it('turns steps into notes with swing on the off-beats', () => {
    expect(stepTime(0, 0.5)).toBe(0);
    expect(stepTime(1, 0.5)).toBe(0.375);
    const notes = patternToNotes(starterPattern(), 2);
    const kicks = notes.filter((n) => n.pitch === 36).map((n) => n.start);
    expect(kicks).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(notes.every((n) => n.velocity > 0 && n.length > 0)).toBe(true);
  });

  it('resizes 16 → 32 steps by repeating the bar', () => {
    const p = resizePattern(starterPattern(), 32);
    expect(p.grid[0]!.slice(16)).toEqual(p.grid[0]!.slice(0, 16));
  });
});

describe('transient slicing', () => {
  it('finds hits in a click train', () => {
    const sr = 44100;
    const data = new Float32Array(sr * 2);
    const hits = [0.1, 0.5, 0.75, 1.3];
    for (const t of hits) {
      const start = Math.round(t * sr);
      for (let i = 0; i < 2000; i++) data[start + i] = Math.sin(i * 0.3) * Math.exp(-i / 300);
    }
    const onsets = detectOnsets(data, sr);
    expect(onsets.length).toBe(hits.length);
    onsets.forEach((o, i) => expect(Math.abs(o - hits[i]!)).toBeLessThan(0.02));
    expect(detectOnsets(data, sr, { maxSlices: 2 }).length).toBe(2);
  });
});

describe('note input', () => {
  it('maps the computer keyboard to notes', () => {
    expect(keyToPitch('KeyA', 4)).toBe(60);
    expect(keyToPitch('KeyW', 4)).toBe(61);
    expect(keyToPitch('KeyK', 3)).toBe(60);
    expect(keyToPitch('KeyQ', 4)).toBeNull();
  });

  it('parses MIDI note messages; note-on velocity 0 is a release', () => {
    expect(parseNoteMessage([0x90, 60, 100])).toEqual({ pitch: 60, velocity: 100, on: true, channel: 0 });
    expect(parseNoteMessage([0x91, 60, 0])).toMatchObject({ on: false, channel: 1 });
    expect(parseNoteMessage([0x80, 60, 64])).toMatchObject({ on: false });
    expect(parseNoteMessage([0xb0, 7, 100])).toBeNull();
  });
});
