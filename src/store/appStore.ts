import { create } from 'zustand';
import type { BackendStatus } from '@shared/ipc';

export type Workspace = 'daw' | 'dj' | 'decomposer' | 'instruments';

export const WORKSPACES: { id: Workspace; label: string; shortcut: string }[] = [
  { id: 'daw', label: 'Arrange', shortcut: '1' },
  { id: 'dj', label: 'DJ Decks', shortcut: '2' },
  { id: 'decomposer', label: 'Stem Decomposer', shortcut: '3' },
  { id: 'instruments', label: 'Instruments', shortcut: '4' },
];

export interface Toast {
  id: number;
  kind: 'info' | 'error' | 'success';
  message: string;
}

interface AppState {
  workspace: Workspace;
  engineReady: boolean;
  engineError: string | null;
  backend: BackendStatus;
  toasts: Toast[];
  setWorkspace(workspace: Workspace): void;
  setEngineReady(ready: boolean, error?: string | null): void;
  setBackend(status: BackendStatus): void;
  notify(kind: Toast['kind'], message: string): void;
  dismiss(id: number): void;
}

let toastId = 0;

export const useAppStore = create<AppState>((set) => ({
  workspace: 'dj',
  engineReady: false,
  engineError: null,
  backend: { state: 'stopped', url: null, device: null, message: null, logTail: [] },
  toasts: [],
  setWorkspace: (workspace) => set({ workspace }),
  setEngineReady: (engineReady, engineError = null) => set({ engineReady, engineError }),
  setBackend: (backend) => set({ backend }),
  notify(kind, message) {
    const id = ++toastId;
    set((s) => ({ toasts: [...s.toasts.slice(-4), { id, kind, message }] }));
    setTimeout(() => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })), kind === 'error' ? 8000 : 4000);
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export const notify = (kind: Toast['kind'], message: string): void => useAppStore.getState().notify(kind, message);
