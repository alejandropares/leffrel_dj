import { useState } from 'react';
import { encodeAudioBuffer } from '@/engine/wav';
import { formatTime, useAnimationFrame } from '@/lib/useAnimationFrame';
import { importDropped, pickAudio } from '@/services/audioImport';
import { notify, useAppStore } from '@/store/appStore';
import { loadItemToDeck, setControllerModel } from '@/store/controlRouter';
import { useDawStore } from '@/store/dawStore';
import { getAuditionPlayer, STEM_COLORS, STEM_LABELS, useDecomposerStore } from '@/store/decomposerStore';
import { useDjStore } from '@/store/djStore';
import { newId, useLibraryStore } from '@/store/libraryStore';
import type { SeparationEngine } from '@/services/backendClient';
import { StemWaveformStack } from './StemWaveformStack';

const ENGINES: { id: SeparationEngine; label: string; hint: string }[] = [
  { id: 'demucs', label: 'Demucs htdemucs_6s', hint: '6 stems in one pass. Fast, solid all-rounder.' },
  { id: 'bs_roformer', label: 'BS-RoFormer + Demucs', hint: 'Best vocal isolation, then Demucs splits the instrumental.' },
  { id: 'mel_roformer', label: 'Mel-Band RoFormer + Demucs', hint: 'Alternative RoFormer vocals; smoother on dense mixes.' },
];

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

/** Module 3: AI Stem Decomposer Studio. */
export function DecomposerStudio() {
  const s = useDecomposerStore();
  const backend = useAppStore((a) => a.backend);
  const setWorkspace = useAppStore((a) => a.setWorkspace);
  const [zoom, setZoom] = useState(1);
  const [scroll, setScroll] = useState(0);
  const [targetDeck, setTargetDeck] = useState(0);
  const [dragOver, setDragOver] = useState(false);

  const duration = s.source?.buffer.duration ?? 1;
  const span = duration / zoom;
  const start = Math.min(scroll, duration - span);
  const view = { start: Math.max(0, start), end: Math.max(0, start) + span };
  const progress = s.job?.progress ?? 0;
  const backendReady = backend.state === 'ready';
  const baseName = s.source?.name.replace(/\.[^.]+$/, '') ?? 'stems';

  const onDrop = async (files: FileList) => {
    const [first] = await importDropped(files);
    if (first) await s.setSource(first);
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

  return (
    <div
      className="flex h-full flex-col gap-3 overflow-auto p-4"
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        void onDrop(e.dataTransfer.files);
      }}
    >
      <div className="flex flex-wrap items-end gap-4 rounded-xl bg-panel p-4 ring-1 ring-edge">
        <div className="flex flex-col gap-1">
          <span className="text-[10px] font-bold uppercase tracking-widest text-muted">Source</span>
          <div className="flex items-center gap-2">
            <button
              className="rounded bg-cyan/15 px-3 py-1.5 text-xs font-semibold text-cyan ring-1 ring-cyan/40 hover:bg-cyan/25"
              onClick={async () => {
                const [first] = await pickAudio(false);
                if (first) await s.setSource(first);
              }}
              disabled={s.busy}
            >
              Import .wav / .flac / .mp3
            </button>
            <span className="max-w-72 truncate text-xs text-text">{s.source?.name ?? 'No file loaded — or drop one here'}</span>
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-[10px] font-bold uppercase tracking-widest text-muted">Model</span>
          <select
            className="rounded bg-panel-2 px-2 py-1.5 text-xs text-text ring-1 ring-edge"
            value={s.options.engine}
            onChange={(e) => s.setOptions({ engine: e.target.value as SeparationEngine })}
            title={ENGINES.find((e) => e.id === s.options.engine)?.hint}
          >
            {ENGINES.map((e) => (
              <option key={e.id} value={e.id}>
                {e.label}
              </option>
            ))}
          </select>
        </div>

        <label className="flex items-center gap-1.5 text-xs text-text">
          <input type="checkbox" className="accent-magenta" checked={s.options.splitVocals} onChange={(e) => s.setOptions({ splitVocals: e.target.checked })} />
          Lead / backing vocals
        </label>
        <label className="flex items-center gap-1.5 text-xs text-text">
          <input type="checkbox" className="accent-amber" checked={s.options.splitDrums} onChange={(e) => s.setOptions({ splitDrums: e.target.checked })} />
          Kick / snare / toms / hats
        </label>

        <div className="flex flex-col gap-1">
          <span className="text-[10px] font-bold uppercase tracking-widest text-muted">Format</span>
          <select
            className="rounded bg-panel-2 px-2 py-1.5 text-xs text-text ring-1 ring-edge"
            value={s.options.outputFormat}
            onChange={(e) => s.setOptions({ outputFormat: e.target.value as 'wav24' | 'wav32f' | 'wav16' })}
          >
            <option value="wav24">WAV 24-bit</option>
            <option value="wav32f">WAV 32-bit float</option>
            <option value="wav16">WAV 16-bit</option>
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-[10px] font-bold uppercase tracking-widest text-muted">Quality (shifts)</span>
          <input
            type="number"
            min={0}
            max={10}
            value={s.options.shifts}
            onChange={(e) => s.setOptions({ shifts: Math.max(0, Math.min(10, Number(e.target.value))) })}
            className="w-16 rounded bg-panel-2 px-2 py-1.5 text-xs text-text ring-1 ring-edge"
          />
        </div>

        <div className="ml-auto flex items-center gap-2">
          {s.busy ? (
            <button className="rounded bg-danger/20 px-4 py-2 text-xs font-bold text-danger ring-1 ring-danger/50" onClick={() => void s.cancel()}>
              Cancel
            </button>
          ) : (
            <button
              className="rounded bg-magenta px-4 py-2 text-xs font-bold text-bg shadow-[0_0_16px_var(--color-magenta)] disabled:opacity-40 disabled:shadow-none"
              disabled={!s.source || !backendReady}
              onClick={() => void s.separate()}
              title={backendReady ? undefined : 'Waiting for the stem server'}
            >
              Separate stems
            </button>
          )}
        </div>
      </div>

      {(s.busy || s.job) && (
        <div className="rounded-xl bg-panel px-4 py-3 ring-1 ring-edge">
          <div className="mb-1.5 flex justify-between text-[11px]">
            <span className="text-text">{s.job?.stage ?? 'Starting…'}</span>
            <span className="font-mono text-muted">
              {(progress * 100).toFixed(0)}% · {backend.device ?? 'device unknown'}
            </span>
          </div>
          <div className="h-1.5 overflow-hidden rounded bg-[#0b0c11]">
            <div
              className="h-full rounded bg-gradient-to-r from-cyan via-magenta to-amber transition-[width] duration-200"
              style={{ width: `${Math.max(2, progress * 100)}%` }}
            />
          </div>
          {s.job?.status === 'error' && <p className="mt-2 text-[11px] text-danger">{s.job.message}</p>}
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
        </div>
      ) : (
        <div
          className={`flex flex-1 flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed p-10 text-center transition-colors ${dragOver ? 'border-magenta bg-magenta/5' : 'border-edge'}`}
        >
          <p className="text-sm text-text">Drop a track here to separate it into stems</p>
          <p className="max-w-md text-xs text-muted">
            Vocals (lead/backing), drums (kick, snare, toms, hats), bass, guitar, piano/keys and synths/other — phase-aligned, ready for the DAW or live stem mixing on the FLX10 layout.
          </p>
        </div>
      )}
    </div>
  );
}
