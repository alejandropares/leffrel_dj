import { useEffect, useRef, useState } from 'react';
import { openProject, refreshRecent, saveProject, saveProjectAs, useProjectStore } from '@/project/projectStore';

const isMac = () => window.leffrel?.platform === 'darwin' || /Mac/.test(navigator.platform);

function timeAgo(ms: number): string {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ms).toLocaleDateString();
}

/** Header project control: name with the unsaved marker, Save / Save As / Open / Recent. */
export function ProjectMenu() {
  const name = useProjectStore((s) => s.name);
  const dirty = useProjectStore((s) => s.dirty);
  const location = useProjectStore((s) => s.location);
  const recent = useProjectStore((s) => s.recent);
  const busy = useProjectStore((s) => s.busy);
  const available = useProjectStore((s) => s.available);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const mod = isMac() ? '⌘' : 'Ctrl+';

  useEffect(() => {
    if (!open) return;
    void refreshRecent();
    const close = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);

  const run = (action: () => Promise<unknown>) => {
    setOpen(false);
    void action();
  };

  const item = 'flex w-full items-center justify-between gap-6 rounded px-2.5 py-1.5 text-left text-[11px] text-text hover:bg-panel-2 disabled:opacity-40';

  return (
    <div ref={ref} className="app-no-drag relative flex items-center gap-1" data-testid="project-menu">
      <button
        className="flex max-w-[220px] items-center gap-1.5 rounded-md px-2 py-1 text-xs text-text ring-1 ring-edge hover:bg-panel-2"
        onClick={() => setOpen((v) => !v)}
        title={location ? location.path : 'Not saved yet'}
        data-testid="project-name"
      >
        <span className="truncate font-semibold">{name}</span>
        {dirty && (
          <span className="text-amber" title="Unsaved changes" data-testid="project-dirty">
            *
          </span>
        )}
        <span className="text-[9px] text-muted">▾</span>
      </button>
      <button
        className={`rounded-md px-2 py-1 text-[10px] font-semibold ring-1 disabled:opacity-40 ${dirty ? 'text-amber ring-amber/50 hover:bg-amber/10' : 'text-muted ring-edge hover:text-text'}`}
        onClick={() => void saveProject()}
        disabled={!available || Boolean(busy)}
        title={`Save project (${mod}S)`}
        data-testid="project-save"
      >
        {busy?.kind === 'saving' ? 'Saving…' : 'Save'}
      </button>
      {open && (
        <div className="absolute left-0 top-9 z-50 w-72 rounded-lg bg-panel p-1.5 shadow-2xl ring-1 ring-edge">
          <button className={item} disabled={!available} onClick={() => run(saveProject)}>
            Save <span className="text-muted">{mod}S</span>
          </button>
          <button className={item} disabled={!available} onClick={() => run(saveProjectAs)}>
            Save As… <span className="text-muted">{mod}⇧S</span>
          </button>
          <button className={item} disabled={!available} onClick={() => run(() => openProject())}>
            Open… <span className="text-muted">{mod}O</span>
          </button>
          <div className="my-1 border-t border-edge" />
          <div className="px-2.5 py-1 text-[9px] font-semibold uppercase tracking-wider text-muted">Recent</div>
          {recent.length === 0 && <div className="px-2.5 py-1 text-[10px] text-muted">No recent projects</div>}
          {recent.map((r) => (
            <button key={r.path} className={item} onClick={() => run(() => openProject(r.path))} title={r.path}>
              <span className="truncate">{r.name}</span>
              <span className="shrink-0 text-[9px] text-muted">{timeAgo(r.savedAt)}</span>
            </button>
          ))}
          {!available && <div className="px-2.5 py-1.5 text-[10px] text-amber">Projects need the desktop app or a Chromium browser (folder access).</div>}
        </div>
      )}
    </div>
  );
}

/** Blocking progress overlay for slow saves / loads (appears only after 100 ms, so fast ones don't flash). */
export function ProjectBusyOverlay() {
  const busy = useProjectStore((s) => s.busy);
  const [visible, setVisible] = useState(false);
  const active = Boolean(busy);
  useEffect(() => {
    if (!active) {
      setVisible(false);
      return;
    }
    const timer = setTimeout(() => setVisible(true), 100);
    return () => clearTimeout(timer);
  }, [active]);
  if (!busy || !visible) return null;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-bg/70 backdrop-blur-sm" data-testid="project-busy">
      <div className="w-80 rounded-xl bg-panel p-4 shadow-2xl ring-1 ring-edge">
        <div className="mb-1 text-xs font-semibold text-text">{busy.kind === 'saving' ? 'Saving project' : 'Opening project'}</div>
        <div className="mb-3 text-[10px] text-muted">{busy.label}</div>
        <div className="h-1.5 overflow-hidden rounded-full bg-bg">
          <div className="h-full rounded-full bg-cyan transition-[width] duration-150" style={{ width: `${Math.round(busy.fraction * 100)}%` }} />
        </div>
      </div>
    </div>
  );
}
