#!/usr/bin/env node
// Runs the stem server standalone on port 8765 (handy for backend development
// and for hitting the API with curl). The Electron app normally spawns it itself.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const backendDir = path.join(root, 'backend');
const isWin = process.platform === 'win32';
const venvPython = isWin
  ? path.join(backendDir, '.venv', 'Scripts', 'python.exe')
  : path.join(backendDir, '.venv', 'bin', 'python');
const python = process.env.LEFFREL_PYTHON ?? (existsSync(venvPython) ? venvPython : isWin ? 'python' : 'python3');
const port = process.env.PORT ?? '8765';

const child = spawn(
  python,
  ['-m', 'uvicorn', 'separator_service:app', '--host', '127.0.0.1', '--port', port, '--reload'],
  { cwd: backendDir, stdio: 'inherit', env: { ...process.env, PYTORCH_ENABLE_MPS_FALLBACK: '1' } },
);
child.on('exit', (code) => process.exit(code ?? 0));
