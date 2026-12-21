import type { AudioEffectNode, EffectDefinition, EffectState, EffectType } from './types';

const RAMP = 0.012;

/** Smooth parameter change live; direct set before an offline render starts. */
export function setSmooth(param: AudioParam, value: number, ctx: BaseAudioContext): void {
  if (!Number.isFinite(value)) return;
  if (ctx instanceof OfflineAudioContext && ctx.currentTime === 0) {
    param.value = value;
    return;
  }
  param.cancelScheduledValues(ctx.currentTime);
  param.setTargetAtTime(value, ctx.currentTime, RAMP / 3);
}

export const clampParam = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * Shared plumbing: input → [bypass] → output, input → dry → output and
 * input → (subclass processing between wetIn and wetOut) → wet → output.
 * Bypass and mix crossfade over ~12 ms so toggling never clicks.
 */
export abstract class BaseEffect implements AudioEffectNode {
  readonly input: GainNode;
  readonly output: GainNode;
  protected readonly wetIn: GainNode;
  protected readonly wetOut: GainNode;
  private readonly dry: GainNode;
  private readonly wet: GainNode;
  private readonly through: GainNode;
  private readonly nodes: AudioNode[] = [];
  private readonly sources: AudioScheduledSourceNode[] = [];
  protected readonly values: Record<string, number> = {};
  protected bpm = 120;
  private bypassed = false;
  private disposed = false;

  constructor(
    protected readonly ctx: BaseAudioContext,
    readonly id: string,
    protected readonly definition: EffectDefinition,
  ) {
    this.input = this.node(ctx.createGain());
    this.output = this.node(ctx.createGain());
    this.wetIn = this.node(ctx.createGain());
    this.wetOut = this.node(ctx.createGain());
    this.dry = this.node(ctx.createGain());
    this.wet = this.node(ctx.createGain());
    this.through = this.node(ctx.createGain());
    this.through.gain.value = 0;
    this.input.connect(this.through).connect(this.output);
    this.input.connect(this.dry).connect(this.output);
    this.input.connect(this.wetIn);
    this.wetOut.connect(this.wet).connect(this.output);
    for (const spec of definition.params) this.values[spec.key] = spec.default;
  }

  get type(): EffectType {
    return this.definition.type;
  }

  get bypass(): boolean {
    return this.bypassed;
  }

  get params(): Readonly<Record<string, number>> {
    return this.values;
  }

  /** Registers a node so dispose() disconnects it. */
  protected node<T extends AudioNode>(node: T): T {
    this.nodes.push(node);
    return node;
  }

  /** Registers and starts an oscillator / source so dispose() stops it. */
  protected source<T extends AudioScheduledSourceNode>(source: T): T {
    this.nodes.push(source);
    this.sources.push(source);
    source.start();
    return source;
  }

  /** Subclasses apply one parameter to their nodes. */
  protected abstract apply(key: string, value: number): void;

  /** Call at the end of a subclass constructor: pushes every default to the nodes. */
  protected init(): void {
    for (const key of Object.keys(this.values)) this.apply(key, this.values[key]!);
    this.applyMix();
  }

  setParam(key: string, value: number): void {
    const spec = this.definition.params.find((p) => p.key === key);
    if (!spec || this.disposed) return;
    let v = clampParam(value, spec.min, spec.max);
    if (spec.step || spec.unit === 'enum') v = Math.round(v / (spec.step ?? 1)) * (spec.step ?? 1);
    if (this.values[key] === v) return;
    this.values[key] = v;
    if (key === 'mix') this.applyMix();
    else this.apply(key, v);
  }

  setBypass(bypass: boolean): void {
    if (this.bypassed === bypass) return;
    this.bypassed = bypass;
    this.applyMix();
  }

  setTempo(bpm: number): void {
    if (bpm > 0 && Math.abs(bpm - this.bpm) > 1e-6) {
      this.bpm = bpm;
      this.onTempo();
    }
  }

  /** Tempo-synced effects override this. */
  protected onTempo(): void {}

  private applyMix(): void {
    const mix = this.values.mix ?? 1;
    let dry: number;
    let wet: number;
    if (this.definition.mixLaw === 'send') {
      dry = Math.min(1, 2 * (1 - mix));
      wet = Math.min(1, 2 * mix);
    } else {
      dry = 1 - mix;
      wet = mix;
    }
    setSmooth(this.through.gain, this.bypassed ? 1 : 0, this.ctx);
    setSmooth(this.dry.gain, this.bypassed ? 0 : dry, this.ctx);
    setSmooth(this.wet.gain, this.bypassed ? 0 : wet, this.ctx);
  }

  connect(destination: AudioNode): void {
    this.output.connect(destination);
  }

  disconnect(): void {
    this.output.disconnect();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const source of this.sources) {
      try {
        source.stop();
      } catch {
        // never started / already stopped
      }
    }
    for (const node of this.nodes) node.disconnect();
  }

  serialize(): EffectState {
    return { id: this.id, type: this.type, bypass: this.bypassed, params: { ...this.values } };
  }

  deserialize(state: EffectState): void {
    for (const [key, value] of Object.entries(state.params)) this.setParam(key, value);
    this.setBypass(state.bypass);
  }
}
