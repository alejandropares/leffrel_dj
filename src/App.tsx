import { useEffect, useState } from 'react';
import { DecomposerStudio } from '@/components/decomposer/DecomposerStudio';
import { useDecomposerStore } from '@/store/decomposerStore';
import { TopBar } from '@/components/layout/TopBar';
import { ArrangeWorkspace } from '@/components/workspaces/ArrangeWorkspace';
import { DjWorkspace } from '@/components/workspaces/DjWorkspace';
import { InstrumentsWorkspace } from '@/components/workspaces/InstrumentsWorkspace';
import { AudioEngine } from '@/engine/AudioEngine';
import { addToLibrary, importDropped } from '@/services/audioImport';
import { backendUrl, getHealth } from '@/services/backendClient';
import { useAppStore } from '@/store/appStore';
import { wireEngine } from '@/store/controlRouter';
import { linkClock } from '@/studio/clockLink';
import { ProjectBusyOverlay } from '@/components/layout/ProjectMenu';
import { initProjects } from '@/project/projectStore';
import { MemoryStorage } from '@/project/storage';
import { useKeysStore } from '@/store/keysStore';
import { KeysRack } from '@/studio/keys/KeysRack';

function Toasts() {
  const toasts = useAppStore((s) => s.toasts);
  const dismiss = useAppStore((s) => s.dismiss);
  return (
    <div className="pointer-events-none fixed bottom-4 right-4 z-50 flex w-96 flex-col gap-2">
      {toasts.map((t) => (
        <div
          key={t.id}
          onClick={() => dismiss(t.id)}
          className={`pointer-events-auto cursor-pointer rounded-lg bg-panel px-3 py-2 text-xs shadow-2xl ring-1 ${t.kind === 'error' ? 'text-danger ring-danger/50' : t.kind === 'success' ? 'text-lime ring-lime/40' : 'text-text ring-edge'}`}
        >
          {t.message}
        </div>
      ))}
    </div>
  );
}

export function App() {
  const workspace = useAppStore((s) => s.workspace);
  const engineReady = useAppStore((s) => s.engineReady);
  const engineError = useAppStore((s) => s.engineError);
  const setEngineReady = useAppStore((s) => s.setEngineReady);
  const setBackend = useAppStore((s) => s.setBackend);
  const [suspended, setSuspended] = useState(false);

  useEffect(() => {
    const engine = AudioEngine.get();
    let unwire: (() => void) | null = null;
    engine
      .init()
      .then(() => {
        const unwireRouter = wireEngine(engine);
        const unlinkClock = linkClock(engine.clock);
        // `?storage=memory` (dev/tests): an in-memory project store, so automation needs no native dialogs.
        const memory = import.meta.env.DEV && new URLSearchParams(location.search).get('storage') === 'memory' ? new MemoryStorage() : undefined;
        const stopProjects = initProjects(memory);
        // "Always" monitoring plays the keys from any workspace, so the keys rack starts with the app.
        const startKeys = () => useKeysStore.getState().monitor === 'always' && void KeysRack.init();
        startKeys();
        const offKeys = useKeysStore.subscribe(startKeys);
        if (import.meta.env.DEV) void import('@/project/devHook').then((m) => m.installDevHook(memory));
        unwire = () => {
          unwireRouter();
          unlinkClock();
          stopProjects();
          offKeys();
        };
        setEngineReady(true);
        setSuspended(engine.ctx.state !== 'running');
        engine.ctx.onstatechange = () => setSuspended(engine.ctx.state !== 'running');
      })
      .catch((error: unknown) => setEngineReady(false, error instanceof Error ? error.message : String(error)));
    return () => unwire?.();
  }, [setEngineReady]);

  useEffect(() => {
    const bridge = window.leffrel;
    if (!bridge) {
      // Browser mode (vite dev without Electron): talk to a standalone `npm run backend:dev`.
      const url = backendUrl()!;
      const poll = () =>
        getHealth()
          .then((h) => setBackend({ state: 'ready', url, device: h.device, message: h.device_detail, logTail: [] }))
          .catch(() => setBackend({ state: 'error', url, device: null, message: `No stem server at ${url} — run npm run backend:dev`, logTail: [] }));
      void poll();
      const timer = setInterval(poll, 10000);
      return () => clearInterval(timer);
    }
    void bridge.backend.getStatus().then(setBackend);
    return bridge.backend.onStatus(setBackend);
  }, [setBackend]);

  // Follow stem separations from anywhere in the app (queue toasts, auto-open in the studio).
  const backendState = useAppStore((s) => s.backend.state);
  useEffect(() => {
    if (backendState === 'ready') useDecomposerStore.getState().ensureFeed();
  }, [backendState]);

  // Dropping audio anywhere outside the Decomposer adds it to the library.
  useEffect(() => {
    const onDragOver = (e: DragEvent) => e.preventDefault();
    const onDrop = async (e: DragEvent) => {
      e.preventDefault();
      if (useAppStore.getState().workspace === 'decomposer' || !e.dataTransfer?.files.length) return;
      (await importDropped(e.dataTransfer.files)).forEach(addToLibrary);
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  return (
    <div className="flex h-full flex-col">
      <TopBar />
      <main className="relative min-h-0 flex-1">
        {engineError ? (
          <div className="flex h-full items-center justify-center text-sm text-danger">Audio engine failed to start: {engineError}</div>
        ) : !engineReady ? (
          <div className="flex h-full items-center justify-center text-sm text-muted">Starting audio engine…</div>
        ) : (
          <>
            {workspace === 'daw' && <ArrangeWorkspace />}
            {workspace === 'dj' && <DjWorkspace />}
            {workspace === 'decomposer' && <DecomposerStudio />}
            {workspace === 'instruments' && <InstrumentsWorkspace />}
          </>
        )}
        {engineReady && suspended && (
          <button
            className="absolute inset-0 z-40 flex items-center justify-center bg-bg/80 text-sm font-semibold text-cyan backdrop-blur"
            onClick={() => void AudioEngine.get().resume()}
          >
            Click to start audio
          </button>
        )}
      </main>
      <ProjectBusyOverlay />
      <Toasts />
    </div>
  );
}
