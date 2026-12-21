import { useState } from 'react';
import { ParamKnob, Segmented } from '@/components/instruments/ParamKnob';
import { useDawStore } from '@/store/dawStore';
import { addInsert, formatParam, moveInsert, removeInsert, setInsertParam, toggleInsertBypass } from '@/studio/fx/chain';
import { delaySeconds } from '@/studio/fx/effects';
import { tremoloRate } from '@/studio/fx/keysEffects';
import { EFFECT_DEFINITIONS, EFFECT_TYPES } from '@/studio/fx/registry';
import type { EffectState, EffectType } from '@/studio/fx/types';
import type { Track } from '@/studio/model';

export const TYPE_COLOR: Record<EffectType, string> = {
  reverb: '#a6ff3b',
  delay: '#ff2bd6',
  filter: '#00e5ff',
  saturator: '#ffb020',
  chorus: '#c86bff',
  tape: '#ff8a3d',
  keysVerb: '#7cf5c4',
  ensemble: '#9b8cff',
  envFilter: '#3dd6ff',
  tremolo: '#ff5c8a',
  shaper: '#f5e663',
};

type ChainChange = (chain: EffectState[], mergeKey?: string) => void;

function EffectParams({ chain, effect, bpm, onChange, columns }: { chain: EffectState[]; effect: EffectState; bpm: number; onChange: ChainChange; columns: number }) {
  const definition = EFFECT_DEFINITIONS[effect.type];
  const set = (key: string, value: number) => onChange(setInsertParam(chain, effect.id, key, value), `fx:${effect.id}:${key}`);
  const visible = definition.params.filter((p) => !p.visibleWhen || effect.params[p.visibleWhen.key] === p.visibleWhen.equals);
  const enums = visible.filter((p) => p.unit === 'enum');
  const knobs = visible.filter((p) => p.unit !== 'enum');
  return (
    <div className="flex flex-col gap-1.5 px-1 pb-1.5 pt-1">
      {enums.map((p) =>
        (p.options?.length ?? 0) <= 4 ? (
          <div key={p.key} className="flex items-center justify-between gap-1">
            <span className="text-[8px] uppercase tracking-wider text-muted">{p.label}</span>
            <Segmented value={effect.params[p.key] ?? p.default} options={(p.options ?? []).map((label, i) => ({ value: i, label }))} onChange={(v) => set(p.key, v)} />
          </div>
        ) : (
          <label key={p.key} className="flex items-center justify-between gap-1">
            <span className="text-[8px] uppercase tracking-wider text-muted">{p.label}</span>
            <select className="rounded bg-panel-2 px-1 py-0.5 text-[10px] text-text ring-1 ring-edge" value={effect.params[p.key] ?? p.default} onChange={(e) => set(p.key, Number(e.target.value))}>
              {(p.options ?? []).map((label, i) => (
                <option key={label} value={i}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        ),
      )}
      <div className="grid justify-items-center gap-y-1" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {knobs.map((p) => (
          <ParamKnob
            key={p.key}
            label={p.label}
            value={effect.params[p.key] ?? p.default}
            min={p.min}
            max={p.max}
            scale={p.scale}
            bipolar={p.min < 0}
            defaultValue={p.default}
            format={(v) => formatParam(effect.type, p.key, v)}
            onChange={(v) => set(p.key, v)}
            size={26}
            color={TYPE_COLOR[effect.type]}
          />
        ))}
      </div>
      {effect.type === 'tremolo' && effect.params.sync === 1 && <span className="text-center font-mono text-[9px] text-muted">{tremoloRate(effect.params, bpm).toFixed(2)} Hz at {bpm.toFixed(1)} BPM</span>}
      {effect.type === 'delay' && <span className="text-center font-mono text-[9px] text-muted">{Math.round(delaySeconds(effect.params, bpm) * 1000)} ms at {bpm.toFixed(1)} BPM</span>}
    </div>
  );
}

/**
 * Insert rack of one channel: ordered slots after EQ / compressor. Drag a
 * slot (or use ▲▼) to reorder, ⏻ bypasses, ✕ removes, click a name to show
 * its parameters.
 */
export function FxRack({ track, expanded }: { track: Track; expanded: boolean }) {
  const patchMixer = useDawStore((s) => s.patchMixer);
  const bpm = useDawStore((s) => s.project.bpm);
  return (
    <FxChainEditor
      chain={track.mixer.inserts}
      bpm={bpm}
      expanded={expanded}
      onChange={(inserts, mergeKey) => patchMixer(track.id, { inserts }, mergeKey)}
    />
  );
}

/**
 * Editor for any ordered effect chain (mixer inserts, the Piano FX strip):
 * drag or ▲▼ to reorder, ⏻ bypass, ✕ remove, click a name for its
 * parameters, "+ Add FX" appends.
 */
export function FxChainEditor({
  chain,
  onChange,
  bpm,
  expanded,
  types = EFFECT_TYPES,
  columns = 4,
  title = 'Inserts',
}: {
  chain: EffectState[];
  onChange: ChainChange;
  bpm: number;
  expanded: boolean;
  types?: readonly EffectType[];
  columns?: number;
  title?: string;
}) {
  const [open, setOpen] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const commit = (inserts: EffectState[]) => onChange(inserts);

  return (
    <div className="flex w-full flex-col gap-1 border-t border-edge/60 pt-1">
      <div className="flex items-center justify-between px-1">
        <span className="text-[8px] font-bold uppercase tracking-widest text-muted">{title}</span>
        <span className="font-mono text-[8px] text-muted">{chain.length}</span>
      </div>
      {chain.map((effect, index) => {
        const definition = EFFECT_DEFINITIONS[effect.type];
        const isOpen = expanded && open === effect.id;
        return (
          <div
            key={effect.id}
            draggable
            onDragStart={(e) => {
              setDragId(effect.id);
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('application/x-leffrel-fx', effect.id);
            }}
            onDragOver={(e) => {
              if (!dragId) return;
              e.preventDefault();
              const rect = e.currentTarget.getBoundingClientRect();
              setDropIndex(e.clientY < rect.top + rect.height / 2 ? index : index + 1);
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (dragId && dropIndex !== null) {
                const from = chain.findIndex((x) => x.id === dragId);
                commit(moveInsert(chain, dragId, dropIndex > from ? dropIndex - 1 : dropIndex));
              }
              setDragId(null);
              setDropIndex(null);
            }}
            onDragEnd={() => {
              setDragId(null);
              setDropIndex(null);
            }}
            className={`rounded bg-bg ring-1 ${dropIndex === index && dragId ? 'border-t-2 border-cyan' : ''} ${dropIndex === index + 1 && dragId && index === chain.length - 1 ? 'border-b-2 border-cyan' : ''} ${dragId === effect.id ? 'opacity-40' : ''}`}
            style={{ boxShadow: `inset 2px 0 0 ${effect.bypass ? '#3a3f55' : TYPE_COLOR[effect.type]}`, borderColor: undefined }}
          >
            <div className="group flex items-center gap-1 px-1 py-0.5">
              <span className="cursor-grab text-[9px] text-muted" title="Drag to reorder">
                ⋮⋮
              </span>
              <button
                className={`min-w-0 flex-1 truncate text-left text-[9px] font-semibold ${effect.bypass ? 'text-muted line-through' : 'text-text'}`}
                title={`${definition.label} — ${definition.description}`}
                onClick={() => setOpen(open === effect.id ? null : effect.id)}
              >
                {expanded ? definition.label : definition.short}
              </button>
              {expanded && (
                <>
                  <button className="text-[9px] text-muted hover:text-text disabled:opacity-30" disabled={index === 0} onClick={() => commit(moveInsert(chain, effect.id, index - 1))} title="Move up (earlier in the chain)">
                    ▲
                  </button>
                  <button className="text-[9px] text-muted hover:text-text disabled:opacity-30" disabled={index === chain.length - 1} onClick={() => commit(moveInsert(chain, effect.id, index + 1))} title="Move down">
                    ▼
                  </button>
                </>
              )}
              <button
                className={`text-[10px] ${effect.bypass ? 'text-muted' : 'text-lime'}`}
                onClick={() => commit(toggleInsertBypass(chain, effect.id))}
                title={effect.bypass ? 'Bypassed — click to enable' : 'Active — click to bypass'}
              >
                ⏻
              </button>
              <button className="text-[9px] text-muted hover:text-danger" onClick={() => commit(removeInsert(chain, effect.id))} title="Remove">
                ✕
              </button>
            </div>
            {isOpen && <EffectParams chain={chain} effect={effect} bpm={bpm} onChange={onChange} columns={columns} />}
          </div>
        );
      })}
      <select
        className="w-full rounded bg-panel-2 px-1 py-0.5 text-[9px] text-muted ring-1 ring-edge hover:text-text"
        value=""
        onChange={(e) => {
          const type = e.target.value as EffectType;
          if (!type) return;
          const inserts = addInsert(chain, type);
          commit(inserts);
          setOpen(inserts.at(-1)!.id);
        }}
        title="Add an insert effect at the end of the chain"
      >
        <option value="">+ Add FX</option>
        {types.map((t) => (
          <option key={t} value={t}>
            {EFFECT_DEFINITIONS[t].label}
          </option>
        ))}
      </select>
    </div>
  );
}
