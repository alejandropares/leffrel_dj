import { useState, useSyncExternalStore } from 'react';
import { FxChainEditor } from '@/components/daw/FxRack';
import { AudioEngine } from '@/engine/AudioEngine';
import { useKeysStore } from '@/store/keysStore';
import { PIANO_STRIP_TYPES } from '@/studio/fx/registry';
import { FX_PRESETS } from '@/studio/keys/presets';

function useClockBpm(): number {
  return useSyncExternalStore(
    (cb) => AudioEngine.get().clock.onTempo(cb),
    () => Math.round(AudioEngine.get().clock.bpm * 100) / 100,
  );
}

/** The Piano FX strip: one-click chains, user presets, lock, and the reorderable chain itself. */
export function PianoFxStrip() {
  const chain = useKeysStore((s) => s.chain);
  const setChain = useKeysStore((s) => s.setChain);
  const fxPresetId = useKeysStore((s) => s.fxPresetId);
  const loadFxPreset = useKeysStore((s) => s.loadFxPreset);
  const userFxPresets = useKeysStore((s) => s.userFxPresets);
  const saveUserFxPreset = useKeysStore((s) => s.saveUserFxPreset);
  const deleteUserFxPreset = useKeysStore((s) => s.deleteUserFxPreset);
  const lockFx = useKeysStore((s) => s.lockFx);
  const set = useKeysStore((s) => s.set);
  const bpm = useClockBpm();
  const [naming, setNaming] = useState<string | null>(null);

  const chip = (id: string, name: string, description: string, user = false) => (
    <div key={id} className={`group flex items-center overflow-hidden rounded ring-1 ${fxPresetId === id ? 'bg-amber/15 ring-amber/60' : 'ring-edge hover:bg-panel-2'}`}>
      <button className={`px-2 py-1 text-[10px] font-semibold ${fxPresetId === id ? 'text-amber' : 'text-text'}`} title={description} onClick={() => loadFxPreset(id)} data-fx-preset={id}>
        {name}
      </button>
      {user && (
        <button className="pr-1.5 text-[10px] text-muted hover:text-danger" title="Delete this user preset" onClick={() => deleteUserFxPreset(id)}>
          ✕
        </button>
      )}
    </div>
  );

  return (
    <div className="flex flex-col gap-2" data-testid="piano-fx">
      <div className="flex items-center gap-2">
        <span className="text-[11px] font-bold text-text">Piano FX</span>
        <span className="font-mono text-[9px] text-muted">{bpm.toFixed(1)} BPM clock</span>
        <label className="ml-auto flex items-center gap-1 text-[10px] text-muted" title="Keep this chain when switching sound presets">
          <input type="checkbox" checked={lockFx} onChange={(e) => set({ lockFx: e.target.checked })} className="accent-amber" />
          Lock FX
        </label>
      </div>
      <div className="flex flex-wrap gap-1">
        {FX_PRESETS.map((p) => chip(p.id, p.name, p.description))}
        {userFxPresets.map((p) => chip(p.id, p.name, 'User preset', true))}
      </div>
      <div className="flex items-center gap-1">
        {naming === null ? (
          <button className="rounded px-2 py-0.5 text-[10px] text-cyan ring-1 ring-cyan/40 hover:bg-cyan/10" onClick={() => setNaming('')} disabled={chain.length === 0}>
            Save chain as preset…
          </button>
        ) : (
          <form
            className="flex flex-1 items-center gap-1"
            onSubmit={(e) => {
              e.preventDefault();
              saveUserFxPreset(naming);
              setNaming(null);
            }}
          >
            <input autoFocus value={naming} onChange={(e) => setNaming(e.target.value)} placeholder="Preset name" className="min-w-0 flex-1 rounded bg-panel-2 px-1.5 py-0.5 text-[10px] text-text ring-1 ring-edge" />
            <button type="submit" className="rounded bg-cyan/20 px-2 py-0.5 text-[10px] text-cyan">
              Save
            </button>
            <button type="button" className="px-1 text-[10px] text-muted" onClick={() => setNaming(null)}>
              Cancel
            </button>
          </form>
        )}
        {chain.length > 0 && naming === null && (
          <button className="ml-auto px-1 text-[10px] text-muted hover:text-danger" onClick={() => setChain([])} title="Remove every effect">
            Clear
          </button>
        )}
      </div>
      <FxChainEditor chain={chain} onChange={(c) => setChain(c)} bpm={bpm} expanded types={PIANO_STRIP_TYPES} columns={4} title="Chain" />
    </div>
  );
}
