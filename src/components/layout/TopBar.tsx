import { useEffect, useState } from 'react';
import { AudioEngine } from '@/engine/AudioEngine';
import { LevelMeter } from '@/components/controls/LevelMeter';
import { useAppStore, WORKSPACES } from '@/store/appStore';

function BackendChip() {
  const backend = useAppStore((s) => s.backend);
  const [showLog, setShowLog] = useState(false);
  const noTorch = backend.state === 'ready' && backend.device === 'unavailable';
  const color = noTorch
    ? 'bg-amber'
    : backend.state === 'ready'
      ? 'bg-lime' : backend.state === 'starting' ? 'bg-amber animate-pulse' : backend.state === 'error' ? 'bg-danger' : 'bg-muted';
  const label = noTorch
    ? 'Stem AI · PyTorch missing'
    : backend.state === 'ready'
      ? `Stem AI · ${backend.device?.toUpperCase() ?? ''}`
      : backend.state === 'starting'
        ? 'Stem AI starting…'
        : backend.state === 'error'
          ? 'Stem AI offline'
          : 'Stem AI stopped';
  return (
    <div className="relative">
      <button className="flex items-center gap-1.5 rounded-full bg-panel-2 px-2.5 py-1 text-[10px] text-text ring-1 ring-edge" onClick={() => setShowLog((v) => !v)} title={backend.message ?? undefined}>
        <span className={`h-1.5 w-1.5 rounded-full ${color}`} />
        {label}
      </button>
      {showLog && (
        <div className="absolute right-0 top-8 z-50 w-[520px] rounded-lg bg-panel p-3 text-[10px] shadow-2xl ring-1 ring-edge">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-semibold text-text">{backend.message ?? `Backend ${backend.state}`}</span>
            {window.leffrel && (
              <button className="rounded px-2 py-0.5 text-cyan ring-1 ring-cyan/40" onClick={() => void window.leffrel!.backend.restart()}>
                Restart
              </button>
            )}
          </div>
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap font-mono text-muted">{backend.logTail.slice(-40).join('\n') || 'No output yet.'}</pre>
        </div>
      )}
    </div>
  );
}

function MasterTempo() {
  const [bpm, setBpm] = useState(120);
  useEffect(() => AudioEngine.get().clock.onTempo(setBpm), []);
  return (
    <div className="flex items-baseline gap-1 rounded bg-[#05060a] px-2 py-0.5 font-mono ring-1 ring-edge" title="Master clock tempo">
      <span className="text-sm text-cyan">{bpm.toFixed(2)}</span>
      <span className="text-[9px] text-muted">BPM</span>
    </div>
  );
}

/** Persistent workspace switcher with master tempo, master meter and backend status. */
export function TopBar() {
  const workspace = useAppStore((s) => s.workspace);
  const setWorkspace = useAppStore((s) => s.setWorkspace);
  const engineReady = useAppStore((s) => s.engineReady);
  const isMac = window.leffrel?.platform === 'darwin';

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      const target = WORKSPACES.find((w) => w.shortcut === e.key);
      if (target) {
        e.preventDefault();
        setWorkspace(target.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [setWorkspace]);

  return (
    <header className={`app-drag flex h-12 shrink-0 items-center gap-4 border-b border-edge bg-panel px-4 ${isMac ? 'pl-20' : ''}`}>
      <div className="flex items-center gap-2">
        <div className="h-5 w-5 rounded bg-gradient-to-br from-cyan via-magenta to-amber" />
        <span className="text-sm font-bold tracking-tight">Leffrel</span>
      </div>
      <nav className="flex gap-1 rounded-lg bg-bg p-1 ring-1 ring-edge">
        {WORKSPACES.map((w) => (
          <button
            key={w.id}
            onClick={() => setWorkspace(w.id)}
            title={`${w.label} (${isMac ? '⌘' : 'Ctrl+'}${w.shortcut})`}
            className={`rounded-md px-3 py-1 text-xs font-semibold transition-colors ${workspace === w.id ? 'bg-cyan text-bg shadow-[0_0_12px_var(--color-cyan)]' : 'text-muted hover:text-text'}`}
          >
            {w.label}
          </button>
        ))}
      </nav>
      <div className="flex-1" />
      <MasterTempo />
      <div className="flex items-center gap-1.5" title="Master output">
        <span className="text-[9px] text-muted">MST</span>
        {engineReady && <LevelMeter meter={AudioEngine.get().masterMeter} height={28} width={10} segments={8} />}
      </div>
      <BackendChip />
    </header>
  );
}
