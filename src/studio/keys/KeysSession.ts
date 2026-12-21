import { analyzer } from '@/engine/analysis/analyzer';
import { AudioEngine } from '@/engine/AudioEngine';
import type { DeckIndex } from '@/engine/types';
import { storeAudioAsset } from '@/project/projectStore';
import { notify } from '@/store/appStore';
import { loadItemToDeck } from '@/store/controlRouter';
import { useDawStore } from '@/store/dawStore';
import { useKeysStore, type KeysTake } from '@/store/keysStore';
import { newId, useLibraryStore, type LibraryItem } from '@/store/libraryStore';
import { defaultMixer, emptyProject, uid, type MidiClip, type Project } from '../model';
import { renderProject } from '../render';
import { StudioEngine } from '../StudioEngine';
import { bakeTake, mergeIntoClip, overlappingClip, quantizeNotes, takeRange, toClipNotes, type TakeEvent } from './capture';
import { KeysRack, type PerformanceEvent } from './KeysRack';

/**
 * Capture and bounce for the Keys studio:
 *   MIDI capture  → notes (sustain baked in, optional quantize) into a DAW
 *                   keys track, as a new clip or overdubbed into the clip
 *                   under the take
 *   audio capture → the post-FX keys output, sample-accurate, as a DAW
 *                   audio clip at the beat it started
 *   bounce        → the selected DAW clips or the last take rendered offline
 *                   through the patch + Piano FX into a WAV in the project's
 *                   audio/ folder, the library and one-click destinations
 */

type Mode = 'midi' | 'audio';

interface Session {
  mode: Mode;
  startedTransport: boolean;
  events: TakeEvent[];
  off: () => void;
  startTime: number;
}

let session: Session | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const captureMode = (): Mode | null => session?.mode ?? null;

export function onCaptureChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The keys track captures go to: the remembered one, else a new track with the current patch and FX. */
export function ensureCaptureTrack(): string {
  const keys = useKeysStore.getState();
  const daw = useDawStore.getState();
  const existing = daw.project.tracks.find((t) => t.id === keys.captureTrackId && t.instrument?.type === 'keys');
  if (existing) return existing.id;
  const id = daw.addTrack('keys', { name: keys.patch.name || 'Keys', patch: keys.patch, inserts: keys.chain });
  keys.set({ captureTrackId: id });
  return id;
}

/** Writes the studio's current patch and FX onto the capture track (keeps the DAW take sounding like the studio). */
export function syncCaptureTrack(trackId: string): void {
  const keys = useKeysStore.getState();
  const daw = useDawStore.getState();
  daw.setInstrument(trackId, { type: 'keys', patch: keys.patch });
  daw.patchMixer(trackId, { inserts: keys.chain.map((e) => ({ ...e, params: { ...e.params } })) });
}

export async function startCapture(mode: Mode): Promise<void> {
  if (session) return;
  await KeysRack.init();
  const audio = AudioEngine.get();
  await audio.resume();
  const startedTransport = !StudioEngine.playing;
  if (startedTransport) await StudioEngine.play();
  const events: TakeEvent[] = [];
  const toBeat = (time: number) => StudioEngine.beatAtTime(time);
  const startTime = Math.max(audio.ctx.currentTime, StudioEngine.playing ? audio.ctx.currentTime : 0);
  if (mode === 'midi' && KeysRack.engine?.sustainDown) events.push({ kind: 'pedal', down: true, beat: toBeat(startTime) });
  const off = KeysRack.onPerformance((e: PerformanceEvent) => {
    if (!session) return;
    const beat = toBeat(e.time);
    if (e.kind === 'pedal') events.push({ kind: 'pedal', down: e.down, beat });
    else if (e.on) events.push({ kind: 'on', pitch: e.pitch, velocity: e.velocity, beat });
    else events.push({ kind: 'off', pitch: e.pitch, beat });
  });
  if (mode === 'audio') KeysRack.startRecording(startTime);
  session = { mode, startedTransport, events, off, startTime };
  emit();
}

export async function stopCapture(): Promise<void> {
  const s = session;
  if (!s) return;
  session = null;
  s.off();
  const ctx = AudioEngine.get().ctx;
  const endTime = ctx.currentTime;
  const endBeat = StudioEngine.beatAtTime(endTime);
  const loop = useDawStore.getState().project.loop;
  try {
    if (s.mode === 'midi') finishMidi(s.events, endBeat, loop.enabled ? loop.end : undefined);
    else await finishAudio(endTime);
  } finally {
    if (s.startedTransport) StudioEngine.stop();
    emit();
  }
}

function finishMidi(events: TakeEvent[], endBeat: number, loopEnd: number | undefined): void {
  const keys = useKeysStore.getState();
  let notes = bakeTake(events, endBeat, loopEnd);
  if (notes.length === 0) {
    notify('info', 'Nothing was played — no take recorded');
    return;
  }
  if (keys.capture.quantize) notes = quantizeNotes(notes, keys.capture.grid);
  const daw = useDawStore.getState();
  const bpb = daw.project.beatsPerBar;
  const range = takeRange(notes, bpb);
  const trackId = ensureCaptureTrack();
  syncCaptureTrack(trackId);
  const track = useDawStore.getState().project.tracks.find((t) => t.id === trackId)!;
  const index = keys.capture.overdub ? overlappingClip(track.clips, range.start, range.end) : -1;
  if (index >= 0) {
    const merged = mergeIntoClip(track.clips[index] as MidiClip, notes, bpb);
    useDawStore.getState().replaceClip(trackId, merged);
    notify('success', `Overdubbed ${notes.length} notes into “${merged.name}”`);
  } else {
    useDawStore.getState().addMidiClip(trackId, range.start, range.end - range.start, toClipNotes(notes, range.start), 'Keys take');
    notify('success', `Recorded ${notes.length} notes onto ${track.name}`);
  }
  const take: KeysTake = { notes: toClipNotes(notes, range.start), startBeat: range.start, lengthBeats: range.end - range.start, bpm: daw.project.bpm };
  keys.set({ lastTake: take });
}

async function finishAudio(endTime: number): Promise<void> {
  const result = await KeysRack.stopRecording(endTime);
  if (!result) {
    notify('info', 'Nothing was recorded');
    return;
  }
  const beat = Math.max(0, StudioEngine.playing ? StudioEngine.beatAtTime(result.startTime) : 0);
  const daw = useDawStore.getState();
  const waveform = await analyzer.waveform(result.buffer, false);
  await daw.addAudioClip(null, result.buffer, `${useKeysStore.getState().patch.name} audio`, beat, waveform);
  notify('success', `Recorded ${result.buffer.duration.toFixed(1)} s of keys audio into the DAW`);
}

// ---------------------------------------------------------------- bounce

export interface BounceResult {
  buffer: AudioBuffer;
  name: string;
  startBeat: number;
  item: LibraryItem;
  file: string | null;
}

/** A one-track project that plays `notes` through the patch and FX chain. */
export function takeProject(take: KeysTake): Project {
  const keys = useKeysStore.getState();
  const base = emptyProject();
  return {
    ...base,
    bpm: take.bpm,
    tracks: [
      {
        id: 'keys-bounce',
        name: keys.patch.name,
        color: '#fff',
        kind: 'instrument',
        instrument: { type: 'keys', patch: keys.patch },
        clips: [{ kind: 'midi', id: uid('clip'), name: 'Take', start: 0, length: take.lengthBeats, notes: take.notes }],
        mixer: { ...defaultMixer(), inserts: keys.chain },
        armed: false,
      },
    ],
  };
}

/** The selected DAW MIDI clips on keys tracks, as a project holding only them. */
export function selectionProject(): { project: Project; from: number; to: number } | null {
  const daw = useDawStore.getState();
  const ids = new Set(daw.selectedClipIds);
  const tracks = daw.project.tracks
    .filter((t) => t.instrument?.type === 'keys')
    .map((t) => ({ ...t, clips: t.clips.filter((c) => ids.has(c.id) && c.kind === 'midi') }))
    .filter((t) => t.clips.length > 0);
  if (tracks.length === 0) return null;
  const clips = tracks.flatMap((t) => t.clips) as MidiClip[];
  const from = Math.min(...clips.map((c) => c.start));
  const to = Math.max(...clips.map((c) => c.start + c.length));
  return { project: { ...daw.project, tracks }, from, to };
}

export async function bounce(): Promise<BounceResult | null> {
  const keys = useKeysStore.getState();
  const sampleRate = AudioEngine.get().ctx.sampleRate;
  const tail = keys.bounce.tail ? 4 : 0;
  let project: Project;
  let from: number;
  let to: number;
  if (keys.bounce.source === 'selection') {
    const selection = selectionProject();
    if (!selection) {
      notify('error', 'Select one or more MIDI clips on a Keys track in the DAW first');
      return null;
    }
    ({ project, from, to } = selection);
  } else {
    if (!keys.lastTake) {
      notify('error', 'Record a MIDI take first (or bounce a DAW selection)');
      return null;
    }
    project = takeProject(keys.lastTake);
    from = 0;
    to = keys.lastTake.lengthBeats;
  }
  const buffer = await renderProject(project, { from, to, tail, returns: keys.bounce.source === 'selection', sampleRate, limiter: true });
  const bpm = Math.round(project.bpm * 10) / 10;
  const bars = Math.round(((to - from) / project.beatsPerBar) * 10) / 10;
  const name = `${keys.patch.name} ${bars} bar${bars === 1 ? '' : 's'} ${bpm} BPM`;
  const file = await storeAudioAsset(buffer, name).catch(() => null);
  const item = useLibraryStore.getState().add({ id: newId('keys'), kind: 'track', title: name, artist: 'Leffrel Keys', stems: [{ name: 'mix', buffer }] });
  notify('success', file ? `Bounced to audio/${file} and the library` : 'Bounced to the library (written to audio/ when the project is saved)');
  return { buffer, name, startBeat: keys.bounce.source === 'selection' ? from : (keys.lastTake?.startBeat ?? 0), item, file };
}

// ---------------------------------------------------------------- quick send

export async function sendToDaw(result: BounceResult): Promise<void> {
  const waveform = await analyzer.waveform(result.buffer, false);
  await useDawStore.getState().addAudioClip(null, result.buffer, result.name, result.startBeat, waveform);
  notify('success', 'Added the bounce to a new DAW audio track');
}

export function sendToSampler(result: BounceResult, slot: number): void {
  AudioEngine.get().sampler.load(slot, { name: result.name, buffer: result.buffer });
  notify('success', `Loaded the bounce on DJ sampler slot ${slot + 1}`);
}

export async function sendToDeck(result: BounceResult, deck: number): Promise<void> {
  await loadItemToDeck(deck as DeckIndex, result.item);
}
