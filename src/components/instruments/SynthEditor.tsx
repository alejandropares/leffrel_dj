import type { ReactNode } from 'react';
import { cloneParams, type Adsr, type LfoTarget, type OscParams, type SynthParams, type Wave } from '@/studio/synth/params';
import { SYNTH_PRESETS } from '@/studio/synth/presets';
import { fmtDb, fmtHz, fmtPct, fmtSec, ParamKnob, Segmented } from './ParamKnob';

const WAVES: { value: Wave; label: string; title: string }[] = [
  { value: 'sine', label: '∿', title: 'Sine' },
  { value: 'triangle', label: '△', title: 'Triangle' },
  { value: 'sawtooth', label: '⩘', title: 'Saw' },
  { value: 'square', label: '⊓', title: 'Square' },
];

function Panel({ title, children, className = '' }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={`flex flex-col gap-2 rounded-lg bg-panel-2/50 p-2.5 ring-1 ring-edge ${className}`}>
      <h4 className="text-[9px] font-bold uppercase tracking-[0.18em] text-muted">{title}</h4>
      {children}
    </section>
  );
}

/** ADSR curve preview. */
function EnvelopeView({ env, color }: { env: Adsr; color: string }) {
  const w = 120;
  const h = 34;
  const total = env.attack + env.decay + 0.35 + env.release;
  const x = (t: number) => (t / total) * w;
  const a = x(env.attack);
  const d = x(env.attack + env.decay);
  const s = x(env.attack + env.decay + 0.35);
  const sy = h - env.sustain * (h - 2);
  return (
    <svg width={w} height={h} className="rounded bg-[#0b0c11]">
      <path d={`M0 ${h} L${a} 2 Q${(a + d) / 2} ${sy} ${d} ${sy} L${s} ${sy} Q${s + 4} ${h} ${w} ${h}`} fill={`${color}22`} stroke={color} strokeWidth={1.5} />
    </svg>
  );
}

function AdsrKnobs({ env, onChange, color }: { env: Adsr; onChange(e: Adsr): void; color: string }) {
  return (
    <div className="flex items-end gap-1">
      <ParamKnob label="A" value={env.attack} min={0.001} max={5} scale="log" format={fmtSec} onChange={(v) => onChange({ ...env, attack: v })} color={color} size={28} />
      <ParamKnob label="D" value={env.decay} min={0.005} max={5} scale="log" format={fmtSec} onChange={(v) => onChange({ ...env, decay: v })} color={color} size={28} />
      <ParamKnob label="S" value={env.sustain} min={0} max={1} format={fmtPct} onChange={(v) => onChange({ ...env, sustain: v })} color={color} size={28} />
      <ParamKnob label="R" value={env.release} min={0.005} max={8} scale="log" format={fmtSec} onChange={(v) => onChange({ ...env, release: v })} color={color} size={28} />
    </div>
  );
}

function OscPanel({ title, osc, onChange, extra }: { title: string; osc: OscParams; onChange(o: OscParams): void; extra?: ReactNode }) {
  return (
    <Panel title={title}>
      <Segmented value={osc.wave} options={WAVES} onChange={(wave) => onChange({ ...osc, wave })} title="Waveform" />
      <div className="flex gap-0.5">
        <ParamKnob label="Oct" value={osc.octave} min={-2} max={2} step={1} bipolar defaultValue={0} format={(v) => `${v > 0 ? '+' : ''}${v}`} onChange={(v) => onChange({ ...osc, octave: v })} size={28} />
        <ParamKnob label="Semi" value={osc.semitone} min={-12} max={12} step={1} bipolar defaultValue={0} format={(v) => `${v > 0 ? '+' : ''}${v}`} onChange={(v) => onChange({ ...osc, semitone: v })} size={28} />
        <ParamKnob label="Fine" value={osc.detune} min={-50} max={50} step={1} bipolar defaultValue={0} format={(v) => `${Math.round(v)}c`} onChange={(v) => onChange({ ...osc, detune: v })} size={28} />
        <ParamKnob label="Level" value={osc.level} min={0} max={1} format={fmtPct} onChange={(v) => onChange({ ...osc, level: v })} size={28} />
      </div>
      {extra}
    </Panel>
  );
}

/**
 * Full PolySynth panel. `onChange(params, mergeKey)` — the key groups a
 * continuous knob turn into one undo step.
 */
export function SynthEditor({ params, onChange }: { params: SynthParams; onChange(params: SynthParams, mergeKey?: string): void }) {
  const edit = (key: string, fn: (p: SynthParams) => void) => {
    const next = cloneParams(params);
    fn(next);
    onChange(next, `synth:${key}`);
  };
  const presetIndex = SYNTH_PRESETS.findIndex((p) => JSON.stringify(p.params) === JSON.stringify(params));

  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-center gap-2">
        <span className="text-[10px] font-bold uppercase tracking-widest text-muted">Preset</span>
        <select
          className="rounded bg-panel-2 px-2 py-1 text-[11px] text-text ring-1 ring-edge"
          value={presetIndex}
          onChange={(e) => {
            const preset = SYNTH_PRESETS[Number(e.target.value)];
            if (preset) onChange(cloneParams(preset.params));
          }}
        >
          {presetIndex < 0 && <option value={-1}>Custom</option>}
          {SYNTH_PRESETS.map((p, i) => (
            <option key={p.name} value={i}>
              {p.category} · {p.name}
            </option>
          ))}
        </select>
        <span className="ml-auto text-[10px] text-muted">
          {params.mono ? 'Mono legato' : `${params.voices}-voice poly`} · {params.unison.voices}× unison
        </span>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(232px,1fr))] gap-2">
        <OscPanel title="Osc 1" osc={params.osc1} onChange={(o) => edit('osc1', (p) => (p.osc1 = o))} />
        <OscPanel
          title="Osc 2"
          osc={params.osc2}
          onChange={(o) => edit('osc2', (p) => (p.osc2 = o))}
          extra={
            <div className="flex gap-0.5">
              <ParamKnob label="FM 2→1" value={params.fm} min={0} max={1} format={fmtPct} onChange={(v) => edit('fm', (p) => (p.fm = v))} color="var(--color-amber)" size={28} />
              <ParamKnob label="Sub" value={params.sub} min={0} max={1} format={fmtPct} onChange={(v) => edit('sub', (p) => (p.sub = v))} size={28} />
              <ParamKnob label="Noise" value={params.noise} min={0} max={1} format={fmtPct} onChange={(v) => edit('noise', (p) => (p.noise = v))} size={28} />
            </div>
          }
        />
        <Panel title="Unison">
          <div className="flex gap-0.5">
            <ParamKnob label="Voices" value={params.unison.voices} min={1} max={7} step={1} format={(v) => `${v}`} onChange={(v) => edit('uv', (p) => (p.unison.voices = v))} size={28} />
            <ParamKnob label="Detune" value={params.unison.detune} min={0} max={50} format={(v) => `${Math.round(v)}c`} onChange={(v) => edit('ud', (p) => (p.unison.detune = v))} size={28} />
            <ParamKnob label="Spread" value={params.unison.spread} min={0} max={1} format={fmtPct} onChange={(v) => edit('us', (p) => (p.unison.spread = v))} size={28} />
          </div>
          <div className="flex items-center gap-2">
            <Segmented
              value={params.mono ? 'mono' : 'poly'}
              options={[
                { value: 'poly', label: 'Poly' },
                { value: 'mono', label: 'Mono' },
              ]}
              onChange={(v) => edit('mono', (p) => (p.mono = v === 'mono'))}
            />
            <ParamKnob label="Glide" value={params.glide} min={0} max={1} format={fmtSec} onChange={(v) => edit('glide', (p) => (p.glide = v))} size={24} />
          </div>
        </Panel>
        <Panel title="Filter">
          <div className="flex items-center gap-1.5">
            <Segmented
              value={params.filter.type}
              options={[
                { value: 'lowpass', label: 'LP' },
                { value: 'bandpass', label: 'BP' },
                { value: 'highpass', label: 'HP' },
              ]}
              onChange={(v) => edit('ft', (p) => (p.filter.type = v))}
            />
            <Segmented
              value={params.filter.slope}
              options={[
                { value: 12, label: '12dB' },
                { value: 24, label: '24dB' },
              ]}
              onChange={(v) => edit('fs', (p) => (p.filter.slope = v))}
            />
          </div>
          <div className="flex gap-0.5">
            <ParamKnob label="Cutoff" value={params.filter.cutoff} min={20} max={20000} scale="log" format={fmtHz} onChange={(v) => edit('fc', (p) => (p.filter.cutoff = v))} color="var(--color-magenta)" />
            <ParamKnob label="Reso" value={params.filter.resonance} min={0.1} max={20} scale="log" format={(v) => v.toFixed(1)} onChange={(v) => edit('fr', (p) => (p.filter.resonance = v))} color="var(--color-magenta)" />
            <ParamKnob label="Env" value={params.filter.envAmount} min={-1} max={1} bipolar defaultValue={0} format={fmtPct} onChange={(v) => edit('fe', (p) => (p.filter.envAmount = v))} color="var(--color-magenta)" size={28} />
            <ParamKnob label="Key" value={params.filter.keyTrack} min={0} max={1} format={fmtPct} onChange={(v) => edit('fk', (p) => (p.filter.keyTrack = v))} size={28} />
          </div>
        </Panel>
        <Panel title="Filter envelope">
          <EnvelopeView env={params.filterEnv} color="#ff2bd6" />
          <AdsrKnobs env={params.filterEnv} onChange={(e) => edit('fenv', (p) => (p.filterEnv = e))} color="var(--color-magenta)" />
        </Panel>
        <Panel title="Amp envelope">
          <EnvelopeView env={params.ampEnv} color="#00e5ff" />
          <AdsrKnobs env={params.ampEnv} onChange={(e) => edit('aenv', (p) => (p.ampEnv = e))} color="var(--color-cyan)" />
        </Panel>
        <Panel title="LFO">
          <div className="flex items-center gap-1.5">
            <Segmented value={params.lfo.wave} options={WAVES} onChange={(wave) => edit('lw', (p) => (p.lfo.wave = wave))} />
            <select
              className="rounded bg-panel-2 px-1 py-0.5 text-[10px] text-text ring-1 ring-edge"
              value={params.lfo.target}
              onChange={(e) => edit('lt', (p) => (p.lfo.target = e.target.value as LfoTarget))}
              title="LFO destination"
            >
              <option value="pitch">→ Pitch</option>
              <option value="cutoff">→ Cutoff</option>
              <option value="amp">→ Amp</option>
              <option value="pan">→ Pan</option>
            </select>
          </div>
          <div className="flex gap-0.5">
            <ParamKnob label="Rate" value={params.lfo.rate} min={0.05} max={20} scale="log" format={(v) => `${v.toFixed(2)}Hz`} onChange={(v) => edit('lr', (p) => (p.lfo.rate = v))} color="var(--color-lime)" />
            <ParamKnob label="Depth" value={params.lfo.depth} min={0} max={1} format={fmtPct} onChange={(v) => edit('ld', (p) => (p.lfo.depth = v))} color="var(--color-lime)" />
          </div>
        </Panel>
        <Panel title="FX & output">
          <div className="flex gap-0.5">
            <ParamKnob label="Drive" value={params.fx.drive} min={0} max={1} format={fmtPct} onChange={(v) => edit('drive', (p) => (p.fx.drive = v))} color="var(--color-amber)" />
            <ParamKnob label="Chorus" value={params.fx.chorus} min={0} max={1} format={fmtPct} onChange={(v) => edit('chorus', (p) => (p.fx.chorus = v))} color="var(--color-amber)" />
            <ParamKnob label="Level" value={params.gainDb} min={-30} max={6} defaultValue={-6} format={fmtDb} onChange={(v) => edit('gain', (p) => (p.gainDb = v))} />
            <ParamKnob label="Voices" value={params.voices} min={1} max={32} step={1} format={(v) => `${v}`} onChange={(v) => edit('voices', (p) => (p.voices = v))} size={28} />
          </div>
        </Panel>
      </div>
    </div>
  );
}
