import { BrowserWindow, dialog, ipcMain, shell } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { AUDIO_EXTENSIONS, IPC, type AudioFileRef, type FileFilter, type NamedBinary } from '../shared/ipc';
import { FileAccessPolicy, safeFileName } from './fileAccess';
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

export function registerIpcHandlers(policy: FileAccessPolicy, backend: PythonBackend): void {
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

  ipcMain.handle(IPC.backendStatus, () => backend.getStatus());
  ipcMain.handle(IPC.backendRestart, () => backend.restart());
}
