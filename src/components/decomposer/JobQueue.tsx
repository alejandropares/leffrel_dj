import { useAppStore } from '@/store/appStore';
import { useDecomposerStore } from '@/store/decomposerStore';
import { formatSeconds, isTerminal, type FeedState, type JobSnapshot } from '@/services/backendClient';
import { StageBar, StatusChip } from './SeparationProgress';

const FEED_LABEL: Record<FeedState, { text: string; className: string; title: string }> = {
  live: { text: 'Live', className: 'bg-lime', title: 'Progress streams over a WebSocket' },
  polling: { text: 'Polling', className: 'bg-amber', title: 'WebSocket unavailable: checking once a second' },
  connecting: { text: 'Connecting', className: 'bg-amber animate-pulse', title: 'Connecting to the stem server' },
  offline: { text: 'Offline', className: 'bg-danger', title: 'The stem server is not reachable' },
};

/** Stem server status: device, installed engines, connection. */
export function ServerStatus() {
  const feedState = useDecomposerStore((s) => s.feed);
  const health = useDecomposerStore((s) => s.health);
  const backend = useAppStore((s) => s.backend);
  const feed = FEED_LABEL[feedState];
  const engine = (ok: boolean | undefined, label: string) => (
    <span className={ok ? 'text-lime' : 'text-muted line-through'} title={ok ? `${label} installed` : `${label} not installed — run npm run backend:setup`}>
      {label}
    </span>
  );
  return (
    <div className="flex flex-col gap-1.5 rounded-xl bg-panel px-3 py-2.5 ring-1 ring-edge">
      <div className="flex items-center gap-2">
        <span className="text-[10px] font-bold uppercase tracking-widest text-muted">Stem server</span>
        <span className="ml-auto flex items-center gap-1.5 text-[10px] text-muted" title={feed.title}>
          <span className={`h-1.5 w-1.5 rounded-full ${feed.className}`} />
          {feed.text}
        </span>
      </div>
      {health ? (
        <>
          <div className="flex items-center gap-2 text-[11px]">
            <span className="rounded bg-panel-2 px-1.5 py-0.5 font-mono text-[10px] uppercase text-text">{health.device}</span>
            <span className="min-w-0 flex-1 truncate text-muted" title={health.device_detail}>
              {health.device_detail}
            </span>
          </div>
          <div className="flex gap-3 text-[10px]">
            {engine(health.engines.demucs, 'Demucs')}
            {engine(health.engines.audio_separator, 'audio-separator')}
            {health.torch && <span className="text-muted">torch {health.torch}</span>}
            {health.test_mode && <span className="text-amber">test models</span>}
          </div>
          {health.device === 'unavailable' && (
            <p className="text-[10px] leading-relaxed text-amber">
              PyTorch isn't installed. Run <code className="rounded bg-panel-2 px-1">npm run backend:setup</code> (add <code className="rounded bg-panel-2 px-1">-- --cuda</code> for an NVIDIA GPU).
            </p>
          )}
        </>
      ) : (
        <p className="text-[10px] text-muted">{backend.message ?? 'Waiting for the stem server…'}</p>
      )}
    </div>
  );
}

function JobRow({ job, active }: { job: JobSnapshot; active: boolean }) {
  const open = useDecomposerStore((s) => s.open);
  const cancel = useDecomposerStore((s) => s.cancel);
  const remove = useDecomposerStore((s) => s.remove);
  const name = job.input_name.replace(/^[0-9a-f]{8}_/, '');
  const flags = [job.options.split_vocals && 'lead/backing', job.options.split_drums && 'drum kit'].filter(Boolean).join(' · ');
  return (
    <div
      className={`group flex flex-col gap-1.5 border-b border-edge/50 px-3 py-2 ${active ? 'bg-magenta/10' : 'hover:bg-panel-2'} ${job.status === 'done' ? 'cursor-pointer' : ''}`}
      onClick={() => job.status === 'done' && !active && void open(job.id)}
      title={job.status === 'done' ? 'Open in the studio' : undefined}
    >
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-[11px] text-text" title={name}>
          {name}
        </span>
        <StatusChip job={job} />
      </div>
      {!isTerminal(job.status) && <StageBar job={job} height={5} />}
      <div className="flex items-center gap-2 text-[10px] text-muted">
        <span className="truncate">
          {job.engine_label}
          {flags && ` · ${flags}`}
        </span>
        <span className="ml-auto shrink-0 font-mono">
          {job.status === 'running'
            ? `${Math.round(job.progress * 100)}% · ETA ${formatSeconds(job.eta)}`
            : job.status === 'done'
              ? `${job.stems.length} stems · ${formatSeconds(job.elapsed)}`
              : job.status === 'queued'
                ? 'waiting'
                : ''}
        </span>
      </div>
      {job.status === 'error' && <span className="truncate text-[10px] text-danger" title={job.message ?? ''}>{job.message}</span>}
      <div className="hidden gap-1.5 group-hover:flex">
        {job.status === 'done' && window.leffrel && (
          <button
            className="rounded px-1.5 py-0.5 text-[9px] text-muted ring-1 ring-edge hover:text-text"
            onClick={(e) => {
              e.stopPropagation();
              void window.leffrel!.fs.revealInFolder(job.out_dir);
            }}
          >
            Show files
          </button>
        )}
        {!isTerminal(job.status) && (
          <button
            className="rounded px-1.5 py-0.5 text-[9px] text-danger ring-1 ring-danger/40"
            onClick={(e) => {
              e.stopPropagation();
              void cancel(job.id);
            }}
          >
            Cancel
          </button>
        )}
        {isTerminal(job.status) && (
          <button
            className="rounded px-1.5 py-0.5 text-[9px] text-muted ring-1 ring-edge hover:text-danger"
            title="Delete this separation and its stem files"
            onClick={(e) => {
              e.stopPropagation();
              void remove(job.id);
            }}
          >
            Delete
          </button>
        )}
      </div>
    </div>
  );
}

/** Every separation the server knows: running and queued first, then finished ones (click to open). */
export function JobQueue() {
  const jobs = useDecomposerStore((s) => s.jobs);
  const studioJobId = useDecomposerStore((s) => s.studioJobId);
  const rank = (j: JobSnapshot) => (j.status === 'running' ? 0 : j.status === 'queued' ? 1 : 2);
  const list = Object.values(jobs).sort((a, b) => rank(a) - rank(b) || (rank(a) === 1 ? a.created_at - b.created_at : (b.finished_at ?? b.created_at) - (a.finished_at ?? a.created_at)));
  const active = list.filter((j) => !isTerminal(j.status)).length;
  return (
    <div className="flex min-h-0 flex-1 flex-col rounded-xl bg-panel ring-1 ring-edge">
      <div className="flex items-center gap-2 border-b border-edge px-3 py-2">
        <span className="text-[10px] font-bold uppercase tracking-widest text-muted">Separations</span>
        {active > 0 && <span className="rounded bg-magenta/20 px-1.5 text-[9px] font-bold text-magenta">{active} active</span>}
        <span className="ml-auto text-[10px] text-muted">{list.length}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {list.length === 0 && <p className="p-3 text-[11px] leading-relaxed text-muted">Separations show up here and stay available after a restart. Drop several files at once to queue them.</p>}
        {list.map((job) => (
          <JobRow key={job.id} job={job} active={job.id === studioJobId} />
        ))}
      </div>
    </div>
  );
}
