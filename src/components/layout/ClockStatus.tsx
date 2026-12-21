import { useEffect, useState } from 'react';
import { AudioEngine } from '@/engine/AudioEngine';
import type { ClockMode, ClockStatus as Status, DeckMasterSelection } from '@/engine/MasterClock';
import { useAnimationFrame } from '@/lib/useAnimationFrame';
import { useDjStore } from '@/store/djStore';

const MODES: { id: ClockMode; label: string; title: string }[] = [
  { id: 'daw', label: 'DAW', title: 'DAW master: the DAW tempo drives the clock; SYNCed decks time-stretch to it and lock to the DAW playhead' },
  { id: 'deck', label: 'Deck', title: 'Deck master: the master deck drives the clock; its tempo fader and pitch bends move the DAW tempo and the step sequencer' },
  { id: 'free', label: 'Free', title: 'Independent: the decks and the DAW keep separate tempos' },
];

function BeatLeds({ beat, running }: { beat: number; running: boolean }) {
  const inBar = running ? ((Math.floor(beat) % 4) + 4) % 4 : -1;
  return (
    <span className="flex gap-0.5">
      {[0, 1, 2, 3].map((i) => (
        <span key={i} className={`h-2 w-1.5 rounded-sm ${i === inBar ? (i === 0 ? 'bg-danger shadow-[0_0_6px_var(--color-danger)]' : 'bg-cyan shadow-[0_0_6px_var(--color-cyan)]') : 'bg-edge'}`} />
      ))}
    </span>
  );
}

/** Master clock readout and sync-mode switch, in the top bar of every view. */
export function ClockStatus() {
  const clock = AudioEngine.get().clock;
  const [status, setStatus] = useState<Status>(() => clock.status());
  const [, setVersion] = useState(0);
  const synced = useDjStore((s) => s.decks.filter((d) => d?.synced && d.loaded).length);
  useEffect(() => clock.onChange(() => setVersion((v) => v + 1)), [clock]);
  useAnimationFrame(() => {
    const next = clock.status();
    if (
      next.mode !== status.mode ||
      next.selection !== status.selection ||
      Math.abs(next.bpm - status.bpm) > 0.004 ||
      Math.floor(next.beat) !== Math.floor(status.beat) ||
      next.running !== status.running ||
      next.source !== status.source
    )
      setStatus(next);
  });
  const bar = Math.floor(status.beat / 4) + 1;
  const beatInBar = ((Math.floor(status.beat) % 4) + 4) % 4;
  return (
    <div className="app-no-drag flex items-center gap-2 rounded-lg bg-[#05060a] px-2 py-1 ring-1 ring-edge" title="Master clock — the single tempo source for decks, DAW, sequencer and synced FX">
      <div className="flex overflow-hidden rounded ring-1 ring-edge">
        {MODES.map((m) => (
          <button
            key={m.id}
            title={m.title}
            className={`px-1.5 py-0.5 text-[9px] font-bold ${status.mode === m.id ? 'bg-cyan text-bg' : 'text-muted hover:text-text'}`}
            onClick={() => clock.setMode(m.id)}
          >
            {m.label}
          </button>
        ))}
      </div>
      {status.mode === 'deck' && (
        <select
          className="rounded bg-panel-2 px-1 py-0.5 text-[9px] text-text ring-1 ring-edge"
          value={String(status.selection)}
          onChange={(e) => clock.setSelection((e.target.value === 'auto' ? 'auto' : Number(e.target.value)) as DeckMasterSelection)}
          title="Which deck drives the clock: Auto picks the playing deck (or the MASTER button)"
        >
          <option value="auto">Auto</option>
          {[0, 1, 2, 3].map((d) => (
            <option key={d} value={d}>
              Deck {d + 1}
            </option>
          ))}
        </select>
      )}
      <span className="text-[9px] text-muted" title="What is driving the tempo right now">
        {status.source}
      </span>
      <span className="font-mono text-sm tabular-nums text-cyan">{status.bpm.toFixed(2)}</span>
      <span className="text-[9px] text-muted">BPM</span>
      <span className="w-12 font-mono text-[10px] tabular-nums text-text" title="Bar . beat of the master clock">
        {status.running ? `${bar}.${beatInBar + 1}` : '—'}
      </span>
      <BeatLeds beat={status.beat} running={status.running} />
      {synced > 0 && (
        <span className="rounded bg-cyan/15 px-1 text-[9px] font-bold text-cyan" title={`${synced} deck(s) SYNCed to the clock`}>
          SYNC {synced}
        </span>
      )}
    </div>
  );
}
