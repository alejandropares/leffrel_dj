import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { BackendStatus } from '../shared/ipc';

const LOG_TAIL_LINES = 200;
const HEALTH_TIMEOUT_MS = 120_000; // first start can be slow while torch imports
const HEALTH_POLL_MS = 500;

export interface PythonBackendOptions {
  /** Folder containing separator_service.py */
  backendDir: string;
  /** Folder where jobs write their stems. */
  workspaceDir: string;
}

/** Finds a free TCP port on the loopback interface. */
function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address && typeof address === 'object') {
        const { port } = address;
        server.close(() => resolve(port));
      } else {
        server.close(() => reject(new Error('Could not allocate a port')));
      }
    });
  });
}

/**
 * Resolves the Python interpreter. Order: LEFFREL_PYTHON env var, the
 * backend's own virtualenv (created by `npm run backend:setup`), then the
 * system interpreter.
 */
export function resolvePython(backendDir: string): string {
  const fromEnv = process.env.LEFFREL_PYTHON;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;
  const venvPython =
    process.platform === 'win32'
      ? path.join(backendDir, '.venv', 'Scripts', 'python.exe')
      : path.join(backendDir, '.venv', 'bin', 'python');
  if (fs.existsSync(venvPython)) return venvPython;
  return process.platform === 'win32' ? 'python' : 'python3';
}

/**
 * Owns the lifecycle of the local FastAPI stem-separation server: spawns it
 * on a free port, waits for /health, streams logs, and kills it on exit.
 */
export class PythonBackend extends EventEmitter {
  private child: ChildProcess | null = null;
  private status: BackendStatus = { state: 'stopped', url: null, device: null, message: null, logTail: [] };
  private stopping = false;

  constructor(private readonly options: PythonBackendOptions) {
    super();
  }

  getStatus(): BackendStatus {
    return { ...this.status, logTail: [...this.status.logTail] };
  }

  private update(patch: Partial<BackendStatus>): void {
    this.status = { ...this.status, ...patch };
    this.emit('status', this.getStatus());
  }

  private appendLog(chunk: Buffer): void {
    const lines = chunk.toString('utf8').split(/\r?\n/).filter((line) => line.trim().length > 0);
    if (lines.length === 0) return;
    const logTail = [...this.status.logTail, ...lines].slice(-LOG_TAIL_LINES);
    this.status = { ...this.status, logTail };
    this.emit('status', this.getStatus());
  }

  async start(): Promise<BackendStatus> {
    if (this.child) return this.getStatus();
    this.stopping = false;
    const script = path.join(this.options.backendDir, 'separator_service.py');
    if (!fs.existsSync(script)) {
      this.update({ state: 'error', message: `Backend not found at ${script}` });
      return this.getStatus();
    }
    fs.mkdirSync(this.options.workspaceDir, { recursive: true });

    const port = await findFreePort();
    const url = `http://127.0.0.1:${port}`;
    const python = resolvePython(this.options.backendDir);
    this.update({ state: 'starting', url, device: null, message: `Starting ${python}`, logTail: [] });

    const child = spawn(
      python,
      ['-m', 'uvicorn', 'separator_service:app', '--host', '127.0.0.1', '--port', String(port), '--log-level', 'info'],
      {
        cwd: this.options.backendDir,
        env: {
          ...process.env,
          PYTHONUNBUFFERED: '1',
          LEFFREL_WORKSPACE: this.options.workspaceDir,
          // Allows MPS ops that are not implemented yet to fall back to CPU instead of crashing.
          PYTORCH_ENABLE_MPS_FALLBACK: '1',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );
    this.child = child;
    child.stdout?.on('data', (chunk: Buffer) => this.appendLog(chunk));
    child.stderr?.on('data', (chunk: Buffer) => this.appendLog(chunk));
    child.on('error', (error) => {
      this.child = null;
      this.update({ state: 'error', message: `Could not launch Python (${python}): ${error.message}` });
    });
    child.on('exit', (code, signal) => {
      this.child = null;
      if (this.stopping) {
        this.update({ state: 'stopped', message: null });
      } else {
        this.update({ state: 'error', message: `Backend exited (code ${code ?? 'null'}, signal ${signal ?? 'none'})` });
      }
    });

    await this.waitForHealth(url);
    return this.getStatus();
  }

  private async waitForHealth(url: string): Promise<void> {
    const deadline = Date.now() + HEALTH_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (!this.child) return; // process died; exit handler already set the error
      try {
        const response = await fetch(`${url}/health`);
        if (response.ok) {
          const body = (await response.json()) as { device?: string };
          this.update({ state: 'ready', device: body.device ?? null, message: null });
          return;
        }
      } catch {
        // server not listening yet
      }
      await new Promise((resolve) => setTimeout(resolve, HEALTH_POLL_MS));
    }
    this.update({ state: 'error', message: 'Backend did not become healthy in time' });
  }

  async stop(): Promise<void> {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        resolve();
      }, 5000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.kill(process.platform === 'win32' ? undefined : 'SIGTERM');
    });
  }

  async restart(): Promise<BackendStatus> {
    await this.stop();
    return this.start();
  }
}
