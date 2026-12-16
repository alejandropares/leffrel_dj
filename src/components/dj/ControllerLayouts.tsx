import { useState } from 'react';
import { DDJ_FLX10, DDJ_FLX4 } from '@/midi/profiles';
import { HwButton } from '@/components/controls/HwButton';
import { ui } from '@/store/controlRouter';
import { useDjStore } from '@/store/djStore';
import { DeckHeader, OverviewWaveform, ScrollingWaveform } from './DeckWaveforms';
import { DeckSection } from './DeckSection';
import { MasterSection } from './MasterSections';
import { MixerStrip } from './MixerStrip';

const ZOOMS = [4, 8, 16, 32];

function WaveformStack({ decks }: { decks: number[] }) {
  const [zoomIndex, setZoomIndex] = useState(1);
  return (
    <div className="flex flex-col gap-1 rounded-xl bg-panel p-2 ring-1 ring-edge">
      <div className="-mb-1 flex items-center justify-end gap-1 text-[9px] leading-none text-muted">
        Zoom
        {ZOOMS.map((z, i) => (
          <button key={z} className={`rounded px-1 ${i === zoomIndex ? 'bg-cyan text-bg' : 'ring-1 ring-edge'}`} onClick={() => setZoomIndex(i)}>
            {z}s
          </button>
        ))}
      </div>
      {decks.map((d) => (
        <div key={d} className="flex flex-col gap-0.5">
          <DeckHeader deck={d} />
          <ScrollingWaveform deck={d} zoom={ZOOMS[zoomIndex]!} height={decks.length > 2 ? 34 : 56} />
          <OverviewWaveform deck={d} height={decks.length > 2 ? 10 : 14} />
        </div>
      ))}
    </div>
  );
}

/** Pioneer DDJ-FLX4: 2 decks, 2-channel mixer with Smart CFX / Smart Fader. */
export function DdjFlx4View() {
  return (
    <div className="flex flex-col gap-3">
      <WaveformStack decks={[0, 1]} />
      <div className="flex items-start justify-center gap-3">
        <DeckSection deck={0} ticksPerRevolution={DDJ_FLX4.jogTicksPerRevolution} variant="flx4" side="left" />
        <div className="flex flex-col items-center gap-3 rounded-xl bg-panel p-3 ring-1 ring-edge">
          <div className="flex gap-2">
            <MixerStrip deck={0} />
            <MixerStrip deck={1} />
          </div>
          <MasterSection variant="flx4" />
        </div>
        <DeckSection deck={1} ticksPerRevolution={DDJ_FLX4.jogTicksPerRevolution} variant="flx4" side="right" />
      </div>
    </div>
  );
}

/** Pioneer DDJ-FLX10: 4 decks on two layers, 4-channel mixer with Part ISO stem buttons and Beat FX OLED. */
export function DdjFlx10View() {
  const layer = useDjStore((s) => s.layer);
  const left = layer.left;
  const right = layer.right;
  const layerButtons = (side: 0 | 1, a: number, b: number, current: number) => (
    <div className="flex gap-1">
      {[a, b].map((deck) => (
        <HwButton key={deck} className="px-2 py-1" color={deck === current ? 'cyan' : 'white'} lit={deck === current} onPress={(v) => v && deck !== current && ui('deckLayer', 1, undefined, side)}>
          Deck {deck + 1}
        </HwButton>
      ))}
    </div>
  );
  return (
    <div className="flex flex-col gap-3">
      <WaveformStack decks={[0, 1, 2, 3]} />
      <div className="flex items-start justify-center gap-3">
        <div className="flex flex-col gap-2">
          {layerButtons(0, 0, 2, left)}
          <DeckSection deck={left} ticksPerRevolution={DDJ_FLX10.jogTicksPerRevolution} variant="flx10" side="left" />
        </div>
        <div className="flex flex-col items-center gap-3 rounded-xl bg-panel p-3 ring-1 ring-edge">
          <div className="flex gap-1.5">
            {[2, 0, 1, 3].map((d) => (
              <MixerStrip key={d} deck={d} stems />
            ))}
          </div>
          <MasterSection variant="flx10" />
        </div>
        <div className="flex flex-col items-end gap-2">
          {layerButtons(1, 1, 3, right)}
          <DeckSection deck={right} ticksPerRevolution={DDJ_FLX10.jogTicksPerRevolution} variant="flx10" side="right" />
        </div>
      </div>
    </div>
  );
}
