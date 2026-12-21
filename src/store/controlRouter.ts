import { AudioEngine, type BeatFxChannel } from '@/engine/AudioEngine';
import { reportActivity, resetActivity } from './controlActivity';
import { CROSSFADER_CURVES } from '@/engine/dsp';
import { BEAT_FX_BEATS, BEAT_FX_TYPES, type BeatFxType } from '@/engine/fx/BeatFx';
import { COLOR_FX_TYPES, type ColorFxType } from '@/engine/fx/ColorFx';
import { STEM_GROUPS, TEMPO_RANGES, type DeckIndex } from '@/engine/types';
import { ControllerFeedback, type FeedbackState } from '@/midi/ControllerFeedback';
import {
  FLX10_BEAT_FX_DIAL,
  FLX10_COLOR_FX_BUTTONS,
  flx4FxChannelFromSwitch,
  profileById,
  type ControllerModel,
} from '@/midi/profiles';
import type { ControlEvent, ControlId, PadMode } from '@/midi/types';
import { notify } from './appStore';
import { useDjStore } from './djStore';
import { useLibraryStore, type LibraryItem } from './libraryStore';

/**
 * The single place where control events — from the on-screen controller or
 * from MIDI hardware — are applied to the audio engine and UI state. LED,
 * meter and jog-display feedback is derived from the resulting state, so the
 * virtual and physical controllers always agree.
 *
 * SHIFT semantics follow rekordbox where the hardware defines them; where a
 * shifted message has no fixed meaning we document ours in README.md.
 */

const BEAT_JUMP_PADS = [-1, 1, -2, 2, -4, 4, -8, 8];
const BEAT_LOOP_PADS = [1 / 4, 1 / 2, 1, 2, 4, 8, 16, 32];
const LOOP_ROLL_PADS = [1 / 32, 1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 4];
const KEYBOARD_SEMITONES = [0, 1, 2, 3, 4, 5, 6, 7];
const KEY_SHIFT_PADS = [0, 1, 2, 3, -1, -2, -3, -4];
/** Momentary Pad FX presets (type, beats): PAD FX 1 and PAD FX 2 banks. */
const PAD_FX_PRESETS: Record<'padFx' | 'padFx2', { type: BeatFxType; beats: number }[]> = {
  padFx: [
    { type: 'echo', beats: 1 / 2 },
    { type: 'echo', beats: 1 / 4 },
    { type: 'delay', beats: 3 / 4 },
    { type: 'ping-pong', beats: 1 / 2 },
    { type: 'reverb', beats: 1 },
    { type: 'trans', beats: 1 / 4 },
    { type: 'flanger', beats: 2 },
    { type: 'roll', beats: 1 / 2 },
  ],
  padFx2: [
    { type: 'low-cut-echo', beats: 1 },
    { type: 'spiral', beats: 1 / 2 },
    { type: 'mt-delay', beats: 3 / 4 },
    { type: 'phaser', beats: 4 },
    { type: 'enigma-jet', beats: 2 },
    { type: 'trans', beats: 1 / 8 },
    { type: 'stretch', beats: 1 },
    { type: 'mobius-saw', beats: 4 },
  ],
};

const engine = () => AudioEngine.get();
const dj = () => useDjStore.getState();
const lastJogTime = new Map<number, number>();
const touchedWithShift = new Set<number>();
const padFxRestore = new Map<number, { type: BeatFxType; beatsIndex: number; enabled: boolean; channel: number }>();
const keyboardRestore = new Map<number, number>();
const fxSwitchState: [number, number, number, number] = [1, 0, 0, 0];

export async function loadItemToDeck(deckIndex: number, item: LibraryItem): Promise<void> {
  const deck = engine().deck(deckIndex);
  if (deck.snapshot.playing) {
    notify('error', `Deck ${deckIndex + 1} is playing — stop it before loading a new track.`);
    return;
  }
  try {
    await deck.load(item);
    if (!item.analysis) {
      const s = deck.snapshot;
      useLibraryStore.getState().setAnalysis(item.id, {
        waveform: s.waveform!,
        beatGrid: { bpm: s.bpm, firstBeat: s.firstBeat, confidence: 1 },
        key: s.key,
      });
    }
  } catch (error) {
    notify('error', `Could not load "${item.title}": ${error instanceof Error ? error.message : String(error)}`);
  }
}

// ------------------------------------------------------------------ beat fx
function beatFxTarget(channel: number): BeatFxChannel {
  if (channel <= 3) return channel as DeckIndex;
  return channel === 4 ? 'master' : channel === 5 ? 'mic' : 'sampler';
}

export function applyBeatFx(): void {
  const { beatFx } = dj();
  const fx = engine().beatFx;
  if (fx.isReleasing && beatFx.enabled) return;
  fx.setType(beatFx.type);
  fx.setBeats(BEAT_FX_BEATS[beatFx.beatsIndex]!);
  fx.setLevel(beatFx.level);
  engine().setBeatFxChannel(beatFxTarget(beatFx.channel));
  fx.setEnabled(beatFx.enabled);
}

export function setColorFxType(type: ColorFxType): void {
  dj().set({ colorFxType: type, smartCfx: false });
  engine().channels.forEach((c) => c.setColorFxType(type));
}

// --------------------------------------------------------------------- pads
function handlePad(deckIndex: number, padIndex: number, pressed: boolean, shift: boolean, mode: PadMode): void {
  const state = dj();
  const deck = engine().deck(deckIndex);
  const held = [...state.heldPads];
  held[deckIndex] = pressed ? padIndex : held[deckIndex] === padIndex ? null : held[deckIndex]!;
  state.set({ heldPads: held });

  switch (mode) {
    case 'hotCue':
    case 'hotCue2': {
      const slot = (mode === 'hotCue2' ? 8 : 0) + padIndex;
      if (shift) {
        if (pressed) deck.deleteHotCue(slot);
      } else if (pressed) deck.hotCueDown(slot);
      else deck.hotCueUp(slot);
      break;
    }
    case 'beatJump':
      if (pressed) deck.beatJump(BEAT_JUMP_PADS[padIndex]! * (shift ? 4 : 1));
      break;
    case 'beatLoop':
      if (shift) deck.loopRoll(BEAT_LOOP_PADS[padIndex]!, pressed);
      else if (pressed) deck.autoLoop(BEAT_LOOP_PADS[padIndex]!);
      break;
    case 'loopRoll':
      deck.loopRoll(LOOP_ROLL_PADS[padIndex]!, pressed);
      break;
    case 'padFx':
    case 'padFx2': {
      const preset = PAD_FX_PRESETS[mode][padIndex]!;
      if (pressed) {
        if (!padFxRestore.has(deckIndex)) padFxRestore.set(deckIndex, { ...state.beatFx });
        state.patchBeatFx({
          type: preset.type,
          beatsIndex: BEAT_FX_BEATS.indexOf(preset.beats as (typeof BEAT_FX_BEATS)[number]),
          enabled: true,
          channel: deckIndex,
        });
      } else if (!shift) {
        // SHIFT + pad latches the effect; a plain release restores the previous Beat FX.
        const previous = padFxRestore.get(deckIndex);
        padFxRestore.delete(deckIndex);
        if (previous) state.patchBeatFx(previous);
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
      // Plays the first hot cue at a pitch (key shift — tempo is unchanged).
      const firstCue = deck.snapshot.hotCues.find((c) => c !== null);
      if (pressed) {
        if (!keyboardRestore.has(deckIndex)) keyboardRestore.set(deckIndex, deck.snapshot.keyShift);
        const semis = KEYBOARD_SEMITONES[padIndex]! - (shift ? 8 : 0);
        deck.setKeyShift(semis);
        if (firstCue) deck.seek(firstCue.position);
        if (!deck.snapshot.playing) deck.play();
      } else if (dj().heldPads[deckIndex] === null) {
        const base = keyboardRestore.get(deckIndex);
        keyboardRestore.delete(deckIndex);
        if (base !== undefined) deck.setKeyShift(base);
      }
      break;
    }
    case 'keyShift':
      if (pressed) {
        const step = KEY_SHIFT_PADS[padIndex]!;
        deck.setKeyShift(shift ? deck.snapshot.keyShift + Math.sign(step || 1) : step);
      }
      break;
  }
}

// ---------------------------------------------------------------- routing
function appliesInSoftware(event: ControlEvent): boolean {
  if (event.source === 'ui') return true;
  const connection = engine().midi.current;
  return !connection?.profile.hardwareLevels.includes(event.control);
}

/** Applies one control event to the engine and UI state. */
export function dispatchControl(event: ControlEvent): void {
  reportActivity(event);
  const e = engine();
  if (!e.ready) return;
  const state = dj();
  const d = event.deck ?? 0;
  const pressed = event.value > 0;
  const shift = Boolean(event.shift) || (event.source === 'ui' && (state.shift[d] ?? false));
  const deck = event.deck !== undefined ? e.deck(d) : null;

  // FLX10: the hardware switches deck layers itself; follow whichever deck it talks to.
  if (event.source === 'midi' && event.deck !== undefined && state.controller === 'DDJ-FLX10') {
    const layer = state.layer;
    if (d % 2 === 0 && layer.left !== d) state.set({ layer: { ...layer, left: d as 0 | 2 } });
    if (d % 2 === 1 && layer.right !== d) state.set({ layer: { ...layer, right: d as 1 | 3 } });
  }

  switch (event.control) {
    // -------- transport
    case 'play':
      if (!pressed) break;
      if (shift) deck!.stutter();
      else deck!.togglePlay();
      break;
    case 'cue':
      if (shift) {
        if (pressed) deck!.jumpToStart();
      } else if (pressed) deck!.cueDown();
      else deck!.cueUp();
      break;
    case 'sync':
      if (!pressed) break;
      if (shift) e.setMasterDeck(d);
      else if (deck!.snapshot.synced) deck!.setSynced(false);
      else e.syncDeck(d);
      break;
    case 'syncLongPress':
      if (pressed) e.syncDeck(d);
      break;
    case 'master':
      if (pressed) e.setMasterDeck(d);
      break;
    case 'keyLock':
      if (pressed) deck!.setKeyLock(!deck!.snapshot.keyLock);
      break;
    case 'tempo':
      deck!.setTempoSlider(event.value);
      break;
    case 'tempoRange':
      if (pressed) deck!.setTempoRange(TEMPO_RANGES[(TEMPO_RANGES.indexOf(deck!.snapshot.tempoRange) + 1) % TEMPO_RANGES.length]!);
      break;
    case 'tempoReset':
      if (pressed) deck!.toggleTempoReset();
      break;
    case 'keySync':
      if (!pressed) break;
      if (shift || deck!.snapshot.keySynced) deck!.setKeyShift(0);
      else e.keySyncDeck(d);
      break;
    case 'keySyncLongPress':
      if (pressed) deck!.setKeyShift(0);
      break;
    case 'quantize':
      if (!pressed) break;
      if (shift) {
        const enabled = !deck!.snapshot.quantize;
        e.decks.forEach((x) => x.setQuantize(enabled));
      } else deck!.setQuantize(!deck!.snapshot.quantize);
      break;
    case 'slip':
      if (!pressed) break;
      if (shift) deck!.setVinyl(!deck!.snapshot.vinyl);
      else deck!.setSlip(!deck!.snapshot.slip);
      break;
    case 'slipReverse':
      if (shift) {
        if (pressed) deck!.setReverse(!deck!.snapshot.reverse, false);
      } else deck!.setReverse(pressed, true);
      break;
    case 'shift': {
      const next = [...state.shift];
      next[d] = pressed;
      state.set({ shift: next });
      break;
    }
    case 'deckSelect':
      if (pressed) state.set({ layer: d % 2 === 0 ? { ...state.layer, left: d as 0 | 2 } : { ...state.layer, right: d as 1 | 3 } });
      break;

    // -------- jog
    case 'jogTouch':
      if (shift) {
        // SHIFT + touch = search mode: no scratching.
        if (pressed) touchedWithShift.add(d);
        else touchedWithShift.delete(d);
        if (!pressed) deck!.jogTouch(false);
        break;
      }
      if (deck!.snapshot.vinyl || event.source === 'ui') deck!.jogTouch(pressed);
      lastJogTime.delete(d);
      break;
    case 'jogScratch': {
      if (touchedWithShift.has(d)) {
        deck!.jogSearch(event.value);
        break;
      }
      if (!deck!.snapshot.vinyl && event.source === 'midi') {
        deck!.jogBend(event.value);
        break;
      }
      const previous = lastJogTime.get(d) ?? event.time - 8;
      lastJogTime.set(d, event.time);
      const ticksPerRev = profileById(state.controller).jogTicksPerRevolution;
      deck!.jogScratch(event.value, ticksPerRev, Math.min(0.05, (event.time - previous) / 1000));
      break;
    }
    case 'jogBend':
      deck!.jogBend(event.value);
      break;
    case 'jogSearch':
      deck!.jogSearch(event.value);
      break;

    // -------- loops, jumps, cue/loop call, mix point
    case 'loopIn':
      if (!pressed) break;
      if (shift) deck!.loopHalve();
      else deck!.loopIn();
      break;
    case 'loopOut':
      if (!pressed) break;
      if (shift) deck!.loopDouble();
      else deck!.loopOut();
      break;
    case 'reloopExit':
      if (!pressed) break;
      if (shift) {
        const loop = deck!.snapshot.loop;
        if (loop && !loop.active) deck!.reloopExit();
      } else if (deck!.snapshot.loop?.active) deck!.exitLoop();
      else deck!.autoLoop(4); // "4 BEAT / EXIT"
      break;
    case 'loopHalve':
      if (pressed) deck!.loopHalve();
      break;
    case 'loopDouble':
      if (pressed) deck!.loopDouble();
      break;
    case 'autoLoop':
      if (pressed) deck!.autoLoop(event.index ?? 4);
      break;
    case 'cueLoopCallBack':
      if (pressed) shift ? deck!.beatJump(-1) : deck!.callCue(-1);
      break;
    case 'cueLoopCallForward':
      if (pressed) shift ? deck!.beatJump(1) : deck!.callCue(1);
      break;
    case 'beatJumpBack':
      if (pressed) deck!.beatJump(shift ? -1 : -(event.index ?? 4));
      break;
    case 'beatJumpForward':
      if (pressed) deck!.beatJump(shift ? 1 : (event.index ?? 4));
      break;
    case 'beatJumpBackLong':
      if (pressed) deck!.beatJump(-16);
      break;
    case 'beatJumpForwardLong':
      if (pressed) deck!.beatJump(16);
      break;
    case 'mixPointSelectBack':
      if (pressed) deck!.selectMixPoint(-1);
      break;
    case 'mixPointSelectForward':
      if (pressed) deck!.selectMixPoint(1);
      break;
    case 'mixPointLink':
      if (pressed) deck!.setMixPointLink(!deck!.snapshot.mixPointLink);
      break;

    // -------- pads
    case 'padMode': {
      if (!pressed) break;
      const mode = event.padMode ?? 'hotCue';
      const modes = [...state.padMode];
      // HOT CUE again while in hot cue mode flips the page (FLX10 behaviour without PAGE buttons).
      modes[d] = mode === 'hotCue' && (modes[d] === 'hotCue' || modes[d] === 'hotCue2') && deck!.snapshot.hotCuePage === 1 ? 'hotCue2' : mode;
      state.set({ padMode: modes });
      break;
    }
    case 'pageBack':
    case 'pageForward': {
      if (!pressed) break;
      const page = event.control === 'pageForward' ? 1 : 0;
      deck!.setHotCuePage(page);
      const modes = [...state.padMode];
      if (modes[d] === 'hotCue' || modes[d] === 'hotCue2') modes[d] = page ? 'hotCue2' : 'hotCue';
      state.set({ padMode: modes });
      break;
    }
    case 'pad': {
      if (event.index === undefined) break;
      // Hardware pads carry their layer; on-screen pads use the deck's current mode.
      const mode = event.padMode ?? state.padMode[d]!;
      handlePad(d, event.index, pressed, shift, mode);
      break;
    }
    case 'load': {
      if (!pressed) break;
      if (shift) {
        // SHIFT + LOAD: instant double from the other deck on this side of the mixer.
        const source = e.decks.find((x) => x !== deck && x.snapshot.loaded && x.snapshot.trackId);
        const item = source && useLibraryStore.getState().items.find((i) => i.id === source.snapshot.trackId);
        if (source && item && !deck!.snapshot.playing) void deck!.instantDouble(source, item);
      } else {
        const item = useLibraryStore.getState().selected();
        if (item) void loadItemToDeck(d, item);
      }
      break;
    }
    case 'stemGroup':
      if (pressed && event.index !== undefined) deck!.toggleStemGroup(STEM_GROUPS[event.index]!);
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
    case 'faderStart':
      if (!pressed) break;
      if (event.index === 0) {
        if (!deck!.snapshot.playing) deck!.stutter();
      } else if (event.index === 1) {
        deck!.pause();
        deck!.seek(deck!.snapshot.cuePoint);
      } else if (event.index === 2) e.syncDeck(d);
      break;
    case 'headphoneCue':
      if (!pressed) break;
      if (shift) deck!.tap(event.time);
      else {
        const cue = !state.channels[d]!.cue;
        e.channel(d).setCue(cue);
        state.patchChannel(d, { cue });
      }
      break;
    case 'crossfaderAssign': {
      if (event.source === 'midi' && !pressed) break;
      const idx = event.index ?? Math.round(event.value * 2);
      const assign = (['A', 'THRU', 'B'] as const)[idx]!;
      e.setCrossfaderAssign(d, assign);
      state.patchChannel(d, { assign });
      break;
    }
    case 'inputSelect': {
      const inputIsPc = pressed;
      e.channel(d).setSourceEnabled(inputIsPc);
      state.patchChannel(d, { inputIsPc });
      break;
    }
    case 'crossfader':
      e.setCrossfader(event.value);
      state.set({ crossfader: event.value });
      break;
    case 'crossfaderStart': {
      if (!pressed) break;
      // 0x50 to right edge, 0x51 to left edge, 0x52 from right edge, 0x53 from left edge
      const sides = ['A', 'B', 'A', 'B'] as const;
      const side = sides[event.index ?? 0]!;
      const start = (event.index ?? 0) >= 2;
      e.decks.forEach((x, i) => {
        if (state.channels[i]!.assign !== side || !x.snapshot.loaded) return;
        if (start && !x.snapshot.playing) x.stutter();
        if (!start && x.snapshot.playing) {
          x.pause();
          x.seek(x.snapshot.cuePoint);
        }
      });
      break;
    }
    case 'masterLevel':
      if (appliesInSoftware(event)) e.setMasterLevel(event.value);
      state.set({ masterLevel: event.value });
      break;
    case 'masterCue':
      if (pressed) {
        const masterCue = !state.masterCue;
        e.cue.setMasterCue(masterCue);
        state.set({ masterCue });
      }
      break;
    case 'boothLevel':
      state.set({ boothLevel: event.value });
      break;
    case 'headphoneMix':
      e.cue.setMix(event.value);
      state.set({ headphoneMix: event.value });
      break;
    case 'headphoneLevel':
      if (appliesInSoftware(event)) e.cue.setLevel(event.value);
      state.set({ headphoneLevel: event.value });
      break;
    case 'micLevel':
    case 'micEqHigh':
    case 'micEqLow':
    case 'micSwitch': {
      // The unit mixes the microphone itself; we only mirror the controls.
      const mic = { ...state.mic };
      if (event.control === 'micLevel') mic.level = event.value;
      if (event.control === 'micEqHigh') mic.eqHigh = event.value;
      if (event.control === 'micEqLow') mic.eqLow = event.value;
      if (event.control === 'micSwitch') mic.on = !pressed; // 0x7F = switched to OFF
      state.set({ mic });
      break;
    }
    case 'samplerVolume':
      e.setSamplerVolume(event.value);
      state.set({ samplerVolume: event.value });
      break;
    case 'samplerCue':
      if (pressed) {
        const samplerCue = !state.samplerCue;
        e.setSamplerCue(samplerCue);
        state.set({ samplerCue });
      }
      break;
    case 'monoStereo':
      state.set({ mono: pressed });
      break;
    case 'colorFxSelect': {
      if (!pressed) break;
      const type = FLX10_COLOR_FX_BUTTONS[event.index ?? 5]! as ColorFxType;
      // Pressing the lit button again returns to the filter.
      setColorFxType(state.colorFxType === type ? 'filter' : type);
      break;
    }
    case 'smartCfx':
      if (!pressed) break;
      if (shift) {
        // SHIFT + SMART CFX: step through the Sound Color FX.
        const types = COLOR_FX_TYPES;
        setColorFxType(types[(types.indexOf(state.colorFxType) + 1) % types.length]!);
      } else {
        const smartCfx = !state.smartCfx;
        state.set({ smartCfx });
        e.channels.forEach((c) => c.setColorFxType(smartCfx ? 'smart' : state.colorFxType));
      }
      break;
    case 'smartFader':
      if (!pressed) break;
      if (shift) {
        // SHIFT + SMART FADER: step through the crossfader curves.
        const curve = CROSSFADER_CURVES[(CROSSFADER_CURVES.indexOf(state.crossfaderCurve) + 1) % CROSSFADER_CURVES.length]!;
        e.setCrossfaderCurve(curve);
        state.set({ crossfaderCurve: curve });
        notify('info', `Crossfader curve: ${curve}`);
      } else {
        const smartFader = !state.smartFader;
        state.set({ smartFader });
        e.setSmartFader(smartFader);
      }
      break;
    case 'fxPartSelect': {
      if (!pressed || event.index === undefined) break;
      const fxPart = state.fxPart === event.index ? null : event.index;
      state.set({ fxPart });
      e.setFxPart(fxPart === null ? null : STEM_GROUPS[fxPart]!);
      break;
    }

    // -------- beat fx
    case 'beatFxOn':
      if (pressed) {
        state.patchBeatFx({ enabled: !state.beatFx.enabled });
        applyBeatFx();
      }
      break;
    case 'beatFxRelease':
      if (pressed) {
        state.patchBeatFx({ enabled: false });
        e.beatFx.release(() => dj().patchBeatFx({ enabled: false }));
      }
      break;
    case 'beatFxLevel':
      state.patchBeatFx({ level: event.value });
      applyBeatFx();
      break;
    case 'beatFxSelect':
      if (pressed) {
        const count = BEAT_FX_TYPES.length;
        const idx = event.index ?? (BEAT_FX_TYPES.indexOf(state.beatFx.type) + (shift ? count - 1 : 1)) % count;
        state.patchBeatFx({ type: BEAT_FX_TYPES[idx]! });
        applyBeatFx();
      }
      break;
    case 'beatFxSelectPosition':
      if (pressed && event.index !== undefined) {
        state.patchBeatFx({ type: FLX10_BEAT_FX_DIAL[event.index]! });
        applyBeatFx();
      }
      break;
    case 'beatFxBeatDown':
    case 'beatFxBeatUp':
      if (pressed) {
        const delta = (event.control === 'beatFxBeatUp' ? 1 : -1) * (shift ? 2 : 1);
        const beatsIndex = Math.max(0, Math.min(BEAT_FX_BEATS.length - 1, state.beatFx.beatsIndex + delta));
        state.patchBeatFx({ beatsIndex });
        applyBeatFx();
      }
      break;
    case 'beatFxChannel':
      if (event.source === 'midi' && !pressed) break;
      state.patchBeatFx({ channel: event.index ?? 4 });
      applyBeatFx();
      break;
    case 'fxChannelSwitch': {
      // FLX4 FX CH SELECT slide switch reports its state on four notes.
      fxSwitchState[event.index ?? 0] = event.value;
      const position = flx4FxChannelFromSwitch(fxSwitchState);
      state.patchBeatFx({ channel: position === 'CH1' ? 0 : position === 'CH2' ? 1 : 4 });
      applyBeatFx();
      break;
    }

    // -------- browser & layers
    case 'browse':
      useLibraryStore.getState().moveSelection(Math.sign(event.value) * (shift ? 8 : 1));
      break;
    case 'browsePush':
      if (!pressed) break;
      if (shift) useLibraryStore.getState().select(0);
      else {
        // Load the selection into the first stopped deck that is empty (or any stopped deck).
        const item = useLibraryStore.getState().selected();
        const decks = e.decks.slice(0, profileById(state.controller).decks);
        const target = decks.find((x) => !x.snapshot.loaded) ?? decks.find((x) => !x.snapshot.playing);
        if (item && target) void loadItemToDeck(target.index, item);
      }
      break;
    case 'back':
      if (pressed) useLibraryStore.getState().moveSelection(shift ? -1000 : -8);
      break;
    case 'view':
    case 'viewLongPress':
      if (pressed) state.set({ layer: { left: state.layer.left === 0 ? 2 : 0, right: state.layer.right === 1 ? 3 : 1 } });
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
export const ui = (control: ControlId, value: number, deck?: number, index?: number, extra: Partial<ControlEvent> = {}): void =>
  dispatchControl({ control, value, deck, index, source: 'ui', time: performance.now(), ...extra });

// ----------------------------------------------------------------- feedback
/** Snapshot of everything the controller shows, for ControllerFeedback. */
export function readFeedbackState(): FeedbackState {
  const e = engine();
  const state = dj();
  const sampler = e.sampler;
  const slots = sampler.getSlots();
  return {
    decks: e.decks.map((deck, i) => {
      const s = deck.snapshot;
      const position = deck.getPosition();
      const loop = s.loop?.active ? s.loop : null;
      return {
        loaded: s.loaded,
        playing: s.playing,
        atCue: Math.abs(position - s.cuePoint) < 0.02,
        synced: s.synced,
        isMaster: s.isMaster,
        keyLock: s.keyLock,
        loopActive: Boolean(loop),
        loopInPending: s.loopInPending,
        loopBeats: loop && s.bpm > 0 ? (loop.end - loop.start) / (60 / s.bpm) : null,
        slip: s.slip,
        quantize: s.quantize,
        tempoReset: s.tempoReset,
        keySynced: s.keySynced,
        mixPointLink: s.mixPointLink,
        stemGroups: [s.stemGroups.vocals, s.stemGroups.drums, s.stemGroups.inst],
        hasStems: deck.hasStems,
        padMode: state.padMode[i]!,
        hotCuePage: s.hotCuePage,
        hotCues: s.hotCues.map((c) => c?.color ?? null),
        heldPad: state.heldPads[i] ?? null,
        samplerLoaded: Array.from({ length: 8 }, (_, p) => Boolean(slots[(i % 2) * 8 + p])),
        samplerPlaying: Array.from({ length: 8 }, (_, p) => sampler.isPlaying((i % 2) * 8 + p)),
        headphoneCue: state.channels[i]!.cue,
        vinyl: s.vinyl,
        meterDb: Math.max(...e.channel(i).meter.read().db),
        position,
        duration: s.duration,
        cuePoint: s.cuePoint,
        bpm: s.bpm * s.rate,
        tempoPercent: (s.rate - 1) * 100,
        key: deck.playingKey,
        keyShift: s.keyShift,
      };
    }),
    beatFxOn: state.beatFx.enabled,
    smartCfx: state.smartCfx,
    smartFader: state.smartFader,
    colorFx: state.colorFxType,
    fxPart: state.fxPart,
    samplerCue: state.samplerCue,
    time: performance.now(),
  };
}

export function setControllerModel(model: ControllerModel): void {
  const e = engine();
  dj().set({ controller: model, layer: { left: 0, right: 1 } });
  e.setEqKillDepth(profileById(model).eqKillDb);
  e.midi.setPreferredProfile(model);
}

/**
 * Pushes the whole DJ mixer state from the store into the engine (start-up
 * and opening a project): channels, crossfader, master / sampler / headphone
 * levels, Color FX type, FX part, Beat FX and the controller layout.
 */
export function applyDjState(): void {
  const e = engine();
  const state = dj();
  state.channels.forEach((c, i) => {
    const ch = e.channel(i);
    ch.setTrim(c.trim);
    ch.setEq('high', c.eqHigh);
    ch.setEq('mid', c.eqMid);
    ch.setEq('low', c.eqLow);
    ch.setColorFx(c.colorFx);
    ch.setFader(c.fader);
    ch.setCue(c.cue);
    ch.setColorFxType(state.colorFxType);
    e.setCrossfaderAssign(i, c.assign);
  });
  e.setMasterLevel(state.masterLevel);
  e.setSamplerVolume(state.samplerVolume);
  e.setCrossfader(state.crossfader);
  e.setCrossfaderCurve(state.crossfaderCurve);
  e.cue.setMix(state.headphoneMix);
  e.cue.setLevel(state.headphoneLevel);
  e.setFxPart(state.fxPart === null ? null : STEM_GROUPS[state.fxPart]!);
  applyBeatFx();
  const layer = state.layer;
  if (e.midi && profileById(state.controller)) {
    e.setEqKillDepth(profileById(state.controller).eqKillDb);
    e.midi.setPreferredProfile(state.controller);
  }
  dj().set({ layer });
}

/** Connects engine, MIDI, feedback and stores. Returns a disposer. */
export function wireEngine(engineInstance: AudioEngine): () => void {
  const disposers: (() => void)[] = [];
  const state = dj();
  engineInstance.decks.forEach((deck) => {
    state.setDeck(deck.snapshot);
    disposers.push(deck.subscribe((snap) => dj().setDeck(snap)));
  });
  applyDjState();

  const feedback = new ControllerFeedback(engineInstance.midi, readFeedbackState);
  feedback.start();
  disposers.push(() => feedback.stop());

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
      if (connection && connection.profile.id !== dj().controller) setControllerModel(connection.profile.id);
      if (connection) feedback.flush();
      else resetActivity();
    }),
  );
  const onUnload = () => engineInstance.midi.allOff();
  window.addEventListener('beforeunload', onUnload);
  disposers.push(() => window.removeEventListener('beforeunload', onUnload));
  return () => disposers.forEach((dispose) => dispose());
}
