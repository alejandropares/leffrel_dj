import { AudioEngine } from '@/engine/AudioEngine';
import { BEAT_FX_BEATS, BEAT_FX_TYPES, type BeatFxType } from '@/engine/fx/BeatFx';
import { COLOR_FX_TYPES } from '@/engine/fx/ColorFx';
import { STEM_GROUPS, TEMPO_RANGES, type DeckIndex } from '@/engine/types';
import { decodePadIndex, profileById, type ControllerModel } from '@/midi/profiles';
import { PAD_MODES, type ControlEvent, type MidiBinding } from '@/midi/types';
import { notify } from './appStore';
import { useDjStore } from './djStore';
import { useLibraryStore, type LibraryItem } from './libraryStore';

/**
 * The single place where control events — from the on-screen controller or
 * from MIDI hardware — are applied to the audio engine and UI state. LED
 * feedback is derived from the resulting state, so the virtual and physical
 * controllers always agree.
 */

const BEAT_JUMP_PADS = [-1, 1, -2, 2, -4, 4, -8, 8];
const BEAT_LOOP_PADS = [1 / 4, 1 / 2, 1, 2, 4, 8, 16, 32];
const KEYBOARD_SEMITONES = [0, 2, 4, 5, 7, 9, 11, 12];
/** Momentary Pad FX presets (type, beats). */
const PAD_FX_PRESETS: { type: BeatFxType; beats: number }[] = [
  { type: 'echo', beats: 1 / 2 },
  { type: 'echo', beats: 1 / 4 },
  { type: 'delay', beats: 3 / 4 },
  { type: 'ping-pong', beats: 1 / 2 },
  { type: 'reverb', beats: 1 },
  { type: 'flanger', beats: 2 },
  { type: 'phaser', beats: 4 },
  { type: 'echo', beats: 1 },
];

const engine = () => AudioEngine.get();
const dj = () => useDjStore.getState();
const lastJogTime = new Map<number, number>();
const padFxRestore = new Map<number, { type: BeatFxType; beats: number; enabled: boolean; channel: number }>();
const keyboardRestore = new Map<number, number>();

export async function loadItemToDeck(deckIndex: number, item: LibraryItem): Promise<void> {
  const deck = engine().deck(deckIndex);
  if (deck.snapshot.playing) {
    notify('error', `Deck ${deckIndex + 1} is playing — stop it before loading a new track.`);
    return;
  }
  try {
    await deck.load(item);
    const analysis = { waveform: deck.snapshot.waveform!, beatGrid: { bpm: deck.snapshot.bpm, firstBeat: deck.snapshot.firstBeat, confidence: 1 } };
    if (!item.analysis) useLibraryStore.getState().setAnalysis(item.id, analysis);
  } catch (error) {
    notify('error', `Could not load "${item.title}": ${error instanceof Error ? error.message : String(error)}`);
  }
}

function applyBeatFx(): void {
  const { beatFx } = dj();
  const fx = engine().beatFx;
  fx.setType(beatFx.type);
  fx.setBeats(BEAT_FX_BEATS[beatFx.beatsIndex]!);
  fx.setLevel(beatFx.level);
  fx.setEnabled(beatFx.enabled);
  engine().setBeatFxChannel(beatFx.channel >= 4 ? 'master' : (beatFx.channel as DeckIndex));
}

function handlePad(deckIndex: number, padIndex: number, pressed: boolean, shift: boolean, explicitMode?: number): void {
  const state = dj();
  const deck = engine().deck(deckIndex);
  const mode = explicitMode !== undefined ? PAD_MODES[explicitMode]! : state.padMode[deckIndex]!;
  const held = [...state.heldPads];
  held[deckIndex] = pressed ? padIndex : held[deckIndex] === padIndex ? null : held[deckIndex]!;
  state.set({ heldPads: held });

  switch (mode) {
    case 'hotCue':
      if (shift) {
        if (pressed) deck.deleteHotCue(padIndex);
      } else if (pressed) deck.hotCueDown(padIndex);
      else deck.hotCueUp(padIndex);
      break;
    case 'beatJump':
      if (pressed) deck.beatJump(BEAT_JUMP_PADS[padIndex]! * (shift ? 4 : 1));
      break;
    case 'beatLoop':
      if (pressed) deck.autoLoop(BEAT_LOOP_PADS[padIndex]!);
      break;
    case 'padFx': {
      const preset = PAD_FX_PRESETS[padIndex]!;
      if (pressed) {
        padFxRestore.set(deckIndex, { ...state.beatFx, beats: state.beatFx.beatsIndex });
        state.patchBeatFx({
          type: preset.type,
          beatsIndex: BEAT_FX_BEATS.indexOf(preset.beats as (typeof BEAT_FX_BEATS)[number]),
          enabled: true,
          channel: deckIndex,
        });
      } else {
        const previous = padFxRestore.get(deckIndex);
        padFxRestore.delete(deckIndex);
        if (previous) state.patchBeatFx({ type: previous.type, beatsIndex: previous.beats, enabled: previous.enabled, channel: previous.channel });
      }
      applyBeatFx();
      break;
    }
    case 'sampler': {
      const slot = (deckIndex % 2) * 8 + padIndex;
      const sampler = engine().sampler;
      if (!pressed) break;
      if (shift) {
        sampler.stop(slot);
      } else if (!sampler.getSlots()[slot]) {
        const item = useLibraryStore.getState().selected();
        if (item) {
          sampler.load(slot, { name: item.title, buffer: item.stems[0]!.buffer });
          notify('info', `Loaded "${item.title}" into sampler slot ${slot + 1}`);
        }
      } else {
        sampler.trigger(slot);
      }
      break;
    }
    case 'keyboard': {
      const firstCue = deck.snapshot.hotCues.find((c) => c !== null);
      if (pressed) {
        if (!keyboardRestore.has(deckIndex)) keyboardRestore.set(deckIndex, deck.snapshot.rate);
        const base = keyboardRestore.get(deckIndex)!;
        deck.setRate(base * Math.pow(2, KEYBOARD_SEMITONES[padIndex]! / 12));
        if (firstCue) deck.seek(firstCue.position);
        if (!deck.snapshot.playing) deck.play();
      } else if (dj().heldPads[deckIndex] === null) {
        const base = keyboardRestore.get(deckIndex);
        keyboardRestore.delete(deckIndex);
        if (base !== undefined) deck.setRate(base);
      }
      break;
    }
  }
}

/** Applies one control event to the engine and UI state. */
export function dispatchControl(event: ControlEvent): void {
  const e = engine();
  if (!e.ready) return;
  const state = dj();
  const d = event.deck ?? 0;
  const pressed = event.value > 0;
  const shift = Boolean(event.shift) || (state.shift[d] ?? false);

  switch (event.control) {
    // -------- transport
    case 'play':
      if (pressed) e.deck(d).togglePlay();
      break;
    case 'cue':
      if (pressed) e.deck(d).cueDown();
      else e.deck(d).cueUp();
      break;
    case 'sync':
      if (!pressed) break;
      if (shift) {
        e.setMasterDeck(d);
      } else if (e.deck(d).snapshot.synced) {
        e.deck(d).setSynced(false);
      } else {
        e.syncDeck(d);
      }
      break;
    case 'master':
      if (pressed) e.setMasterDeck(d);
      break;
    case 'keyLock':
      if (pressed) e.deck(d).setKeyLock(!e.deck(d).snapshot.keyLock);
      break;
    case 'tempo':
      e.deck(d).setTempoSlider(event.value);
      break;
    case 'tempoRange':
      if (pressed) {
        const deck = e.deck(d);
        const next = TEMPO_RANGES[(TEMPO_RANGES.indexOf(deck.snapshot.tempoRange) + 1) % TEMPO_RANGES.length]!;
        deck.setTempoRange(next);
      }
      break;
    case 'shift': {
      const next = [...state.shift];
      next[d] = pressed;
      state.set({ shift: next });
      break;
    }

    // -------- jog
    case 'jogTouch':
      e.deck(d).jogTouch(pressed);
      lastJogTime.delete(d);
      break;
    case 'jogScratch': {
      const previous = lastJogTime.get(d) ?? event.time - 8;
      lastJogTime.set(d, event.time);
      const ticksPerRev = profileById(state.controller).jogTicksPerRevolution;
      e.deck(d).jogScratch(event.value, ticksPerRev, Math.min(0.05, (event.time - previous) / 1000));
      break;
    }
    case 'jogBend':
      e.deck(d).jogBend(event.value);
      break;
    case 'jogSearch':
      e.deck(d).jogSearch(event.value);
      break;

    // -------- loops & jumps
    case 'loopIn':
      if (pressed) e.deck(d).loopIn();
      break;
    case 'loopOut':
      if (pressed) e.deck(d).loopOut();
      break;
    case 'reloopExit':
      if (!pressed) break;
      if (e.deck(d).snapshot.loop) e.deck(d).reloopExit();
      else e.deck(d).autoLoop(4); // FLX4 "4 BEAT/EXIT"
      break;
    case 'loopHalve':
      if (pressed) e.deck(d).loopHalve();
      break;
    case 'loopDouble':
      if (pressed) e.deck(d).loopDouble();
      break;
    case 'autoLoop':
      if (pressed) e.deck(d).autoLoop(event.index ?? 4);
      break;
    case 'beatJumpBack':
      if (pressed) e.deck(d).beatJump(-(event.index ?? 4));
      break;
    case 'beatJumpForward':
      if (pressed) e.deck(d).beatJump(event.index ?? 4);
      break;

    // -------- pads
    case 'padMode': {
      if (!pressed || event.index === undefined) break;
      const modes = [...state.padMode];
      modes[d] = PAD_MODES[event.index] ?? 'hotCue';
      state.set({ padMode: modes });
      break;
    }
    case 'pad': {
      if (event.index === undefined) break;
      if (event.source === 'midi') {
        // MIDI pads encode their layer in the index (mode * 8 + pad).
        const { mode, pad } = decodePadIndex(event.index);
        handlePad(d, pad, pressed, shift, PAD_MODES.indexOf(mode));
      } else {
        handlePad(d, event.index, pressed, shift);
      }
      break;
    }
    case 'load':
      if (pressed) {
        const item = useLibraryStore.getState().selected();
        if (item) void loadItemToDeck(d, item);
      }
      break;
    case 'stemGroup':
      if (pressed && event.index !== undefined) e.deck(d).toggleStemGroup(STEM_GROUPS[event.index]!);
      break;

    // -------- mixer
    case 'trim':
      e.channel(d).setTrim(event.value);
      state.patchChannel(d, { trim: event.value });
      break;
    case 'eqHigh':
    case 'eqMid':
    case 'eqLow': {
      const band = event.control === 'eqHigh' ? 'high' : event.control === 'eqMid' ? 'mid' : 'low';
      e.channel(d).setEq(band, event.value);
      state.patchChannel(d, { [event.control]: event.value });
      break;
    }
    case 'colorFx':
      e.channel(d).setColorFx(event.value);
      state.patchChannel(d, { colorFx: event.value });
      break;
    case 'fader':
      e.channel(d).setFader(event.value);
      state.patchChannel(d, { fader: event.value });
      break;
    case 'headphoneCue':
      if (pressed) {
        const cue = !state.channels[d]!.cue;
        e.channel(d).setCue(cue);
        state.patchChannel(d, { cue });
      }
      break;
    case 'crossfaderAssign': {
      const assign = (['A', 'THRU', 'B'] as const)[Math.round(event.value * 2)]!;
      e.setCrossfaderAssign(d, assign);
      state.patchChannel(d, { assign });
      break;
    }
    case 'crossfader':
      e.setCrossfader(event.value);
      state.set({ crossfader: event.value });
      break;
    case 'masterLevel':
      e.setMasterLevel(event.value);
      state.set({ masterLevel: event.value });
      break;
    case 'headphoneMix':
      e.cue.setMix(event.value);
      state.set({ headphoneMix: event.value });
      break;
    case 'headphoneLevel':
      e.cue.setLevel(event.value);
      state.set({ headphoneLevel: event.value });
      break;
    case 'colorFxSelect': {
      if (!pressed) break;
      const types = COLOR_FX_TYPES;
      const next = event.index !== undefined ? types[event.index]! : types[(types.indexOf(state.colorFxType) + 1) % types.length]!;
      state.set({ colorFxType: next, smartCfx: false });
      e.channels.forEach((c) => c.setColorFxType(next));
      break;
    }
    case 'smartCfx':
      if (pressed) {
        const smartCfx = !state.smartCfx;
        state.set({ smartCfx });
        e.channels.forEach((c) => c.setColorFxType(smartCfx ? 'smart' : state.colorFxType));
      }
      break;
    case 'smartFader':
      if (pressed) {
        const smartFader = !state.smartFader;
        state.set({ smartFader });
        e.setSmartFader(smartFader);
      }
      break;

    // -------- beat fx
    case 'beatFxOn':
      if (pressed) {
        state.patchBeatFx({ enabled: !state.beatFx.enabled });
        applyBeatFx();
      }
      break;
    case 'beatFxLevel':
      state.patchBeatFx({ level: event.value });
      applyBeatFx();
      break;
    case 'beatFxSelect':
      if (pressed) {
        const idx = event.index ?? (BEAT_FX_TYPES.indexOf(state.beatFx.type) + (shift ? BEAT_FX_TYPES.length - 1 : 1)) % BEAT_FX_TYPES.length;
        state.patchBeatFx({ type: BEAT_FX_TYPES[idx]! });
        applyBeatFx();
      }
      break;
    case 'beatFxBeatDown':
    case 'beatFxBeatUp':
      if (pressed) {
        const delta = event.control === 'beatFxBeatUp' ? 1 : -1;
        const beatsIndex = Math.max(0, Math.min(BEAT_FX_BEATS.length - 1, state.beatFx.beatsIndex + delta));
        state.patchBeatFx({ beatsIndex });
        applyBeatFx();
      }
      break;
    case 'beatFxChannel': {
      const channel = event.source === 'midi' ? Math.round(event.value * 4) : (event.index ?? 4);
      state.patchBeatFx({ channel });
      applyBeatFx();
      break;
    }

    // -------- browser & layers
    case 'browse':
      useLibraryStore.getState().moveSelection(event.value > 0 ? 1 : -1);
      break;
    case 'browsePush':
      break;
    case 'deckLayer':
      if (pressed) {
        const layer = { ...state.layer };
        if (event.index === 0) layer.left = layer.left === 0 ? 2 : 0;
        else layer.right = layer.right === 1 ? 3 : 1;
        state.set({ layer });
      }
      break;
  }
}

/** Convenience for UI components. */
export const ui = (control: ControlEvent['control'], value: number, deck?: number, index?: number): void =>
  dispatchControl({ control, value, deck, index, source: 'ui', time: performance.now() });

// ------------------------------------------------------------------- wiring
function ledValue(binding: MidiBinding): number | null {
  const state = dj();
  const d = binding.deck ?? 0;
  const snap = state.decks[d];
  const on = (v: boolean) => (v ? 127 : 0);
  switch (binding.control) {
    case 'play':
      return on(Boolean(snap?.playing));
    case 'cue':
      return on(Boolean(snap?.loaded));
    case 'sync':
      return on(Boolean(snap?.synced));
    case 'master':
      return on(Boolean(snap?.isMaster));
    case 'keyLock':
      return on(Boolean(snap?.keyLock));
    case 'loopIn':
    case 'loopOut':
    case 'reloopExit':
      return on(Boolean(snap?.loop?.active));
    case 'headphoneCue':
      return on(Boolean(state.channels[d]?.cue));
    case 'padMode':
      return on(PAD_MODES[binding.index ?? 0] === state.padMode[d]);
    case 'pad': {
      const { mode, pad } = decodePadIndex(binding.index ?? 0);
      if (mode !== state.padMode[d]) return null;
      if (mode === 'hotCue') return on(Boolean(snap?.hotCues[pad]));
      if (mode === 'sampler') return on(Boolean(AudioEngine.get().sampler.getSlots()[(d % 2) * 8 + pad]));
      return on(state.heldPads[d] === pad);
    }
    case 'stemGroup':
      return on(Boolean(snap?.stemGroups[STEM_GROUPS[binding.index ?? 0]!]));
    case 'beatFxOn':
      return on(state.beatFx.enabled);
    case 'smartCfx':
      return on(state.smartCfx);
    case 'smartFader':
      return on(state.smartFader);
    default:
      return null;
  }
}

function refreshLeds(): void {
  const midi = AudioEngine.get().midi;
  const connection = midi.current;
  if (!connection) return;
  for (const binding of midi.effectiveBindings(connection.profile)) {
    if (!binding.led) continue;
    const value = ledValue(binding);
    if (value !== null) midi.sendLed(binding, value);
  }
}

export function setControllerModel(model: ControllerModel): void {
  const e = engine();
  dj().set({ controller: model, layer: { left: 0, right: 1 } });
  e.setEqKillDepth(profileById(model).eqKillDb);
  e.midi.setPreferredProfile(model);
}

/** Connects engine, MIDI and stores. Returns a disposer. */
export function wireEngine(engineInstance: AudioEngine): () => void {
  const disposers: (() => void)[] = [];
  const state = dj();
  engineInstance.decks.forEach((deck) => {
    state.setDeck(deck.snapshot);
    disposers.push(deck.subscribe((snap) => dj().setDeck(snap)));
  });
  // Push initial mixer state into the engine.
  state.channels.forEach((c, i) => {
    const ch = engineInstance.channel(i);
    ch.setTrim(c.trim);
    ch.setEq('high', c.eqHigh);
    ch.setEq('mid', c.eqMid);
    ch.setEq('low', c.eqLow);
    ch.setColorFx(c.colorFx);
    ch.setFader(c.fader);
    ch.setCue(c.cue);
  });
  engineInstance.setMasterLevel(state.masterLevel);
  engineInstance.setCrossfader(state.crossfader);
  applyBeatFx();
  setControllerModel(state.controller);

  disposers.push(engineInstance.midi.onControl(dispatchControl));
  disposers.push(
    engineInstance.midi.onDevices((inputs, connection) => {
      dj().set({
        midi: {
          supported: engineInstance.midi.supported,
          inputs,
          connected: connection ? `${connection.profile.name} — ${connection.input.name ?? ''}` : null,
          error: engineInstance.midi.lastError,
        },
      });
      if (connection) {
        engineInstance.midi.invalidateLeds();
        if (connection.profile.id !== dj().controller) setControllerModel(connection.profile.id);
        refreshLeds();
      }
    }),
  );
  disposers.push(useDjStore.subscribe(refreshLeds));
  disposers.push(engineInstance.sampler.subscribe(refreshLeds));
  return () => disposers.forEach((dispose) => dispose());
}
