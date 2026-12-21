import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { IPC, type BackendStatus, type LeffrelBridge } from '../shared/ipc';

const bridge: LeffrelBridge = {
  platform: process.platform,
  fs: {
    openAudioFiles: (options) => ipcRenderer.invoke(IPC.openAudioFiles, options),
    registerDroppedFile: async (file) => {
      const filePath = webUtils.getPathForFile(file);
      if (!filePath) return null;
      return ipcRenderer.invoke(IPC.registerPath, filePath);
    },
    readFile: (filePath) => ipcRenderer.invoke(IPC.readFile, filePath),
    writeFile: (filePath, data) => ipcRenderer.invoke(IPC.writeFile, filePath, data),
    chooseDirectory: (title) => ipcRenderer.invoke(IPC.chooseDirectory, title),
    saveFileDialog: (options) => ipcRenderer.invoke(IPC.saveFileDialog, options),
    writeFilesToDirectory: (directory, files) => ipcRenderer.invoke(IPC.writeFilesToDirectory, directory, files),
    revealInFolder: (filePath) => ipcRenderer.invoke(IPC.revealInFolder, filePath),
  },
  project: {
    saveAs: (suggestedName) => ipcRenderer.invoke(IPC.projectSaveAs, suggestedName),
    save: (dir, json, keepAssets) => ipcRenderer.invoke(IPC.projectSave, dir, json, keepAssets),
    load: (projectPath) => ipcRenderer.invoke(IPC.projectLoad, projectPath),
    getRecent: () => ipcRenderer.invoke(IPC.projectGetRecent),
    listAssets: (dir) => ipcRenderer.invoke(IPC.projectListAssets, dir),
    writeAsset: (dir, file, data) => ipcRenderer.invoke(IPC.projectWriteAsset, dir, file, data),
    readAsset: (dir, file) => ipcRenderer.invoke(IPC.projectReadAsset, dir, file),
    setDirty: (dirty, title) => ipcRenderer.invoke(IPC.projectSetDirty, dirty, title),
    onSaveBeforeClose: (listener) => {
      const handler = () => listener();
      ipcRenderer.on(IPC.projectSaveBeforeClose, handler);
      return () => ipcRenderer.removeListener(IPC.projectSaveBeforeClose, handler);
    },
    confirmClose: () => ipcRenderer.invoke(IPC.projectCloseConfirmed),
  },
  backend: {
    getStatus: () => ipcRenderer.invoke(IPC.backendStatus),
    restart: () => ipcRenderer.invoke(IPC.backendRestart),
    onStatus: (listener) => {
      const handler = (_event: Electron.IpcRendererEvent, status: BackendStatus) => listener(status);
      ipcRenderer.on(IPC.backendStatusChanged, handler);
      return () => ipcRenderer.removeListener(IPC.backendStatusChanged, handler);
    },
  },
};

contextBridge.exposeInMainWorld('leffrel', bridge);
