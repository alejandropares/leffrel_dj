import { useSyncExternalStore } from 'react';
import { AudioEngine } from '@/engine/AudioEngine';
import { HwButton } from '@/components/controls/HwButton';
import { Fader } from '@/components/controls/Fader';
import { JogWheel } from '@/components/controls/JogWheel';
import { ui } from '@/store/controlRouter';
import { useDjStore } from '@/store/djStore';
import { PAD_MODES, type PadMode } from '@/midi/types';
import { DECK_COLORS } from './DeckWaveforms';
import { capturePointer } from '@/lib/pointer';

const PAD_MODE_LABELS: Record<PadMode, string> = {
  hotCue: 'Hot Cue',
  padFx: 'Pad FX',
  beatJump: 'Beat Jump',
  sampler: 'Sampler',
  beatLoop: 'Beat Loop',
  keyboard: 'Keyboard',
};
const PAD_LABELS: Partial<Record<PadMode, string[]>> = {
  beatJump: ['-1', '+1', '-2', '+2', '-4', '+4', '-8', '+8'],
  beatLoop: ['1/4', '1/2', '1', '2', '4', '8', '16', '32'],
  padFx: ['ECHO ½', 'ECHO ¼', 'DLY ¾', 'P-P ½', 'VERB', 'FLNG', 'PHSR', 'ECHO 1'],
  keyboard: ['C', 'D', 'E', 'F', 'G', 'A', 'B', 'C+'],
};
const BEAT_LOOP_SIZES = [1 / 4, 1 / 2, 1, 2, 4, 8, 16, 32];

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
  const modes: PadMode[] = shift ? ['keyboard', 'padFx', 'beatLoop', 'sampler'] : ['hotCue', 'padFx', 'beatJump', 'sampler'];
  const sampler = AudioEngine.get().ready ? AudioEngine.get().sampler : null;

  const padLit = (i: number): { lit: boolean; color?: string } => {
    if (!snap) return { lit: false };
    switch (padMode) {
      case 'hotCue':
        return { lit: Boolean(snap.hotCues[i]), color: snap.hotCues[i]?.color };
      case 'sampler':
        return { lit: Boolean(sampler?.getSlots()[(deck % 2) * 8 + i]) || held === i };
      case 'beatLoop': {
        const loop = snap.loop;
        const beatLen = snap.bpm > 0 ? 60 / snap.bpm : 0.5;
        return { lit: Boolean(loop?.active && Math.abs(loop.end - loop.start - BEAT_LOOP_SIZES[i]! * beatLen) < 0.002) };
      }
      default:
        return { lit: held === i };
    }
  };

  const tempoPct = snap ? `${(snap.tempoRange * 100).toFixed(0)}%` : '10%';

  const transport = (
    <div className="flex items-center gap-2">
      <HwButton shape="round" className="h-12 w-12" color="amber" lit={Boolean(snap?.loaded)} onPress={(v) => ui('cue', v, deck)}>
        Cue
      </HwButton>
      <HwButton shape="round" className="h-12 w-12" color="lime" lit={Boolean(snap?.playing)} onPress={(v) => ui('play', v, deck)}>
        ▶︎❚❚
      </HwButton>
    </div>
  );

  const tempo = (
    <div className="flex flex-col items-center gap-1">
      <HwButton className="px-1.5 py-0.5" lit={Boolean(snap?.synced)} onPress={(v) => ui(shift ? 'master' : 'sync', v, deck)}>
        {shift ? 'Master' : 'Sync'}
      </HwButton>
      {variant === 'flx10' && (
        <HwButton className="px-1.5 py-0.5" color="amber" lit={Boolean(snap?.isMaster)} onPress={(v) => ui('master', v, deck)}>
          Master
        </HwButton>
      )}
      <HwButton className="px-1.5 py-0.5" color="magenta" lit={Boolean(snap?.keyLock)} onPress={(v) => ui('keyLock', v, deck)} title="Master Tempo (key lock)">
        Key
      </HwButton>
      <Fader
        value={snap?.tempoSlider ?? 0.5}
        onChange={(v) => ui('tempo', v, deck)}
        invert
        centerMark
        defaultValue={0.5}
        length={variant === 'flx10' ? 150 : 140}
        color={color}
      />
      <button className="font-mono text-[9px] text-muted hover:text-text" onClick={() => ui('tempoRange', 1, deck)} title="Tempo range">
        ±{tempoPct}
      </button>
    </div>
  );

  return (
    <div className="flex flex-col gap-2 rounded-xl bg-panel p-2.5 ring-1 ring-edge">
      <div className={`flex items-center gap-1.5 ${side === 'right' ? 'flex-row-reverse' : ''}`}>
        <HwButton className="px-2 py-1" color="white" lit={shift} onPress={(v) => ui('shift', v, deck)}>
          Shift
        </HwButton>
        <div className="flex-1" />
        <HwButton className="px-2 py-1" color="lime" lit={Boolean(snap?.loop?.active)} onPress={(v) => ui('loopIn', v, deck)}>
          In
        </HwButton>
        <HwButton className="px-2 py-1" color="lime" lit={Boolean(snap?.loop?.active)} onPress={(v) => ui('loopOut', v, deck)}>
          Out
        </HwButton>
        <HwButton className="px-2 py-1" color="lime" lit={Boolean(snap?.loop?.active)} onPress={(v) => ui('reloopExit', v, deck)}>
          {snap?.loop ? 'Exit' : '4 Beat'}
        </HwButton>
        <HwButton className="px-1.5 py-1" onPress={(v) => ui('loopHalve', v, deck)} title="Loop ½">
          ◀
        </HwButton>
        <HwButton className="px-1.5 py-1" onPress={(v) => ui('loopDouble', v, deck)} title="Loop ×2">
          ▶
        </HwButton>
      </div>

      <div className={`flex items-center gap-3 ${side === 'right' ? 'flex-row-reverse' : ''}`}>
        <JogWheel deck={deck} ticksPerRevolution={ticksPerRevolution} color={color} display={variant === 'flx10'} size={variant === 'flx10' ? 190 : 176} />
        {tempo}
      </div>

      <div className="grid grid-cols-4 gap-1.5">
        {modes.map((mode) => (
          <HwButton
            key={mode}
            className="py-1 text-[9px]"
            lit={padMode === mode}
            color="white"
            onPress={(v) => ui('padMode', v, deck, PAD_MODES.indexOf(mode))}
          >
            {PAD_MODE_LABELS[mode]}
          </HwButton>
        ))}
      </div>
      <div className="grid grid-cols-4 gap-1.5">
        {Array.from({ length: 8 }, (_, i) => {
          const { lit, color: padColor } = padLit(i);
          const label = PAD_LABELS[padMode]?.[i] ?? (padMode === 'hotCue' ? String.fromCharCode(65 + i) : `${(deck % 2) * 8 + i + 1}`);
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
      <div className={`flex ${side === 'right' ? 'justify-end' : 'justify-start'}`}>{transport}</div>
    </div>
  );
}
