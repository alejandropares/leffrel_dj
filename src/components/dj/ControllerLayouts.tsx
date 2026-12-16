import { DDJ_FLX10, DDJ_FLX4 } from '@/midi/profiles';
import { useDjStore } from '@/store/djStore';
import { DeckPanel } from './hardware/DeckPanel';
import { ScaledChassis } from './hardware/parts';
import { BeatFxPanel, MixerFoot, MixerHead } from './MasterSections';
import { MixerStrip } from './MixerStrip';

/** Name plate with a MIDI link LED (the app's own mark, not the manufacturer's). */
function NamePlate({ model, decks }: { model: string; decks: number }) {
  const connected = useDjStore((s) => s.midi.connected);
  return (
    <div className="flex items-center gap-3 pl-1">
      <span className="h-6 w-6 rounded-md bg-gradient-to-br from-cyan via-magenta to-amber" />
      <div className="flex flex-col leading-tight">
        <span className="text-[13px] font-bold tracking-[0.22em] text-text">LEFFREL</span>
        <span className="text-[9px] uppercase tracking-[0.2em] text-[#6d7390]">
          {model} layout · {decks} decks
        </span>
      </div>
      <span
        className={`ml-2 flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[9px] font-semibold ${connected ? 'bg-lime/15 text-lime' : 'bg-[#1c1f2b] text-[#6d7390]'}`}
        title={connected ?? 'No controller connected: the on-screen controller works on its own'}
      >
        <span className={`h-1.5 w-1.5 rounded-full ${connected ? 'bg-lime shadow-[0_0_6px_var(--color-lime)]' : 'bg-[#3a3f55]'}`} />
        {connected ? 'MIDI linked' : 'On-screen'}
      </span>
    </div>
  );
}

function Mixer({ variant, order }: { variant: 'flx4' | 'flx10'; order: number[] }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-2xl bg-[#14161f] p-3 ring-1 ring-[#232637]">
      <MixerHead variant={variant} channelOrder={order} />
      <div className="flex gap-1 rounded-xl bg-[#101219] px-1 ring-1 ring-[#1f2230]">
        {order.map((d) => (
          <MixerStrip key={d} deck={d} stems={variant === 'flx10'} />
        ))}
      </div>
      <MixerFoot variant={variant} />
    </div>
  );
}

/** DDJ-FLX4 layout: 2 decks around a 2-channel mixer, Beat FX top right. */
export function DdjFlx4View() {
  return (
    <ScaledChassis designWidth={1240}>
      <div className="mb-4 flex items-center justify-between gap-4">
        <NamePlate model="FLX4" decks={2} />
        <BeatFxPanel variant="flx4" />
      </div>
      <div className="grid grid-cols-[1fr_auto_1fr] items-start gap-4">
        <DeckPanel deck={0} ticksPerRevolution={DDJ_FLX4.jogTicksPerRevolution} variant="flx4" />
        <Mixer variant="flx4" order={[0, 1]} />
        <DeckPanel deck={1} ticksPerRevolution={DDJ_FLX4.jogTicksPerRevolution} variant="flx4" />
      </div>
    </ScaledChassis>
  );
}

/** DDJ-FLX10 layout: two deck sides with DECK 1/3 and 2/4 layers, 4-channel mixer (3-1-2-4) with Part ISO. */
export function DdjFlx10View() {
  const layer = useDjStore((s) => s.layer);
  return (
    <ScaledChassis designWidth={1520}>
      <div className="mb-4 flex items-center justify-between gap-4">
        <NamePlate model="FLX10" decks={4} />
        <BeatFxPanel variant="flx10" />
      </div>
      <div className="grid grid-cols-[1fr_auto_1fr] items-start gap-4">
        <DeckPanel deck={layer.left} ticksPerRevolution={DDJ_FLX10.jogTicksPerRevolution} variant="flx10" layer={{ side: 0, decks: [0, 2] }} />
        <Mixer variant="flx10" order={[2, 0, 1, 3]} />
        <DeckPanel deck={layer.right} ticksPerRevolution={DDJ_FLX10.jogTicksPerRevolution} variant="flx10" layer={{ side: 1, decks: [1, 3] }} />
      </div>
    </ScaledChassis>
  );
}
