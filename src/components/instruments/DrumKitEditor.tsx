import { useEffect, useRef, useState } from 'react';
import { AudioEngine } from '@/engine/AudioEngine';
import { capturePointer } from '@/lib/pointer';
import { importDropped, pickAudio } from '@/services/audioImport';
import { notify } from '@/store/appStore';
import { STEM_LABELS, useDecomposerStore } from '@/store/decomposerStore';
import type { DrumSampler } from '@/studio/drums/DrumSampler';
import { cloneKit, defaultKit, FULL_DECAY, getSample, PAD_BASE_NOTE, registerSample, type DrumKitConfig, type PadConfig } from '@/studio/drums/kit';
import { detectOnsets, monoOf, sliceBuffer } from '@/studio/drums/slicer';
import { noteName } from '@/studio/synth/params';
import { fmtDb, fmtHz, fmtSec, ParamKnob } from './ParamKnob';

const PAD_COLORS = ['#ff3b5c', '#ffb020', '#ff2bd6', '#00e5ff', '#a6ff3b', '#5b8cff', '#c86bff', '#fff06b'];
export const padColor = (i: number) => PAD_COLORS[i % PAD_COLORS.length]!;

/** Flashes pads when the sampler plays them (also scheduled hits from the sequencer / timeline). */
export function usePadFlash(sampler: DrumSampler | null): Set<number> {
  const [lit, setLit] = useState<Set<number>>(new Set());
  useEffect(() => {
    if (!sampler) return;
    const ctx = AudioEngine.get().ctx;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const off = sampler.onHit((pad, _velocity, time) => {
      const delay = Math.max(0, (time - ctx.currentTime) * 1000);
      const on = setTimeout(() => {
        setLit((s) => new Set(s).add(pad));
        const offTimer = setTimeout(() => setLit((s) => {
          const next = new Set(s);
          next.delete(pad);
          return next;
        }), 110);
        timers.add(offTimer);
      }, delay);
      timers.add(on);
    });
    return () => {
      off();
      timers.forEach(clearTimeout);
    };
  }, [sampler]);
  return lit;
}

function SampleView({ buffer, color }: { buffer: AudioBuffer | undefined; color: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = canvas.clientWidth * dpr;
    canvas.height = canvas.clientHeight * dpr;
    const ctx = canvas.getContext('2d')!;
    ctx.scale(dpr, dpr);
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    ctx.fillStyle = '#0b0c11';
    ctx.fillRect(0, 0, w, h);
    if (!buffer) return;
    const data = buffer.getChannelData(0);
    const per = Math.max(1, Math.floor(data.length / w));
    ctx.fillStyle = color;
    for (let x = 0; x < w; x++) {
      let peak = 0;
      for (let i = x * per; i < Math.min(data.length, (x + 1) * per); i++) peak = Math.max(peak, Math.abs(data[i]!));
      const bar = Math.max(0.5, peak * (h / 2 - 1));
      ctx.fillRect(x, h / 2 - bar, 1, bar * 2);
    }
  }, [buffer, color]);
  return <canvas ref={ref} className="h-12 w-full rounded" />;
}

interface DrumKitEditorProps {
  kit: DrumKitConfig;
  onChange(kit: DrumKitConfig, mergeKey?: string): void;
  /** Plays a pad (UI click). */
  onTrigger(pad: number, velocity: number): void;
  sampler: DrumSampler | null;
  selected: number;
  onSelect(pad: number): void;
}

/** 4×4 pads (bottom-left = pad 1, like hardware) and the selected pad's settings. */
export function DrumKitEditor({ kit, onChange, onTrigger, sampler, selected, onSelect }: DrumKitEditorProps) {
  const lit = usePadFlash(sampler);
  const [dropPad, setDropPad] = useState<number | null>(null);
  const stems = useDecomposerStore((s) => s.stems);
  const pad = kit.pads[selected]!;
  const sample = getSample(pad.sampleId);

  const patchPad = (index: number, patch: Partial<PadConfig>, key?: string) => {
    const next = cloneKit(kit);
    next.pads[index] = { ...next.pads[index]!, ...patch };
    onChange(next, key ? `pad:${index}:${key}` : undefined);
  };

  const loadInto = (index: number, name: string, buffer: AudioBuffer) => {
    const id = registerSample(name, buffer);
    patchPad(index, { sampleId: id, name: name.replace(/\.[^.]+$/, '').slice(0, 18), reverse: false });
  };

  const slice = (name: string, buffer: AudioBuffer) => {
    const onsets = detectOnsets(monoOf(buffer), buffer.sampleRate, { maxSlices: 16 - selected });
    if (onsets.length === 0) {
      notify('error', `No hits found in ${name}`);
      return;
    }
    const slices = sliceBuffer(buffer, onsets);
    const next = cloneKit(kit);
    slices.forEach((slice, i) => {
      const index = selected + i;
      next.pads[index] = { ...next.pads[index]!, sampleId: registerSample(`${name} ${i + 1}`, slice), name: `${name.slice(0, 12)} ${i + 1}`, reverse: false, pitch: 0, decay: FULL_DECAY };
    });
    onChange(next);
    notify('success', `Sliced ${name} into ${slices.length} pads from pad ${selected + 1}`);
  };

  // Pads laid out bottom-up like an MPC: row 1 (pads 1-4) at the bottom.
  const order = [12, 13, 14, 15, 8, 9, 10, 11, 4, 5, 6, 7, 0, 1, 2, 3];

  return (
    <div className="flex flex-wrap gap-4">
      <div className="grid grid-cols-4 gap-2" style={{ width: 340 }}>
        {order.map((i) => {
          const p = kit.pads[i]!;
          const color = padColor(i);
          const on = lit.has(i);
          return (
            <button
              key={i}
              type="button"
              className={`relative flex aspect-square touch-none flex-col justify-between rounded-lg p-1.5 text-left transition-[box-shadow,background,transform] duration-75 ${dropPad === i ? 'ring-2 ring-cyan' : ''}`}
              style={{
                background: on ? `radial-gradient(circle, color-mix(in srgb, ${color} 75%, #fff 10%), color-mix(in srgb, ${color} 35%, #10121a))` : 'linear-gradient(#1c1f2b, #13151d)',
                boxShadow: on ? `0 0 18px ${color}` : selected === i ? `inset 0 0 0 2px ${color}` : 'inset 0 0 0 1px #2a2e40',
                transform: on ? 'translateY(1px)' : undefined,
                opacity: p.muted ? 0.45 : 1,
              }}
              title={`Pad ${i + 1} · ${noteName(PAD_BASE_NOTE + i)} — click to play, drop a sample to load`}
              onPointerDown={(e) => {
                capturePointer(e);
                onSelect(i);
                // Velocity from where the pad is hit: higher = louder.
                const rect = e.currentTarget.getBoundingClientRect();
                const velocity = Math.round(60 + 67 * (1 - (e.clientY - rect.top) / rect.height));
                onTrigger(i, velocity);
              }}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes('Files')) return;
                e.preventDefault();
                e.stopPropagation();
                setDropPad(i);
              }}
              onDragLeave={() => setDropPad(null)}
              onDrop={async (e) => {
                e.preventDefault();
                e.stopPropagation();
                setDropPad(null);
                const [audio] = await importDropped(e.dataTransfer.files);
                if (audio) loadInto(i, audio.name, audio.buffer);
              }}
            >
              <span className="font-mono text-[9px]" style={{ color: on ? '#0d0e12' : color }}>
                {i + 1}
              </span>
              <span className={`truncate text-[10px] font-semibold ${on ? 'text-bg' : 'text-text'}`}>{p.sampleId ? p.name : '— empty —'}</span>
            </button>
          );
        })}
      </div>

      <div className="flex min-w-[300px] flex-1 flex-col gap-2 rounded-lg bg-panel-2/50 p-3 ring-1 ring-edge">
        <div className="flex items-center gap-2">
          <span className="rounded px-1.5 py-0.5 font-mono text-[10px] font-bold text-bg" style={{ background: padColor(selected) }}>
            PAD {selected + 1}
          </span>
          <input
            className="min-w-0 flex-1 rounded bg-transparent px-1 text-[12px] font-semibold text-text ring-1 ring-transparent hover:ring-edge focus:ring-cyan"
            value={pad.name}
            onChange={(e) => patchPad(selected, { name: e.target.value }, 'name')}
          />
          <span className="font-mono text-[10px] text-muted">{noteName(PAD_BASE_NOTE + selected)}</span>
        </div>
        <SampleView buffer={sample?.buffer} color={padColor(selected)} />
        <div className="flex flex-wrap gap-1">
          <ParamKnob label="Level" value={pad.gainDb} min={-30} max={6} defaultValue={0} format={fmtDb} onChange={(v) => patchPad(selected, { gainDb: v }, 'gain')} />
          <ParamKnob label="Pan" value={pad.pan} min={-1} max={1} bipolar defaultValue={0} format={(v) => (Math.abs(v) < 0.02 ? 'C' : `${v < 0 ? 'L' : 'R'}${Math.round(Math.abs(v) * 100)}`)} onChange={(v) => patchPad(selected, { pan: v }, 'pan')} />
          <ParamKnob label="Pitch" value={pad.pitch} min={-24} max={24} step={1} bipolar defaultValue={0} format={(v) => `${v > 0 ? '+' : ''}${v}st`} onChange={(v) => patchPad(selected, { pitch: v }, 'pitch')} color="var(--color-amber)" />
          <ParamKnob label="Decay" value={pad.decay} min={0.02} max={FULL_DECAY} scale="log" defaultValue={FULL_DECAY} format={(v) => (v >= FULL_DECAY ? 'Full' : fmtSec(v))} onChange={(v) => patchPad(selected, { decay: v }, 'decay')} color="var(--color-lime)" />
          <ParamKnob label="Filter" value={pad.cutoff} min={80} max={20000} scale="log" defaultValue={20000} format={(v) => (v >= 19000 ? 'Open' : fmtHz(v))} onChange={(v) => patchPad(selected, { cutoff: v }, 'cutoff')} color="var(--color-magenta)" />
        </div>
        <div className="flex flex-wrap items-center gap-2 text-[10px]">
          <label className="flex items-center gap-1 text-text">
            <input type="checkbox" className="accent-cyan" checked={pad.reverse} onChange={(e) => patchPad(selected, { reverse: e.target.checked })} />
            Reverse
          </label>
          <label className="flex items-center gap-1 text-text">
            <input type="checkbox" className="accent-danger" checked={pad.muted} onChange={(e) => patchPad(selected, { muted: e.target.checked })} />
            Mute
          </label>
          <label className="flex items-center gap-1 text-text" title="Pads in the same choke group cut each other off (open / closed hi-hat)">
            Choke
            <select className="rounded bg-panel-2 px-1 py-0.5 ring-1 ring-edge" value={pad.choke} onChange={(e) => patchPad(selected, { choke: Number(e.target.value) })}>
              <option value={0}>Off</option>
              {[1, 2, 3, 4].map((g) => (
                <option key={g} value={g}>
                  Group {g}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="flex flex-wrap gap-1.5 border-t border-edge pt-2">
          <button
            className="rounded bg-cyan/15 px-2 py-1 text-[10px] font-semibold text-cyan ring-1 ring-cyan/40 hover:bg-cyan/25"
            onClick={async () => {
              const [audio] = await pickAudio(false);
              if (audio) loadInto(selected, audio.name, audio.buffer);
            }}
          >
            Load sample…
          </button>
          <button
            className="rounded px-2 py-1 text-[10px] font-semibold text-text ring-1 ring-edge hover:bg-panel-2"
            title="Detect the hits in a loop or drum stem and spread them over the pads, starting at this pad"
            onClick={async () => {
              const [audio] = await pickAudio(false);
              if (audio) slice(audio.name.replace(/\.[^.]+$/, ''), audio.buffer);
            }}
          >
            Slice file to pads…
          </button>
          {stems.length > 0 && (
            <select
              className="rounded bg-panel-2 px-1 py-1 text-[10px] text-text ring-1 ring-edge"
              value=""
              title="Slice a stem from the Stem Decomposer across the pads"
              onChange={(e) => {
                const stem = stems.find((s) => s.name === e.target.value);
                if (stem) slice(STEM_LABELS[stem.name] ?? stem.name, stem.buffer);
              }}
            >
              <option value="">Slice Decomposer stem…</option>
              {stems.map((s) => (
                <option key={s.name} value={s.name}>
                  {STEM_LABELS[s.name] ?? s.name}
                </option>
              ))}
            </select>
          )}
          <button className="ml-auto rounded px-2 py-1 text-[10px] text-muted ring-1 ring-edge hover:text-text" onClick={() => onChange(defaultKit())} title="Restore the built-in analog kit">
            Reset kit
          </button>
        </div>
      </div>
    </div>
  );
}
