import { useEffect, useState } from 'react';
import { encodeAudioBuffer } from '@/engine/wav';
import { formatTime, useAnimationFrame } from '@/lib/useAnimationFrame';
import { isTerminal } from '@/services/backendClient';
import { importDropped, pickAudio, type ImportedAudio } from '@/services/audioImport';
import { notify, useAppStore } from '@/store/appStore';
import { loadItemToDeck, setControllerModel } from '@/store/controlRouter';
import { useDawStore } from '@/store/dawStore';
import { getAuditionPlayer, STEM_COLORS, STEM_LABELS, useDecomposerStore } from '@/store/decomposerStore';
import { useDjStore } from '@/store/djStore';
import { newId, useLibraryStore } from '@/store/libraryStore';
import { JobQueue, ServerStatus } from './JobQueue';
import { ModelPicker } from './ModelPicker';
import { SeparationProgress } from './SeparationProgress';
import { StemWaveformStack } from './StemWaveformStack';

function Transport() {
  const source = useDecomposerStore((s) => s.source);
  const [time, setTime] = useState('0:00.0');
  const [playing, setPlaying] = useState(false);
  useAnimationFrame(() => {
    const player = getAuditionPlayer();
    const t = formatTime(player.getPosition());
    if (t !== time) setTime(t);
    if (player.playing !== playing) setPlaying(player.playing);
  });
  if (!source) return null;
  return (
    <div className="flex items-center gap-2">
      <button
        className="h-9 w-9 rounded-full bg-lime/90 text-sm font-bold text-bg shadow-[0_0_12px_var(--color-lime)]"
        title="Play / pause (Space)"
        onClick={() => {
          const player = getAuditionPlayer();
          if (player.playing) player.pause();
          else player.play();
        }}
      >
        {playing ? '❚❚' : '▶'}
      </button>
      <button
        className="h-9 w-9 rounded-full bg-panel-2 text-sm text-text ring-1 ring-edge"
        title="Stop"
        onClick={() => {
          const player = getAuditionPlayer();
          player.pause();
          player.seek(0);
        }}
      >
        ■
      </button>
      <span className="font-mono text-sm text-text">{time}</span>
      <span className="font-mono text-xs text-muted">/ {formatTime(source.buffer.duration)}</span>
    </div>
  );
}

/** Module 3: AI Stem Decomposer — pick a model, watch the separation live, audition and route the stems. */
export function DecomposerStudio() {
  const s = useDecomposerStore();
  const setWorkspace = useAppStore((a) => a.setWorkspace);
  const [zoom, setZoom] = useState(1);
  const [scroll, setScroll] = useState(0);
  const [targetDeck, setTargetDeck] = useState(0);
  const [dragOver, setDragOver] = useState(false);

  useEffect(() => {
    s.ensureFeed();
    void s.refreshServerInfo();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Space toggles audition playback (unless typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || (e.target as HTMLElement).closest('input, select, textarea, button')) return;
      e.preventDefault();
      const player = getAuditionPlayer();
      if (player.playing) player.pause();
      else player.play();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const job = s.studioJobId ? s.jobs[s.studioJobId] : undefined;
  const busy = Boolean(job && !isTerminal(job.status));
  const duration = s.source?.buffer.duration ?? 1;
  const span = duration / zoom;
  const start = Math.min(scroll, duration - span);
  const view = { start: Math.max(0, start), end: Math.max(0, start) + span };
  const serverReady = s.feed === 'live' || s.feed === 'polling';
  const baseName = s.source?.name.replace(/\.[^.]+$/, '') ?? 'stems';

  /** One track opens in the studio; several are queued with the current settings. */
  const handleAudios = async (audios: ImportedAudio[]) => {
    if (audios.length === 1) await s.setSource(audios[0]!);
    else if (audios.length > 1) {
      if (!s.source) await s.setSource(audios[0]!);
      await s.enqueue(audios);
    }
  };

  const sendToDaw = () => {
    useDawStore.getState().addAlignedTracks(
      baseName,
      s.stems.map((stem) => ({ name: STEM_LABELS[stem.name] ?? stem.name, color: STEM_COLORS[stem.name] ?? '#00e5ff', buffer: stem.buffer, waveform: stem.waveform })),
    );
    notify('success', `Added ${s.stems.length} aligned tracks to the arrangement`);
    setWorkspace('daw');
  };

  const loadToDeck = async () => {
    const item = useLibraryStore.getState().add({
      id: newId('stems'),
      kind: 'stems',
      title: `${baseName} (stems)`,
      sourcePath: s.source?.path,
      stems: s.stems.map((stem) => ({ name: stem.name, buffer: stem.buffer })),
    });
    // Live stem mixing needs the FLX10 layout (Part ISO buttons); decks 3/4 only exist there.
    if (useDjStore.getState().controller !== 'DDJ-FLX10') setControllerModel('DDJ-FLX10');
    await loadItemToDeck(targetDeck, item);
    setWorkspace('dj');
  };

  const exportStems = async () => {
    const files = s.stems.map((stem) => ({ name: `${baseName} - ${STEM_LABELS[stem.name] ?? stem.name}.wav`, data: encodeAudioBuffer(stem.buffer, 24) }));
    if (window.leffrel) {
      const dir = await window.leffrel.fs.chooseDirectory('Export stems to…');
      if (!dir) return;
      const written = await window.leffrel.fs.writeFilesToDirectory(dir, files);
      notify('success', `Exported ${written.length} stems to ${dir}`);
      if (written[0]) await window.leffrel.fs.revealInFolder(written[0]);
    } else {
      for (const file of files) {
        const url = URL.createObjectURL(new Blob([file.data], { type: 'audio/wav' }));
        const a = document.createElement('a');
        a.href = url;
        a.download = file.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
      }
    }
  };

  const separateButton = (
    <div className="flex items-center gap-2">
      {job?.status === 'done' && (
        <button
          className="rounded px-3 py-2 text-[11px] font-semibold text-muted ring-1 ring-edge hover:text-text"
          title="Separate again with the current settings, ignoring any cached result"
          onClick={() => void s.separate(true)}
        >
          Re-run
        </button>
      )}
      <button
        className="rounded bg-magenta px-5 py-2 text-xs font-bold text-bg shadow-[0_0_16px_var(--color-magenta)] disabled:opacity-40 disabled:shadow-none"
        disabled={!s.source || !serverReady || busy}
        onClick={() => void s.separate()}
        title={!serverReady ? 'Waiting for the stem server' : busy ? 'This track is being separated' : 'Separate with the settings above'}
      >
        {busy ? 'Separating…' : 'Separate stems'}
      </button>
    </div>
  );

  return (
    <div
      className="flex h-full gap-3 p-3"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        void importDropped(e.dataTransfer.files).then(handleAudios);
      }}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
        {/* Source + settings */}
        <div className={`flex flex-col gap-3 rounded-xl bg-panel p-4 ring-1 transition-colors ${dragOver ? 'ring-2 ring-magenta' : 'ring-edge'}`}>
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-[10px] font-bold uppercase tracking-widest text-muted">Source</span>
            <button
              className="rounded bg-cyan/15 px-3 py-1.5 text-xs font-semibold text-cyan ring-1 ring-cyan/40 hover:bg-cyan/25"
              onClick={async () => handleAudios(await pickAudio(true))}
            >
              Import audio…
            </button>
            {s.source ? (
              <span className="flex min-w-0 items-center gap-2 text-xs">
                <span className="truncate text-text">{s.source.name}</span>
                <span className="font-mono text-muted">{formatTime(s.source.buffer.duration).slice(0, -2)}</span>
                <span className="font-mono text-muted">{s.source.buffer.sampleRate / 1000} kHz</span>
                {!busy && (
                  <button className="text-[10px] text-muted hover:text-text" onClick={() => s.reset()} title="Close this track">
                    ✕
                  </button>
                )}
              </span>
            ) : (
              <span className="text-xs text-muted">WAV, FLAC, AIFF, MP3, OGG or M4A — drop one track, or several to queue them</span>
            )}
            <div className="ml-auto">{separateButton}</div>
          </div>
          <ModelPicker disabled={busy} />
        </div>

        {job && <SeparationProgress job={job} onCancel={() => void s.cancel(job.id)} onRetry={() => void s.separate(true)} />}

        {s.loading && (
          <div className="flex items-center gap-3 rounded-xl bg-panel px-4 py-2 ring-1 ring-edge">
            <span className="text-[11px] text-text">Loading stems</span>
            <div className="h-1.5 flex-1 overflow-hidden rounded bg-[#0b0c11]">
              <div className="h-full rounded bg-cyan transition-[width] duration-150" style={{ width: `${(s.loading.done / s.loading.total) * 100}%` }} />
            </div>
            <span className="font-mono text-[11px] text-muted">
              {s.loading.done}/{s.loading.total}
            </span>
          </div>
        )}

        {s.source ? (
          <div className="flex flex-col gap-3 rounded-xl bg-panel p-4 ring-1 ring-edge">
            <div className="flex flex-wrap items-center gap-4">
              <Transport />
              <div className="flex items-center gap-2 text-[10px] text-muted">
                Zoom
                <input type="range" min={1} max={32} step={0.5} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} className="w-28 accent-cyan" />
                Scroll
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, duration - span)}
                  step={0.1}
                  value={Math.min(scroll, duration - span)}
                  onChange={(e) => setScroll(Number(e.target.value))}
                  className="w-40 accent-cyan"
                  disabled={zoom <= 1}
                />
              </div>
              {s.stems.length > 0 && (
                <div className="ml-auto flex items-center gap-2">
                  <button className="rounded bg-cyan/15 px-3 py-1.5 text-xs font-semibold text-cyan ring-1 ring-cyan/40 hover:bg-cyan/25" onClick={sendToDaw}>
                    Send to DAW
                  </button>
                  <div className="flex items-center overflow-hidden rounded ring-1 ring-amber/40">
                    <button className="bg-amber/15 px-3 py-1.5 text-xs font-semibold text-amber hover:bg-amber/25" onClick={() => void loadToDeck()}>
                      Load to DJ Deck
                    </button>
                    <select className="bg-panel-2 px-1 py-1.5 text-xs text-amber" value={targetDeck} onChange={(e) => setTargetDeck(Number(e.target.value))}>
                      {[0, 1, 2, 3].map((d) => (
                        <option key={d} value={d}>
                          {d + 1}
                        </option>
                      ))}
                    </select>
                  </div>
                  <button className="rounded bg-lime/15 px-3 py-1.5 text-xs font-semibold text-lime ring-1 ring-lime/40 hover:bg-lime/25" onClick={() => void exportStems()}>
                    Export stems (.wav)
                  </button>
                </div>
              )}
            </div>
            <StemWaveformStack view={view} />
            {s.stems.length === 0 && !busy && !s.loading && (
              <p className="text-center text-[11px] text-muted">Choose a model above and press Separate stems. Stems appear here, phase-aligned with the original.</p>
            )}
          </div>
        ) : (
          <div
            className={`flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-10 text-center transition-colors ${dragOver ? 'border-magenta bg-magenta/5' : 'border-edge'}`}
          >
            <p className="text-sm text-text">Drop a track here to separate it into stems</p>
            <p className="max-w-md text-xs text-muted">
              Vocals (lead/backing), drums (kick, snare, toms, hats), bass, guitar, piano/keys and synths/other — phase-aligned, ready for the DAW or live stem mixing on the FLX10 layout. Finished separations
              in the list on the right open with one click.
            </p>
          </div>
        )}
      </div>
      <div className="flex w-80 shrink-0 flex-col gap-3">
        <ServerStatus />
        <JobQueue />
      </div>
    </div>
  );
}
