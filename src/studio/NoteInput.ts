/**
 * Note input for the instruments: any USB MIDI keyboard (DDJ controllers are
 * skipped; they go through the DJ MIDI manager) and the computer keyboard as
 * a piano:
 *
 *    W E   T Y U   O P        black keys
 *   A S D F G H J K L ;      white keys from C
 *   Z / X  octave down / up,  C / V  velocity down / up
 */

import { keyboardInput, type KeyboardEvent_ } from '@/midi/keyboardInput';

/** Where a note came from; hardware notes carry their MIDI timestamp (performance.now() clock). */
export interface NoteInfo {
  source: 'midi' | 'ui';
  timestamp?: number;
}
export type NoteListener = (pitch: number, velocity: number, on: boolean, info: NoteInfo) => void;
/** Pedal, wheels, bend and All Notes Off (hardware and on-screen). */
export type ControlListener = (event: Exclude<KeyboardEvent_, { type: 'note' }>, timestamp: number) => void;

const KEY_OFFSETS: Record<string, number> = {
  KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11,
  KeyK: 12, KeyO: 13, KeyL: 14, KeyP: 15, Semicolon: 16,
};

/** MIDI note for a key at the given base octave (4 → A = C4 = 60), or null. */
export function keyToPitch(code: string, octave: number): number | null {
  const offset = KEY_OFFSETS[code];
  return offset === undefined ? null : 12 * (octave + 1) + offset;
}

/** Parses a raw MIDI message into a note event (note-on with velocity 0 is a note-off). */
export function parseNoteMessage(data: ArrayLike<number>): { pitch: number; velocity: number; on: boolean; channel: number } | null {
  const status = data[0]! & 0xf0;
  const channel = data[0]! & 0x0f;
  if (status === 0x90 && data.length >= 3) return { pitch: data[1]!, velocity: data[2]!, on: data[2]! > 0, channel };
  if (status === 0x80 && data.length >= 3) return { pitch: data[1]!, velocity: 0, on: false, channel };
  return null;
}

const isTyping = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  return Boolean(el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)));
};

class NoteInputHub {
  private readonly listeners = new Set<NoteListener>();
  private readonly controlListeners = new Set<ControlListener>();
  private midiAttached = false;
  private readonly stateListeners = new Set<() => void>();
  private readonly downKeys = new Map<string, number>();
  private keyboardUsers = 0;
  octave = 4;
  velocity = 100;
  midiInputs: string[] = [];

  /** Subscribe to notes; the computer keyboard is active while at least one subscriber asks for it. */
  subscribe(listener: NoteListener, options: { computerKeyboard?: boolean } = {}): () => void {
    this.listeners.add(listener);
    if (options.computerKeyboard) this.attachKeyboard();
    void this.attachMidi();
    return () => {
      this.listeners.delete(listener);
      if (options.computerKeyboard) this.detachKeyboard();
    };
  }

  onState(listener: () => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  /** Pedal / wheel / bend / panic events. */
  onControl(listener: ControlListener): () => void {
    this.controlListeners.add(listener);
    void this.attachMidi();
    return () => this.controlListeners.delete(listener);
  }

  /** On-screen keyboard and pads use this too, so every source reaches the same listeners. */
  emit(pitch: number, velocity: number, on: boolean, info: NoteInfo = { source: 'ui' }): void {
    this.listeners.forEach((l) => l(pitch, velocity, on, info));
  }

  setOctave(octave: number): void {
    // Releasing held keys first avoids stuck notes when the octave changes under them.
    this.releaseKeys();
    this.octave = Math.max(0, Math.min(8, octave));
    this.stateListeners.forEach((l) => l());
  }

  setVelocity(velocity: number): void {
    this.velocity = Math.max(1, Math.min(127, velocity));
    this.stateListeners.forEach((l) => l());
  }

  private releaseKeys(): void {
    for (const pitch of this.downKeys.values()) this.emit(pitch, 0, false);
    this.downKeys.clear();
  }

  private readonly onKeyDown = (e: KeyboardEvent) => {
    if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
    if (e.code === 'KeyZ') return this.setOctave(this.octave - 1);
    if (e.code === 'KeyX') return this.setOctave(this.octave + 1);
    if (e.code === 'KeyC') return this.setVelocity(this.velocity - 16);
    if (e.code === 'KeyV') return this.setVelocity(this.velocity + 16);
    const pitch = keyToPitch(e.code, this.octave);
    if (pitch === null || this.downKeys.has(e.code)) return;
    e.preventDefault();
    this.downKeys.set(e.code, pitch);
    this.emit(pitch, this.velocity, true);
  };

  private readonly onKeyUp = (e: KeyboardEvent) => {
    const pitch = this.downKeys.get(e.code);
    if (pitch === undefined) return;
    this.downKeys.delete(e.code);
    this.emit(pitch, 0, false);
  };

  private readonly onBlur = () => this.releaseKeys();

  private attachKeyboard(): void {
    if (this.keyboardUsers++ > 0) return;
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
  }

  private detachKeyboard(): void {
    if (--this.keyboardUsers > 0) return;
    this.releaseKeys();
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
  }

  /** Hardware notes and controllers come from the shared keyboard input (device / channel / curve routing). */
  private async attachMidi(): Promise<void> {
    if (this.midiAttached) return;
    this.midiAttached = true;
    keyboardInput.subscribe((event, timestamp) => {
      if (event.type === 'note') this.emit(event.pitch, event.velocity, event.on, { source: 'midi', timestamp });
      else this.controlListeners.forEach((l) => l(event, timestamp));
    });
    const sync = () => {
      this.midiInputs = keyboardInput.ports.filter((p) => p.state === 'connected').map((p) => p.name);
      this.stateListeners.forEach((l) => l());
    };
    keyboardInput.onState(sync);
    sync();
  }
}

export const noteInput = new NoteInputHub();
