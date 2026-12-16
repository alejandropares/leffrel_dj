import { clamp, rampParam } from './dsp';

/**
 * Headphone cue mix: pre-fader channel cues (+ sampler cue, + master when
 * MASTER CUE is on) blended with the master by HEADPHONES MIX.
 *
 * Where it plays:
 *  - `controller`: outputs 3/4 of a 4-channel audio interface — how DJ
 *    controllers like the FLX4/FLX10 expose their headphone jack. The engine
 *    routes `mixOutput` there when the output device has ≥ 4 channels.
 *  - `device`: a separate output device through an <audio> element with setSinkId.
 *  - `off`: not audible.
 */
export type CueRoute = 'off' | 'device' | 'controller';

export class CueOutput {
  readonly cueInput: GainNode;
  readonly masterInput: GainNode;
  /** Final headphone signal (after mix and level). */
  readonly mixOutput: GainNode;
  private readonly cueMix: GainNode;
  private readonly masterMix: GainNode;
  private readonly masterCue: GainNode;
  private readonly destination: MediaStreamAudioDestinationNode;
  private readonly element: HTMLAudioElement;
  private mix = 0.5;
  private deviceId: string | null = null;
  route: CueRoute = 'off';

  constructor(private readonly ctx: AudioContext) {
    this.cueInput = ctx.createGain();
    this.masterInput = ctx.createGain();
    this.cueMix = ctx.createGain();
    this.masterMix = ctx.createGain();
    this.masterCue = ctx.createGain();
    this.masterCue.gain.value = 0;
    this.mixOutput = ctx.createGain();
    this.mixOutput.gain.value = 0.8;
    this.destination = ctx.createMediaStreamDestination();
    this.cueInput.connect(this.cueMix).connect(this.mixOutput);
    this.masterInput.connect(this.masterMix).connect(this.mixOutput);
    // MASTER CUE puts the master in the cue side of the blend.
    this.masterInput.connect(this.masterCue).connect(this.cueMix);
    this.mixOutput.connect(this.destination);
    this.element = new Audio();
    this.element.srcObject = this.destination.stream;
    this.element.autoplay = true;
    // Silent until a route is chosen, so cue audio never doubles the master output.
    this.element.muted = true;
    this.setMix(this.mix);
  }

  /** 0 = cue only, 1 = master only. */
  setMix(value: number): void {
    this.mix = clamp(value, 0, 1);
    rampParam(this.cueMix.gain, Math.cos((this.mix * Math.PI) / 2), this.ctx);
    rampParam(this.masterMix.gain, Math.sin((this.mix * Math.PI) / 2), this.ctx);
  }

  setLevel(value: number): void {
    rampParam(this.mixOutput.gain, clamp(value, 0, 1) ** 2, this.ctx);
  }

  setMasterCue(enabled: boolean): void {
    rampParam(this.masterCue.gain, enabled ? 1 : 0, this.ctx);
  }

  get outputDeviceId(): string | null {
    return this.deviceId;
  }

  /** Routes the headphone mix to a separate output device; null mutes this path. */
  async setOutputDevice(deviceId: string | null): Promise<void> {
    this.deviceId = deviceId;
    if (!deviceId) {
      this.element.muted = true;
      if (this.route === 'device') this.route = 'off';
      return;
    }
    const element = this.element as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    if (!element.setSinkId) throw new Error('This runtime cannot route audio to a second device');
    await element.setSinkId(deviceId);
    this.element.muted = false;
    this.route = 'device';
    await this.element.play();
  }

  /** Called by the engine when outputs 3/4 of the main device carry the headphones. */
  useControllerOutputs(enabled: boolean): void {
    if (enabled) {
      this.element.muted = true;
      this.route = 'controller';
    } else if (this.route === 'controller') {
      this.route = this.deviceId ? 'device' : 'off';
      this.element.muted = !this.deviceId;
    }
  }

  static async listOutputDevices(): Promise<MediaDeviceInfo[]> {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === 'audiooutput');
  }
}
