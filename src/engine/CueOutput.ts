import { clamp, rampParam } from './dsp';

/**
 * Headphone cue output. Blends the pre-fader cue bus with the master
 * (HEADPHONES MIX) and plays it on a second audio device through an
 * <audio> element with setSinkId, since one AudioContext has one output.
 */
export class CueOutput {
  readonly cueInput: GainNode;
  readonly masterInput: GainNode;
  private readonly level: GainNode;
  private readonly destination: MediaStreamAudioDestinationNode;
  private readonly element: HTMLAudioElement;
  private mix = 0.5;
  private deviceId: string | null = null;

  constructor(private readonly ctx: AudioContext) {
    this.cueInput = ctx.createGain();
    this.masterInput = ctx.createGain();
    this.level = ctx.createGain();
    this.level.gain.value = 0.8;
    this.destination = ctx.createMediaStreamDestination();
    this.cueInput.connect(this.level);
    this.masterInput.connect(this.level);
    this.level.connect(this.destination);
    this.element = new Audio();
    this.element.srcObject = this.destination.stream;
    this.element.autoplay = true;
    // Silent until a headphone device is chosen, so cue audio never doubles the master output.
    this.element.muted = true;
    this.setMix(this.mix);
  }

  /** 0 = cue only, 1 = master only. */
  setMix(value: number): void {
    this.mix = clamp(value, 0, 1);
    rampParam(this.cueInput.gain, Math.cos((this.mix * Math.PI) / 2), this.ctx);
    rampParam(this.masterInput.gain, Math.sin((this.mix * Math.PI) / 2), this.ctx);
  }

  setLevel(value: number): void {
    rampParam(this.level.gain, clamp(value, 0, 1) ** 2, this.ctx);
  }

  get outputDeviceId(): string | null {
    return this.deviceId;
  }

  /** Routes the headphone mix to an output device; null mutes the cue output. */
  async setOutputDevice(deviceId: string | null): Promise<void> {
    this.deviceId = deviceId;
    if (!deviceId) {
      this.element.muted = true;
      return;
    }
    const element = this.element as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    if (!element.setSinkId) throw new Error('This runtime cannot route audio to a second device');
    await element.setSinkId(deviceId);
    this.element.muted = false;
    await this.element.play();
  }

  static async listOutputDevices(): Promise<MediaDeviceInfo[]> {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => d.kind === 'audiooutput');
  }
}
