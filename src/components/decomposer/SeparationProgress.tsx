import { useEffect, useState } from 'react';
import { formatSeconds, isTerminal, type JobSnapshot, type StageSnapshot } from '@/services/backendClient';

const STATUS_STYLE: Record<JobSnapshot['status'], { label: string; className: string }> = {
  queued: { label: 'Queued', className: 'bg-edge text-muted' },
  running: { label: 'Separating', className: 'bg-magenta/20 text-magenta' },
  done: { label: 'Done', className: 'bg-lime/20 text-lime' },
  error: { label: 'Failed', className: 'bg-danger/20 text-danger' },
  cancelled: { label: 'Cancelled', className: 'bg-edge text-muted' },
};

export function StatusChip({ job }: { job: JobSnapshot }) {
  const style = STATUS_STYLE[job.status];
  return (
    <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider ${style.className}`}>
      {job.cached && job.status === 'done' ? 'Cached' : style.label}
    </span>
  );
}

/**
 * Elapsed/ETA tick locally between server updates so the numbers count
 * smoothly; every server snapshot resets them.
 */
function useLiveTiming(job: JobSnapshot): { elapsed: number | null; eta: number | null } {
  const [now, setNow] = useState(() => Date.now());
  const [receivedAt, setReceivedAt] = useState(() => Date.now());
  useEffect(() => setReceivedAt(Date.now()), [job.elapsed, job.eta, job.status]);
  useEffect(() => {
    if (job.status !== 'running') return;
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, [job.status]);
  if (job.status !== 'running') return { elapsed: job.elapsed, eta: job.eta };
  const drift = Math.max(0, (now - receivedAt) / 1000);
  return { elapsed: job.elapsed === null ? null : job.elapsed + drift, eta: job.eta === null ? null : Math.max(0, job.eta - drift) };
}

/** One bar split into the job's stages, each segment as wide as its share of the work. */
export function StageBar({ job, height = 10 }: { job: JobSnapshot; height?: number }) {
  const stages: StageSnapshot[] = job.stages.length
    ? job.stages
    : [{ id: 'all', label: job.stage, weight: 1, status: job.status === 'done' ? 'done' : 'running', progress: job.progress }];
  const failed = job.status === 'error' || job.status === 'cancelled';
  return (
    <div className="flex w-full gap-[3px]" style={{ height }} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(job.progress * 100)}>
      {stages.map((stage) => {
        const fill = stage.status === 'done' ? 1 : stage.progress;
        const running = stage.status === 'running' && job.status === 'running';
        return (
          <div key={stage.id} className="relative overflow-hidden rounded-sm bg-[#0b0c11] ring-1 ring-[#1f2230]" style={{ flexGrow: stage.weight, flexBasis: 0 }} title={`${stage.label} — ${Math.round(fill * 100)}%`}>
            <div
              className={`absolute inset-y-0 left-0 transition-[width] duration-200 ease-out ${
                failed && stage.status !== 'done' ? 'bg-danger/50' : stage.status === 'done' ? 'bg-lime/80' : 'bg-gradient-to-r from-cyan via-magenta to-amber'
              } ${running ? 'progress-stripes' : ''}`}
              style={{ width: `${fill * 100}%`, opacity: running && job.estimated ? 0.75 : 1 }}
            />
          </div>
        );
      })}
    </div>
  );
}

/** Full progress card for one separation: stage bar, stage list, timing and any error. */
export function SeparationProgress({ job, onCancel, onRetry }: { job: JobSnapshot; onCancel?: () => void; onRetry?: () => void }) {
  const { elapsed, eta } = useLiveTiming(job);
  const percent = Math.round(job.progress * 100);
  return (
    <div className="flex flex-col gap-2.5 rounded-xl bg-panel px-4 py-3 ring-1 ring-edge">
      <div className="flex items-center gap-2.5">
        <StatusChip job={job} />
        <span className="min-w-0 flex-1 truncate text-[12px] text-text" title={job.input_name}>
          {job.input_name.replace(/^[0-9a-f]{8}_/, '')} <span className="text-muted">· {job.engine_label}</span>
        </span>
        <span className="font-mono text-lg font-semibold tabular-nums text-text">{percent}%</span>
        {onCancel && !isTerminal(job.status) && (
          <button className="rounded bg-danger/15 px-3 py-1 text-[11px] font-bold text-danger ring-1 ring-danger/40 hover:bg-danger/25" onClick={onCancel}>
            Cancel
          </button>
        )}
        {onRetry && (job.status === 'error' || job.status === 'cancelled') && (
          <button className="rounded px-3 py-1 text-[11px] font-semibold text-text ring-1 ring-edge hover:bg-panel-2" onClick={onRetry}>
            Retry
          </button>
        )}
      </div>

      <StageBar job={job} height={12} />

      <div className="flex flex-wrap gap-x-4 gap-y-1">
        {job.stages.map((stage) => (
          <span
            key={stage.id}
            className={`flex items-center gap-1 text-[10px] ${stage.status === 'done' ? 'text-lime' : stage.status === 'running' ? 'text-text' : 'text-muted'}`}
          >
            <span className="w-3 text-center">{stage.status === 'done' ? '✓' : stage.status === 'running' ? <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-magenta" /> : '·'}</span>
            {stage.label}
            {stage.status === 'running' && <span className="font-mono text-muted">{Math.round(stage.progress * 100)}%</span>}
          </span>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
        <span className="min-w-0 flex-1 truncate text-text" title={job.stage}>
          {job.status === 'running' ? job.stage : job.status === 'queued' ? 'Waiting for the current job to finish' : job.status === 'done' ? `${job.stems.length} stems ready` : job.stage}
          {job.estimated && (
            <span className="ml-2 rounded bg-amber/15 px-1 text-[9px] text-amber" title="This model reports no progress of its own; the bar follows a time estimate">
              estimated
            </span>
          )}
        </span>
        <span className="font-mono text-muted" title="Elapsed">
          ⏱ {formatSeconds(elapsed)}
        </span>
        {job.status === 'running' && (
          <span className="font-mono text-text" title="Estimated time remaining">
            ETA {eta === null ? '…' : formatSeconds(eta)}
          </span>
        )}
        {job.speed !== null && (
          <span className="font-mono text-muted" title="Audio processed per second of wall-clock time">
            {job.speed >= 1 ? `${job.speed.toFixed(1)}× realtime` : `${(1 / job.speed).toFixed(1)}s per audio second`}
          </span>
        )}
        {job.duration !== null && <span className="font-mono text-muted">{formatSeconds(job.duration)} of audio</span>}
        <span className="rounded bg-panel-2 px-1.5 py-0.5 font-mono text-[10px] uppercase text-muted">{job.device}</span>
      </div>

      {job.detail && <div className="rounded bg-cyan/10 px-2 py-1 font-mono text-[10px] text-cyan">{job.detail}</div>}
      {job.status === 'error' && <p className="rounded bg-danger/10 px-2 py-1 text-[11px] text-danger">{job.message}</p>}
    </div>
  );
}
