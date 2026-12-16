import { useState } from 'react';
import { LevelMeter } from '@/components/controls/LevelMeter';
import { Segmented } from '@/components/instruments/ParamKnob';
import { encodeAudioBuffer } from '@/engine/wav';
import { useAnimationFrame } from '@/lib/useAnimationFrame';
import { pickAudio } from '@/services/audioImport';
import { notify } from '@/store/appStore';
import { useDawStore } from '@/store/dawStore';
import { beatsToSeconds, formatPosition, projectEnd } from '@/studio/model';
import { peakDb, renderProject } from '@/studio/render';
import { StudioEngine } from '@/studio/StudioEngine';
import { GRID_OPTIONS, useTransport } from './useStudio';

function Position() {
  const [text, setText] = useState('1.1.1');
  const [time, setTime] = useState('0:00.0');
  const bpm = useDawStore((s) => s.project.bpm);
  const beatsPerBar = useDawStore((s) => s.project.beatsPerBar);
  useAnimationFrame(() => {
    const beat = StudioEngine.position();
    const t = formatPosition(beat, beatsPerBar);
    if (t !== text) setText(t);
    const seconds = beatsToSeconds(beat, bpm);
    const tt = `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;
    if (tt !== time) setTime(tt);
  });
  return (
    <div className="flex flex-col items-end rounded bg-[#05060a] px-2.5 py-0.5 ring-1 ring-edge">
      <span className="font-mono text-[15px] font-semibold tabular-nums text-cyan">{text}</span>
      <span className="font-mono text-[9px] tabular-nums text-muted">{time}</span>
    </div>
  );
}

async function saveWav(name: string, buffer: AudioBuffer): Promise<void> {
  const data = encodeAudioBuffer(buffer, 24);
  if (window.leffrel) {
    const dir = await window.leffrel.fs.chooseDirectory('Export mixdown to…');
    if (!dir) return;
    const [written] = await window.leffrel.fs.writeFilesToDirectory(dir, [{ name, data }]);
    if (written) await window.leffrel.fs.revealInFolder(written);
    return;
  }
  const url = URL.createObjectURL(new Blob([data], { type: 'audio/wav' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/** Transport, tempo, loop, metronome, grid, edit commands, add / import / export. */
export function TransportBar({ keysEnabled, onKeys }: { keysEnabled: boolean; onKeys(on: boolean): void }) {
  const s = useDawStore();
  const { playing, recording } = useTransport();
  const [busy, setBusy] = useState<string | null>(null);
  const project = s.project;
  const selectedTrack = project.tracks.find((t) => t.id === s.selectedTrackId);

  const exportMix = async () => {
    if (project.tracks.length === 0) return notify('info', 'Nothing to export yet');
    setBusy('Rendering mixdown…');
    try {
      const buffer = await renderProject(project);
      await saveWav(`${project.name} ${Math.round(project.bpm)} BPM.wav`, buffer);
      notify('success', `Exported ${buffer.duration.toFixed(1)} s · peak ${peakDb(buffer).toFixed(1)} dBFS`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const bounce = async () => {
    if (!selectedTrack) return notify('info', 'Select a track to bounce');
    setBusy(`Bouncing ${selectedTrack.name}…`);
    try {
      const buffer = await renderProject(project, { trackIds: [selectedTrack.id], returns: false, limiter: false, to: projectEnd(project), tail: 1 });
      await s.addAudioClip(null, buffer, `${selectedTrack.name} (bounce)`, 0);
      notify('success', `Bounced ${selectedTrack.name} to a new audio track`);
    } catch (error) {
      notify('error', error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(null);
    }
  };

  const btn = 'rounded px-2 py-1 text-[10px] font-semibold ring-1 ring-edge hover:bg-panel-2 disabled:opacity-40';

  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl bg-panel px-3 py-2 ring-1 ring-edge">
      <button className="h-8 w-8 rounded-full bg-panel-2 text-xs text-text ring-1 ring-edge" title="Stop / back to start (Home)" onClick={() => StudioEngine.stop()}>
        ■
      </button>
      <button
        className={`h-9 w-9 rounded-full text-sm font-bold ${playing ? 'bg-amber text-bg shadow-[0_0_12px_var(--color-amber)]' : 'bg-lime/90 text-bg'}`}
        title="Play / pause (Space)"
        onClick={() => StudioEngine.toggle()}
      >
        {playing ? '❚❚' : '▶'}
      </button>
      <button
        className={`h-8 w-8 rounded-full text-sm font-bold ${recording ? 'animate-pulse bg-danger text-bg' : 'text-danger ring-1 ring-danger/50 hover:bg-danger/10'}`}
        title="Record MIDI onto the armed instrument track (Shift+R)"
        onClick={() => (recording ? StudioEngine.stop() : void StudioEngine.record())}
      >
        ●
      </button>
      <Position />
      <label className="flex items-center gap-1 text-[10px] text-muted">
        BPM
        <input
          type="number"
          min={40}
          max={240}
          step={0.5}
          value={project.bpm}
          onChange={(e) => s.update((p) => ({ ...p, bpm: Math.max(40, Math.min(240, Number(e.target.value) || p.bpm)) }), 'bpm')}
          className="w-16 rounded bg-panel-2 px-1.5 py-1 font-mono text-[11px] text-text ring-1 ring-edge"
        />
      </label>
      <button
        className={`${btn} ${project.loop.enabled ? 'bg-lime/20 text-lime ring-lime/50' : 'text-muted'}`}
        title="Loop (drag on the ruler's top strip to set the range)"
        onClick={() => s.update((p) => ({ ...p, loop: { ...p.loop, enabled: !p.loop.enabled } }))}
      >
        ⟲ Loop
      </button>
      <button className={`${btn} ${project.metronome ? 'bg-cyan/20 text-cyan ring-cyan/50' : 'text-muted'}`} title="Metronome" onClick={() => s.update((p) => ({ ...p, metronome: !p.metronome }))}>
        ♩ Click
      </button>
      <label className="flex items-center gap-1 text-[10px] text-muted">
        Grid
        <select className="rounded bg-panel-2 px-1 py-1 text-[10px] text-text ring-1 ring-edge" value={s.grid} onChange={(e) => s.set({ grid: Number(e.target.value) })}>
          {GRID_OPTIONS.map((g) => (
            <option key={g.value} value={g.value}>
              {g.label}
            </option>
          ))}
        </select>
      </label>
      <div className="flex items-center gap-0.5">
        <button className={btn} onClick={() => s.set({ pxPerBeat: Math.max(2, s.pxPerBeat / 1.4) })} title="Zoom out (Ctrl+wheel)">
          −
        </button>
        <button className={btn} onClick={() => s.set({ pxPerBeat: Math.min(400, s.pxPerBeat * 1.4) })} title="Zoom in (Ctrl+wheel)">
          +
        </button>
      </div>
      <div className="mx-1 h-6 w-px bg-edge" />
      <button className={btn} disabled={s.past.length === 0} onClick={s.undo} title="Undo (Ctrl+Z)">
        ↶
      </button>
      <button className={btn} disabled={s.future.length === 0} onClick={s.redo} title="Redo (Ctrl+Shift+Z)">
        ↷
      </button>
      <button className={btn} disabled={s.selectedClipIds.length === 0} onClick={() => s.splitClipsAt(s.selectedClipIds, StudioEngine.position())} title="Split selected clips at the playhead (Ctrl+E)">
        Split
      </button>
      <button className={btn} disabled={s.selectedClipIds.length === 0} onClick={() => s.duplicateClips(s.selectedClipIds)} title="Duplicate (Ctrl+D)">
        Duplicate
      </button>
      <button className={`${btn} hover:text-danger`} disabled={s.selectedClipIds.length === 0} onClick={() => s.deleteClips(s.selectedClipIds)} title="Delete (Del)">
        Delete
      </button>
      <div className="mx-1 h-6 w-px bg-edge" />
      <button
        className={`${btn} text-text`}
        onClick={async () => {
          const audios = await pickAudio(true);
          const target = selectedTrack?.kind === 'audio' ? selectedTrack.id : null;
          for (const [i, a] of audios.entries()) await s.addAudioClip(i === 0 ? target : null, a.buffer, a.name, StudioEngine.position());
        }}
        title="Import audio at the playhead"
      >
        Import audio…
      </button>
      <button
        className={`${btn} ${keysEnabled ? 'bg-magenta/20 text-magenta ring-magenta/50' : 'text-muted'}`}
        onClick={() => onKeys(!keysEnabled)}
        title="Play the selected / armed instrument track from the computer keyboard (A–; keys, Z/X octave)"
      >
        ⌨ Keys
      </button>
      <div className="ml-auto flex items-center gap-2">
        {busy && <span className="animate-pulse text-[10px] text-amber">{busy}</span>}
        <button className={`${btn} text-text`} disabled={!selectedTrack || Boolean(busy)} onClick={() => void bounce()} title="Render the selected track (dry) to a new audio track">
          Bounce track
        </button>
        <button className="rounded bg-lime/15 px-3 py-1 text-[11px] font-semibold text-lime ring-1 ring-lime/40 hover:bg-lime/25 disabled:opacity-40" disabled={Boolean(busy)} onClick={() => void exportMix()}>
          Export WAV
        </button>
        <Segmented
          value={s.view}
          options={[
            { value: 'arrange', label: 'Arrange' },
            { value: 'mixer', label: 'Mixer' },
          ]}
          onChange={(view) => s.set({ view })}
        />
        <LevelMeter meter={StudioEngine.getGraph()?.masterMeter} height={30} width={10} segments={10} />
      </div>
    </div>
  );
}
