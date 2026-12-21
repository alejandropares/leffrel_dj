/**
 * User multisample sets (WAV-backed piano presets). A set is a folder or
 * selection of files whose names carry the note and, optionally, the
 * dynamic: "Piano C4 mf.wav", "Grand_A#2_v3.wav", "Rhodes-060-vel100.wav".
 * A patch that references a set plays it; if the set isn't loaded (files
 * not present) the patch falls back to its procedural model, so every
 * preset is always playable.
 */

export interface SampleZone {
  /** MIDI note the sample was recorded at. */
  root: number;
  /** Representative velocity of the layer (1..127). */
  velocity: number;
  buffer: AudioBuffer;
  file: string;
}

export interface SampleSet {
  id: string;
  name: string;
  zones: SampleZone[];
}

const NOTE_INDEX: Record<string, number> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };
const DYNAMICS: Record<string, number> = { ppp: 16, pp: 33, p: 49, mp: 64, mf: 80, f: 96, ff: 112, fff: 127, soft: 40, med: 80, medium: 80, hard: 112, loud: 120 };

/** Note and velocity from a sample file name, or null when no note can be found. */
export function parseSampleName(fileName: string): { midi: number; velocity: number | null } | null {
  const stem = fileName.replace(/\.[a-z0-9]{2,5}$/i, '');
  const tokens = stem.split(/[\s_\-.()[\]]+/).filter(Boolean);
  let midi: number | null = null;
  let velocity: number | null = null;
  for (const token of tokens) {
    const lower = token.toLowerCase();
    const note = /^([a-g])([#b]|sharp|flat)?(-?\d)$/i.exec(token);
    if (note && midi === null) {
      const accidental = note[2]?.toLowerCase();
      const shift = accidental === '#' || accidental === 'sharp' ? 1 : accidental === 'b' || accidental === 'flat' ? -1 : 0;
      midi = 12 * (Number(note[3]) + 1) + NOTE_INDEX[note[1]!.toLowerCase()]! + shift;
      continue;
    }
    const v = /^(?:v|vel|velocity)(\d{1,3})$/i.exec(token);
    if (v) {
      const n = Number(v[1]);
      // v1..v16 style layer numbers vs. raw 0..127 velocities.
      velocity = n <= 16 ? Math.round((n / 16) * 127) : Math.min(127, n);
      continue;
    }
    if (lower in DYNAMICS) {
      velocity = DYNAMICS[lower]!;
      continue;
    }
    if (/^\d{2,3}$/.test(token) && midi === null) {
      const n = Number(token);
      if (n >= 12 && n <= 120) midi = n;
    }
  }
  if (midi === null || midi < 0 || midi > 127) return null;
  return { midi, velocity };
}

/**
 * Picks the zone for a note: the nearest root (preferring the one below on a
 * tie, which transposes up and sounds more natural), then the velocity layer
 * closest to the played velocity among that root's layers.
 */
export function pickZone<T extends { root: number; velocity: number }>(zones: readonly T[], midi: number, velocity: number): T | null {
  if (zones.length === 0) return null;
  let bestRoot = zones[0]!.root;
  for (const z of zones) {
    const d = Math.abs(z.root - midi);
    const best = Math.abs(bestRoot - midi);
    if (d < best || (d === best && z.root < bestRoot)) bestRoot = z.root;
  }
  let pick: T | null = null;
  for (const z of zones) {
    if (z.root !== bestRoot) continue;
    if (!pick || Math.abs(z.velocity - velocity) < Math.abs(pick.velocity - velocity)) pick = z;
  }
  return pick;
}

/** Builds a set from decoded files; files without a recognizable note are skipped (and returned). */
export function buildSampleSet(id: string, name: string, files: { name: string; buffer: AudioBuffer }[]): { set: SampleSet; skipped: string[] } {
  const zones: SampleZone[] = [];
  const skipped: string[] = [];
  for (const file of files) {
    const parsed = parseSampleName(file.name);
    if (!parsed) {
      skipped.push(file.name);
      continue;
    }
    zones.push({ root: parsed.midi, velocity: parsed.velocity ?? 96, buffer: file.buffer, file: file.name });
  }
  zones.sort((a, b) => a.root - b.root || a.velocity - b.velocity);
  return { set: { id, name, zones }, skipped };
}

// ---------------------------------------------------------------- registry

const sets = new Map<string, SampleSet>();
const listeners = new Set<() => void>();

export function registerSampleSet(set: SampleSet): void {
  sets.set(set.id, set);
  listeners.forEach((l) => l());
}

export function removeSampleSet(id: string): void {
  sets.delete(id);
  listeners.forEach((l) => l());
}

export const getSampleSet = (id: string | null | undefined): SampleSet | undefined => (id ? sets.get(id) : undefined);
export const listSampleSets = (): SampleSet[] => [...sets.values()];

export function clearSampleSets(): void {
  sets.clear();
  listeners.forEach((l) => l());
}

export function onSampleSetsChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
