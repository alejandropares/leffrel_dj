/**
 * Plugin-style insert effects for the DAW channel strips. Every effect is a
 * small native Web Audio graph behind one interface, so the rack can add,
 * remove, reorder, bypass, serialize and dispose them without knowing what
 * they are, and the same code runs live and in offline mixdowns.
 */

/** Mixer-strip effects. */
export type CoreEffectType = 'reverb' | 'delay' | 'filter' | 'saturator' | 'chorus';
/** Keys-oriented effects (Piano FX strip); available on every mixer strip too. */
export type KeysEffectType = 'tape' | 'keysVerb' | 'ensemble' | 'envFilter' | 'tremolo' | 'shaper';
export type EffectType = CoreEffectType | KeysEffectType;

export interface ParamSpec {
  key: string;
  label: string;
  min: number;
  max: number;
  default: number;
  scale?: 'lin' | 'log';
  step?: number;
  /** How the UI prints the value. */
  unit?: 'pct' | 'hz' | 'ms' | 'sec' | 'db' | 'enum' | 'x';
  /** Labels for an enum parameter (value = index). */
  options?: readonly string[];
  /** Only meaningful when another parameter has a given value (e.g. delay time when sync is off). */
  visibleWhen?: { key: string; equals: number };
}

export interface EffectDefinition {
  type: EffectType;
  label: string;
  short: string;
  description: string;
  params: readonly ParamSpec[];
  /**
   * How wet/dry blend: 'linear' crossfades (filters, saturation), 'send'
   * keeps the dry signal at full level up to 50 % (reverb, delay).
   */
  mixLaw: 'linear' | 'send';
}

/** Plain-data form of an effect: what the project stores and undo history keeps. */
export interface EffectState {
  id: string;
  type: EffectType;
  bypass: boolean;
  params: Record<string, number>;
}

export interface AudioEffectNode {
  readonly id: string;
  readonly type: EffectType;
  readonly input: AudioNode;
  readonly output: AudioNode;
  readonly bypass: boolean;
  readonly params: Readonly<Record<string, number>>;
  setParam(key: string, value: number): void;
  setBypass(bypass: boolean): void;
  /** Tempo for beat-synced parameters (delay divisions). */
  setTempo(bpm: number): void;
  connect(destination: AudioNode): void;
  disconnect(): void;
  /** Stops oscillators and disconnects every node the effect created. */
  dispose(): void;
  serialize(): EffectState;
  /** Applies a stored state (same id and type); unknown keys are ignored, missing ones keep their value. */
  deserialize(state: EffectState): void;
}
