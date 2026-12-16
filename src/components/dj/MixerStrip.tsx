import { AudioEngine } from '@/engine/AudioEngine';
import { STEM_GROUPS } from '@/engine/types';
import { Fader } from '@/components/controls/Fader';
import { Knob } from '@/components/controls/Knob';
import { LevelMeter } from '@/components/controls/LevelMeter';
import { ui } from '@/store/controlRouter';
import { useDjStore } from '@/store/djStore';
import { DECK_COLORS } from './DeckWaveforms';
import { Btn } from './hardware/parts';

const STEM_LABELS = { vocals: 'Vocal', drums: 'Drums', inst: 'Inst' } as const;

/** One mixer channel: trim, 3-band EQ, CFX, (FLX10 Part ISO), channel CUE, level meter, fader, crossfader assign. */
export function MixerStrip({ deck, stems = false }: { deck: number; stems?: boolean }) {
  const ch = useDjStore((s) => s.channels[deck]!);
  const snap = useDjStore((s) => s.decks[deck]);
  const engine = AudioEngine.get();
  const color = DECK_COLORS[deck]!;
  const hasStems = Boolean(snap && snap.stems.length > 1);

  return (
    <div className={`flex w-[74px] flex-col items-center gap-1.5 rounded-lg px-1 py-2 ${ch.inputIsPc ? '' : 'opacity-50'}`} title={ch.inputIsPc ? undefined : 'INPUT SELECT is not on USB: this channel is muted'}>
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
            <Btn key={group} control="stemGroup" deck={deck} index={i} className="w-14 py-0.5 text-[9px]" color="magenta" lit={hasStems && Boolean(snap?.stemGroups[group])} pressOnly>
              {STEM_LABELS[group]}
            </Btn>
          ))}
        </div>
      )}
      <Btn control="headphoneCue" deck={deck} className="w-12 py-1" color="amber" lit={ch.cue} pressOnly title="Channel CUE (SHIFT: tap tempo)">
        Cue
      </Btn>
      <div className="flex items-end gap-1.5">
        <LevelMeter meter={engine.ready ? engine.channel(deck).meter : null} height={110} width={9} />
        <Fader value={ch.fader} onChange={(v) => ui('fader', v, deck)} length={110} color={color} />
      </div>
      <div className="flex gap-0.5" title="Crossfader assign">
        {(['A', 'THRU', 'B'] as const).map((a, i) => (
          <button
            key={a}
            className={`rounded px-1 text-[8px] font-bold ${ch.assign === a ? 'bg-cyan text-bg' : 'text-muted ring-1 ring-edge'}`}
            onClick={() => ui('crossfaderAssign', i / 2, deck, i)}
          >
            {a === 'THRU' ? 'T' : a}
          </button>
        ))}
      </div>
    </div>
  );
}
