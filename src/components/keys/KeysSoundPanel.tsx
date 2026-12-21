import { useSyncExternalStore } from 'react';
import { fmtDb, fmtPct, fmtSec, ParamKnob, Segmented } from '@/components/instruments/ParamKnob';
import { AudioEngine } from '@/engine/AudioEngine';
import { notify } from '@/store/appStore';
import { useKeysStore } from '@/store/keysStore';
import { pickAudio } from '@/services/audioImport';
import type { ModelKind, ModelParams } from '@/studio/keys/models';
import { defaultModel, modelLayer, type KeysLayer, type KeysPatch, type KeysPreset, type ModTarget } from '@/studio/keys/patch';
import { KEYS_PRESETS } from '@/studio/keys/presets';
import { buildSampleSet, getSampleSet, listSampleSets, onSampleSetsChange, registerSampleSet } from '@/studio/keys/sampleSets';
import { onZonesChange, prewarmProgress } from '@/studio/keys/zoneCache';
import { cloneParams } from '@/studio/synth/params';
import { SYNTH_PRESETS } from '@/studio/synth/presets';

const CATEGORY_COLOR: Record<KeysPreset['category'], string> = { Acoustic: '#ffb020', Electric: '#ff2bd6', Modern: '#00e5ff' };

const MODEL_LABELS: Record<ModelKind, string> = { acoustic: 'Acoustic strings', tine: 'Tine (Rhodes)', reed: 'Reed (Wurly)', fm: 'FM (DX)', pluck: 'Pluck (Clavi)', glass: 'Glass bars' };
const CHARACTER_LABEL: Record<ModelKind, string> = { acoustic: 'Prepared', tine: 'Bark', reed: 'Growl', fm: 'FM index', pluck: 'Pick pos', glass: 'Harmonic' };

function useZoneProgress(model: ModelParams | null): string | null {
  return useSyncExternalStore(
    (cb) => onZonesChange(cb),
    () => {
      if (!model) return null;
      const p = prewarmProgress(model, AudioEngine.get().ctx.sampleRate);
      return p ? `${p.done}/${p.total}` : null;
    },
  );
}

function useSampleSets() {
  useSyncExternalStore(
    (cb) => onSampleSetsChange(cb),
    () => listSampleSets().length,
  );
  return listSampleSets();
}

/** 15 presets in three columns; clicking loads the sound (and its FX unless FX are locked). */
export function PresetBrowser() {
  const presetId = useKeysStore((s) => s.presetId);
  const loadPreset = useKeysStore((s) => s.loadPreset);
  const patch = useKeysStore((s) => s.patch);
  const main = patch.main.source.engine === 'model' && !getSampleSet(patch.main.source.sampleSetId) ? patch.main.source.model : null;
  const progress = useZoneProgress(main);
  return (
    <div className="flex flex-col gap-2" data-testid="keys-presets">
      <div className="flex items-center gap-2">
        <span className="text-[11px] font-bold text-text">Sound</span>
        <span className="truncate text-[11px] text-cyan" data-testid="keys-patch-name">
          {patch.name}
        </span>
        <span className="ml-auto text-[9px] text-muted">{progress ? `Rendering zones ${progress}…` : 'Ready · every zone rendered'}</span>
      </div>
      <div className="grid grid-cols-3 gap-2">
        {(['Acoustic', 'Electric', 'Modern'] as const).map((category) => (
          <div key={category} className="flex flex-col gap-1">
            <span className="text-[9px] font-bold uppercase tracking-widest" style={{ color: CATEGORY_COLOR[category] }}>
              {category}
            </span>
            {KEYS_PRESETS.filter((p) => p.category === category).map((p) => (
              <button
                key={p.id}
                onClick={() => loadPreset(p.id)}
                title={p.description}
                data-preset={p.id}
                className={`truncate rounded px-2 py-1.5 text-left text-[11px] ring-1 transition-colors ${presetId === p.id ? 'bg-panel-2 font-semibold text-text' : 'text-muted ring-edge hover:bg-panel-2 hover:text-text'}`}
                style={presetId === p.id ? { boxShadow: `inset 3px 0 0 ${CATEGORY_COLOR[category]}`, borderColor: CATEGORY_COLOR[category] } : undefined}
              >
                {p.name}
              </button>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

const knob = (props: Omit<Parameters<typeof ParamKnob>[0], 'size'>) => <ParamKnob {...props} size={30} />;

function LayerEditor({ layer, onChange, label, color }: { layer: KeysLayer; onChange: (l: KeysLayer, key?: string) => void; label: string; color: string }) {
  const sets = useSampleSets();
  const src = layer.source;
  const setModel = (patch: Partial<ModelParams>, key: string) => src.engine === 'model' && onChange({ ...layer, source: { ...src, model: { ...src.model, ...patch } } }, key);

  const loadSamples = async () => {
    const files = await pickAudio(true);
    if (files.length === 0) return;
    const name = files[0]!.name.replace(/[\s_-]*([A-G][#b]?-?\d).*$/i, '') || 'Multisamples';
    const { set, skipped } = buildSampleSet(`set-${Date.now().toString(36)}`, name, files.map((f) => ({ name: f.name, buffer: f.buffer })));
    if (set.zones.length === 0) {
      notify('error', 'No note names found in the file names (expected e.g. “Piano C4 mf.wav”, “A#2_v3.wav” or “060.wav”)');
      return;
    }
    registerSampleSet(set);
    if (src.engine === 'model') onChange({ ...layer, source: { ...src, sampleSetId: set.id } });
    notify('success', `Loaded ${set.zones.length} samples (${new Set(set.zones.map((z) => z.root)).size} notes)${skipped.length ? `, skipped ${skipped.length} without a note name` : ''}`);
  };

  return (
    <div className="flex flex-col gap-2 rounded-lg bg-bg/50 p-2 ring-1 ring-edge" style={{ boxShadow: `inset 0 2px 0 ${color}` }}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[10px] font-bold uppercase tracking-wider" style={{ color }}>
          {label}
        </span>
        <select
          className="rounded bg-panel-2 px-1.5 py-0.5 text-[10px] text-text ring-1 ring-edge"
          value={src.engine === 'synth' ? 'synth' : src.model.kind}
          onChange={(e) => {
            const v = e.target.value;
            if (v === 'synth') {
              const pad = SYNTH_PRESETS.find((p) => p.category === 'Pad') ?? SYNTH_PRESETS[0]!;
              onChange({ ...layer, source: { engine: 'synth', synth: cloneParams(pad.params) }, velocitySens: 0.5 });
            } else onChange({ ...layer, source: { engine: 'model', model: defaultModel(v as ModelKind), sampleSetId: null } });
          }}
        >
          {(Object.keys(MODEL_LABELS) as ModelKind[]).map((k) => (
            <option key={k} value={k}>
              {MODEL_LABELS[k]}
            </option>
          ))}
          <option value="synth">Synth layer (PolySynth)</option>
        </select>
        {src.engine === 'model' && (
          <>
            <select
              className="max-w-[160px] rounded bg-panel-2 px-1.5 py-0.5 text-[10px] text-text ring-1 ring-edge"
              value={src.sampleSetId && getSampleSet(src.sampleSetId) ? src.sampleSetId : ''}
              onChange={(e) => onChange({ ...layer, source: { ...src, sampleSetId: e.target.value || null } })}
              title="Multisampled WAV set; without one (or if its files are missing) the procedural model plays"
            >
              <option value="">Procedural model</option>
              {sets.map((s) => (
                <option key={s.id} value={s.id}>
                  Samples: {s.name} ({s.zones.length})
                </option>
              ))}
            </select>
            <button className="rounded px-1.5 py-0.5 text-[10px] text-cyan ring-1 ring-cyan/40 hover:bg-cyan/10" onClick={() => void loadSamples()} title="Pick WAV files named with their note (e.g. “Grand C4 mf.wav”)">
              Load multisamples…
            </button>
            {src.sampleSetId && !getSampleSet(src.sampleSetId) && <span className="text-[9px] text-amber">samples missing → procedural</span>}
          </>
        )}
        {src.engine === 'synth' && (
          <select
            className="rounded bg-panel-2 px-1.5 py-0.5 text-[10px] text-text ring-1 ring-edge"
            value=""
            onChange={(e) => {
              const p = SYNTH_PRESETS.find((x) => x.name === e.target.value);
              if (p) onChange({ ...layer, source: { engine: 'synth', synth: cloneParams(p.params) } });
            }}
          >
            <option value="">Synth patch…</option>
            {SYNTH_PRESETS.map((p) => (
              <option key={p.name} value={p.name}>
                {p.category} · {p.name}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="flex flex-wrap justify-start gap-x-1 gap-y-1">
        {src.engine === 'model' && (
          <>
            {knob({ label: 'Bright', value: src.model.brightness, min: 0, max: 1, format: fmtPct, color, onChange: (v) => setModel({ brightness: v }, 'brightness') })}
            {knob({ label: 'Hammer', value: src.model.hardness, min: 0, max: 1, format: fmtPct, color, onChange: (v) => setModel({ hardness: v }, 'hardness') })}
            {knob({ label: 'Decay', value: src.model.decay, min: 0.25, max: 4, scale: 'log', format: (v) => `×${v.toFixed(2)}`, color, onChange: (v) => setModel({ decay: v }, 'decay') })}
            {knob({ label: 'Strings', value: src.model.strings, min: 1, max: 3, step: 1, format: (v) => `${Math.round(v)}`, color, onChange: (v) => setModel({ strings: Math.round(v) }, 'strings') })}
            {knob({ label: 'Detune', value: src.model.detune, min: 0, max: 25, format: (v) => `${v.toFixed(1)}c`, color, onChange: (v) => setModel({ detune: v }, 'detune') })}
            {src.model.kind === 'acoustic' && knob({ label: 'Inharm', value: src.model.inharmonicity, min: 0, max: 3, format: (v) => `×${v.toFixed(2)}`, color, onChange: (v) => setModel({ inharmonicity: v }, 'inharm') })}
            {knob({ label: 'Body', value: src.model.body, min: 0, max: 1, format: fmtPct, color, onChange: (v) => setModel({ body: v }, 'body') })}
            {knob({ label: 'Mute', value: src.model.damping, min: 0, max: 1, format: fmtPct, color, onChange: (v) => setModel({ damping: v }, 'damping') })}
            {knob({ label: CHARACTER_LABEL[src.model.kind], value: src.model.character, min: 0, max: 1, format: fmtPct, color, onChange: (v) => setModel({ character: v }, 'character') })}
            {knob({ label: 'Attack nz', value: src.model.attackNoise, min: 0, max: 1, format: fmtPct, color, onChange: (v) => setModel({ attackNoise: v }, 'attackNoise') })}
          </>
        )}
        {knob({ label: 'Transpose', value: layer.transpose, min: -24, max: 24, step: 1, bipolar: true, format: (v) => `${v > 0 ? '+' : ''}${Math.round(v)}st`, color, onChange: (v) => onChange({ ...layer, transpose: Math.round(v) }, 'transpose') })}
        {knob({ label: 'Tune', value: layer.tune, min: -50, max: 50, bipolar: true, format: (v) => `${Math.round(v)}c`, color, onChange: (v) => onChange({ ...layer, tune: v }, 'tune') })}
        {knob({ label: 'Level', value: layer.levelDb, min: -24, max: 6, format: fmtDb, defaultValue: 0, color, onChange: (v) => onChange({ ...layer, levelDb: v }, 'level') })}
        {knob({ label: 'Release', value: layer.release, min: 0.2, max: 4, scale: 'log', format: (v) => `×${v.toFixed(2)}`, color, onChange: (v) => onChange({ ...layer, release: v }, 'release') })}
        {src.engine === 'model' && knob({ label: 'Attack', value: layer.attack, min: 0, max: 2, format: fmtSec, color, onChange: (v) => onChange({ ...layer, attack: v }, 'attack') })}
        {knob({ label: 'Vel sens', value: layer.velocitySens, min: 0, max: 1, format: fmtPct, color, onChange: (v) => onChange({ ...layer, velocitySens: v }, 'velsens') })}
      </div>
    </div>
  );
}

/** Articulations, A/B layers and blend for the current keys patch. */
export function KeysSoundEditor() {
  const patch = useKeysStore((s) => s.patch);
  const updatePatch = useKeysStore((s) => s.updatePatch);
  const edit = (fn: (p: KeysPatch) => KeysPatch) => updatePatch((p) => ({ ...fn(p), presetId: p.presetId }));
  const a = patch.articulation;
  const art = (key: keyof typeof a, label: string, min: number, max: number, format: (v: number) => string, bipolar = false) =>
    knob({ label, value: a[key], min, max, bipolar, format, color: '#ffb020', onChange: (v) => edit((p) => ({ ...p, articulation: { ...p.articulation, [key]: v } })) });

  return (
    <div className="flex flex-col gap-2.5" data-testid="keys-sound-editor">
      <div className="flex flex-wrap items-end gap-x-1 gap-y-1">
        {art('hammerNoise', 'Hammer', 0, 1, fmtPct)}
        {art('releaseNoise', 'Key-off', 0, 1, fmtPct)}
        {art('sympathetic', 'Sympath.', 0, 1, fmtPct)}
        {art('damperResonance', 'Damper res', 0, 1, fmtPct)}
        {art('width', 'Width', 0, 1, fmtPct)}
        {art('brightness', 'Tone', -1, 1, (v) => `${v > 0 ? '+' : ''}${Math.round(v * 100)}`, true)}
        {art('dynamics', 'Dynamics', 6, 48, (v) => `${Math.round(v)}dB`)}
        {knob({ label: 'Volume', value: patch.volumeDb, min: -30, max: 12, format: fmtDb, defaultValue: -3, color: '#a6ff3b', onChange: (v) => edit((p) => ({ ...p, volumeDb: v })) })}
        {knob({ label: 'Bend', value: patch.bendRange, min: 1, max: 12, step: 1, format: (v) => `±${Math.round(v)}st`, color: '#a6ff3b', onChange: (v) => edit((p) => ({ ...p, bendRange: Math.round(v) })) })}
        <div className="ml-2 flex flex-col gap-1">
          <span className="text-[8px] uppercase tracking-wider text-muted">Mod wheel →</span>
          <Segmented
            value={patch.modTarget}
            options={[
              { value: 'vibrato' as ModTarget, label: 'Vibrato' },
              { value: 'brightness' as ModTarget, label: 'Tone' },
              { value: 'blend' as ModTarget, label: 'Blend' },
            ]}
            onChange={(modTarget) => edit((p) => ({ ...p, modTarget }))}
          />
        </div>
      </div>
      <LayerEditor label="Layer A · Main" color="#00e5ff" layer={patch.main} onChange={(main) => edit((p) => ({ ...p, main }))} />
      <div className="flex items-center gap-2 px-1">
        <span className="text-[10px] font-bold text-cyan">A</span>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={patch.blend}
          disabled={!patch.layer}
          onChange={(e) => edit((p) => ({ ...p, blend: Number(e.target.value) }))}
          className="flex-1 accent-magenta disabled:opacity-30"
          title="A/B blend: left = Main only, centre = both, right = Layer only"
          data-testid="keys-blend"
        />
        <span className="text-[10px] font-bold text-magenta">B</span>
        <span className="w-14 text-right font-mono text-[10px] text-muted">{patch.layer ? `${Math.round((1 - patch.blend) * 100)}/${Math.round(patch.blend * 100)}` : 'B off'}</span>
        {patch.layer ? (
          <button className="rounded px-1.5 py-0.5 text-[10px] text-muted ring-1 ring-edge hover:text-danger" onClick={() => edit((p) => ({ ...p, layer: null }))}>
            Remove B
          </button>
        ) : (
          <button className="rounded px-1.5 py-0.5 text-[10px] text-magenta ring-1 ring-magenta/40 hover:bg-magenta/10" onClick={() => edit((p) => ({ ...p, layer: modelLayer(defaultModel('glass'), { levelDb: -6 }) }))}>
            + Add layer B
          </button>
        )}
      </div>
      {patch.layer && <LayerEditor label="Layer B" color="#ff2bd6" layer={patch.layer} onChange={(layer) => edit((p) => ({ ...p, layer }))} />}
    </div>
  );
}
