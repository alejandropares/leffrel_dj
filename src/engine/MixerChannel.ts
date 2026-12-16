import { crossfaderGains, eqKnobToDb, faderToGain, rampParam, trimKnobToGain } from './dsp';
import { ColorFx, type ColorFxType } from './fx/ColorFx';
import { MeterTap } from './MeterTap';
import type { CrossfaderAssign } from './types';

/**
 * One DJ mixer channel:
 *   input → trim → EQ (low/mid/high) → Sound Color FX ─┬→ fader → crossfader → output
 *                                                       ├→ cue (pre-fader) → cue bus
 *                                                       └→ meter (pre-fader, like Pioneer level LEDs)
 */
export class MixerChannel {
  readonly input: GainNode;
  readonly output: GainNode;
  readonly cueSend: GainNode;
  readonly beatFxSend: GainNode;
  readonly meter: MeterTap;
  readonly colorFx: ColorFx;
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
  private assign: CrossfaderAssign = 'THRU';
  /** Extra multiplier from Smart Fader automation. */
  private smartGain = 1;

  private readonly eqValues = { low: 0.5, mid: 0.5, high: 0.5 };

  constructor(
    private readonly ctx: AudioContext,
    private eqKillDb = -26,
  ) {
    this.input = ctx.createGain();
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
    this.colorFx = new ColorFx(ctx);
    this.fader = ctx.createGain();
    this.xfader = ctx.createGain();
    this.output = ctx.createGain();
    this.cueSend = ctx.createGain();
    this.cueSend.gain.value = 0;
    this.beatFxSend = ctx.createGain();
    this.beatFxSend.gain.value = 0;
    this.meter = new MeterTap(ctx);

    this.input.connect(this.trim).connect(this.eqLow).connect(this.eqMid).connect(this.eqHigh).connect(this.smartBass).connect(this.colorFx.input);
    this.colorFx.output.connect(this.fader).connect(this.xfader).connect(this.output);
    this.colorFx.output.connect(this.cueSend);
    this.colorFx.output.connect(this.meter.input);
    this.xfader.connect(this.beatFxSend);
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

  setBeatFxSend(enabled: boolean): void {
    rampParam(this.beatFxSend.gain, enabled ? 1 : 0, this.ctx);
  }

  setCrossfaderAssign(assign: CrossfaderAssign): void {
    this.assign = assign;
    this.updateCrossfader();
  }

  setCrossfaderPosition(position: number): void {
    this.crossfaderPosition = position;
    this.updateCrossfader();
  }

  /** Gain this channel receives from the crossfader alone (used by Smart Fader). */
  get crossfaderGain(): number {
    if (this.assign === 'THRU') return 1;
    const { a, b } = crossfaderGains(this.crossfaderPosition);
    return this.assign === 'A' ? a : b;
  }

  private updateCrossfader(): void {
    rampParam(this.xfader.gain, this.crossfaderGain, this.ctx, 0.005);
  }

  setBpm(bpm: number): void {
    this.colorFx.setBpm(bpm);
  }
}

