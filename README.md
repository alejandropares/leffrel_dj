# Leffrel DJ

A cross-platform desktop studio for music production, AI stem separation and live DJ mixing. It is built with **Electron + React (TypeScript) + Tailwind CSS** and a local **Python FastAPI** server for AI inference (Demucs / RoFormer).

One audio engine, one master clock and one asset library are shared by four workspaces:

| Workspace | Status (phase 1) |
| --- | --- |
| **DJ Decks** — Pioneer DDJ-FLX4 / DDJ-FLX10 virtual controllers + Web MIDI hardware | ✅ Working |
| **Stem Decomposer** — Demucs htdemucs_6s, BS-RoFormer, Mel-Band RoFormer, lead/backing vocals, drum kit split | ✅ Working |
| **Arrange (DAW)** — audio + MIDI tracks, clip editing, piano roll, mixer with EQ / compressor / sends, reverb + delay returns, loop, metronome, MIDI recording, undo, WAV export and bounce | ✅ Working (project save/load not yet) |
| **Instruments** — PolySynth (subtractive / FM) and 16-pad drum sampler with step sequencer and slicing | ✅ Working |

---

## Quick start

Requirements: **Node.js 20+**, **Python 3.10+** (3.11/3.12 recommended for the widest PyTorch wheel support), and git.

```bash
npm install                 # Electron, React, Vite, Tailwind, TypeScript
npm run backend:setup       # creates backend/.venv and installs PyTorch + Demucs + audio-separator
#   NVIDIA GPU (Windows/Linux):  npm run backend:setup -- --cuda
#   CPU-only (Windows/Linux):    npm run backend:setup -- --cpu
#   macOS: the default wheel already includes Apple MPS acceleration
npm run dev                 # Vite + Electron; the app spawns the stem server itself
```

The first separation with each model downloads its weights (from tens to several hundred MB per checkpoint). Demucs caches its weights in the torch hub cache; the audio-separator checkpoints go to `<userData>/workspace/models`.

Other scripts:

| Command | What it does |
| --- | --- |
| `npm run build` | Typecheck + production build (renderer → `dist/`, main/preload → `dist-electron/`) |
| `npm run dist` | Build + package installers with electron-builder (`release/`) |
| `npm test` | Engine / DSP / MIDI unit tests (Vitest) |
| `npm run test:backend` | API + pipeline tests (pytest; needs `pip install -r backend/requirements-dev.txt`) |
| `npm run backend:dev` | Runs the stem server standalone on `127.0.0.1:8765` (with `--reload`) |

**Browser mode:** `npx vite` plus `npm run backend:dev` also works in Chrome, which is useful for UI work. File access then uses file pickers and uploads instead of the Electron bridge.

---

## Project structure

```
electron/                  Electron main process (CommonJS, sandboxed renderer)
  main.ts                  Window, CSP, Web MIDI permissions, lifecycle
  preload.ts               contextBridge → window.leffrel (typed by shared/ipc.ts)
  ipcHandlers.ts           File dialogs, read/write, stem export, backend status/restart, project:* channels
  projectFiles.ts          Project folders: content-addressed audio/, atomic project.json, pruning, recent list
  fileAccess.ts            Allow-list: the renderer can only touch files the user picked or dropped
  pythonBackend.ts         Spawns uvicorn on a free loopback port, health-checks, streams logs
shared/ipc.ts              IPC channel names + LeffrelBridge interface (used by both sides)
src/                       React renderer
  engine/
    AudioEngine.ts         Singleton: AudioContext, worklets, 4 decks + mixer, master bus/limiter/meters,
                           Beat FX, headphone cue, sampler, master clock, Web MIDI manager, sync loop
    worklets/
      recorder.worklet.ts     Sample-accurate stereo PCM recorder (keys audio capture)
      deck-player.worklet.ts  Stem playback: per-stem gain/phase, rate, scratch, bend, loops, key lock,
                              key shift, reverse, slip (shadow playhead), 2 outputs (FX-part bus / rest)
      wsola.ts                WSOLA time-stretcher: key lock and key shift (tempo and pitch independent)
      peak-meter.worklet.ts   Sample-peak / RMS meter
      protocol.ts             Main-thread ↔ worklet message types
    Deck.ts                CDJ-style cue, 16 hot cues (2 pages), cue/loop call, quantised loops, loop roll,
                           beat jump, slip, reverse/censor, tempo/sync/tap, key sync/shift, mix points, Part ISO
    MixerChannel.ts        FX part → Color FX → insert ┐ + rest → trim → EQ → Smart bass → cue/meter → fader →
                           crossfader curve → post-fader insert
    InsertPoint.ts         Send/return that is connected only while engaged (no graph cycles)
    fx/ColorFx.ts          Space, Dub Echo, Sweep, Noise, Crush, Pitch, Filter, Smart CFX
    fx/BeatFx.ts           16 tempo-synced Beat FX (Delay … Möbius) with release-FX tails, insertable on any
                           channel, the FX part, the sampler or master
    analysis/keyDetection.ts  Chroma + Krumhansl key estimate, Camelot, harmonic key-sync maths
    MasterClock.ts         Unified clock: DAW master / Deck master (auto or manual) / independent, phase lock
    CueOutput.ts           Headphone mix routed to a second audio device (setSinkId)
    analysis/              Web Worker: 3-band RGB waveform + BPM / beatgrid detection
    wav.ts                 WAV encoder (16/24/32f) and decoder (PCM 8–32, float 32/64, EXTENSIBLE)
  studio/                  DAW + instruments engine (runs live and in OfflineAudioContext)
    model.ts               Beat-based project model, clip split/trim, playback event collection (pure)
    graph.ts               ProjectGraph: channel strips, instruments, returns, master; schedules events
    mixer.ts               ChannelStrip (3-band EQ, compressor, insert FX chain, pan, fader, sends), returns
    fx/                    Insert effects (AudioEffectNode): Reverb, Tape/Sync Delay, Multimode Filter,
                           Saturation, Chorus (effects.ts) and the keys effects (keysEffects.ts); registry.ts,
                           EffectChain.ts (live chain diffing), pure chain helpers
    clockLink.ts           Keeps the DAW tempo and the master clock in step (both directions, loop-guarded)
    StudioEngine.ts        Realtime transport: lookahead scheduler, loop, metronome, monitoring, MIDI record
    render.ts              Offline mixdown / bounce with the same graph
    synth/                 PolySynth, VoiceAllocator, parameters, factory presets
    drums/                 DrumSampler, synthesized default kit + sample bank, step patterns, transient slicer
    NoteInput.ts           USB MIDI keyboards + computer keyboard as a piano
    Rack.ts                The Instruments workspace's live synth / drums and step sequencer
    keys/                  Piano & Keys studio engine:
      models.ts              Procedural zone renderers (acoustic strings, tine, reed, FM, pluck, glass),
                             mechanism noises, sympathetic-resonance IR (pure, seeded, tested in Node)
      zoneCache.ts           Zone cache (LRU, 240 MB) + background rendering in keys.worker.ts
      sampleSets.ts          WAV multisample sets: note / dynamic parsing from file names, zone picking
      PianoEngine.ts         Layered instrument (A/B, sustain pedal, bend, mod, expression, noises, resonance)
      patch.ts, presets.ts   Patch model, 15 factory presets, 5 Piano FX chain presets
      KeysRack.ts            Live input → engine → Piano FX → recorder tap → master; stable / direct timing
      capture.ts             Sustain baking, quantize, overdub merge (pure)
      KeysSession.ts         MIDI / audio capture into the DAW, bounce to WAV, quick sends
  midi/
    keyboardInput.ts       Web MIDI keyboards: device / channel routing, velocity curves, CC 64 / 1 / 11,
                           pitch bend, panic, jitter buffer (DDJ controllers excluded)
    MidiControllerManager.ts  Web MIDI: auto-detect, 7/14-bit + relative decoding, deduplicated output, MIDI learn
    ControllerFeedback.ts     State → LEDs, RGB pads, level meters, FLX10 jog displays (pure functions, 30 Hz)
    profiles/ddjFlx4.ts       DDJ-FLX4: every MIDI-IN of the vendor list (377 bindings)
    profiles/ddjFlx10.ts      DDJ-FLX10: 4 decks, 960 bindings, each labelled with its source
  store/
    controlRouter.ts       The one place where UI and hardware events change the engine; LED feedback
    djStore / libraryStore / decomposerStore / dawStore / appStore (zustand)
  project/                 Save / open: format.ts (project.json schema), assets.ts (hashing, WAV),
                           storage.ts (Electron / File System Access / memory), serialize.ts, projectStore.ts
  services/                Backend client (REST + SSE), audio import
  components/              Workspace switcher, DJ controllers, Decomposer, Arrange, shared controls
    daw/                   Timeline (canvas), piano roll, mixer view, instrument drawer, transport bar
    instruments/           SynthEditor, DrumKitEditor, StepSequencer, PianoKeyboard, ParamKnob
    dj/hardware/           Scaled controller chassis, deck panels in hardware layout, MIDI-mirrored buttons
    dj/waveform/           Tile-cached waveform renderer (RGB / 3-Band / Blue), view prefs, drag & drop
backend/
  separator_service.py     FastAPI stem server (see below)
  requirements.txt         Runtime deps (PyTorch is installed by the setup script)
  tests/                   pytest suite (models replaced by deterministic test doubles)
scripts/                   setup-backend.mjs, run-backend.mjs
tests/                     Vitest: worklet DSP, analysis, key, mixer curves, WAV, MIDI decoding/feedback,
                           and profile-vs-MIDI-list checks against tests/fixtures/*.json
```

---

## Stem server API (`backend/separator_service.py`)

| Method | Path | |
| --- | --- | --- |
| GET | `/health` | Status, device (`cuda` / `mps` / `cpu`), installed engines |
| GET | `/models` | Engines and checkpoints, with whether each is already on disk |
| POST | `/estimate` | The stage plan (labels and weights) for a request |
| POST | `/jobs` | `{ path, engine, split_vocals, split_drums, output_format, shifts, force }` — separates a local file |
| POST | `/jobs/upload` | Same, multipart upload (browser mode) |
| GET | `/jobs` | Every job, including finished ones from earlier sessions |
| GET | `/jobs/{id}` | Snapshot |
| GET | `/jobs/{id}/events` | **Server-Sent Events** progress stream for one job |
| WS | `/ws/jobs/{id}` | **WebSocket** progress stream for one job |
| WS | `/ws/jobs` | **WebSocket** feed of all jobs: `snapshot` on connect, then `job` / `removed` messages |
| DELETE | `/jobs/{id}` | Cancel |
| DELETE | `/jobs/{id}/files` | Cancel if running, delete the stems and forget the job |
| GET | `/jobs/{id}/stems/{name}` | Download a stem WAV |
| GET | `/jobs/{id}/input` | The original audio (to reopen a finished separation) |

**Progress.** A snapshot carries `progress` (0–1, never decreasing) and `stages` (id, label, weight, status, progress), plus `stage`, a `detail` line (such as a checkpoint download), `elapsed`, `eta`, `speed` (× realtime) and `estimated`. Progress is real: the Demucs split bar, the RoFormer/MDX23C chunk bars and the checkpoint downloads are all tqdm bars, and the server captures them per worker thread. When a model reports nothing for a while, its stage moves along a time estimate based on the device and the audio length. That estimate never goes past 90 % of the stage, and `estimated` is set while it's in use. Cancelling also works from inside a progress update, so a running model stops at its next chunk.

**Cache and history.** Each finished job writes a `manifest.json` next to its stems and is listed again after a restart. A request with the same audio (by content hash) and the same options returns the earlier job at once with `cached: true`, unless `force` is set.

**Pipeline**

- `demucs`: htdemucs_6s on the full mix → vocals, drums, bass, guitar, piano, other. The mix is processed in 40 s chunks with 2 s crossfades, so progress is real and memory stays bounded.
- `bs_roformer` / `mel_roformer`: RoFormer isolates the vocals (the best vocal quality). The instrumental is the exact complement (mix − vocals), and htdemucs_6s then splits it.
- `split_vocals`: a karaoke Mel-Band RoFormer splits the vocals into `vocals_lead` + `vocals_backing`.
- `split_drums`: MDX23C DrumSep splits the drums into `kick`, `snare`, `toms` and `hihat_cymbals`. Hats and cymbals are taken as the residual, so the kit sums exactly back to the drum stem.

Every stem is resampled to 44.1 kHz, padded or trimmed to the mix length, and written as 16/24-bit or 32-bit float WAV, so the stems stay phase-aligned. Jobs run one at a time on a worker thread. CUDA is used first, then Apple MPS, then CPU (`LEFFREL_DEVICE` forces one). Checkpoint names can be overridden with `LEFFREL_BS_ROFORMER`, `LEFFREL_MEL_ROFORMER`, `LEFFREL_KARAOKE`, `LEFFREL_DRUMSEP` and `LEFFREL_DEMUCS_MODEL`.

---

## DJ engine notes

- **Signal path per deck:** AudioWorklet deck player (up to 16 stems, two outputs: the stems chosen with FX PART SELECT and the rest) → Sound Color FX and the pre-fader Beat FX insert on the FX part → trim → EQ (low 220 Hz shelf / mid 1 kHz bell / high 3.8 kHz shelf; −26 dB…+6 dB on the FLX4, −80 dB kill on the FLX10) → channel fader → crossfader (smooth / sharp / linear) → post-fader Beat FX insert → master → safety limiter. Colour FX is placed before trim/EQ so that it can act on a single stem part.
- **Beat FX** goes to one target at a time (CH1–4, MASTER, MIC, SAMPLER), so the shared effect can never form a feedback loop. Releasing the FX lets its tail ring out. Delay times follow the master clock.
- **Slip, reverse/censor, loop roll and hot-cue holds** keep a shadow playhead running. On release the deck continues where the track would have been.
- **Key:** key is detected on import and shown in Camelot notation. KEY SYNC moves by the smallest number of semitones that reaches the master's key (relative major/minor counts as a match). Key shift changes pitch without changing tempo.
- **Key lock** uses a WSOLA time-stretcher inside the worklet. The tests check that a 440 Hz tone at +25 % tempo stays at 440 Hz.
- **Waveforms** come in three styles: RGB (red = bass, green = mids, blue = highs), 3-Band (layered blue / amber / white) and Blue. Each deck's waveform is pre-rendered into 512 px tiles at the current zoom and only copied each frame, so four decks scroll at display rate. They show the beatgrid with bar numbers, phrase lines every 16 beats, hot cues, the mix point, the memory cue, the loop and the slip shadow playhead. Drag a waveform to scratch or nudge (the same path as touching the jog: a resting hand stops the track), scroll to zoom from 2 to 64 s, and drag or click the overview to seek. The overview flashes in the last 30 s of a playing track. Each deck header has a phase meter: the beat in the bar, and the offset from the master deck in ms.
- **BPM / beatgrid:** an onset envelope + autocorrelation gives a first estimate; a fine tempo comb across the whole track refines it. The tests require ≤ 0.1 BPM error on synthetic material.
- **Sync** matches tempo (with half/double-time folding) and snaps the beat phase on press, then follows the master's tempo.
- **Headphone cue:** pick an output device in the mixer. The cue/master blend plays through it via `setSinkId`.

## DAW and instruments

**Arrange (Module 1)**

- **Timeline.**
  - Audio tracks and instrument tracks (Synth or Drums). Drop audio files onto a lane, use *Import audio…*, or press *Send to DAW* in the Decomposer or the Instruments workspace.
  - Drag a clip to move it, also to another track of the same kind. Drag its edges to trim; on audio clips, drag the top corners to set fades.
  - Shift-click to select several clips. *Split* (Ctrl+E) cuts at the playhead; *Duplicate* is Ctrl+D; Del deletes.
  - Undo with Ctrl+Z and redo with Ctrl+Shift+Z. A continuous drag or knob turn counts as one undo step.
  - The grid snaps from 1 bar down to 1/32.
- **Ruler.** Drag the top strip to set the loop (click it to turn the loop on or off). Click or drag below it to move the playhead.
- **Navigation.** Ctrl+wheel zooms around the pointer and Shift+wheel scrolls in time. The view follows the playhead while playing.
- **MIDI.** Double-click an empty instrument lane to create a clip, and double-click a clip to open the piano roll:
  - Click to draw a note and drag to set its length. Drag a note to move it, drag its right edge to resize, and double-click (or right-click) it to delete.
  - ↑ / ↓ transposes (Shift for octaves). Q quantizes; Ctrl+A selects all; Ctrl+D duplicates.
  - The bottom lane sets velocity. Drum clips show the pad names.
- **Recording.** Arm an instrument track (●) and press Record (Shift+R). Notes from a USB MIDI keyboard, or from the computer keyboard when ⌨ Keys is on, are recorded into a new clip. The selected or armed track is always playable live.
- **Mixer view.** Each track has a 3-band EQ, a compressor with make-up gain, pan, reverb and delay sends, a fader and a meter, plus mute / solo / arm. The reverb and delay returns have size, tempo-synced time and feedback. The master strip feeds the app master, together with the decks.
- **Playback.** Audio clips start sample-accurately at their scheduled time, so stems stay aligned. Notes and the metronome are scheduled 120 ms ahead, and scheduling splits at the loop end so loops are seamless. Edits during playback re-anchor at the current position.
- **Export.** *Export WAV* renders the arrangement offline through the same graph, with a safety limiter and a −0.3 dBFS ceiling, as a 24-bit file. *Bounce track* renders the selected track dry onto a new audio track.

**Instruments (Module 4)**

- **PolySynth.**
  - Two oscillators (sine / triangle / saw / square, octave, semitone, fine, level), FM from osc 2 to osc 1, a sub oscillator and noise.
  - Unison of 1–7 voices with detune and stereo spread.
  - Filter: LP / BP / HP at 12 or 24 dB, with key tracking and an ADSR.
  - Amp ADSR, and an LFO that can target pitch, cutoff, amp or pan.
  - Mono legato with glide, or up to 32-voice polyphony (oldest voice stolen first, released voices before held ones).
  - Drive and stereo chorus.
  - 9 factory presets.
- **Drum sampler.**
  - 16 pads laid out bottom-up like an MPC, and they flash when hit. The built-in 16-piece analog kit is synthesized on first use, so no sample files are needed.
  - Per pad: level, pan, pitch (±24 st), decay, low-pass filter, reverse, mute and choke groups (the open and closed hats choke each other).
  - Drop a file on a pad to load it. *Slice file to pads…* and *Slice Decomposer stem…* find the hits in a loop or stem and spread them over the pads.
- **Step sequencer.** 16 or 32 steps per pad. Shift-click places an accent, and you can drag to paint. Swing is adjustable, and the tempo is shared with the DAW. *Send to DAW* makes a drum track with 4 bars of the pattern. *Bounce to DJ sampler* renders the loop onto a DJ sampler slot. *To library* and *WAV* are also available.
- **Playing it.** The on-screen piano, USB MIDI keyboards (the DDJ controllers are ignored here) or the computer keyboard: A–; are the white keys and W E T Y U O P the black keys, Z / X change octave and C / V change velocity.

## Piano & Keys studio (Instruments → Piano & Keys)

**Input.** USB MIDI keyboards, and Bluetooth MIDI once the OS has paired them (macOS: Audio MIDI Setup → Bluetooth; Windows: pair it in Settings, then it appears as a MIDI port).
- **Routing.** Device (All devices or one keyboard) and channel (omni or 1–16).
- **Velocity curves.** Soft, Linear, Hard and Fixed, with a curve preview.
- **Feedback and panic.** A MIDI activity LED, a live pedal / mod / expression / bend readout, and **PANIC** (all notes off, pedal up, controllers reset).
- **Controllers.** Sustain pedal (CC 64), mod wheel (CC 1), expression (CC 11), pitch bend and All Notes Off (CC 123 / 120).
- **Timing.** *Direct* plays each note the moment it arrives (lowest latency). *Stable* schedules notes at their MIDI timestamps plus one constant, self-adjusting latency, so there is no jitter.
- **Audio buffer.** Lowest, 5, 10 or 20 ms, Balanced or Safe; applied on restart. The measured output latency is shown.
- **Monitoring.** *This tab*, *Always* (play the keys from any workspace, e.g. over the decks) or *Off*.
- **On screen.** A 5-octave keyboard, the computer keys and a hold-to-sustain pedal button.
- **Isolation.** The DDJ controllers are never treated as keyboards.

**Sound.** 15 presets in three groups:
- *Acoustic:* Concert Grand, Felt Upright, Bright Studio, Honky-Tonk, Prepared.
- *Electric:* Suitcase Rhodes, Stage EP, Tremolo Wurly, FM DX Bell Keys, Clavi Pluck.
- *Modern:* Tape Lo-Fi, Ambient Shimmer, Glass Keys, Sub-Layered Club, Synth-Pad Layered.

How the engine works:
- **Playable at once.** Every preset plays immediately: the procedural models render multisample zones (every 3 semitones, soft and hard layers) in a background worker, middle register first.
- **Acoustic model.** Inharmonic partials, 1–3 detuned strings with two-stage decay, the hammer spectrum and strike position, attack noise and body.
- **Your own samples.** *Load multisamples…* takes WAVs named with their note (`Grand C4 mf.wav`, `Rhodes_A#2_v8.wav`, `060.wav`). If a set's files are missing, the procedural model plays instead.
- **Articulations.** Hammer thump, key-off noise, sympathetic resonance (the output convolved with every string), damper resonance and a pedal noise while CC 64 is down, stereo width (keyboard image), tone and dynamic range. Top-octave notes have no dampers, as on a real piano.
- **Layers.** Layer B is a second model or a PolySynth patch (pad, sub), with an A/B blend. Each layer has transpose, tune, level, release, attack and velocity sensitivity. The mod wheel goes to vibrato, tone or blend.
- **Loudness.** Preset levels are matched to within about 7 dB.

**Piano FX.** A reorderable chain (drag or ▲▼, ⏻ bypass, parameters per slot) using the same `AudioEffectNode` contract as the mixer inserts. These effects are available on every mixer strip too.
- **Tape Saturation** — drive, warmth, wow drift rate and depth, flutter, hiss, wet/dry.
- **Spring / Plate / Hall** — decay, pre-delay, an octave-up *shimmer* feedback path, damping, wet/dry.
- **Chorus / Phaser / Ensemble** — rate, depth, 2–12 stages, feedback, stereo spread.
- **Tape Delay** — divisions locked to the master clock, feedback, high-cut, ping-pong.
- **Auto-Wah / Env Filter** — LP / wah / HP, up or down, sensitivity, range, resonance, response.
- **Tremolo / Auto-pan** — free or synced to the clock, sine / triangle / square, tremolo ↔ auto-pan.
- **Transient / Tilt / Comp** — attack and sustain shaping, ±6 dB tilt at 800 Hz, compressor and make-up.

One-click chains: *Late-Night Felt*, *Neo-Soul Rhodes*, *Warehouse Chord Stab*, *Cinematic Shimmer* and *Dubby Tape Echo*. *Save chain as preset…* saves your own chains (✕ deletes them); they are kept on this machine and in the project. *Lock FX* keeps the chain when you switch sounds.

**Capture and bounce.**
- **Rec MIDI.** Starts the DAW if needed and records onto a Keys track (created with the current patch and FX). The sustain pedal is baked into note lengths. *Quantize* moves note starts to the grid and keeps the lengths. *Overdub* merges into the clip under the take and extends it to whole bars.
- **Rec audio.** Records the post-FX keys output, sample-accurate, as a DAW audio clip at the beat it started.
- **Bounce to WAV.** Renders the last take, or the selected DAW clips on Keys tracks, offline through the patch and FX. It is exactly the loop length, or with a 4 s tail. The WAV goes straight into the open project's `audio/` folder (content-addressed) and the library.
- **Quick sends.** → DAW track, → DJ sampler slot, → deck, Download.
- **DAW Keys tracks.** They play the same engine, and also respond to the pedal, bend and wheels when armed or selected. *Edit in Keys studio* / *Take sound from Keys studio* move a patch between the two. **+ Keys** in the track list adds one.

**Saved in project.json** (under `keys`): patch, Piano FX chain, preset ids, Lock FX, user FX presets, monitoring, capture and bounce settings, and the capture track. Multisample sets in use are stored under `sampleSets`, and their WAVs go in `audio/` like all other audio. Keys tracks store their patch in the track's instrument, and their FX as the strip's inserts. Older projects open with the default Keys state.

### Keys test guide

1. **Plug in a keyboard.**
   - Connect a USB (or paired Bluetooth) MIDI keyboard and open **Instruments → Piano & Keys**.
   - It appears under *Device*, and the green LED flashes as you play. Choose it, or keep *All devices*.
   - Pick *Soft* if you play lightly. Try *Stable* timing if you hear flamming in fast runs.
2. **Hold sustain.**
   - Play a chord, press the pedal and lift your hands: the chord keeps ringing, the *PEDAL* readout shows *SUSTAIN*, and you hear the damper-resonance swell.
   - Lift the pedal and the notes damp. A pedal that sends the opposite polarity reads as inverted; use the on-screen *SUSTAIN* button to compare.
   - *PANIC* silences everything.
3. **Switch presets.**
   - Click through the 15 sounds; *Rendering zones n/60* shows the background render, and every note plays at once regardless.
   - Click *Neo-Soul Rhodes* or another FX chain. Turn on *Lock FX* and change sound: the chain stays.
   - Save a chain with *Save chain as preset…*, and delete it with ✕.
4. **Bounce a WAV loop.**
   - Save the project (Ctrl/⌘+S). Press *Rec MIDI*, play a bar or two (with pedal), and press *Stop*. A Keys track with a *Keys take* clip appears in Arrange.
   - Back in the studio, choose *Last take*, leave *Tail* off, and press *Bounce to WAV*. A file appears in the project's `audio/` folder, exactly the loop length.
   - Press *→ Sampler* (pick a slot) and trigger it from the DJ Decks screen, or *→ Deck* to load it on a deck.
   - Reopen the project: patch, FX chain and user presets come back.

Automated: `tests/keys.test.ts` covers model rendering (finite, tuned, normalized, brighter when hard, honky-tonk beating), resonance IR, velocity gain, presets, keys FX definitions and impulses, MIDI parsing, curves, the jitter buffer, multisample naming and picking, sustain baking, quantize and overdub.

## Projects, master clock and FX rack

**Projects.** A project is a folder:

```
My Set/
  project.json   DAW tracks, clips (position, trim, fades, gain), mixer + insert FX chains, instrument tracks,
                 library, DJ decks (track, hot cues, cue, loop, tempo, key lock / shift, stem states), DJ mixer,
                 DJ sampler, Instruments rack (synth, kit, pattern), user drum samples, master clock
  audio/         every referenced audio buffer as a 32-bit float .wav, named <sha256-16>-<name>.wav
```

- **Header.** The project name sits next to the logo, with `*` while there are unsaved changes. The menu has Save (Ctrl/⌘+S), Save As… (Ctrl/⌘+Shift+S), Open… (Ctrl/⌘+O) and Recent.
- **Saving.** Audio is content-addressed, so identical audio is stored once, and re-saving writes only audio the folder doesn't have yet. `project.json` is written last and atomically (temp file + rename), and audio that is no longer referenced is removed. Only files matching the asset pattern are ever deleted.
- **Opening.** Playback is stopped first (DAW, rack, decks, sampler). The audio is decoded at its original sample rate, then the library, arrangement, instruments, DJ mixer and decks are restored (waveforms are recomputed). A progress overlay appears if this takes more than 100 ms.
- **Closing.** The desktop app asks Save / Don't Save / Cancel when the window closes with unsaved changes. The browser build uses the leave-page prompt, and saves through the File System Access API in Chromium.

**Master clock.** The clock panel in the header (visible from every workspace) shows the mode, the source, BPM, bar.beat, beat LEDs and how many decks are synced.

- **DAW** — the DAW tempo is the master. Synced decks follow it and phase-align to the DAW beat on play and seek.
- **Deck** (Auto, or a fixed Deck 1–4) — the master deck's effective tempo (tempo fader, pitch bend, sync) drives the DAW BPM, the step sequencer and tempo-synced FX. Starting the DAW waits for the master deck's next beat. Changing the DAW BPM moves the master deck. DAW audio clips are not time-stretched.
- **Free** — DAW and decks run independently.

**FX rack.** Each mixer channel has an ordered insert chain after EQ and compressor (before pan and fader). Click **FX** in the strip header to expand it.

- *+ Add FX* adds an effect. Reorder with ▲▼ or by dragging, ⏻ bypasses (a 12 ms crossfade, no clicks), ✕ removes, and clicking a name shows its parameters.
- Effects: **Reverb** (decay, pre-delay, damping, width, wet/dry), **Tape/Sync Delay** (free ms or a beat division synced to the clock, feedback, high-cut, ping-pong, wow, wet/dry), **Multimode Filter** (LP/HP/BP/Notch, cutoff, resonance, 12/24 dB, wet/dry), **Saturation** (tape/tube/hard, drive, tone, output trim, wet/dry), **Chorus** (rate, depth, feedback, wet/dry).
- Edits are undoable, chains are saved in project.json, and they render identically in *Export WAV*. Removed effects are disconnected and their oscillators stopped.

### Verification checklist

1. **Full save / reopen.**
   - Import a track and load it on deck 1. Set two hot cues, move the tempo fader and turn on key lock.
   - In Arrange, drop the track on a lane, move, trim, fade and set gain on the clip, and add a synth track with a MIDI clip.
   - In Instruments, change the pattern.
   - The header shows `Untitled *`. Press Ctrl/⌘+S, choose a folder, and check that it contains `project.json` plus `audio/<hash>-<name>.wav`.
   - Change several things, then Open… the folder (confirm discarding). Everything above comes back, and the name shows without `*`.
   - Save again without changes: no new files appear in `audio/`.
2. **Close guard.** Make a change and close the window. Choose *Cancel* (the window stays), then *Save* (it saves and closes).
3. **Deck drives the DAW.**
   - Set the clock panel to **Deck / Auto** and play deck 1.
   - Drag its tempo fader: the header BPM and the DAW BPM field follow live, and the drum sequencer and a synced delay speed up with it.
   - Type a BPM into the DAW: the deck's tempo moves to it.
   - Switch to **DAW** and press SYNC on a deck: it follows the DAW BPM. **Free** unlinks both.
4. **FX rack.**
   - In Arrange → Mixer, expand **FX** on a track and add Delay, Reverb and Filter.
   - Reorder by dragging, bypass the delay, and change filter cutoff and mix. Ctrl/⌘+Z undoes each step.
   - Save, reopen, and check that the chain order, bypass states and parameter values are identical. *Export WAV* includes the FX.

Automated: `npm test` covers the chain helpers, effect DSP helpers, clock modes, the WAV codec round trip and project folders. In a dev build, `?storage=memory` keeps projects in memory so browser automation can save and reopen without native dialogs.

### Stem Decomposer screen

Pick a model (Demucs, BS-RoFormer or Mel-Band RoFormer, each marked if its checkpoint still needs downloading) and the optional lead/backing and drum-kit splits, a quality level (Demucs shifts) and an output format. The progress bar is split into the job's stages, each as wide as its share of the work. It shows the running stage, ETA, speed and device, any checkpoint download, and an *estimated* tag when a model is silent. Progress arrives over the all-jobs WebSocket; if that's unavailable the app polls once a second and says so. When the job finishes its stems open below the mix with solo, mute, phase and gain controls. From there you can send them to the DAW, load them onto an FLX10 deck, or export them. The *Separations* list on the right holds queued, running and earlier jobs: drop several files to queue them, click a finished one to reopen it, and hover a job to cancel it, delete it or show its files.

### DJ Decks screen

The waveforms sit at the top and stay pinned while you scroll. The controller is drawn below them in its hardware arrangement: loop section on top, jog with the tempo slider on its right, pad mode buttons and pads at the bottom, and SHIFT / CUE / PLAY in the left column. The mixer is in the centre and Beat FX is top right. It scales to fit the window, and the FLX10 view has DECK 1/3 and 2/4 layer buttons and the on-jog display. When a controller is connected, pressing a real button shows it pressed on screen, and hovering any button shows its MIDI address. To load a track, drag a library row onto a deck or its waveform, double-click it to fill a free deck, or use BROWSE + LOAD.

### MIDI hardware

Plug in the controller. A port whose name matches `DDJ-FLX4` or `DDJ-FLX10` is detected and attached automatically. Every control goes through the same router as the on-screen UI (`store/controlRouter.ts`). The controller then mirrors the engine: LEDs, pad colours, level meters and, on the FLX10, the jog displays.

**Mapping provenance**

| Controller | Source | Bindings |
| --- | --- | --- |
| DDJ-FLX4 | Pioneer DJ / AlphaTheta *DDJ-FLX4 List of MIDI messages* (Ver 1.0). It was parsed into `tests/fixtures/ddj-flx4-midi-list.json`, and a test checks that every MIDI-IN in that list is bound, that nothing is invented, and that LEDs exist exactly where the list has MIDI-OUT. | 377, all `vendor list` |
| DDJ-FLX10 | The official list as transcribed by two independent projects (openwave-studio/opendj and alex-foster-personal/opendj), cross-checked against a Mixxx FLX10 mapping that was tested on the hardware. | 386 `list + HW`, 542 `list`, 32 `list (1 source)` |

The MIDI map panel (**DJ Decks → MIDI map**) shows the source of every binding. **Monitor** shows raw incoming MIDI and flags unmapped messages. *Learn* re-addresses a control; its LED moves with it.

**SHIFT.** The FLX4/FLX10 apply SHIFT in firmware: shifted controls send their own notes, and shifted pads arrive on the next MIDI channel. The app uses the hardware labels: SHIFT+PLAY stutter, SHIFT+CUE back to start, SHIFT+IN/OUT halve/double, SHIFT+CUE/LOOP CALL ±1-beat jump, SHIFT+channel CUE tap tempo, SHIFT+LOAD instant double, SHIFT+SYNC tempo range, SHIFT+SMART CFX/FADER cycle CFX / crossfader curve, SHIFT+browse 8 rows.

**Hardware-mixed controls.** On both controllers, mic level and EQ, booth level, and on the FLX4 master and headphone level act on the controller's own audio interface. They are shown in the UI but not applied a second time in software.

**Outputs.** On the FLX4 the level meters use the vendor colour bands, the "track loaded" illumination is driven, and vinyl mode is reported. On the FLX10 the pads are lit in RGB. Its jog displays receive the playhead, cue marker, BPM, tempo %, remaining time, key and key shift, plus the MASTER/SYNC/KEY LOCK indicators, all over MIDI channel 16. Only the waveform bitmap needs Pioneer's HID protocol, and it is not sent. With *Headphones → outputs 3/4* the cue mix uses the controller's channels 3/4 (multichannel output).

**Known gaps.** The FLX10 SLICER and FREEZE pad layers are not mapped. The DECK 3/4 layer buttons disagree between sources, so the layer is inferred from the incoming MIDI channel. The FLX10 vendor PDF could not be downloaded here, so FLX10 bindings labelled `list` / `list (1 source)` should be confirmed on hardware with Monitor.

---

## Security model

The renderer is sandboxed with `contextIsolation`, no Node, and a strict CSP. It can read only the files the user opened or dropped, and can write only to locations chosen in a save or folder dialog, or to the app workspace. A project folder becomes writable only once it was chosen in Save As / Open (or is on the recent list). Asset file names are checked against the content-addressed pattern, so a renderer can't write or delete outside `audio/`. The stem server listens on `127.0.0.1` only.
