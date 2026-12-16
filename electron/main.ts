import { app, BrowserWindow, session, shell } from 'electron';
import path from 'node:path';
import { IPC } from '../shared/ipc';
import { FileAccessPolicy } from './fileAccess';
import { registerIpcHandlers } from './ipcHandlers';
import { PythonBackend } from './pythonBackend';

const isDev = Boolean(process.env.VITE_DEV_SERVER_URL);
// dist-electron/electron/main.js -> project root
const projectRoot = path.resolve(__dirname, '..', '..');
const backendDir = app.isPackaged ? path.join(process.resourcesPath, 'backend') : path.join(projectRoot, 'backend');
const workspaceDir = path.join(app.getPath('userData'), 'workspace');

const backend = new PythonBackend({ backendDir, workspaceDir });
const policy = new FileAccessPolicy(workspaceDir);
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
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// Let the AudioContext start without a user gesture (the decks are a performance surface).
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

app.whenReady().then(() => {
  configureSession();
  registerIpcHandlers(policy, backend);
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
  quitting = true;
  event.preventDefault();
  void backend.stop().finally(() => app.quit());
});
