import { useState } from 'react';
import { useAnimationFrame } from '@/lib/useAnimationFrame';
import { useInstrumentsStore } from '@/store/instrumentsStore';
import { Rack } from '@/studio/Rack';
import { padColor } from './DrumKitEditor';

/**
 * 16-row step grid (one row per pad). Click toggles a step, Shift-click
 * places an accent; drag across steps to paint.
 */
export function StepSequencer() {
  const pattern = useInstrumentsStore((s) => s.pattern);
  const kit = useInstrumentsStore((s) => s.kit);
  const selectedPad = useInstrumentsStore((s) => s.selectedPad);
  const selectPad = useInstrumentsStore((s) => s.selectPad);
  const setPattern = useInstrumentsStore((s) => s.setPattern);
  const [step, setStep] = useState(-1);
  const [paint, setPaint] = useState<number | null>(null);
  useAnimationFrame(() => {
    const s = Rack.currentStep();
    if (s !== step) setStep(s);
  });

  const setCell = (pad: number, index: number, velocity: number) => {
    const current = useInstrumentsStore.getState().pattern;
    if (current.grid[pad]![index] === velocity) return;
    const grid = current.grid.map((row) => [...row]);
    grid[pad]![index] = velocity;
    setPattern({ ...current, grid });
  };

  return (
    <div className="flex flex-col gap-[3px] overflow-x-auto" onPointerUp={() => setPaint(null)} onPointerLeave={() => setPaint(null)}>
      {[...kit.pads.keys()].reverse().map((pad) => (
        <div key={pad} className="flex items-center gap-1.5">
          <button
            className={`w-24 shrink-0 truncate rounded px-1.5 py-0.5 text-left text-[10px] ${selectedPad === pad ? 'bg-panel-2 text-text ring-1' : 'text-muted hover:text-text'}`}
            style={{ boxShadow: selectedPad === pad ? `inset 2px 0 0 ${padColor(pad)}` : undefined }}
            onClick={() => {
              selectPad(pad);
              Rack.drums?.trigger(pad, 110);
            }}
          >
            {kit.pads[pad]!.name}
          </button>
          <div className="flex gap-[3px]">
            {pattern.grid[pad]!.map((velocity, i) => {
              const on = velocity > 0;
              const accent = velocity >= 120;
              const beat = Math.floor(i / 4) % 2 === 0;
              return (
                <button
                  key={i}
                  className={`h-[18px] w-[22px] touch-none rounded-[3px] transition-colors ${i === step ? 'ring-1 ring-white/70' : ''} ${i % 16 === 0 && i > 0 ? 'ml-1.5' : ''}`}
                  style={{
                    background: on ? padColor(pad) : beat ? '#1c1f2b' : '#15171f',
                    opacity: on ? (accent ? 1 : 0.4 + (velocity / 127) * 0.45) : 1,
                    boxShadow: on && i === step ? `0 0 10px ${padColor(pad)}` : undefined,
                  }}
                  title={`${kit.pads[pad]!.name} · step ${i + 1}${on ? ` · velocity ${velocity}` : ''} (Shift: accent)`}
                  onPointerDown={(e) => {
                    e.preventDefault();
                    const value = on && !(e.shiftKey && !accent) ? 0 : e.shiftKey ? 127 : 96;
                    setPaint(value);
                    setCell(pad, i, value);
                    if (value > 0 && !Rack.playing) Rack.drums?.trigger(pad, value);
                  }}
                  onPointerEnter={() => paint !== null && setCell(pad, i, paint)}
                />
              );
            })}
          </div>
        </div>
      ))}
      <div className="flex items-center gap-1.5 pl-[102px]">
        {Array.from({ length: pattern.steps }, (_, i) => (
          <span key={i} className={`w-[22px] text-center font-mono text-[8px] ${i === step ? 'text-text' : 'text-muted'} ${i % 16 === 0 && i > 0 ? 'ml-1.5' : ''}`} style={{ marginRight: -3 }}>
            {i % 4 === 0 ? i / 4 + 1 : '·'}
          </span>
        ))}
      </div>
    </div>
  );
}
