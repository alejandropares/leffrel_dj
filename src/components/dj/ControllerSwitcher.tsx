import { useState } from 'react';
import { AudioEngine } from '@/engine/AudioEngine';
import { bindingId } from '@/midi/MidiControllerManager';
import { CONTROLLER_PROFILES, profileById, type ControllerModel } from '@/midi/profiles';
import { notify } from '@/store/appStore';
import { setControllerModel } from '@/store/controlRouter';
import { useDjStore } from '@/store/djStore';

const hex = (n: number) => `0x${n.toString(16).toUpperCase().padStart(2, '0')}`;

/** Hardware selector dropdown plus MIDI status and a MIDI-learn table for correcting addresses. */
export function ControllerSwitcher() {
  const controller = useDjStore((s) => s.controller);
  const midi = useDjStore((s) => s.midi);
  const [showMap, setShowMap] = useState(false);
  const [learning, setLearning] = useState<string | null>(null);
  const [, force] = useState(0);
  const engine = AudioEngine.get();
  const profile = profileById(controller);
  const bindings = engine.midi.effectiveBindings(profile);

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
        <button className="text-[10px] text-muted underline-offset-2 hover:text-text hover:underline" onClick={() => setShowMap((v) => !v)}>
          {showMap ? 'Hide MIDI map' : 'MIDI map & learn'}
        </button>
      </div>

      {showMap && (
        <div className="max-h-64 overflow-auto rounded-lg bg-panel ring-1 ring-edge">
          <div className="sticky top-0 flex items-center justify-between bg-panel px-3 py-1.5 text-[10px] text-muted">
            <span>
              {profile.name}: {bindings.filter((b) => b.verified).length}/{bindings.length} addresses verified. Click Learn, then move the control on your hardware.
            </span>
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
                <th className="px-2 text-left">Type</th>
                <th className="px-2 text-left">Ch</th>
                <th className="px-2 text-left">No.</th>
                <th className="px-2 text-left">Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {bindings.map((b) => {
                const id = bindingId(b);
                return (
                  <tr key={id} className="border-t border-edge/40">
                    <td className="px-2 py-0.5 text-text">
                      {b.control}
                      {b.index !== undefined ? ` #${b.index}` : ''}
                      {b.shift ? ' (shift)' : ''}
                    </td>
                    <td className="px-2">{b.deck !== undefined ? b.deck + 1 : '—'}</td>
                    <td className="px-2">{b.kind === 'cc' ? `CC ${b.encoding}` : 'Note'}</td>
                    <td className="px-2 font-mono">{b.channel + 1}</td>
                    <td className="px-2 font-mono">
                      {hex(b.number)}
                      {b.lsb !== undefined ? `/${hex(b.lsb)}` : ''}
                    </td>
                    <td className={`px-2 ${b.verified ? 'text-lime' : 'text-amber'}`}>{b.verified ? 'verified' : 'unverified'}</td>
                    <td className="px-2">
                      <button
                        className={`rounded px-1.5 ${learning === id ? 'bg-amber text-bg' : 'ring-1 ring-edge hover:text-text'}`}
                        disabled={!midi.connected}
                        onClick={async () => {
                          setLearning(id);
                          const override = await engine.midi.learn(profile, b);
                          setLearning(null);
                          notify('success', `Learned ${b.control} → ${override.kind.toUpperCase()} ch${override.channel + 1} ${hex(override.number)}`);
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
        </div>
      )}
    </div>
  );
}
