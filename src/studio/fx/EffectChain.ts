import { createEffect } from './registry';
import type { AudioEffectNode, EffectState } from './types';

/**
 * A live, ordered chain of insert effects between two fixed nodes. `set()`
 * diffs against the running chain: effects with the same id and type are
 * updated in place, new ones are created, removed ones are disposed, and
 * the audio path is re-wired only when the order changes.
 */
export class EffectChain {
  private effects: AudioEffectNode[] = [];
  private bpm = 120;

  constructor(
    private readonly ctx: BaseAudioContext,
    private readonly from: AudioNode,
    private readonly to: AudioNode,
  ) {
    from.connect(to);
  }

  get nodes(): readonly AudioEffectNode[] {
    return this.effects;
  }

  set(states: EffectState[], bpm = this.bpm): void {
    this.bpm = bpm;
    const previous = this.effects;
    const next = states.map((state) => {
      const existing = previous.find((e) => e.id === state.id && e.type === state.type);
      if (existing) {
        existing.setTempo(bpm);
        existing.deserialize(state);
        return existing;
      }
      return createEffect(this.ctx, state, bpm);
    });
    const removed = previous.filter((e) => !next.includes(e));
    const orderChanged = removed.length > 0 || next.length !== previous.length || next.some((e, i) => e !== previous[i]);
    if (orderChanged) {
      this.from.disconnect();
      for (const effect of previous) effect.disconnect();
      let node: AudioNode = this.from;
      for (const effect of next) {
        node.connect(effect.input);
        node = effect.output;
      }
      node.connect(this.to);
    }
    removed.forEach((e) => e.dispose());
    this.effects = next;
  }

  setTempo(bpm: number): void {
    this.bpm = bpm;
    this.effects.forEach((e) => e.setTempo(bpm));
  }

  dispose(): void {
    this.effects.forEach((e) => e.dispose());
    this.effects = [];
    this.from.disconnect();
  }
}
