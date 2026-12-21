import type { RecentProject } from '@shared/ipc';

/** Where a project lives: a folder path (Electron / memory) or a directory handle (browser). */
export interface ProjectLocation {
  path: string;
  name: string;
  handle?: FileSystemDirectoryHandleLike;
}

/** Storage back-end: Electron IPC, the browser's File System Access API, or memory (tests). */
export interface ProjectStorage {
  readonly kind: 'electron' | 'browser' | 'memory';
  chooseSaveLocation(suggestedName: string): Promise<ProjectLocation | null>;
  /** Opens a project (dialog when `path` is omitted). */
  open(path?: string): Promise<{ location: ProjectLocation; json: string } | null>;
  listAssets(location: ProjectLocation): Promise<string[]>;
  writeAsset(location: ProjectLocation, file: string, data: ArrayBuffer): Promise<void>;
  /** Writes project.json last (atomic on desktop) and prunes unreferenced audio. */
  writeProject(location: ProjectLocation, json: string, keepAssets: string[]): Promise<void>;
  readAsset(location: ProjectLocation, file: string): Promise<ArrayBuffer>;
  recent(): Promise<RecentProject[]>;
}

// ---------------------------------------------------------------- Electron

class ElectronStorage implements ProjectStorage {
  readonly kind = 'electron' as const;
  private get bridge() {
    return window.leffrel!.project;
  }
  async chooseSaveLocation(suggestedName: string) {
    const info = await this.bridge.saveAs(suggestedName);
    return info ? { path: info.path, name: info.name } : null;
  }
  async open(path?: string) {
    const loaded = await this.bridge.load(path);
    return loaded ? { location: { path: loaded.path, name: loaded.name }, json: loaded.json } : null;
  }
  listAssets(location: ProjectLocation) {
    return this.bridge.listAssets(location.path);
  }
  writeAsset(location: ProjectLocation, file: string, data: ArrayBuffer) {
    return this.bridge.writeAsset(location.path, file, data);
  }
  async writeProject(location: ProjectLocation, json: string, keepAssets: string[]) {
    await this.bridge.save(location.path, json, keepAssets);
  }
  readAsset(location: ProjectLocation, file: string) {
    return this.bridge.readAsset(location.path, file);
  }
  recent() {
    return this.bridge.getRecent();
  }
}

// ---------------------------------------------------------------- Browser (File System Access API)

/** The parts of the File System Access API this module uses (not in every TS lib yet). */
export interface FileSystemDirectoryHandleLike {
  readonly name: string;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<FileSystemDirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<{ getFile(): Promise<File>; createWritable(): Promise<{ write(data: BufferSource | string): Promise<void>; close(): Promise<void> }> }>;
  removeEntry(name: string): Promise<void>;
  keys(): AsyncIterableIterator<string>;
}
type DirectoryPicker = (options?: { mode?: 'read' | 'readwrite'; id?: string }) => Promise<FileSystemDirectoryHandleLike>;
const picker = (): DirectoryPicker | undefined => (window as unknown as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;

async function writeText(dir: FileSystemDirectoryHandleLike, name: string, data: BufferSource | string) {
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  await writable.write(data);
  await writable.close();
}

const ASSET_NAME = /^[0-9a-f]{16}-.*\.wav$/;

class BrowserStorage implements ProjectStorage {
  readonly kind = 'browser' as const;
  private readonly sessionRecent: (RecentProject & { handle: FileSystemDirectoryHandleLike })[] = [];

  static available(): boolean {
    return typeof picker() === 'function';
  }

  async chooseSaveLocation(suggestedName: string) {
    // The picker can't name a new folder, so the user picks a parent and the project folder is created in it.
    const parent = await picker()!({ mode: 'readwrite', id: 'leffrel-projects' }).catch(() => null);
    if (!parent) return null;
    const name = window.prompt('Project name', suggestedName)?.trim();
    if (!name) return null;
    const handle = await parent.getDirectoryHandle(name.replace(/[<>:"/\\|?*]/g, '_'), { create: true });
    return { path: `${parent.name}/${handle.name}`, name: handle.name, handle };
  }

  async open(path?: string) {
    let handle = path ? this.sessionRecent.find((r) => r.path === path)?.handle : undefined;
    handle ??= (await picker()!({ mode: 'readwrite', id: 'leffrel-projects' }).catch(() => null)) ?? undefined;
    if (!handle) return null;
    const file = await (await handle.getFileHandle('project.json')).getFile();
    const location = { path: path ?? handle.name, name: handle.name, handle };
    this.remember(location);
    return { location, json: await file.text() };
  }

  private remember(location: ProjectLocation) {
    const index = this.sessionRecent.findIndex((r) => r.path === location.path);
    if (index >= 0) this.sessionRecent.splice(index, 1);
    this.sessionRecent.unshift({ path: location.path, name: location.name, savedAt: Date.now(), handle: location.handle! });
  }

  private async audio(location: ProjectLocation) {
    return location.handle!.getDirectoryHandle('audio', { create: true });
  }

  async listAssets(location: ProjectLocation) {
    const names: string[] = [];
    for await (const name of (await this.audio(location)).keys()) if (ASSET_NAME.test(name)) names.push(name);
    return names;
  }

  async writeAsset(location: ProjectLocation, file: string, data: ArrayBuffer) {
    await writeText(await this.audio(location), file, data);
  }

  async writeProject(location: ProjectLocation, json: string, keepAssets: string[]) {
    await writeText(location.handle!, 'project.json', json);
    const keep = new Set(keepAssets);
    const audio = await this.audio(location);
    for (const name of await this.listAssets(location)) if (!keep.has(name)) await audio.removeEntry(name);
    this.remember(location);
  }

  async readAsset(location: ProjectLocation, file: string) {
    const handle = await (await this.audio(location)).getFileHandle(file);
    return (await handle.getFile()).arrayBuffer();
  }

  async recent() {
    return this.sessionRecent.map(({ path, name, savedAt }) => ({ path, name, savedAt }));
  }
}

// ---------------------------------------------------------------- Memory (tests, automation)

export class MemoryStorage implements ProjectStorage {
  readonly kind = 'memory' as const;
  readonly folders = new Map<string, { json: string | null; audio: Map<string, ArrayBuffer>; savedAt: number }>();
  /** Name the next chooseSaveLocation() returns (null = user cancelled). */
  nextSaveName: string | null = 'Memory Project';
  /** Path the next open() without a path returns. */
  nextOpenPath: string | null = null;

  async chooseSaveLocation() {
    if (!this.nextSaveName) return null;
    const path = `/memory/${this.nextSaveName}`;
    if (!this.folders.has(path)) this.folders.set(path, { json: null, audio: new Map(), savedAt: 0 });
    return { path, name: this.nextSaveName };
  }

  async open(path?: string) {
    const target = path ?? this.nextOpenPath;
    const folder = target ? this.folders.get(target) : undefined;
    if (!target || !folder?.json) return null;
    return { location: { path: target, name: target.split('/').pop()! }, json: folder.json };
  }

  private folder(location: ProjectLocation) {
    const folder = this.folders.get(location.path);
    if (!folder) throw new Error(`No folder ${location.path}`);
    return folder;
  }

  async listAssets(location: ProjectLocation) {
    return [...this.folder(location).audio.keys()];
  }

  async writeAsset(location: ProjectLocation, file: string, data: ArrayBuffer) {
    this.folder(location).audio.set(file, data.slice(0));
  }

  async writeProject(location: ProjectLocation, json: string, keepAssets: string[]) {
    const folder = this.folder(location);
    for (const file of keepAssets) if (!folder.audio.has(file)) throw new Error(`Missing asset ${file}`);
    folder.json = json;
    folder.savedAt = Date.now();
    const keep = new Set(keepAssets);
    for (const file of [...folder.audio.keys()]) if (!keep.has(file)) folder.audio.delete(file);
  }

  async readAsset(location: ProjectLocation, file: string) {
    const data = this.folder(location).audio.get(file);
    if (!data) throw new Error(`Missing asset ${file}`);
    return data.slice(0);
  }

  async recent() {
    return [...this.folders.entries()]
      .filter(([, f]) => f.json)
      .map(([path, f]) => ({ path, name: path.split('/').pop()!, savedAt: f.savedAt }))
      .sort((a, b) => b.savedAt - a.savedAt);
  }
}

/** The best storage for this environment, or null when the browser can't write folders. */
export function defaultStorage(): ProjectStorage | null {
  if (window.leffrel?.project) return new ElectronStorage();
  if (BrowserStorage.available()) return new BrowserStorage();
  return null;
}
