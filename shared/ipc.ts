/**
 * Contract between the Electron main process, the preload bridge and the
 * React renderer. Kept dependency-free so both TypeScript projects can
 * compile it.
 */

/** IPC channel names. A const enum so the sandboxed preload gets them inlined and needs no require(). */
export const enum IPC {
  openAudioFiles = 'fs:open-audio-files',
  registerPath = 'fs:register-path',
  readFile = 'fs:read-file',
  writeFile = 'fs:write-file',
  chooseDirectory = 'fs:choose-directory',
  saveFileDialog = 'fs:save-file-dialog',
  writeFilesToDirectory = 'fs:write-files-to-directory',
  revealInFolder = 'fs:reveal-in-folder',
  backendStatus = 'backend:status',
  backendRestart = 'backend:restart',
  backendStatusChanged = 'backend:status-changed',
  projectSave = 'project:save',
  projectSaveAs = 'project:saveAs',
  projectLoad = 'project:load',
  projectGetRecent = 'project:getRecent',
  projectListAssets = 'project:listAssets',
  projectWriteAsset = 'project:writeAsset',
  projectReadAsset = 'project:readAsset',
  projectSetDirty = 'project:setDirty',
  /** main → renderer: the window is closing with unsaved changes and the user chose Save. */
  projectSaveBeforeClose = 'project:saveBeforeClose',
  projectCloseConfirmed = 'project:closeConfirmed',
}

/** A project folder on disk: `<dir>/project.json` + `<dir>/audio/*.wav`. */
export interface ProjectLocationInfo {
  /** Absolute path of the project folder. */
  path: string;
  /** Folder name, used as the project name. */
  name: string;
}

export interface LoadedProjectFile extends ProjectLocationInfo {
  /** Contents of project.json. */
  json: string;
}

export interface RecentProject extends ProjectLocationInfo {
  savedAt: number;
}

export interface AudioFileRef {
  /** Absolute path on disk. */
  path: string;
  /** File name including extension. */
  name: string;
  /** Size in bytes. */
  size: number;
}

export interface FileFilter {
  name: string;
  extensions: string[];
}

export interface NamedBinary {
  name: string;
  data: ArrayBuffer;
}

export type BackendState = 'stopped' | 'starting' | 'ready' | 'error';

export interface BackendStatus {
  state: BackendState;
  /** Base URL of the FastAPI server, e.g. http://127.0.0.1:47321 */
  url: string | null;
  /** Compute device reported by the backend (cuda / mps / cpu). */
  device: string | null;
  message: string | null;
  /** Tail of the backend's stdout/stderr, newest last. */
  logTail: string[];
}

export interface LeffrelBridge {
  platform: string;
  fs: {
    openAudioFiles(options?: { multiple?: boolean; title?: string }): Promise<AudioFileRef[]>;
    /** Grants the renderer access to a file it received by drag and drop. Returns null for non-files. */
    registerDroppedFile(file: File): Promise<AudioFileRef | null>;
    readFile(path: string): Promise<ArrayBuffer>;
    writeFile(path: string, data: ArrayBuffer): Promise<void>;
    chooseDirectory(title?: string): Promise<string | null>;
    saveFileDialog(options: { defaultName: string; filters?: FileFilter[] }): Promise<string | null>;
    writeFilesToDirectory(directory: string, files: NamedBinary[]): Promise<string[]>;
    revealInFolder(path: string): Promise<void>;
  };
  project: {
    /** Folder dialog for a new project folder; returns null when cancelled. */
    saveAs(suggestedName: string): Promise<ProjectLocationInfo | null>;
    /** Writes project.json atomically and removes audio files no longer referenced. */
    save(dir: string, json: string, keepAssets: string[]): Promise<RecentProject>;
    /** Opens a project folder (dialog when `path` is omitted); null when cancelled. */
    load(path?: string): Promise<LoadedProjectFile | null>;
    getRecent(): Promise<RecentProject[]>;
    listAssets(dir: string): Promise<string[]>;
    writeAsset(dir: string, file: string, data: ArrayBuffer): Promise<void>;
    readAsset(dir: string, file: string): Promise<ArrayBuffer>;
    setDirty(dirty: boolean, title: string): Promise<void>;
    /** Called when the user chose "Save" in the close-window prompt. */
    onSaveBeforeClose(listener: () => void): () => void;
    confirmClose(): Promise<void>;
  };
  backend: {
    getStatus(): Promise<BackendStatus>;
    restart(): Promise<BackendStatus>;
    onStatus(listener: (status: BackendStatus) => void): () => void;
  };
}

export const AUDIO_EXTENSIONS = ['wav', 'flac', 'mp3', 'aif', 'aiff', 'ogg', 'm4a'] as const;
