import { clamp, createNoiseBuffer, createReverbImpulse, crushCurve, DopplerPitchShifter, expMap, rampParam } from '../dsp';

/**
 * Per-channel Sound Color FX, modelled on the Pioneer DDJ CFX set. One knob:
 * 0.5 is off; turning left/right applies the effect with a low-pass / high-pass
 * flavour respectively, growing in depth toward either end.
 */
export type ColorFxType = 'filter' | 'space' | 'dub-echo' | 'sweep' | 'noise' | 'crush' | 'pitch' | 'smart';
/** The FLX4's rekordbox set (selectable in the UI). */
export const COLOR_FX_TYPES: readonly ColorFxType[] = ['space', 'dub-echo', 'sweep', 'noise', 'crush', 'filter'];
/** The FLX10's SOUND COLOR FX buttons. */
export const FLX10_COLOR_FX_TYPES: readonly ColorFxType[] = ['space', 'dub-echo', 'crush', 'pitch', 'noise', 'filter'];

export class ColorFx {
  readonly input: GainNode;
  readonly output: GainNode;
  private readonly dry: GainNode;
  private readonly filter: BiquadFilterNode;
  // Space (reverb)
  private readonly reverb: ConvolverNode;
  private readonly reverbTone: BiquadFilterNode;
  private readonly reverbWet: GainNode;
  // Dub echo
  private readonly delay: DelayNode;
  private readonly delayFeedback: GainNode;
  private readonly delayTone: BiquadFilterNode;
  private readonly delayWet: GainNode;
  // Noise
  private readonly noise: AudioBufferSourceNode;
  private readonly noiseFilter: BiquadFilterNode;
  private readonly noiseGain: GainNode;
  // Crush
  private readonly crusher: WaveShaperNode;
  private readonly crushWet: GainNode;
  // Pitch
  private readonly pitch: DopplerPitchShifter;
  private readonly pitchWet: GainNode;

  private type: ColorFxType = 'filter';
  private knob = 0.5;
  private bpm = 120;

  constructor(private readonly ctx: BaseAudioContext) {
    this.input = ctx.createGain();
    this.output = ctx.createGain();
    this.dry = ctx.createGain();
    this.filter = ctx.createBiquadFilter();
    this.filter.type = 'allpass';
    this.input.connect(this.filter).connect(this.dry).connect(this.output);

    this.reverb = ctx.createConvolver();
    this.reverb.buffer = createReverbImpulse(ctx, 2.8, 2.5);
    this.reverbTone = ctx.createBiquadFilter();
    this.reverbWet = ctx.createGain();
    this.reverbWet.gain.value = 0;
    this.input.connect(this.reverb).connect(this.reverbTone).connect(this.reverbWet).connect(this.output);

    this.delay = ctx.createDelay(4);
    this.delayFeedback = ctx.createGain();
    this.delayTone = ctx.createBiquadFilter();
    this.delayTone.type = 'bandpass';
    this.delayTone.Q.value = 0.8;
    this.delayWet = ctx.createGain();
    this.delayWet.gain.value = 0;
    this.input.connect(this.delay);
    this.delay.connect(this.delayTone).connect(this.delayFeedback).connect(this.delay);
    this.delay.connect(this.delayWet).connect(this.output);

    this.noise = ctx.createBufferSource();
    this.noise.buffer = createNoiseBuffer(ctx);
    this.noise.loop = true;
    this.noiseFilter = ctx.createBiquadFilter();
    this.noiseGain = ctx.createGain();
    this.noiseGain.gain.value = 0;
    this.noise.connect(this.noiseFilter).connect(this.noiseGain).connect(this.output);
    this.noise.start();

    this.crusher = ctx.createWaveShaper();
    this.crushWet = ctx.createGain();
    this.crushWet.gain.value = 0;
    this.input.connect(this.crusher).connect(this.crushWet).connect(this.output);

    this.pitch = new DopplerPitchShifter(ctx);
    this.pitchWet = ctx.createGain();
    this.pitchWet.gain.value = 0;
    this.input.connect(this.pitch.input);
    this.pitch.output.connect(this.pitchWet).connect(this.output);

    this.apply();
  }

  setType(type: ColorFxType): void {
    this.type = type;
    this.apply();
  }

  /** 0..1 with 0.5 = bypass. */
  setKnob(value: number): void {
    this.knob = clamp(value, 0, 1);
    this.apply();
  }

  setBpm(bpm: number): void {
    this.bpm = bpm > 0 ? bpm : 120;
    if (this.type === 'dub-echo' || this.type === 'smart') this.apply();
  }

  private apply(): void {
    const ctx = this.ctx;
    const offset = this.knob - 0.5;
    const depth = Math.abs(offset) < 0.02 ? 0 : (Math.abs(offset) - 0.02) / 0.48; // dead zone at centre
    const left = offset < 0;

    // Everything off by default; each type turns on what it needs.
    let filterType: BiquadFilterType = 'allpass';
    let cutoff = 1000;
    let q = 0.707;
    let reverbWet = 0;
    let delayWet = 0;
    let noiseLevel = 0;
    let crushWet = 0;
    let pitchWet = 0;
    let dryLevel = 1;

    if (depth > 0) {
      const lpCutoff = expMap(1 - depth, 120, 20000);
      const hpCutoff = expMap(depth, 20, 9000);
      switch (this.type) {
        case 'filter':
          filterType = left ? 'lowpass' : 'highpass';
          cutoff = left ? lpCutoff : hpCutoff;
          q = 1.2;
          break;
        case 'sweep':
          // Resonant band sweep: a narrow resonant peak that travels with the knob.
          filterType = left ? 'lowpass' : 'highpass';
          cutoff = left ? lpCutoff : hpCutoff;
          q = 6 + depth * 10;
          break;
        case 'space':
          reverbWet = depth * 1.2;
          this.reverbTone.type = left ? 'lowpass' : 'highpass';
          this.reverbTone.frequency.value = left ? expMap(1 - depth * 0.7, 300, 18000) : expMap(depth * 0.7, 80, 6000);
          if (!left) {
            filterType = 'highpass';
            cutoff = expMap(depth * 0.5, 20, 1500);
          }
          break;
        case 'dub-echo': {
          const beat = 60 / this.bpm;
          this.delay.delayTime.setTargetAtTime(beat * 0.75, ctx.currentTime, 0.02);
          this.delayFeedback.gain.value = 0.35 + depth * 0.5;
          this.delayTone.frequency.value = left ? 700 : 2500;
          delayWet = depth;
          break;
        }
        case 'noise':
          noiseLevel = depth * 0.25;
          this.noiseFilter.type = left ? 'lowpass' : 'highpass';
          this.noiseFilter.frequency.value = left ? expMap(1 - depth, 200, 16000) : expMap(depth, 200, 12000);
          filterType = left ? 'lowpass' : 'highpass';
          cutoff = left ? lpCutoff : hpCutoff;
          break;
        case 'smart': {
          // Smart CFX: one knob layers filter, echo and reverb for a build / break-down.
          filterType = left ? 'lowpass' : 'highpass';
          cutoff = left ? lpCutoff : hpCutoff;
          q = 1 + depth * 2;
          reverbWet = depth * 0.7;
          this.reverbTone.type = left ? 'lowpass' : 'highpass';
          this.reverbTone.frequency.value = left ? 2500 : 900;
          const beat = 60 / this.bpm;
          this.delay.delayTime.setTargetAtTime(beat * 0.5, ctx.currentTime, 0.02);
          this.delayFeedback.gain.value = 0.3 + depth * 0.35;
          this.delayTone.frequency.value = left ? 900 : 3000;
          delayWet = depth * 0.6;
          break;
        }
        case 'pitch':
          // Left: down to −1 octave, right: up to +1 octave; replaces the dry signal.
          this.pitch.setRatio(Math.pow(2, (left ? -1 : 1) * depth));
          pitchWet = 1;
          dryLevel = 0;
          break;
        case 'crush':
          this.crusher.curve = crushCurve(Math.max(2, Math.round(64 * Math.pow(1 - depth, 2))));
          crushWet = depth;
          dryLevel = 1 - depth;
          filterType = left ? 'lowpass' : 'highpass';
          cutoff = left ? expMap(1 - depth * 0.6, 400, 20000) : expMap(depth * 0.6, 20, 3000);
          break;
      }
    }

    this.filter.type = filterType;
    rampParam(this.filter.frequency, cutoff, ctx);
    rampParam(this.filter.Q, q, ctx);
    rampParam(this.dry.gain, dryLevel, ctx);
    rampParam(this.reverbWet.gain, reverbWet, ctx);
    rampParam(this.delayWet.gain, delayWet, ctx);
    if (delayWet === 0) rampParam(this.delayFeedback.gain, 0, ctx, 0.3);
    rampParam(this.noiseGain.gain, noiseLevel, ctx);
    rampParam(this.crushWet.gain, crushWet, ctx);
    rampParam(this.pitchWet.gain, pitchWet, ctx);
  }
}
