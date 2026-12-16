import { useEffect, useState } from 'react';
import { AudioEngine } from '@/engine/AudioEngine';
import { bindingId, type RawMidiMessage } from '@/midi/MidiControllerManager';
import { CONTROLLER_PROFILES, profileById, type ControllerModel } from '@/midi/profiles';
import type { MappingSource } from '@/midi/types';
import { notify } from '@/store/appStore';
import { setControllerModel } from '@/store/controlRouter';
import { useDjStore } from '@/store/djStore';

const hex = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');

const SOURCE_LABEL: Record<MappingSource, { text: string; className: string; title: string }> = {
  'vendor-pdf': { text: 'vendor list', className: 'text-lime', title: "Read from Pioneer DJ / AlphaTheta's MIDI message list" },
  'list-hw': { text: 'list + HW', className: 'text-lime', title: 'Official list, and used by a mapping tested on the hardware' },
  list: { text: 'list', className: 'text-cyan', title: 'Official list (two transcriptions agree)' },
  'list-single': { text: 'list (1 source)', className: 'text-amber', title: 'Official list, one transcription only' },
  learned: { text: 'learned', className: 'text-magenta', title: 'Set with MIDI learn' },
};

function MidiMonitor() {
  const [messages, setMessages] = useState<RawMidiMessage[]>([]);
  useEffect(() => AudioEngine.get().midi.onRaw((m) => setMessages((prev) => [m, ...prev].slice(0, 40))), []);
  return (
    <div className="max-h-40 overflow-auto rounded bg-[#05060a] p-2 font-mono text-[10px]">
      {messages.length === 0 && <span className="text-muted">Move a control on the controller…</span>}
      {messages.map((m, i) => (
        <div key={`${m.time}-${i}`} className={m.matched ? 'text-text' : 'text-amber'}>
          {hex(m.status)} {hex(m.data1)} {hex(m.data2)} <span className="text-muted">ch{(m.status & 0x0f) + 1}</span>
          {!m.matched && <span> — unmapped</span>}
        </div>
      ))}
    </div>
  );
}

/** Hardware selector dropdown plus MIDI status, MIDI monitor and a MIDI-learn table. */
export function ControllerSwitcher() {
  const controller = useDjStore((s) => s.controller);
  const midi = useDjStore((s) => s.midi);
  const [panel, setPanel] = useState<'none' | 'map' | 'monitor'>('none');
  const [learning, setLearning] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [, force] = useState(0);
  const engine = AudioEngine.get();
  const profile = profileById(controller);
  const bindings = engine.midi.effectiveBindings(profile);
  const counts = bindings.reduce<Record<string, number>>((acc, b) => ({ ...acc, [b.source]: (acc[b.source] ?? 0) + 1 }), {});
  const shown = bindings.filter((b) => !filter || `${b.control} ${b.padMode ?? ''}`.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-3">
        <label className="text-[10px] font-bold uppercase tracking-widest text-muted">Controller</label>
        <select
          className="rounded bg-panel-2 px-2 py-1 text-xs text-text ring-1 ring-edge"
          value={controller}
          onChange={(e) => setControllerModel(e.target.value as ControllerModel)}
        >
          {CONTROLLER_PROFILES.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} ({p.decks} decks)
            </option>
          ))}
        </select>
        <span
          className={`flex max-w-72 items-center gap-1.5 truncate rounded-full px-2 py-0.5 text-[10px] ${midi.connected ? 'bg-lime/15 text-lime' : 'bg-edge/60 text-muted'}`}
          title={midi.inputs.map((i) => i.name).join(', ') || 'No MIDI inputs'}
        >
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${midi.connected ? 'bg-lime' : 'bg-muted'}`} />
          {midi.connected
            ? `Connected: ${midi.connected}`
            : !midi.supported
              ? 'Web MIDI unavailable'
              : midi.error
                ? `MIDI error: ${midi.error}`
                : `Virtual controller · ${midi.inputs.length} MIDI input${midi.inputs.length === 1 ? '' : 's'}`}
        </span>
        <button className="text-[10px] text-muted hover:text-text" onClick={() => setPanel((p) => (p === 'map' ? 'none' : 'map'))}>
          MIDI map
        </button>
        <button className="text-[10px] text-muted hover:text-text" onClick={() => setPanel((p) => (p === 'monitor' ? 'none' : 'monitor'))}>
          Monitor
        </button>
      </div>

      {panel === 'monitor' && <MidiMonitor />}

      {panel === 'map' && (
        <div className="max-h-72 overflow-auto rounded-lg bg-panel ring-1 ring-edge">
          <div className="sticky top-0 flex flex-wrap items-center gap-2 bg-panel px-3 py-1.5 text-[10px] text-muted">
            <span className="max-w-xl">
              {profile.name}: {bindings.length} bindings — {profile.provenance}.{' '}
              {Object.entries(counts).map(([source, n]) => (
                <span key={source} className={`mr-2 ${SOURCE_LABEL[source as MappingSource].className}`}>
                  {n} {SOURCE_LABEL[source as MappingSource].text}
                </span>
              ))}
            </span>
            <input
              className="ml-auto w-32 rounded bg-panel-2 px-1.5 py-0.5 text-text ring-1 ring-edge"
              placeholder="Filter…"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
            <button
              className="rounded px-2 py-0.5 ring-1 ring-edge hover:text-text"
              onClick={() => {
                engine.midi.resetOverrides(profile.id);
                force((n) => n + 1);
              }}
            >
              Reset learned
            </button>
          </div>
          <table className="w-full text-[10px]">
            <thead className="text-muted">
              <tr>
                <th className="px-2 text-left">Control</th>
                <th className="px-2 text-left">Deck</th>
                <th className="px-2 text-left">Message</th>
                <th className="px-2 text-left">LED</th>
                <th className="px-2 text-left">Source</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {shown.slice(0, 400).map((b) => {
                const id = bindingId(b);
                const status = (b.kind === 'note' ? 0x90 : 0xb0) | b.channel;
                const src = SOURCE_LABEL[b.source];
                return (
                  <tr key={`${id}-${b.channel}-${b.number}`} className="border-t border-edge/40">
                    <td className="px-2 py-0.5 text-text">
                      {b.control}
                      {b.padMode ? ` ${b.padMode}` : ''}
                      {b.index !== undefined ? ` #${b.index + 1}` : ''}
                      {b.shift ? ' + SHIFT' : ''}
                    </td>
                    <td className="px-2">{b.deck !== undefined ? b.deck + 1 : '—'}</td>
                    <td className="px-2 font-mono">
                      {hex(status)} {hex(b.number)}
                      {b.lsb !== undefined ? ` / ${hex(status)} ${hex(b.lsb)}` : ''}
                      {b.encoding !== 'button' && <span className="text-muted"> {b.encoding}</span>}
                    </td>
                    <td className="px-2 font-mono text-muted">{b.led ? (b.led.number !== undefined ? hex(b.led.number) : b.led.kind === 'rgb' ? 'RGB' : '●') : ''}</td>
                    <td className={`px-2 ${src.className}`} title={src.title}>
                      {src.text}
                    </td>
                    <td className="px-2">
                      <button
                        className={`rounded px-1.5 ${learning === id ? 'bg-amber text-bg' : 'ring-1 ring-edge hover:text-text'}`}
                        disabled={!midi.connected}
                        onClick={async () => {
                          setLearning(id);
                          const override = await engine.midi.learn(profile, b);
                          setLearning(null);
                          notify('success', `Learned ${b.control} → ${override.kind.toUpperCase()} ch${override.channel + 1} 0x${hex(override.number)}`);
                        }}
                      >
                        {learning === id ? 'Move control…' : 'Learn'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {shown.length > 400 && <div className="px-3 py-1 text-[10px] text-muted">Showing 400 of {shown.length} — use the filter.</div>}
        </div>
      )}
    </div>
  );
}
