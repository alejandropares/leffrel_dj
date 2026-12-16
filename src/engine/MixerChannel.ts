import { crossfaderGain, eqKnobToDb, faderToGain, rampParam, trimKnobToGain, type CrossfaderCurve } from './dsp';
import { ColorFx, type ColorFxType } from './fx/ColorFx';
import { InsertPoint } from './InsertPoint';
import { MeterTap } from './MeterTap';
import type { CrossfaderAssign } from './types';

/**
 * One DJ mixer channel. The deck feeds two buses: the FX "part" (the stems
 * chosen with FX PART SELECT, or the whole track) and the "rest".
 *
 *   part → Sound Color FX → [part insert] ┐
 *   rest ─────────────────────────────────┴→ trim → EQ (low/mid/high) → smart bass
 *        ─┬→ cue (pre-fader) / meter (pre-fader, like Pioneer level LEDs)
 *         └→ fader → crossfader → [post-fader insert] → output
 *
 * The Beat FX unit sits on the post-fader insert normally (echo tails survive
 * a fader pull), or on the part insert when FX PART SELECT is active.
 */
export class MixerChannel {
  readonly partIn: GainNode;
  readonly restIn: GainNode;
  readonly output: GainNode;
  readonly cueSend: GainNode;
  readonly meter: MeterTap;
  readonly colorFx: ColorFx;
  readonly partInsert: InsertPoint;
  readonly postInsert: InsertPoint;
  private readonly sum: GainNode;
  private readonly trim: GainNode;
  private readonly eqLow: BiquadFilterNode;
  private readonly eqMid: BiquadFilterNode;
  private readonly eqHigh: BiquadFilterNode;
  /** Extra low-shelf used by Smart Fader's automatic bass swap. */
  private readonly smartBass: BiquadFilterNode;
  private readonly fader: GainNode;
  private readonly xfader: GainNode;

  private faderValue = 1;
  private crossfaderPosition = 0.5;
  private curve: CrossfaderCurve = 'smooth';
  private assign: CrossfaderAssign = 'THRU';
  /** Extra multiplier from Smart Fader automation. */
  private smartGain = 1;
  private readonly eqValues = { low: 0.5, mid: 0.5, high: 0.5 };

  constructor(
    private readonly ctx: AudioContext,
    beatFxInput: AudioNode,
    beatFxOutput: AudioNode,
    private eqKillDb = -26,
  ) {
    this.partIn = ctx.createGain();
    this.restIn = ctx.createGain();
    this.sum = ctx.createGain();
    this.colorFx = new ColorFx(ctx);
    this.partInsert = new InsertPoint(ctx, beatFxInput, beatFxOutput);
    this.postInsert = new InsertPoint(ctx, beatFxInput, beatFxOutput);
    this.trim = ctx.createGain();
    this.eqLow = ctx.createBiquadFilter();
    this.eqLow.type = 'lowshelf';
    this.eqLow.frequency.value = 220;
    this.eqMid = ctx.createBiquadFilter();
    this.eqMid.type = 'peaking';
    this.eqMid.frequency.value = 1000;
    this.eqMid.Q.value = 0.55;
    this.eqHigh = ctx.createBiquadFilter();
    this.eqHigh.type = 'highshelf';
    this.eqHigh.frequency.value = 3800;
    this.smartBass = ctx.createBiquadFilter();
    this.smartBass.type = 'lowshelf';
    this.smartBass.frequency.value = 220;
    this.fader = ctx.createGain();
    this.xfader = ctx.createGain();
    this.output = ctx.createGain();
    this.cueSend = ctx.createGain();
    this.cueSend.gain.value = 0;
    this.meter = new MeterTap(ctx);

    this.partIn.connect(this.colorFx.input);
    this.colorFx.output.connect(this.partInsert.input);
    this.partInsert.output.connect(this.sum);
    this.restIn.connect(this.sum);
    const preFader = this.sum.connect(this.trim).connect(this.eqLow).connect(this.eqMid).connect(this.eqHigh).connect(this.smartBass);
    preFader.connect(this.cueSend);
    preFader.connect(this.meter.input);
    preFader.connect(this.fader).connect(this.xfader).connect(this.postInsert.input);
    this.postInsert.output.connect(this.output);
  }

  /** Mutes the deck when the hardware INPUT SELECT is switched away from the PC. */
  setSourceEnabled(enabled: boolean): void {
    rampParam(this.sum.gain, enabled ? 1 : 0, this.ctx);
  }

  setTrim(value: number): void {
    rampParam(this.trim.gain, trimKnobToGain(value), this.ctx);
  }

  setEq(band: 'low' | 'mid' | 'high', value: number): void {
    this.eqValues[band] = value;
    const filter = band === 'low' ? this.eqLow : band === 'mid' ? this.eqMid : this.eqHigh;
    rampParam(filter.gain, eqKnobToDb(value, this.eqKillDb), this.ctx);
  }

  /** Mixer-specific EQ kill depth (FLX4: −26 dB, FLX10: full isolator kill). */
  setEqKillDb(db: number): void {
    this.eqKillDb = db;
    (['low', 'mid', 'high'] as const).forEach((band) => this.setEq(band, this.eqValues[band]));
  }

  get crossfaderAssign(): CrossfaderAssign {
    return this.assign;
  }

  setColorFx(value: number): void {
    this.colorFx.setKnob(value);
  }

  setColorFxType(type: ColorFxType): void {
    this.colorFx.setType(type);
  }

  setFader(value: number): void {
    this.faderValue = value;
    rampParam(this.fader.gain, faderToGain(value) * this.smartGain, this.ctx);
  }

  get faderLevel(): number {
    return this.faderValue;
  }

  setSmartGain(gain: number): void {
    this.smartGain = gain;
    rampParam(this.fader.gain, faderToGain(this.faderValue) * gain, this.ctx);
  }

  /** 0 = no cut, 1 = full Smart Fader bass cut. */
  setSmartBassCut(amount: number): void {
    rampParam(this.smartBass.gain, -26 * Math.max(0, Math.min(1, amount)), this.ctx, 0.03);
  }

  setCue(enabled: boolean): void {
    rampParam(this.cueSend.gain, enabled ? 1 : 0, this.ctx);
  }

  setCrossfaderAssign(assign: CrossfaderAssign): void {
    this.assign = assign;
    this.updateCrossfader();
  }

  setCrossfaderPosition(position: number): void {
    this.crossfaderPosition = position;
    this.updateCrossfader();
  }

  setCrossfaderCurve(curve: CrossfaderCurve): void {
    this.curve = curve;
    this.updateCrossfader();
  }

  /** Gain this channel receives from the crossfader alone. */
  get crossfaderGain(): number {
    if (this.assign === 'THRU') return 1;
    return crossfaderGain(this.crossfaderPosition, this.assign, this.curve);
  }

  private updateCrossfader(): void {
    rampParam(this.xfader.gain, this.crossfaderGain, this.ctx, 0.005);
  }

  setBpm(bpm: number): void {
    this.colorFx.setBpm(bpm);
  }
}
