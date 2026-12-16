/**
 * A switchable effect insert in a signal path:
 *
 *   input ─┬─ direct ─────────────────────┬─ output
 *          └─ send → [effect] → return ───┘   (connected only while engaged)
 *
 * One shared effect unit (the Beat FX) can be inserted at many points
 * (channels, FX part, master, sampler). The send/return edges are connected
 * only while a point is engaged: keeping them all connected would form graph
 * cycles without a DelayNode (channel → master → effect → channel), which
 * Web Audio mutes. Callers must disengage the old point before engaging a new
 * one (see AudioEngine.applyBeatFxRouting).
 */
export class InsertPoint {
  readonly input: GainNode;
  readonly output: GainNode;
  private readonly direct: GainNode;
  private readonly send: GainNode;
  private readonly ret: GainNode;
  private engagedState = false;

  constructor(
    ctx: BaseAudioContext,
    private readonly effectInput: AudioNode,
    private readonly effectOutput: AudioNode,
  ) {
    this.input = ctx.createGain();
    this.output = ctx.createGain();
    this.direct = ctx.createGain();
    this.send = ctx.createGain();
    this.ret = ctx.createGain();
    this.input.connect(this.direct).connect(this.output);
    this.input.connect(this.send);
    this.ret.connect(this.output);
  }

  get engaged(): boolean {
    return this.engagedState;
  }

  setEngaged(engaged: boolean): void {
    if (engaged === this.engagedState) return;
    this.engagedState = engaged;
    if (engaged) {
      this.direct.gain.value = 0;
      this.send.connect(this.effectInput);
      this.effectOutput.connect(this.ret);
    } else {
      this.send.disconnect(this.effectInput);
      this.effectOutput.disconnect(this.ret);
      this.direct.gain.value = 1;
    }
  }
}
