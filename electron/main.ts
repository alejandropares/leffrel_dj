import { app, BrowserWindow, dialog, ipcMain, session, shell } from 'electron';
import path from 'node:path';
import { IPC } from '../shared/ipc';
import { FileAccessPolicy } from './fileAccess';
import { dirtyWindows, registerIpcHandlers } from './ipcHandlers';
import { RecentProjects } from './projectFiles';
import { PythonBackend } from './pythonBackend';

const isDev = Boolean(process.env.VITE_DEV_SERVER_URL);
// dist-electron/electron/main.js -> project root
const projectRoot = path.resolve(__dirname, '..', '..');
const backendDir = app.isPackaged ? path.join(process.resourcesPath, 'backend') : path.join(projectRoot, 'backend');
const workspaceDir = path.join(app.getPath('userData'), 'workspace');

const backend = new PythonBackend({ backendDir, workspaceDir });
const policy = new FileAccessPolicy(workspaceDir);
const recentProjects = new RecentProjects(path.join(app.getPath('userData'), 'recent-projects.json'));
/** Windows allowed to close even with unsaved changes (user chose Don't Save, or saving finished). */
const closeApproved = new WeakSet<BrowserWindow>();
let mainWindow: BrowserWindow | null = null;

function configureSession(): void {
  const allowed = new Set(['midi', 'midiSysex', 'media', 'clipboard-sanitized-write']);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(allowed.has(permission));
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => allowed.has(permission));

  // The backend only listens on loopback; the renderer talks to it over HTTP/WS/SSE.
  const csp = [
    "default-src 'self'",
    `script-src 'self'${isDev ? " 'unsafe-inline'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob: http://127.0.0.1:*",
    `connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:*${isDev ? ' ws://localhost:* http://localhost:*' : ''}`,
    "worker-src 'self' blob:",
    "font-src 'self' data:",
  ].join('; ');
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp] } });
  });
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 980,
    minWidth: 1200,
    minHeight: 760,
    backgroundColor: '#0D0E12',
    title: 'Leffrel DJ',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // Audio must keep running while the window is in the background during a live set.
      backgroundThrottling: false,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url);
    return { action: 'deny' };
  });

  if (isDev) {
    void mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL!);
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    void mainWindow.loadFile(path.join(projectRoot, 'dist', 'index.html'));
  }
  // Unsaved-changes guard: Save / Don't Save / Cancel before the window closes.
  const win = mainWindow;
  win.on('close', (event) => {
    if (closeApproved.has(win) || !dirtyWindows.get(win.webContents)) return;
    event.preventDefault();
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      buttons: ['Save', "Don't Save", 'Cancel'],
      defaultId: 0,
      cancelId: 2,
      message: 'Save changes to this project before closing?',
      detail: 'Your changes will be lost if you don’t save them.',
    });
    if (choice === 0) win.webContents.send(IPC.projectSaveBeforeClose);
    else if (choice === 1) {
      closeApproved.add(win);
      win.close();
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Let the AudioContext start without a user gesture (the decks are a performance surface).
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

app.whenReady().then(() => {
  configureSession();
  registerIpcHandlers(policy, backend, recentProjects);
  // The renderer saved after "Save" in the close prompt: now really close.
  ipcMain.handle(IPC.projectCloseConfirmed, (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    closeApproved.add(win);
    win.close();
  });
  backend.on('status', (status) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.backendStatusChanged, status);
  });
  createWindow();
  void backend.start();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

let quitting = false;
app.on('before-quit', (event) => {
  if (quitting) return;
  // Let the unsaved-changes guard run first: if a window refuses to close, the quit is cancelled.
  const blocked = BrowserWindow.getAllWindows().some((w) => dirtyWindows.get(w.webContents) && !closeApproved.has(w));
  if (blocked) {
    event.preventDefault();
    BrowserWindow.getAllWindows().forEach((w) => w.close());
    return;
  }
  quitting = true;
  event.preventDefault();
  void backend.stop().finally(() => app.quit());
});
