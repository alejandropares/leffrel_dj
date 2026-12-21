import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * On-disk layout of a project (plain Node, no Electron, so it is unit-testable):
 *
 *   <Project Name>/
 *     project.json      full serialized state
 *     audio/            every referenced audio asset as an uncompressed .wav
 *       <hash>-<name>.wav
 */

export const PROJECT_FILE = 'project.json';
export const AUDIO_DIR = 'audio';
export const PROJECT_FORMAT = 'leffrel-project';

/** Asset file names are content-addressed: 16 hex digits, a dash, a readable name, .wav. */
const ASSET_NAME = /^[0-9a-f]{16}-[A-Za-z0-9 _.\-()]{0,80}\.wav$/;

export function isAssetFileName(file: string): boolean {
  return ASSET_NAME.test(file) && path.basename(file) === file;
}

function assetPath(dir: string, file: string): string {
  if (!isAssetFileName(file)) throw new Error(`Invalid asset file name: ${file}`);
  return path.join(dir, AUDIO_DIR, file);
}

/** Accepts a project folder or its project.json and returns the folder. */
export async function resolveProjectDir(selected: string): Promise<string> {
  const stat = await fs.stat(selected);
  const dir = stat.isDirectory() ? selected : path.dirname(selected);
  if (!stat.isDirectory() && path.basename(selected) !== PROJECT_FILE) throw new Error('Choose a project folder or its project.json');
  await fs.access(path.join(dir, PROJECT_FILE)).catch(() => {
    throw new Error(`${path.basename(dir)} is not a Leffrel project (no ${PROJECT_FILE})`);
  });
  return dir;
}

export async function listAssets(dir: string): Promise<string[]> {
  const entries = await fs.readdir(path.join(dir, AUDIO_DIR)).catch(() => [] as string[]);
  return entries.filter(isAssetFileName);
}

export async function writeAsset(dir: string, file: string, data: ArrayBuffer | Uint8Array): Promise<void> {
  const target = assetPath(dir, file);
  await fs.mkdir(path.dirname(target), { recursive: true });
  // Write next to the target and rename, so a crash never leaves a half-written asset under its final name.
  const temp = `${target}.partial`;
  await fs.writeFile(temp, data instanceof Uint8Array ? data : new Uint8Array(data));
  await fs.rename(temp, target);
}

export async function readAsset(dir: string, file: string): Promise<Uint8Array> {
  return fs.readFile(assetPath(dir, file));
}

/**
 * Writes project.json atomically (temp file + rename) after checking it is
 * a project document, then deletes asset files that are no longer
 * referenced (only files with the asset naming pattern are ever touched).
 */
export async function writeProjectJson(dir: string, json: string, keepAssets: string[]): Promise<void> {
  const parsed = JSON.parse(json) as { format?: string };
  if (parsed.format !== PROJECT_FORMAT) throw new Error('Refusing to write: not a Leffrel project document');
  for (const file of keepAssets) {
    if (!isAssetFileName(file)) throw new Error(`Invalid asset file name: ${file}`);
    await fs.access(path.join(dir, AUDIO_DIR, file)).catch(() => {
      throw new Error(`Missing asset ${file}: it must be written before project.json`);
    });
  }
  await fs.mkdir(dir, { recursive: true });
  const target = path.join(dir, PROJECT_FILE);
  const temp = path.join(dir, `.${PROJECT_FILE}.saving`);
  await fs.writeFile(temp, json, 'utf8');
  await fs.rename(temp, target);
  const keep = new Set(keepAssets);
  for (const file of await listAssets(dir)) {
    if (!keep.has(file)) await fs.rm(path.join(dir, AUDIO_DIR, file), { force: true });
  }
}

export async function readProjectJson(dir: string): Promise<string> {
  const json = await fs.readFile(path.join(dir, PROJECT_FILE), 'utf8');
  const parsed = JSON.parse(json) as { format?: string };
  if (parsed.format !== PROJECT_FORMAT) throw new Error('project.json is not a Leffrel project');
  return json;
}

/** Picks a folder name that doesn't exist yet: "Name", "Name 2", "Name 3"… */
export async function uniqueFolder(parent: string, name: string): Promise<string> {
  const base = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').trim() || 'Untitled';
  for (let i = 1; i < 1000; i++) {
    const candidate = path.join(parent, i === 1 ? base : `${base} ${i}`);
    const exists = await fs.stat(candidate).then(
      () => true,
      () => false,
    );
    if (!exists) return candidate;
  }
  throw new Error('Could not find a free folder name');
}

export interface RecentEntry {
  path: string;
  name: string;
  savedAt: number;
}

/** Most-recently-used projects, kept in a small JSON file in the app's data folder. */
export class RecentProjects {
  constructor(
    private readonly file: string,
    private readonly limit = 10,
  ) {}

  private async read(): Promise<RecentEntry[]> {
    try {
      const data = JSON.parse(await fs.readFile(this.file, 'utf8')) as RecentEntry[];
      return Array.isArray(data) ? data.filter((e) => typeof e?.path === 'string') : [];
    } catch {
      return [];
    }
  }

  /** Entries whose project.json still exists, newest first. */
  async list(): Promise<RecentEntry[]> {
    const entries = await this.read();
    const alive: RecentEntry[] = [];
    for (const entry of entries) {
      const exists = await fs.access(path.join(entry.path, PROJECT_FILE)).then(
        () => true,
        () => false,
      );
      if (exists) alive.push(entry);
    }
    return alive.sort((a, b) => b.savedAt - a.savedAt);
  }

  async add(dir: string, savedAt = Date.now()): Promise<RecentEntry> {
    const entry = { path: dir, name: path.basename(dir), savedAt };
    const entries = (await this.read()).filter((e) => path.resolve(e.path) !== path.resolve(dir));
    const next = [entry, ...entries].slice(0, this.limit);
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(this.file, JSON.stringify(next, null, 2), 'utf8');
    return entry;
  }
}
