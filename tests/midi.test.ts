import { beforeEach, describe, expect, it } from 'vitest';
import { MidiControllerManager } from '@/midi/MidiControllerManager';
import { DDJ_FLX10, DDJ_FLX4 } from '@/midi/profiles';
import { decodePadIndex } from '@/midi/profiles/ddjFlx4';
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
  manager.attach(profile, input as unknown as MIDIInput);
  // attach() looks the output up through MIDIAccess; wire the fake directly.
  manager.current!.output = output as unknown as MIDIOutput;
  const events: ControlEvent[] = [];
  manager.onControl((e) => events.push(e));
  return { manager, input, output, events };
}

describe('MIDI controller manager', () => {
  it('decodes FLX4 transport notes, including note-on velocity 0 as release', () => {
    const { input, events } = attach();
    input.send([0x90, 0x0b, 0x7f]); // deck 1 PLAY press
    input.send([0x90, 0x0b, 0x00]); // release (FLX4 never sends 0x8n)
    input.send([0x91, 0x0c, 0x7f]); // deck 2 CUE
    expect(events.map((e) => [e.control, e.deck, e.value])).toEqual([
      ['play', 0, 1],
      ['play', 0, 0],
      ['cue', 1, 1],
    ]);
  });

  it('combines 14-bit MSB/LSB faders', () => {
    const { input, events } = attach();
    input.send([0xb0, 0x13, 0x40]); // ch fader MSB
    input.send([0xb0, 0x33, 0x00]); // LSB
    const last = events.at(-1)!;
    expect(last.control).toBe('fader');
    expect(last.value).toBeCloseTo((0x40 << 7) / 16383, 5);
    input.send([0xb6, 0x1f, 0x7f]);
    input.send([0xb6, 0x3f, 0x7f]);
    expect(events.at(-1)).toMatchObject({ control: 'crossfader', value: 1 });
  });

  it('decodes relative jog and browse encoders', () => {
    const { input, events } = attach();
    input.send([0xb0, 0x22, 0x43]); // jog top +3 (touch-scratch)
    input.send([0xb1, 0x21, 0x3e]); // deck 2 jog side -2 (bend)
    input.send([0xb6, 0x40, 0x7f]); // browse CCW
    expect(events.map((e) => [e.control, e.deck, e.value])).toEqual([
      ['jogScratch', 0, 3],
      ['jogBend', 1, -2],
      ['browse', undefined, -1],
    ]);
  });

  it('routes pads by channel and layer (deck 2 pads are on channel 9)', () => {
    const { input, events } = attach();
    input.send([0x99, 0x23, 0x7f]); // deck 2, beat jump layer, pad 4
    const e = events.at(-1)!;
    expect(e.control).toBe('pad');
    expect(e.deck).toBe(1);
    expect(decodePadIndex(e.index!)).toEqual({ mode: 'beatJump', pad: 3 });
  });

  it('sends LED feedback once per change', () => {
    const { manager, output } = attach();
    const play = manager.bindingsFor('play', 0)[0]!;
    manager.sendLed(play, 127);
    manager.sendLed(play, 127);
    manager.sendLed(play, 0);
    expect(output.sent).toEqual([
      [0x90, 0x0b, 127],
      [0x90, 0x0b, 0],
    ]);
  });

  it('learns a new address and persists it', async () => {
    const { manager, input, events } = attach();
    const play = DDJ_FLX4.bindings.find((b) => b.control === 'play' && b.deck === 0)!;
    const learned = manager.learn(DDJ_FLX4, play);
    input.send([0x90, 0x70, 0x7f]);
    const override = await learned;
    expect(override).toMatchObject({ kind: 'note', channel: 0, number: 0x70 });
    input.send([0x90, 0x70, 0x7f]);
    expect(events.at(-1)).toMatchObject({ control: 'play', deck: 0, value: 1 });
    // A fresh manager reads the override back from storage.
    expect(new MidiControllerManager().effectiveBindings(DDJ_FLX4).find((b) => b.control === 'play' && b.deck === 0)!.number).toBe(0x70);
  });

  it('FLX10 maps four decks and Part ISO stem buttons', () => {
    const { input, events } = attach(DDJ_FLX10);
    input.send([0x93, 0x0b, 0x7f]); // deck 4 play
    input.send([0x92, 0x31, 0x7f]); // deck 3 DRUMS stem button
    expect(events.map((e) => [e.control, e.deck, e.index])).toEqual([
      ['play', 3, undefined],
      ['stemGroup', 2, 1],
    ]);
  });

  it('profiles have no duplicate addresses on the same layer', () => {
    for (const profile of [DDJ_FLX4, DDJ_FLX10]) {
      const seen = new Map<string, string>();
      for (const b of profile.bindings) {
        const key = `${b.kind}:${b.channel}:${b.number}`;
        const id = `${b.control}/${b.deck}/${b.index}`;
        expect(seen.get(key), `${profile.id} ${key} used by ${seen.get(key)} and ${id}`).toBeUndefined();
        seen.set(key, id);
      }
    }
  });
});
