import { useState, type ReactNode } from 'react';
import { Fader } from '@/components/controls/Fader';
import { LevelMeter } from '@/components/controls/LevelMeter';
import { fmtSec, ParamKnob } from '@/components/instruments/ParamKnob';
import { useDawStore } from '@/store/dawStore';
import { dbToFader, faderToDb, formatDb, type Track } from '@/studio/model';
import { StudioEngine } from '@/studio/StudioEngine';
import { FxRack } from './FxRack';

const DELAY_TIMES = [
  { beats: 0.25, label: '1/16' },
  { beats: 0.5, label: '1/8' },
  { beats: 0.75, label: '1/8 dotted' },
  { beats: 1, label: '1/4' },
  { beats: 1.5, label: '1/4 dotted' },
  { beats: 2, label: '1/2' },
];

function Strip({ name, color, children, meter, volumeDb, onVolume, footer, width = 104, headerExtra }: { name: string; color: string; children?: ReactNode; meter: Parameters<typeof LevelMeter>[0]['meter']; volumeDb: number; onVolume(db: number): void; footer?: ReactNode; width?: number; headerExtra?: ReactNode }) {
  return (
    <div className="flex shrink-0 flex-col items-center gap-2 overflow-y-auto rounded-xl bg-panel px-1.5 py-2 ring-1 ring-edge transition-[width] duration-150" style={{ width }}>
      <div className="flex w-full items-center gap-1.5 px-1">
        <span className="h-3 w-1 rounded" style={{ background: color }} />
        <span className="min-w-0 flex-1 truncate text-[10px] font-semibold text-text" title={name}>
          {name}
        </span>
        {headerExtra}
      </div>
      <div className="flex flex-1 flex-col items-center gap-1">{children}</div>
      <div className="flex items-end gap-1.5">
        <LevelMeter meter={meter} height={150} width={10} />
        <Fader value={dbToFader(volumeDb)} onChange={(v) => onVolume(faderToDb(v))} length={150} color={color} defaultValue={dbToFader(0)} />
      </div>
      <span className="font-mono text-[10px] text-text">{formatDb(volumeDb)} dB</span>
      {footer}
    </div>
  );
}

function TrackStrip({ track }: { track: Track }) {
  const s = useDawStore();
  const [rackOpen, setRackOpen] = useState(false);
  const m = track.mixer;
  const strip = StudioEngine.getGraph()?.strip(track.id);
  const key = (k: string) => `mx:${track.id}:${k}`;
  const toggle = (on: boolean, color: string, label: string, title: string, onClick: () => void) => (
    <button
      title={title}
      className="h-5 flex-1 rounded text-[9px] font-bold"
      style={{ background: on ? color : 'transparent', color: on ? '#0d0e12' : '#7c8199', boxShadow: on ? `0 0 6px ${color}` : 'inset 0 0 0 1px #2a2e40' }}
      onClick={onClick}
    >
      {label}
    </button>
  );
  return (
    <Strip
      name={track.name}
      color={track.color}
      width={rackOpen ? 236 : 104}
      headerExtra={
        <button
          className={`rounded px-1 text-[8px] font-bold ${rackOpen ? 'bg-cyan text-bg' : track.mixer.inserts.length ? 'text-cyan ring-1 ring-cyan/50' : 'text-muted ring-1 ring-edge'}`}
          onClick={() => setRackOpen((v) => !v)}
          title={rackOpen ? 'Collapse the FX rack' : 'Expand the FX rack (insert effects)'}
        >
          FX{track.mixer.inserts.length ? ` ${track.mixer.inserts.length}` : ''}
        </button>
      }
      meter={strip?.meter}
      volumeDb={m.volumeDb}
      onVolume={(db) => s.patchMixer(track.id, { volumeDb: db }, key('vol'))}
      footer={
        <div className="flex w-full gap-1 px-1">
          {toggle(m.muted, '#ff3b5c', 'M', 'Mute', () => s.patchMixer(track.id, { muted: !m.muted }))}
          {toggle(m.soloed, '#ffb020', 'S', 'Solo', () => s.patchMixer(track.id, { soloed: !m.soloed }))}
          {track.kind === 'instrument' && toggle(track.armed, '#ff3b5c', '●', 'Arm', () => s.patchTrack(track.id, { armed: !track.armed }))}
        </div>
      }
    >
      <div className="grid grid-cols-2 gap-x-0.5">
        <ParamKnob label="High" value={m.eq.high} min={-15} max={15} bipolar defaultValue={0} format={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`} onChange={(v) => s.patchMixer(track.id, { eq: { ...m.eq, high: v } }, key('eqh'))} size={26} />
        <ParamKnob label="Mid" value={m.eq.mid} min={-15} max={15} bipolar defaultValue={0} format={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`} onChange={(v) => s.patchMixer(track.id, { eq: { ...m.eq, mid: v } }, key('eqm'))} size={26} />
        <ParamKnob label="Low" value={m.eq.low} min={-15} max={15} bipolar defaultValue={0} format={(v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`} onChange={(v) => s.patchMixer(track.id, { eq: { ...m.eq, low: v } }, key('eql'))} size={26} />
        <ParamKnob label="Pan" value={m.pan} min={-1} max={1} bipolar defaultValue={0} format={(v) => (Math.abs(v) < 0.02 ? 'C' : `${v < 0 ? 'L' : 'R'}${Math.round(Math.abs(v) * 100)}`)} onChange={(v) => s.patchMixer(track.id, { pan: v }, key('pan'))} size={26} />
      </div>
      <div className="flex w-full items-center justify-between gap-1 border-t border-edge/60 px-1 pt-1">
        <button
          className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${m.comp.enabled ? 'bg-amber text-bg' : 'text-muted ring-1 ring-edge'}`}
          onClick={() => s.patchMixer(track.id, { comp: { ...m.comp, enabled: !m.comp.enabled } })}
          title="Compressor on/off"
        >
          COMP
        </button>
        <ParamKnob label="Thresh" value={m.comp.threshold} min={-48} max={0} defaultValue={-18} format={(v) => `${v.toFixed(0)}`} onChange={(v) => s.patchMixer(track.id, { comp: { ...m.comp, threshold: v } }, key('ct'))} size={22} color="var(--color-amber)" />
      </div>
      <div className="flex gap-0.5 border-t border-edge/60 pt-1">
        <ParamKnob label="Reverb" value={m.sends[0]} min={0} max={1} format={(v) => `${Math.round(v * 100)}`} onChange={(v) => s.patchMixer(track.id, { sends: [v, m.sends[1]] }, key('sa'))} size={24} color="var(--color-lime)" />
        <ParamKnob label="Delay" value={m.sends[1]} min={0} max={1} format={(v) => `${Math.round(v * 100)}`} onChange={(v) => s.patchMixer(track.id, { sends: [m.sends[0], v] }, key('sb'))} size={24} color="var(--color-magenta)" />
      </div>
      <FxRack track={track} expanded={rackOpen} />
    </Strip>
  );
}

/** Console view: one strip per track, the reverb and delay returns, and the master. */
export function MixerView() {
  const project = useDawStore((s) => s.project);
  const update = useDawStore((s) => s.update);
  const graph = StudioEngine.getGraph();
  const r = project.returns;
  return (
    <div className="flex min-h-0 flex-1 gap-2 overflow-x-auto rounded-xl bg-bg p-1">
      {project.tracks.map((t) => (
        <TrackStrip key={t.id} track={t} />
      ))}
      {project.tracks.length === 0 && <div className="flex w-64 items-center justify-center text-[11px] text-muted">No tracks yet</div>}
      <div className="mx-1 w-px shrink-0 bg-edge" />
      <Strip name="Reverb return" color="#a6ff3b" meter={graph?.reverb.meter} volumeDb={r.reverb.levelDb} onVolume={(db) => update((p) => ({ ...p, returns: { ...p.returns, reverb: { ...p.returns.reverb, levelDb: db } } }), 'ret:rl')}>
        <ParamKnob label="Size" value={r.reverb.seconds} min={0.4} max={8} scale="log" format={fmtSec} onChange={(v) => update((p) => ({ ...p, returns: { ...p.returns, reverb: { ...p.returns.reverb, seconds: v } } }), 'ret:rs')} color="var(--color-lime)" />
      </Strip>
      <Strip name="Delay return" color="#ff2bd6" meter={graph?.delay.meter} volumeDb={r.delay.levelDb} onVolume={(db) => update((p) => ({ ...p, returns: { ...p.returns, delay: { ...p.returns.delay, levelDb: db } } }), 'ret:dl')}>
        <select
          className="w-full rounded bg-panel-2 px-1 py-0.5 text-[10px] text-text ring-1 ring-edge"
          value={r.delay.beats}
          onChange={(e) => update((p) => ({ ...p, returns: { ...p.returns, delay: { ...p.returns.delay, beats: Number(e.target.value) } } }))}
          title="Delay time, synced to the project tempo"
        >
          {DELAY_TIMES.map((d) => (
            <option key={d.beats} value={d.beats}>
              {d.label}
            </option>
          ))}
        </select>
        <ParamKnob label="Feedback" value={r.delay.feedback} min={0} max={0.9} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => update((p) => ({ ...p, returns: { ...p.returns, delay: { ...p.returns.delay, feedback: v } } }), 'ret:df')} color="var(--color-magenta)" />
      </Strip>
      <Strip width={118} name="Master" color="#e6e8f0" meter={graph?.masterMeter} volumeDb={project.master.volumeDb} onVolume={(db) => update((p) => ({ ...p, master: { volumeDb: db } }), 'master')}>
        <span className="px-1 text-center text-[9px] leading-snug text-muted">Into the app master (limiter) together with the decks</span>
      </Strip>
    </div>
  );
}
