import { AudioEngine } from '@/engine/AudioEngine';
import { STEM_GROUPS } from '@/engine/types';
import { Fader } from '@/components/controls/Fader';
import { HwButton } from '@/components/controls/HwButton';
import { Knob } from '@/components/controls/Knob';
import { LevelMeter } from '@/components/controls/LevelMeter';
import { ui } from '@/store/controlRouter';
import { useDjStore } from '@/store/djStore';
import { DECK_COLORS } from './DeckWaveforms';

const STEM_LABELS = { vocals: 'Vocal', drums: 'Drums', inst: 'Inst' } as const;

/** One mixer channel strip: trim, 3-band EQ, CFX, (FLX10 stem buttons), cue, level meter, channel fader. */
export function MixerStrip({ deck, stems = false }: { deck: number; stems?: boolean }) {
  const ch = useDjStore((s) => s.channels[deck]!);
  const snap = useDjStore((s) => s.decks[deck]);
  const engine = AudioEngine.get();
  const color = DECK_COLORS[deck]!;
  const hasStems = Boolean(snap && snap.stems.length > 1);

  return (
    <div className="flex flex-col items-center gap-1.5 rounded-lg bg-panel-2/60 px-1.5 py-1.5 ring-1 ring-edge">
      <span className="font-mono text-[10px] font-bold" style={{ color }}>
        CH{deck + 1}
      </span>
      <Knob label="Trim" value={ch.trim} onChange={(v) => ui('trim', v, deck)} size={30} color="#e6e8f0" />
      <Knob label="Hi" value={ch.eqHigh} onChange={(v) => ui('eqHigh', v, deck)} bipolar size={32} color={color} />
      <Knob label="Mid" value={ch.eqMid} onChange={(v) => ui('eqMid', v, deck)} bipolar size={32} color={color} />
      <Knob label="Low" value={ch.eqLow} onChange={(v) => ui('eqLow', v, deck)} bipolar size={32} color={color} />
      <Knob label="CFX" value={ch.colorFx} onChange={(v) => ui('colorFx', v, deck)} bipolar size={32} color="var(--color-magenta)" />
      {stems && (
        <div className="flex flex-col gap-1" title={hasStems ? 'Part ISO / Stem Control' : 'Load separated stems to use Part ISO'}>
          {STEM_GROUPS.map((group, i) => (
            <HwButton
              key={group}
              className="w-14 py-0.5 text-[9px]"
              color="magenta"
              lit={hasStems && Boolean(snap?.stemGroups[group])}
              onPress={(v) => ui('stemGroup', v, deck, i)}
            >
              {STEM_LABELS[group]}
            </HwButton>
          ))}
        </div>
      )}
      <HwButton className="w-12 py-1" color="amber" lit={ch.cue} onPress={(v) => ui('headphoneCue', v, deck)} title="Headphone cue">
        Cue
      </HwButton>
      <div className="flex items-end gap-1.5">
        <LevelMeter meter={engine.ready ? engine.channel(deck).meter : null} height={96} width={10} />
        <Fader value={ch.fader} onChange={(v) => ui('fader', v, deck)} length={96} color={color} />
      </div>
      <div className="flex gap-0.5">
        {(['A', 'THRU', 'B'] as const).map((a, i) => (
          <button
            key={a}
            className={`rounded px-1 text-[8px] font-bold ${ch.assign === a ? 'bg-cyan text-bg' : 'text-muted ring-1 ring-edge'}`}
            onClick={() => ui('crossfaderAssign', i / 2, deck)}
          >
            {a === 'THRU' ? 'T' : a}
          </button>
        ))}
      </div>
    </div>
  );
}
