import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AUDIO_EXTENSIONS, IPC, type AudioFileRef, type FileFilter, type LoadedProjectFile, type NamedBinary, type ProjectLocationInfo } from '../shared/ipc';
import { FileAccessPolicy, safeFileName } from './fileAccess';
import { listAssets, readAsset, readProjectJson, RecentProjects, resolveProjectDir, uniqueFolder, writeAsset, writeProjectJson } from './projectFiles';
import type { PythonBackend } from './pythonBackend';

function toArrayBuffer(buffer: Buffer): ArrayBuffer {
  const out = new ArrayBuffer(buffer.byteLength);
  new Uint8Array(out).set(buffer);
  return out;
}

async function describe(filePath: string): Promise<AudioFileRef> {
  const stat = await fs.stat(filePath);
  return { path: filePath, name: path.basename(filePath), size: stat.size };
}

/** Per-window unsaved-changes state, used by the close guard in main.ts. */
export const dirtyWindows = new WeakMap<Electron.WebContents, boolean>();

export function registerIpcHandlers(policy: FileAccessPolicy, backend: PythonBackend, recent: RecentProjects): void {
  const windowFor = (sender: Electron.WebContents) => BrowserWindow.fromWebContents(sender) ?? undefined;

  ipcMain.handle(IPC.openAudioFiles, async (event, options?: { multiple?: boolean; title?: string }) => {
    const win = windowFor(event.sender);
    const dialogOptions: Electron.OpenDialogOptions = {
      title: options?.title ?? 'Import audio',
      properties: options?.multiple ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: [{ name: 'Audio', extensions: [...AUDIO_EXTENSIONS] }],
    };
    const result = win ? await dialog.showOpenDialog(win, dialogOptions) : await dialog.showOpenDialog(dialogOptions);
    if (result.canceled) return [];
    result.filePaths.forEach((p) => policy.allowRead(p));
    return Promise.all(result.filePaths.map(describe));
  });

  ipcMain.handle(IPC.registerPath, async (_event, filePath: string) => {
    // Only reached through webUtils.getPathForFile in the preload, i.e. a real drop.
    const ext = path.extname(filePath).slice(1).toLowerCase();
    if (!(AUDIO_EXTENSIONS as readonly string[]).includes(ext)) return null;
    const stat = await fs.stat(filePath).catch(() => null);
    if (!stat?.isFile()) return null;
    policy.allowRead(filePath);
    return describe(filePath);
  });

  ipcMain.handle(IPC.readFile, async (_event, filePath: string) => {
    if (!policy.canRead(filePath)) throw new Error(`Read access denied: ${filePath}`);
    return toArrayBuffer(await fs.readFile(filePath));
  });

  ipcMain.handle(IPC.writeFile, async (_event, filePath: string, data: ArrayBuffer) => {
    if (!policy.canWrite(filePath)) throw new Error(`Write access denied: ${filePath}`);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, Buffer.from(data));
  });

  ipcMain.handle(IPC.chooseDirectory, async (event, title?: string) => {
    const win = windowFor(event.sender);
    const options: Electron.OpenDialogOptions = {
      title: title ?? 'Choose folder',
      properties: ['openDirectory', 'createDirectory'],
    };
    const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    if (result.canceled || result.filePaths.length === 0) return null;
    const dir = result.filePaths[0]!;
    policy.allowWriteDir(dir);
    return dir;
  });

  ipcMain.handle(IPC.saveFileDialog, async (event, options: { defaultName: string; filters?: FileFilter[] }) => {
    const win = windowFor(event.sender);
    const saveOptions: Electron.SaveDialogOptions = { defaultPath: options.defaultName, filters: options.filters };
    const result = win ? await dialog.showSaveDialog(win, saveOptions) : await dialog.showSaveDialog(saveOptions);
    if (result.canceled || !result.filePath) return null;
    policy.allowWriteFile(result.filePath);
    return result.filePath;
  });

  ipcMain.handle(IPC.writeFilesToDirectory, async (_event, directory: string, files: NamedBinary[]) => {
    if (!policy.canWrite(directory)) throw new Error(`Write access denied: ${directory}`);
    await fs.mkdir(directory, { recursive: true });
    const written: string[] = [];
    for (const file of files) {
      const target = path.join(directory, safeFileName(file.name));
      await fs.writeFile(target, Buffer.from(file.data));
      written.push(target);
    }
    return written;
  });

  ipcMain.handle(IPC.revealInFolder, async (_event, filePath: string) => {
    if (!policy.canRead(filePath)) throw new Error(`Access denied: ${filePath}`);
    shell.showItemInFolder(filePath);
  });

  // ---------------------------------------------------------------- projects
  const requireProjectDir = (dir: string) => {
    if (!policy.canWrite(dir)) throw new Error(`Project folder not opened in this session: ${dir}`);
    return dir;
  };

  ipcMain.handle(IPC.projectSaveAs, async (event, suggestedName: string): Promise<ProjectLocationInfo | null> => {
    const win = windowFor(event.sender);
    const options: Electron.SaveDialogOptions = {
      title: 'Save project as',
      buttonLabel: 'Save project',
      defaultPath: suggestedName || 'Untitled',
      properties: ['createDirectory', 'showOverwriteConfirmation'],
      message: 'A folder with this name will hold project.json and an audio/ folder',
    };
    const result = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return null;
    // An existing folder that already holds a project is overwritten in place; anything else gets a fresh folder.
    let dir = result.filePath;
    const existing = await fs.stat(dir).catch(() => null);
    const reusable =
      existing?.isDirectory() && ((await fs.readdir(dir)).length === 0 || (await resolveProjectDir(dir).then(() => true, () => false)));
    if (existing && !reusable) {
      dir = await uniqueFolder(path.dirname(dir), path.basename(dir));
    }
    await fs.mkdir(path.join(dir, 'audio'), { recursive: true });
    policy.allowWriteDir(dir);
    return { path: dir, name: path.basename(dir) };
  });

  ipcMain.handle(IPC.projectSave, async (_event, dir: string, json: string, keepAssets: string[]) => {
    await writeProjectJson(requireProjectDir(dir), json, keepAssets);
    return recent.add(dir);
  });

  ipcMain.handle(IPC.projectLoad, async (event, selected?: string): Promise<LoadedProjectFile | null> => {
    let target = selected;
    if (!target) {
      const win = windowFor(event.sender);
      const options: Electron.OpenDialogOptions = {
        title: 'Open project',
        buttonLabel: 'Open project',
        properties: ['openDirectory', 'openFile'],
        filters: [{ name: 'Leffrel project', extensions: ['json'] }],
      };
      const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
      if (result.canceled || result.filePaths.length === 0) return null;
      target = result.filePaths[0]!;
    } else if (!(await recent.list()).some((r) => path.resolve(r.path) === path.resolve(target!))) {
      // Opening by path is only allowed for projects the user already opened or saved (the recent list).
      throw new Error('Unknown project path');
    }
    const dir = await resolveProjectDir(target);
    const json = await readProjectJson(dir);
    policy.allowWriteDir(dir);
    await recent.add(dir);
    return { path: dir, name: path.basename(dir), json };
  });

  ipcMain.handle(IPC.projectGetRecent, () => recent.list());
  ipcMain.handle(IPC.projectListAssets, (_event, dir: string) => listAssets(requireProjectDir(dir)));
  ipcMain.handle(IPC.projectWriteAsset, (_event, dir: string, file: string, data: ArrayBuffer) => writeAsset(requireProjectDir(dir), file, data));
  ipcMain.handle(IPC.projectReadAsset, async (_event, dir: string, file: string) => toArrayBuffer(Buffer.from(await readAsset(requireProjectDir(dir), file))));
  ipcMain.handle(IPC.projectSetDirty, (event, dirty: boolean, title: string) => {
    dirtyWindows.set(event.sender, dirty);
    const win = windowFor(event.sender);
    if (win) {
      win.setTitle(title);
      win.setDocumentEdited(dirty); // macOS close-button dot
    }
  });

  ipcMain.handle(IPC.backendStatus, () => backend.getStatus());
  ipcMain.handle(IPC.backendRestart, () => backend.restart());
}
