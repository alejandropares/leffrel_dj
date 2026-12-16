import { useState, useSyncExternalStore } from 'react';
import { AudioEngine } from '@/engine/AudioEngine';
import { camelot, transposeKey } from '@/engine/analysis/keyDetection';
import { Fader } from '@/components/controls/Fader';
import { HwButton } from '@/components/controls/HwButton';
import { JogWheel } from '@/components/controls/JogWheel';
import { capturePointer } from '@/lib/pointer';
import type { PadMode } from '@/midi/types';
import { useHeld } from '@/store/controlActivity';
import { ui } from '@/store/controlRouter';
import { useDjStore } from '@/store/djStore';
import { DECK_COLORS } from '../DeckWaveforms';
import { deckDropTarget } from '../waveform/prefs';
import { Btn, midiHint, Section, Silk } from './parts';

export const PAD_MODE_LABELS: Record<PadMode, string> = {
  hotCue: 'Hot Cue',
  hotCue2: 'Hot Cue 2',
  padFx: 'Pad FX',
  padFx2: 'Pad FX 2',
  beatJump: 'Beat Jump',
  beatLoop: 'Beat Loop',
  sampler: 'Sampler',
  keyShift: 'Key Shift',
  keyboard: 'Keyboard',
  loopRoll: 'Loop Roll',
};
const PAD_LABELS: Partial<Record<PadMode, string[]>> = {
  beatJump: ['−1', '+1', '−2', '+2', '−4', '+4', '−8', '+8'],
  beatLoop: ['1/4', '1/2', '1', '2', '4', '8', '16', '32'],
  loopRoll: ['1/32', '1/16', '1/8', '1/4', '1/2', '1', '2', '4'],
  padFx: ['ECHO ½', 'ECHO ¼', 'DLY ¾', 'P-P ½', 'VERB', 'TRANS', 'FLNG', 'ROLL'],
  padFx2: ['LC ECHO', 'SPIRAL', 'MT DLY', 'PHSR', 'JET', 'TRANS ⅛', 'STRTCH', 'MOBIUS'],
  keyboard: ['0', '+1', '+2', '+3', '+4', '+5', '+6', '+7'],
  keyShift: ['RESET', '+1', '+2', '+3', '−1', '−2', '−3', '−4'],
};
const BEAT_LOOP_SIZES = [1 / 4, 1 / 2, 1, 2, 4, 8, 16, 32];
const KEY_SHIFT_PADS = [0, 1, 2, 3, -1, -2, -3, -4];
/** The four pad-mode buttons and their SHIFT functions (same on FLX4 and FLX10). */
const MODE_BUTTONS: [PadMode, PadMode][] = [
  ['hotCue', 'keyboard'],
  ['padFx', 'padFx2'],
  ['beatJump', 'beatLoop'],
  ['sampler', 'keyShift'],
];

function useSamplerVersion(): number {
  return useSyncExternalStore(
    (cb) => (AudioEngine.get().ready ? AudioEngine.get().sampler.subscribe(cb) : () => {}),
    () => AudioEngine.get().sampler?.getSlots().filter(Boolean).length ?? 0,
  );
}

function Pad({ deck, index, label, lit, color, held }: { deck: number; index: number; label: string; lit: boolean; color: string; held: boolean }) {
  const hwHeld = useHeld('pad', deck, index);
  const down = held || hwHeld;
  return (
    <button
      type="button"
      className="h-11 touch-none rounded-[7px] text-[10px] font-semibold transition-[background,box-shadow,transform] duration-75 select-none"
      style={{
        border: `1px solid ${lit || down ? color : '#2a2e40'}`,
        background: lit ? `radial-gradient(circle at 50% 40%, color-mix(in srgb, ${color} 70%, #fff 10%), color-mix(in srgb, ${color} 35%, #10121a))` : 'linear-gradient(#1b1e2a, #12141c)',
        boxShadow: down ? `0 0 16px ${color}, inset 0 2px 5px rgba(0,0,0,0.5)` : lit ? `0 0 8px color-mix(in srgb, ${color} 50%, transparent)` : 'inset 0 1px 0 rgba(255,255,255,0.04)',
        color: lit ? '#fff' : '#7c8199',
        transform: down ? 'translateY(1px)' : undefined,
      }}
      title={midiHint('pad', deck, index)}
      onPointerDown={(e) => {
        capturePointer(e);
        ui('pad', 1, deck, index);
      }}
      onPointerUp={() => ui('pad', 0, deck, index)}
      onPointerCancel={() => ui('pad', 0, deck, index)}
    >
      {label}
    </button>
  );
}

export interface DeckPanelProps {
  deck: number;
  ticksPerRevolution: number;
  variant: 'flx4' | 'flx10';
  /** FLX10 deck layer buttons for this side. */
  layer?: { side: 0 | 1; decks: [number, number] };
}

/**
 * One controller deck in the hardware's arrangement: loop section on top,
 * jog wheel with the tempo slider to its right, pad mode buttons and pads
 * at the bottom with SHIFT / CUE / PLAY in the left column.
 */
export function DeckPanel({ deck, ticksPerRevolution, variant, layer }: DeckPanelProps) {
  const snap = useDjStore((s) => s.decks[deck]);
  const padMode = useDjStore((s) => s.padMode[deck]!);
  const shift = useDjStore((s) => s.shift[deck]!);
  const held = useDjStore((s) => s.heldPads[deck]);
  const [dropHover, setDropHover] = useState(false);
  useSamplerVersion();
  const color = DECK_COLORS[deck]!;
  const sampler = AudioEngine.get().ready ? AudioEngine.get().sampler : null;
  const flx10 = variant === 'flx10';
  const looping = Boolean(snap?.loop?.active);

  const padState = (i: number): { lit: boolean; color?: string } => {
    if (!snap) return { lit: false };
    switch (padMode) {
      case 'hotCue':
      case 'hotCue2': {
        const page = padMode === 'hotCue2' || snap.hotCuePage === 1 ? 8 : 0;
        const cue = snap.hotCues[page + i];
        return { lit: Boolean(cue), color: cue?.color };
      }
      case 'sampler':
        return { lit: Boolean(sampler?.getSlots()[(deck % 2) * 8 + i]) || held === i };
      case 'beatLoop': {
        const beatLen = snap.bpm > 0 ? 60 / snap.bpm : 0.5;
        return { lit: Boolean(snap.loop?.active && Math.abs(snap.loop.end - snap.loop.start - BEAT_LOOP_SIZES[i]! * beatLen) < 0.002) };
      }
      case 'keyShift':
        return { lit: KEY_SHIFT_PADS[i] === snap.keyShift };
      default:
        return { lit: held === i };
    }
  };
  const padLabel = (i: number) => {
    if (padMode === 'hotCue' || padMode === 'hotCue2') {
      const page = padMode === 'hotCue2' || snap?.hotCuePage === 1 ? 8 : 0;
      return String.fromCharCode(65 + page + i);
    }
    return PAD_LABELS[padMode]?.[i] ?? `${(deck % 2) * 8 + i + 1}`;
  };
  const tempoLabel = snap ? (snap.tempoRange >= 1 ? 'WIDE' : `±${(snap.tempoRange * 100).toFixed(0)}%`) : '±10%';
  const key = snap?.key ? (snap.keyShift ? transposeKey(snap.key, snap.keyShift) : snap.key) : null;

  return (
    <div
      className={`flex flex-col gap-3 rounded-2xl bg-[#14161f] p-3 ring-1 transition-shadow ${dropHover ? 'ring-2 ring-cyan' : 'ring-[#232637]'}`}
      {...deckDropTarget(deck, setDropHover)}
    >
      {/* Deck identity + loop section */}
      <div className="flex items-start gap-2">
        <div className="flex flex-col gap-1">
          <span className="rounded px-1.5 py-0.5 text-center font-mono text-[11px] font-bold text-bg" style={{ background: color }}>
            DECK {deck + 1}
          </span>
          {layer && (
            <div className="flex gap-1">
              {layer.decks.map((d) => (
                <HwButton
                  key={d}
                  className="px-1.5 py-0.5 text-[9px]"
                  color="white"
                  lit={d === deck}
                  title={`DECK ${d + 1}: show deck ${d + 1} on this side`}
                  onPress={(v) => v && d !== deck && ui('deckLayer', 1, undefined, layer.side)}
                >
                  {d + 1}
                </HwButton>
              ))}
            </div>
          )}
        </div>
        <Section label="Loop" className="flex-1">
          <div className="flex items-center gap-1.5">
            <Btn control="loopIn" deck={deck} color="lime" lit={looping || snap?.loopInPending} title="LOOP IN (SHIFT: ½X)">
              {shift ? '½X' : 'In'}
            </Btn>
            <Btn control="loopOut" deck={deck} color="lime" lit={looping} title="LOOP OUT (SHIFT: 2X)">
              {shift ? '2X' : 'Out'}
            </Btn>
            <Btn control="reloopExit" deck={deck} color="lime" lit={looping} title="4 BEAT / EXIT (SHIFT: reloop)">
              {looping ? 'Exit' : '4 Beat'}
            </Btn>
          </div>
        </Section>
        <Section label="Cue/Loop Call">
          <div className="flex gap-1.5">
            <Btn control="cueLoopCallBack" deck={deck} title="Previous cue, or ½ loop while looping (SHIFT: −1 beat)">
              ◀
            </Btn>
            <Btn control="cueLoopCallForward" deck={deck} title="Next cue, or 2X loop while looping (SHIFT: +1 beat)">
              ▶
            </Btn>
          </div>
        </Section>
      </div>

      {flx10 && (
        <div className="flex items-start gap-2">
          <Section label="Beat Jump">
            <div className="flex gap-1.5">
              <Btn control="beatJumpBack" deck={deck} color="white" className="px-1.5 py-0.5 text-[9px]" title="4 BEAT JUMP ◀ (SHIFT: 1 beat)">
                ◀ 4
              </Btn>
              <Btn control="beatJumpForward" deck={deck} color="white" className="px-1.5 py-0.5 text-[9px]" title="4 BEAT JUMP ▶ (SHIFT: 1 beat)">
                4 ▶
              </Btn>
            </div>
          </Section>
          <Section label="Mix Point" className="flex-1">
            <div className="flex gap-1.5">
              <Btn control="mixPointSelectBack" deck={deck} color="amber" className="px-1.5 py-0.5 text-[9px]">
                ◀
              </Btn>
              <Btn control="mixPointSelectForward" deck={deck} color="amber" className="px-1.5 py-0.5 text-[9px]">
                ▶
              </Btn>
              <Btn control="mixPointLink" deck={deck} color="amber" lit={snap?.mixPointLink} className="px-1.5 py-0.5 text-[9px]" title="MIX POINT LINK: start on the master's mix point">
                Link
              </Btn>
            </div>
          </Section>
          <div className="flex flex-col gap-1 pt-1">
            <Btn control="slip" deck={deck} lit={snap?.slip} className="px-1.5 py-0.5 text-[9px]" title="SLIP (SHIFT: vinyl mode)">
              Slip
            </Btn>
            <Btn control="quantize" deck={deck} lit={snap?.quantize} className="px-1.5 py-0.5 text-[9px]" title="QUANTIZE (SHIFT: all decks)">
              Quantize
            </Btn>
          </div>
        </div>
      )}

      {/* Jog + tempo column */}
      <div className="flex items-center gap-3">
        <div className="flex flex-1 flex-col items-center">
          <JogWheel deck={deck} ticksPerRevolution={ticksPerRevolution} color={color} display={flx10} size={flx10 ? 226 : 214} />
          <div className="mt-1 flex items-center gap-2">
            {flx10 && (
              <Btn control="slipReverse" deck={deck} color="danger" lit={snap?.reverse} className="px-1.5 py-0.5 text-[9px]" title="CENSOR: hold to play backwards and return (SHIFT: reverse)">
                Censor
              </Btn>
            )}
            <Silk>{snap?.vinyl ? 'Vinyl' : 'Jog'} · touch to scratch · ring to bend</Silk>
          </div>
        </div>
        <div className="flex w-[74px] flex-col items-center gap-1.5">
          <Btn control="sync" deck={deck} lit={snap?.synced} className="w-full py-1" title="BEAT SYNC (SHIFT: master)">
            {shift ? 'Master' : 'Sync'}
          </Btn>
          {flx10 && (
            <Btn control="master" deck={deck} color="amber" lit={snap?.isMaster} className="w-full py-0.5 text-[9px]">
              Master
            </Btn>
          )}
          <Btn control="keyLock" deck={deck} color="magenta" lit={snap?.keyLock} className="w-full py-0.5 text-[9px]" title="MASTER TEMPO (key lock)">
            M.Tempo
          </Btn>
          {flx10 && (
            <>
              <Btn control="keySync" deck={deck} color="magenta" lit={snap?.keySynced} className="w-full py-0.5 text-[9px]" title="KEY SYNC (SHIFT: reset key)">
                Key Sync
              </Btn>
              <Btn control="tempoReset" deck={deck} color="white" lit={snap?.tempoReset} className="w-full py-0.5 text-[9px]" title="TEMPO RESET (SHIFT: tempo range)">
                Tempo Reset
              </Btn>
            </>
          )}
          <Fader value={snap?.tempoSlider ?? 0.5} onChange={(v) => ui('tempo', v, deck)} invert centerMark defaultValue={0.5} length={flx10 ? 112 : 150} color={color} />
          <button className="font-mono text-[9px] text-muted hover:text-text" onClick={() => ui('tempoRange', 1, deck)} title="Tempo range (SHIFT+SYNC on the hardware)">
            {tempoLabel}
          </button>
          <Silk>Tempo</Silk>
          <span className="font-mono text-[10px] text-magenta" title="Key (Camelot), with key shift">
            {camelot(key)}
            {snap?.keyShift ? ` ${snap.keyShift > 0 ? '+' : ''}${snap.keyShift}` : ''}
          </span>
        </div>
      </div>

      {/* Transport column + performance pads */}
      <div className="flex gap-3">
        <div className="flex w-[64px] flex-col items-center justify-between gap-2">
          <Btn control="shift" deck={deck} color="white" lit={shift} className="w-full py-1.5" title="SHIFT">
            Shift
          </Btn>
          <div className="flex flex-col items-center gap-2">
            <Btn control="cue" deck={deck} shape="round" color="amber" lit={Boolean(snap?.loaded && !snap.playing)} className="h-14 w-14" title="CUE (SHIFT: back to start)">
              Cue
            </Btn>
            <Btn control="play" deck={deck} shape="round" color="lime" lit={snap?.playing} className="h-14 w-14 text-[13px]" title="PLAY/PAUSE (SHIFT: stutter)">
              ▶︎❚❚
            </Btn>
          </div>
        </div>
        <div className="flex flex-1 flex-col gap-1.5">
          <div className="grid grid-cols-4 gap-1.5">
            {MODE_BUTTONS.map(([normal, shifted]) => {
              const mode = shift ? shifted : normal;
              const lit = padMode === mode || (mode === 'hotCue' && (padMode === 'hotCue2' || padMode === 'loopRoll'));
              return (
                <Btn key={normal} control="padMode" deck={deck} padMode={mode} color="white" lit={lit} className="py-1 text-[9px]" pressOnly title={`${PAD_MODE_LABELS[normal]} (SHIFT: ${PAD_MODE_LABELS[shifted]})`}>
                  {PAD_MODE_LABELS[mode]}
                </Btn>
              );
            })}
          </div>
          {flx10 && (
            <div className="flex items-center gap-1">
              <Btn control="pageBack" deck={deck} color="white" lit={snap?.hotCuePage === 1} className="px-1.5 py-0.5 text-[9px]">
                ◀ Page
              </Btn>
              <Btn control="pageForward" deck={deck} color="white" lit={snap?.hotCuePage === 0} className="px-1.5 py-0.5 text-[9px]">
                Page ▶
              </Btn>
              <Btn control="padMode" deck={deck} padMode="loopRoll" color="amber" lit={padMode === 'loopRoll'} className="px-1.5 py-0.5 text-[9px]" pressOnly>
                Loop Roll
              </Btn>
              <span className="ml-auto text-[9px] text-muted">{PAD_MODE_LABELS[padMode]}</span>
            </div>
          )}
          <div className="grid grid-cols-4 gap-1.5">
            {Array.from({ length: 8 }, (_, i) => {
              const state = padState(i);
              return <Pad key={i} deck={deck} index={i} label={padLabel(i)} lit={state.lit} color={state.color ?? color} held={held === i} />;
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
