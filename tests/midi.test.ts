import { beforeEach, describe, expect, it } from 'vitest';
import {
  computeIlluminationOutputs,
  computeJogDisplayOutputs,
  computeLedOutputs,
  computeMeterOutputs,
  flx10PadColor,
  jogDisplayKey,
  meterValue,
  platterDegrees,
  type FeedbackDeck,
  type FeedbackState,
} from '@/midi/ControllerFeedback';
import { MidiControllerManager } from '@/midi/MidiControllerManager';
import { DDJ_FLX10, DDJ_FLX4, flx4FxChannelFromSwitch } from '@/midi/profiles';
import type { ControlEvent } from '@/midi/types';

class FakeInput {
  id = 'in-1';
  name = 'DDJ-FLX4';
  onmidimessage: ((e: { data: Uint8Array; timeStamp: number }) => void) | null = null;
  send(bytes: number[]) {
    this.onmidimessage?.({ data: new Uint8Array(bytes), timeStamp: 1 });
  }
}
class FakeOutput {
  sent: number[][] = [];
  send(bytes: number[]) {
    this.sent.push(bytes);
  }
}

beforeEach(() => {
  const store = new Map<string, string>();
  (globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
  };
});

function attach(profile = DDJ_FLX4) {
  const manager = new MidiControllerManager();
  const input = new FakeInput();
  const output = new FakeOutput();
  manager.attach(profile, input as unknown as MIDIInput, output as unknown as MIDIOutput);
  const events: ControlEvent[] = [];
  manager.onControl((e) => events.push(e));
  return { manager, input, output, events };
}

describe('MIDI controller manager — DDJ-FLX4 input', () => {
  it('decodes transport notes and their SHIFT variants; note-on velocity 0 is a release', () => {
    const { input, events } = attach();
    input.send([0x90, 0x0b, 0x7f]); // deck 1 PLAY
    input.send([0x90, 0x0b, 0x00]); // release (the FLX4 never sends 0x8n)
    input.send([0x91, 0x0e, 0x7f]); // deck 2 SHIFT+PLAY
    input.send([0x90, 0x48, 0x7f]); // deck 1 SHIFT+CUE
    expect(events.map((e) => [e.control, e.deck, e.value, Boolean(e.shift)])).toEqual([
      ['play', 0, 1, false],
      ['play', 0, 0, false],
      ['play', 1, 1, true],
      ['cue', 0, 1, true],
    ]);
  });

  it('combines 14-bit MSB/LSB faders', () => {
    const { input, events } = attach();
    input.send([0xb0, 0x13, 0x40]);
    input.send([0xb0, 0x33, 0x00]);
    expect(events.at(-1)).toMatchObject({ control: 'fader', deck: 0 });
    expect(events.at(-1)!.value).toBeCloseTo((0x40 << 7) / 16383, 5);
    input.send([0xb6, 0x1f, 0x7f]);
    input.send([0xb6, 0x3f, 0x7f]);
    expect(events.at(-1)).toMatchObject({ control: 'crossfader', value: 1 });
  });

  it('decodes jog platter (vinyl on/off), wheel side, SHIFT search and browse', () => {
    const { input, events } = attach();
    input.send([0xb0, 0x22, 0x43]); // platter, vinyl on: +3
    input.send([0xb0, 0x23, 0x3e]); // platter, vinyl off: -2
    input.send([0xb1, 0x21, 0x41]); // deck 2 wheel side: +1
    input.send([0xb0, 0x29, 0x45]); // SHIFT + platter: search +5
    input.send([0xb6, 0x40, 0x7f]); // browse CCW
    expect(events.map((e) => [e.control, e.deck, e.value])).toEqual([
      ['jogScratch', 0, 3],
      ['jogBend', 0, -2],
      ['jogBend', 1, 1],
      ['jogSearch', 0, 5],
      ['browse', undefined, -1],
    ]);
  });

  it('reads pad layers from the note and SHIFT from the channel', () => {
    const { input, events } = attach();
    input.send([0x99, 0x23, 0x7f]); // deck 2, beat jump, pad 4
    input.send([0x9a, 0x23, 0x7f]); // deck 2, SHIFT + beat jump pad 4
    input.send([0x97, 0x71, 0x7f]); // deck 1, key shift, pad 2
    expect(events.map((e) => [e.control, e.deck, e.padMode, e.index, Boolean(e.shift)])).toEqual([
      ['pad', 1, 'beatJump', 3, false],
      ['pad', 1, 'beatJump', 3, true],
      ['pad', 0, 'keyShift', 1, false],
    ]);
  });

  it('decodes the FX CH SELECT switch', () => {
    expect(flx4FxChannelFromSwitch([0x7f, 0, 0, 0])).toBe('CH1');
    expect(flx4FxChannelFromSwitch([0, 0, 0, 0x7f])).toBe('CH2');
    expect(flx4FxChannelFromSwitch([0x7f, 0, 0, 0x7f])).toBe('CH1&CH2');
  });

  it('sends outputs only when they change', () => {
    const { manager, output } = attach();
    const play = manager.bindingsFor('play', 0).find((b) => !b.shift)!;
    manager.sendLed(play, 127);
    manager.sendLed(play, 127);
    manager.sendLed(play, 0);
    manager.sendCC14(15, 0x10, 300);
    expect(output.sent).toEqual([
      [0x90, 0x0b, 127],
      [0x90, 0x0b, 0],
      [0xbf, 0x10, 2],
      [0xbf, 0x30, 44],
    ]);
  });

  it('learns a new address, persists it, and moves the LED with it', async () => {
    const { manager, input, events } = attach();
    const play = DDJ_FLX4.bindings.find((b) => b.control === 'play' && b.deck === 0 && !b.shift)!;
    const learned = manager.learn(DDJ_FLX4, play);
    input.send([0x90, 0x70, 0x7f]);
    expect(await learned).toMatchObject({ kind: 'note', channel: 0, number: 0x70 });
    input.send([0x90, 0x70, 0x7f]);
    expect(events.at(-1)).toMatchObject({ control: 'play', deck: 0, value: 1 });
    const fresh = new MidiControllerManager().effectiveBindings(DDJ_FLX4).find((b) => b.control === 'play' && b.deck === 0 && !b.shift)!;
    expect([fresh.number, fresh.source, fresh.led?.number]).toEqual([0x70, 'learned', 0x70]);
  });
});

describe('MIDI controller manager — DDJ-FLX10 input', () => {
  it('maps four decks, Part ISO, slip, beat jumps and the FX dials', () => {
    const { input, events } = attach(DDJ_FLX10);
    input.send([0x93, 0x0b, 0x7f]); // deck 4 PLAY
    input.send([0x92, 0x0d, 0x7f]); // deck 3 ACTIVE PART DRUMS
    input.send([0x90, 0x40, 0x7f]); // deck 1 SLIP
    input.send([0x91, 0x5f, 0x7f]); // deck 2 4 BEAT JUMP ▶
    input.send([0x94, 0x25, 0x7f]); // BEAT FX SELECT position 6 (TRANS)
    input.send([0x94, 0x14, 0x7f]); // BEAT FX CH SELECT: MASTER
    input.send([0x96, 0x1c, 0x7f]); // FX PART SELECT: DRUMS
    expect(events.map((e) => [e.control, e.deck, e.index])).toEqual([
      ['play', 3, undefined],
      ['stemGroup', 2, 1],
      ['slip', 0, undefined],
      ['beatJumpForward', 1, undefined],
      ['beatFxSelectPosition', undefined, 5],
      ['beatFxChannel', undefined, 4],
      ['fxPartSelect', undefined, 1],
    ]);
  });
});

// ------------------------------------------------------------------ feedback
const deckState = (patch: Partial<FeedbackDeck> = {}): FeedbackDeck => ({
  loaded: true,
  playing: false,
  atCue: true,
  synced: false,
  isMaster: false,
  keyLock: false,
  loopActive: false,
  loopInPending: false,
  loopBeats: null,
  slip: false,
  quantize: true,
  tempoReset: false,
  keySynced: false,
  mixPointLink: false,
  stemGroups: [true, true, true],
  hasStems: false,
  padMode: 'hotCue',
  hotCuePage: 0,
  hotCues: Array.from({ length: 16 }, () => null),
  heldPad: null,
  samplerLoaded: Array(8).fill(false),
  samplerPlaying: Array(8).fill(false),
  headphoneCue: false,
  vinyl: true,
  meterDb: -120,
  position: 0,
  duration: 300,
  cuePoint: 0,
  bpm: 128,
  tempoPercent: 0,
  key: null,
  keyShift: 0,
  ...patch,
});
const feedback = (decks: FeedbackDeck[], patch: Partial<FeedbackState> = {}): FeedbackState => ({
  decks,
  beatFxOn: false,
  smartCfx: false,
  smartFader: false,
  colorFx: 'filter',
  fxPart: null,
  samplerCue: false,
  time: 0,
  ...patch,
});
const find = (out: { status: number; data1: number; value: number }[], status: number, data1: number) =>
  out.filter((m) => m.status === status && m.data1 === data1).map((m) => m.value);

describe('controller feedback', () => {
  it('lights PLAY, hot cue pads and the active pad-mode button (FLX4)', () => {
    const cues = Array.from({ length: 16 }, (_, i) => (i === 2 ? '#ff0000' : null));
    const state = feedback([deckState({ playing: true, hotCues: cues }), deckState()]);
    const out = computeLedOutputs(DDJ_FLX4, DDJ_FLX4.bindings, state);
    expect(find(out, 0x90, 0x0b)).toEqual([0x7f]); // PLAY deck 1
    expect(find(out, 0x97, 0x02)).toEqual([0x7f]); // hot cue C pad
    expect(find(out, 0x98, 0x02)).toEqual([0x7f]); // SHIFT layer mirrors it
    expect(find(out, 0x97, 0x00)).toEqual([0x00]);
    expect(find(out, 0x90, 0x1b)).toEqual([0x7f]); // HOT CUE mode button
    expect(find(out, 0x90, 0x20)).toEqual([0x00]); // BEAT JUMP mode button
    expect(find(out, 0x97, 0x20)).toEqual([]); // inactive layer not sent
  });

  it('uses RGB colour numbers for FLX10 pads and the swapped PAD FX2 LED', () => {
    const cues = Array.from({ length: 16 }, (_, i) => (i === 0 ? '#30d158' : null));
    const state = feedback([deckState({ hotCues: cues }), deckState({ padMode: 'padFx2' }), deckState(), deckState()]);
    const out = computeLedOutputs(DDJ_FLX10, DDJ_FLX10.bindings, state);
    expect(find(out, 0x97, 0x00)).toEqual([21]); // green
    expect(find(out, 0x91, 0x6f)).toEqual([0x7f]); // PAD FX2 lights on 0x6F
    expect(find(out, 0x91, 0x6b)).toEqual([0x00]); // KEY SHIFT LED is 0x6B
  });

  it('maps colours to the FLX10 palette', () => {
    expect(flx10PadColor('#ff0000')).toBe(41);
    expect(flx10PadColor('#00ff00')).toBe(21);
    expect(flx10PadColor('#0000ff')).toBe(1);
    expect(flx10PadColor('#0050ff')).toBe(9); // azure
    expect(flx10PadColor('#ffffff')).toBe(127);
  });

  it('meter values follow the FLX4 vendor colour bands', () => {
    expect(meterValue(-60)).toBe(0);
    expect(meterValue(-30)).toBe(0x26); // green 1 starts
    expect(meterValue(-18)).toBe(0x41); // green 2
    expect(meterValue(-12)).toBe(0x57); // orange 1
    expect(meterValue(-6)).toBe(0x65); // orange 2
    expect(meterValue(0)).toBe(0x7f); // red
    const out = computeMeterOutputs(DDJ_FLX4, feedback([deckState({ meterDb: -12 }), deckState({ meterDb: 0 })]));
    expect(out).toEqual([
      { status: 0xb0, data1: 0x02, value: 0x57 },
      { status: 0xb1, data1: 0x02, value: 0x7f },
    ]);
  });

  it('FLX4 loaded illumination and vinyl mode', () => {
    const out = computeIlluminationOutputs(DDJ_FLX4, feedback([deckState(), deckState({ loaded: false, vinyl: false })]));
    expect(out).toEqual([
      { status: 0x9f, data1: 0x00, value: 0x7f },
      { status: 0x9f, data1: 0x01, value: 0x00 },
      { status: 0x90, data1: 0x17, value: 0x7f },
      { status: 0x91, data1: 0x17, value: 0x00 },
    ]);
  });

  it('FLX10 jog display: playhead, BPM, time, key and indicators on channel 16', () => {
    const d = deckState({ position: 1.8, duration: 200, bpm: 126.4, tempoPercent: 2.5, key: 22, keyShift: -1, isMaster: true });
    const out = computeJogDisplayOutputs(DDJ_FLX10, feedback([d, deckState(), deckState(), deckState()]));
    const deg = platterDegrees(1.8);
    expect(find(out, 0xbf, 0x10)).toEqual([(deg >> 7) & 0x7f]);
    expect(find(out, 0xbf, 0x30)).toEqual([deg & 0x7f]);
    expect(((find(out, 0xbf, 0x14)[0]! << 7) | find(out, 0xbf, 0x34)[0]!)).toBe(1264); // 126.4 BPM
    expect(((find(out, 0xbf, 0x18)[0]! << 7) | find(out, 0xbf, 0x38)[0]!)).toBe(1025); // +2.5 %
    expect(find(out, 0xbf, 0x42)).toEqual([3]); // 198.2 s remaining → 3:18
    expect(find(out, 0xbf, 0x43)).toEqual([18]);
    expect(find(out, 0xb0, 0x49)).toEqual([jogDisplayKey(22)]);
    expect(find(out, 0xb0, 0x4a)).toEqual([0x0c]); // key shift -1
    expect(find(out, 0x9f, 0x18)).toEqual([0x7f]); // MASTER indicator
  });

  it('numbers keys the way the jog display expects', () => {
    expect(jogDisplayKey(1)).toBe(1); // C
    expect(jogDisplayKey(22)).toBe(2); // Am (A minor = Mixxx 22) → 2
    expect(jogDisplayKey(2)).toBe(3); // Db
    expect(jogDisplayKey(null)).toBe(0);
  });
});
