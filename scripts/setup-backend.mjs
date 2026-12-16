#!/usr/bin/env node
// Creates backend/.venv and installs the separator's Python dependencies.
// Usage: npm run backend:setup [-- --cuda | --cpu]
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const backendDir = path.join(root, 'backend');
const venvDir = path.join(backendDir, '.venv');
const isWin = process.platform === 'win32';
const venvPython = isWin ? path.join(venvDir, 'Scripts', 'python.exe') : path.join(venvDir, 'bin', 'python');
const args = new Set(process.argv.slice(2));

function run(cmd, cmdArgs) {
  console.log(`\n> ${cmd} ${cmdArgs.join(' ')}`);
  const result = spawnSync(cmd, cmdArgs, { stdio: 'inherit', cwd: backendDir });
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const systemPython = process.env.LEFFREL_PYTHON ?? (isWin ? 'python' : 'python3');
if (!existsSync(venvPython)) run(systemPython, ['-m', 'venv', venvDir]);
run(venvPython, ['-m', 'pip', 'install', '--upgrade', 'pip', 'wheel']);

// PyTorch: CUDA wheels on Windows/Linux when requested, default wheels otherwise
// (macOS default wheels include MPS support).
if (args.has('--cuda')) {
  run(venvPython, ['-m', 'pip', 'install', 'torch', 'torchaudio', '--index-url', 'https://download.pytorch.org/whl/cu124']);
} else if (args.has('--cpu') && process.platform !== 'darwin') {
  run(venvPython, ['-m', 'pip', 'install', 'torch', 'torchaudio', '--index-url', 'https://download.pytorch.org/whl/cpu']);
} else {
  run(venvPython, ['-m', 'pip', 'install', 'torch', 'torchaudio']);
}
run(venvPython, ['-m', 'pip', 'install', '-r', 'requirements.txt']);
console.log('\nBackend ready. The Electron app will start it automatically.');
