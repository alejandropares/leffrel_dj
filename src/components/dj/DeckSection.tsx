import { useSyncExternalStore } from 'react';
import { AudioEngine } from '@/engine/AudioEngine';
import { camelot } from '@/engine/analysis/keyDetection';
import { HwButton } from '@/components/controls/HwButton';
import { Fader } from '@/components/controls/Fader';
import { JogWheel } from '@/components/controls/JogWheel';
import { capturePointer } from '@/lib/pointer';
import { ui } from '@/store/controlRouter';
import { useDjStore } from '@/store/djStore';
import type { PadMode } from '@/midi/types';
import { DECK_COLORS } from './DeckWaveforms';

const PAD_MODE_LABELS: Record<PadMode, string> = {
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
  beatJump: ['-1', '+1', '-2', '+2', '-4', '+4', '-8', '+8'],
  beatLoop: ['1/4', '1/2', '1', '2', '4', '8', '16', '32'],
  loopRoll: ['1/32', '1/16', '1/8', '1/4', '1/2', '1', '2', '4'],
  padFx: ['ECHO ½', 'ECHO ¼', 'DLY ¾', 'P-P ½', 'VERB', 'TRANS', 'FLNG', 'ROLL'],
  padFx2: ['LC ECHO', 'SPIRAL', 'MT DLY', 'PHSR', 'JET', 'TRANS ⅛', 'STRTCH', 'MOBIUS'],
  keyboard: ['0', '+1', '+2', '+3', '+4', '+5', '+6', '+7'],
  keyShift: ['RESET', '+1', '+2', '+3', '−1', '−2', '−3', '−4'],
};
const BEAT_LOOP_SIZES = [1 / 4, 1 / 2, 1, 2, 4, 8, 16, 32];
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

interface DeckSectionProps {
  deck: number;
  ticksPerRevolution: number;
  variant: 'flx4' | 'flx10';
  side: 'left' | 'right';
}

/** One controller deck: loop section, jog, tempo, pad modes, performance pads and transport. */
export function DeckSection({ deck, ticksPerRevolution, variant, side }: DeckSectionProps) {
  const snap = useDjStore((s) => s.decks[deck]);
  const padMode = useDjStore((s) => s.padMode[deck]!);
  const shift = useDjStore((s) => s.shift[deck]!);
  const held = useDjStore((s) => s.heldPads[deck]);
  useSamplerVersion();
  const color = DECK_COLORS[deck]!;
  const sampler = AudioEngine.get().ready ? AudioEngine.get().sampler : null;
  const flx10 = variant === 'flx10';
  const row = side === 'right' ? 'flex-row-reverse' : '';

  const padLit = (i: number): { lit: boolean; color?: string } => {
    if (!snap) return { lit: false };
    switch (padMode) {
      case 'hotCue':
      case 'hotCue2': {
        const cue = snap.hotCues[(padMode === 'hotCue2' ? 8 : 0) + i];
        return { lit: Boolean(cue), color: cue?.color };
      }
      case 'sampler':
        return { lit: Boolean(sampler?.getSlots()[(deck % 2) * 8 + i]) || held === i };
      case 'beatLoop': {
        const loop = snap.loop;
        const beatLen = snap.bpm > 0 ? 60 / snap.bpm : 0.5;
        return { lit: Boolean(loop?.active && Math.abs(loop.end - loop.start - BEAT_LOOP_SIZES[i]! * beatLen) < 0.002) };
      }
      case 'keyShift':
        return { lit: [0, 1, 2, 3, -1, -2, -3, -4][i] === snap.keyShift };
      default:
        return { lit: held === i };
    }
  };

  const tempoPct = snap ? (snap.tempoRange >= 1 ? 'WIDE' : `±${(snap.tempoRange * 100).toFixed(0)}%`) : '±10%';
  const btn = (label: string, control: Parameters<typeof ui>[0], lit = false, colorName: 'cyan' | 'amber' | 'magenta' | 'lime' | 'white' | 'danger' = 'cyan', title?: string) => (
    <HwButton className="px-1.5 py-0.5 text-[9px]" color={colorName} lit={lit} onPress={(v) => ui(control, v, deck)} title={title}>
      {label}
    </HwButton>
  );

  return (
    <div className="flex flex-col gap-2 rounded-xl bg-panel p-2.5 ring-1 ring-edge">
      {/* Loop section */}
      <div className={`flex items-center gap-1.5 ${row}`}>
        <HwButton className="px-2 py-1" color="white" lit={shift} onPress={(v) => ui('shift', v, deck)}>
          Shift
        </HwButton>
        <div className="flex-1" />
        <HwButton className="px-2 py-1" color="lime" lit={Boolean(snap?.loop?.active || snap?.loopInPending)} onPress={(v) => ui(snap?.loop?.active && flx10 ? 'loopHalve' : 'loopIn', v, deck)} title={flx10 ? 'LOOP IN / 1/2X' : 'LOOP IN (SHIFT: ½)'}>
          {flx10 && snap?.loop?.active ? '½X' : 'In'}
        </HwButton>
        <HwButton className="px-2 py-1" color="lime" lit={Boolean(snap?.loop?.active)} onPress={(v) => ui(snap?.loop?.active && flx10 ? 'loopDouble' : 'loopOut', v, deck)} title={flx10 ? 'LOOP OUT / 2X' : 'LOOP OUT (SHIFT: 2X)'}>
          {flx10 && snap?.loop?.active ? '2X' : 'Out'}
        </HwButton>
        <HwButton className="px-2 py-1" color="lime" lit={Boolean(snap?.loop?.active)} onPress={(v) => ui('reloopExit', v, deck)} title="4 BEAT / EXIT (SHIFT: reloop)">
          {snap?.loop?.active ? 'Exit' : '4 Beat'}
        </HwButton>
        <HwButton className="px-1.5 py-1" onPress={(v) => ui('cueLoopCallBack', v, deck)} title="CUE/LOOP CALL ◀ — previous cue, or ½ loop while looping">
          ◀
        </HwButton>
        <HwButton className="px-1.5 py-1" onPress={(v) => ui('cueLoopCallForward', v, deck)} title="CUE/LOOP CALL ▶ — next cue, or 2X loop while looping">
          ▶
        </HwButton>
      </div>

      {flx10 && (
        <div className={`flex flex-wrap items-center gap-1 ${row}`}>
          {btn('Slip', 'slip', snap?.slip, 'cyan', 'SLIP (SHIFT: vinyl mode)')}
          {btn('Quantize', 'quantize', snap?.quantize, 'cyan')}
          {btn('Censor', 'slipReverse', snap?.reverse, 'danger', 'SLIP REVERSE — hold for censor (SHIFT: reverse)')}
          {btn('◀ 4', 'beatJumpBack', false, 'white', '4 BEAT JUMP ◀ (SHIFT: 1 beat)')}
          {btn('4 ▶', 'beatJumpForward', false, 'white', '4 BEAT JUMP ▶ (SHIFT: 1 beat)')}
          {btn('MP ◀', 'mixPointSelectBack', false, 'amber', 'MIX POINT SELECT ◀')}
          {btn('MP ▶', 'mixPointSelectForward', false, 'amber', 'MIX POINT SELECT ▶')}
          {btn('Link', 'mixPointLink', snap?.mixPointLink, 'amber', 'MIX POINT LINK')}
        </div>
      )}

      <div className={`flex items-center gap-3 ${row}`}>
        <JogWheel deck={deck} ticksPerRevolution={ticksPerRevolution} color={color} display={flx10} size={flx10 ? 190 : 176} />
        <div className="flex flex-col items-center gap-1">
          <HwButton className="px-1.5 py-0.5" lit={Boolean(snap?.synced)} onPress={(v) => ui(shift ? 'master' : 'sync', v, deck)} title="BEAT SYNC (SHIFT: master)">
            {shift ? 'Master' : 'Sync'}
          </HwButton>
          {flx10 && btn('Master', 'master', snap?.isMaster, 'amber')}
          {btn('Key', 'keyLock', snap?.keyLock, 'magenta', 'Master Tempo (key lock)')}
          {flx10 && btn('Key Sync', 'keySync', snap?.keySynced, 'magenta', 'KEY SYNC (SHIFT: reset key)')}
          {flx10 && btn('Reset', 'tempoReset', snap?.tempoReset, 'white', 'TEMPO RESET (SHIFT: tempo range)')}
          <Fader value={snap?.tempoSlider ?? 0.5} onChange={(v) => ui('tempo', v, deck)} invert centerMark defaultValue={0.5} length={flx10 ? 118 : 140} color={color} />
          <button className="font-mono text-[9px] text-muted hover:text-text" onClick={() => ui('tempoRange', 1, deck)} title="Tempo range">
            {tempoPct}
          </button>
          <span className="font-mono text-[9px] text-magenta" title="Key (Camelot) and key shift">
            {camelot(snap?.key ?? null)}
            {snap?.keyShift ? ` ${snap.keyShift > 0 ? '+' : ''}${snap.keyShift}` : ''}
          </span>
        </div>
      </div>

      {/* Pad mode buttons: plain press / SHIFT press */}
      <div className="grid grid-cols-4 gap-1.5">
        {MODE_BUTTONS.map(([normal, shifted]) => {
          const mode = shift ? shifted : normal;
          const lit = padMode === mode || (mode === 'hotCue' && padMode === 'hotCue2');
          return (
            <HwButton key={normal} className="py-1 text-[9px]" lit={lit} color="white" onPress={(v) => ui('padMode', v, deck, undefined, { padMode: mode })}>
              {PAD_MODE_LABELS[mode]}
            </HwButton>
          );
        })}
      </div>
      {flx10 && (
        <div className={`flex items-center gap-1 ${row}`}>
          {btn('Page ◀', 'pageBack', snap?.hotCuePage === 1, 'white')}
          {btn('Page ▶', 'pageForward', snap?.hotCuePage === 0, 'white')}
          <button
            className={`rounded px-1.5 py-0.5 text-[9px] ring-1 ${padMode === 'loopRoll' ? 'bg-amber text-bg ring-amber' : 'text-muted ring-edge'}`}
            onClick={() => ui('padMode', 1, deck, undefined, { padMode: 'loopRoll' })}
          >
            Loop Roll
          </button>
          <span className="text-[9px] text-muted">{PAD_MODE_LABELS[padMode]}</span>
        </div>
      )}
      <div className="grid grid-cols-4 gap-1.5">
        {Array.from({ length: 8 }, (_, i) => {
          const { lit, color: padColor } = padLit(i);
          const label =
            PAD_LABELS[padMode]?.[i] ??
            (padMode === 'hotCue' || padMode === 'hotCue2' ? String.fromCharCode(65 + (padMode === 'hotCue2' ? 8 : 0) + i) : `${(deck % 2) * 8 + i + 1}`);
          return (
            <button
              key={i}
              type="button"
              className="h-9 touch-none rounded-md border text-[10px] font-semibold transition-[background,box-shadow] duration-75"
              style={{
                borderColor: lit ? (padColor ?? color) : '#2a2e40',
                background: lit ? `color-mix(in srgb, ${padColor ?? color} 38%, #151722)` : 'linear-gradient(#1c1f2d, #13151e)',
                boxShadow: held === i ? `0 0 14px ${padColor ?? color}` : undefined,
                color: lit ? '#fff' : '#7c8199',
              }}
              onPointerDown={(e) => {
                capturePointer(e);
                ui('pad', 1, deck, i);
              }}
              onPointerUp={() => ui('pad', 0, deck, i)}
              onPointerCancel={() => ui('pad', 0, deck, i)}
            >
              {label}
            </button>
          );
        })}
      </div>
      <div className={`flex ${side === 'right' ? 'justify-end' : 'justify-start'}`}>
        <div className="flex items-center gap-2">
          <HwButton shape="round" className="h-12 w-12" color="amber" lit={Boolean(snap?.loaded && !snap.playing)} onPress={(v) => ui('cue', v, deck)} title="CUE (SHIFT: back to start)">
            Cue
          </HwButton>
          <HwButton shape="round" className="h-12 w-12" color="lime" lit={Boolean(snap?.playing)} onPress={(v) => ui('play', v, deck)} title="PLAY/PAUSE (SHIFT: stutter)">
            ▶︎❚❚
          </HwButton>
        </div>
      </div>
    </div>
  );
}
