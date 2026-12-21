import type { MasterClock } from '@/engine/MasterClock';
import { useDawStore } from '@/store/dawStore';
import { StudioEngine } from './StudioEngine';

/** Tempo resolution written back into the DAW project (avoids storing fader noise). */
const BPM_STEP = 0.01;
const round = (bpm: number) => Math.round(bpm / BPM_STEP) * BPM_STEP;

/**
 * Keeps the DAW project tempo and the master clock in step:
 *  - DAW → clock: editing the DAW BPM sets the clock (in 'deck' mode with a
 *    master deck, that moves the master deck's tempo; in 'free' mode it's ignored).
 *  - clock → DAW: in 'deck' mode the clock's tempo (master deck fader, pitch
 *    bend, sync) is written into the project, so the DAW timeline, the step
 *    sequencer and tempo-synced effects follow in real time.
 * The DAW transport is registered as the clock's source for 'daw' mode.
 */
export function linkClock(clock: MasterClock): () => void {
  let applying = false;
  clock.setTransport(StudioEngine);

  const pushToDaw = (bpm: number) => {
    const state = useDawStore.getState();
    const external = clock.mode === 'deck' && clock.followingDeck;
    if (state.tempoExternal !== external) useDawStore.setState({ tempoExternal: external });
    if (clock.mode !== 'deck' || !(bpm > 0)) return;
    const target = round(bpm);
    if (Math.abs(state.project.bpm - target) < BPM_STEP / 2) return;
    applying = true;
    state.setTempoFromClock(target);
    applying = false;
  };

  const offTempo = clock.onTempo(pushToDaw);
  const offChange = clock.onChange(() => {
    // Entering DAW mode: the clock takes the DAW tempo; entering Deck mode: the DAW takes the deck's.
    if (clock.mode === 'daw') clock.setBpm(useDawStore.getState().project.bpm, 'daw');
    pushToDaw(clock.bpm);
  });
  const offStore = useDawStore.subscribe((state, previous) => {
    if (applying || state.project.bpm === previous.project.bpm) return;
    clock.setBpm(state.project.bpm, 'daw');
  });
  // Start in step with the current project.
  if (clock.mode === 'daw') clock.setBpm(useDawStore.getState().project.bpm, 'daw');

  return () => {
    offTempo();
    offChange();
    offStore();
    clock.setTransport(null);
  };
}
