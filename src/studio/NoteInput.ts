/**
 * Note input for the instruments: any USB MIDI keyboard (DDJ controllers are
 * skipped; they go through the DJ MIDI manager) and the computer keyboard as
 * a piano:
 *
 *    W E   T Y U   O P        black keys
 *   A S D F G H J K L ;      white keys from C
 *   Z / X  octave down / up,  C / V  velocity down / up
 */

export type NoteListener = (pitch: number, velocity: number, on: boolean) => void;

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
  private readonly stateListeners = new Set<() => void>();
  private readonly downKeys = new Map<string, number>();
  private midiAccess: MIDIAccess | null = null;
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

  /** On-screen keyboard and pads use this too, so every source reaches the same listeners. */
  emit(pitch: number, velocity: number, on: boolean): void {
    this.listeners.forEach((l) => l(pitch, velocity, on));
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

  private async attachMidi(): Promise<void> {
    if (this.midiAccess || typeof navigator === 'undefined' || !navigator.requestMIDIAccess) return;
    try {
      this.midiAccess = await navigator.requestMIDIAccess({ sysex: false });
    } catch {
      return;
    }
    const bind = () => {
      const names: string[] = [];
      this.midiAccess!.inputs.forEach((input) => {
        if (/DDJ-FLX/i.test(input.name ?? '')) {
          input.removeEventListener('midimessage', this.onMidi);
          return;
        }
        input.addEventListener('midimessage', this.onMidi);
        names.push(input.name ?? input.id);
      });
      this.midiInputs = names;
      this.stateListeners.forEach((l) => l());
    };
    bind();
    this.midiAccess.onstatechange = bind;
  }

  private readonly onMidi = (event: Event) => {
    const data = (event as MIDIMessageEvent).data;
    if (!data) return;
    const note = parseNoteMessage(data);
    if (note) this.emit(note.pitch, note.velocity, note.on);
  };
}

export const noteInput = new NoteInputHub();
