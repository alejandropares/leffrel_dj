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
  ipcHandlers.ts           File dialogs, read/write, stem export, backend status/restart
  fileAccess.ts            Allow-list: the renderer can only touch files the user picked or dropped
  pythonBackend.ts         Spawns uvicorn on a free loopback port, health-checks, streams logs
shared/ipc.ts              IPC channel names + LeffrelBridge interface (used by both sides)
src/                       React renderer
  engine/
    AudioEngine.ts         Singleton: AudioContext, worklets, 4 decks + mixer, master bus/limiter/meters,
                           Beat FX, headphone cue, sampler, master clock, Web MIDI manager, sync loop
    worklets/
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
    MasterClock.ts         Global BPM / beat clock (follows the master deck or runs freely)
    CueOutput.ts           Headphone mix routed to a second audio device (setSinkId)
    analysis/              Web Worker: 3-band RGB waveform + BPM / beatgrid detection
    wav.ts                 16/24/32-bit float WAV encoder
  studio/                  DAW + instruments engine (runs live and in OfflineAudioContext)
    model.ts               Beat-based project model, clip split/trim, playback event collection (pure)
    graph.ts               ProjectGraph: channel strips, instruments, returns, master; schedules events
    mixer.ts               ChannelStrip (3-band EQ, compressor, pan, fader, sends), reverb + delay returns
    StudioEngine.ts        Realtime transport: lookahead scheduler, loop, metronome, monitoring, MIDI record
    render.ts              Offline mixdown / bounce with the same graph
    synth/                 PolySynth, VoiceAllocator, parameters, factory presets
    drums/                 DrumSampler, synthesized default kit + sample bank, step patterns, transient slicer
    NoteInput.ts           USB MIDI keyboards + computer keyboard as a piano
    Rack.ts                The Instruments workspace's live synth / drums and step sequencer
  midi/
    MidiControllerManager.ts  Web MIDI: auto-detect, 7/14-bit + relative decoding, deduplicated output, MIDI learn
    ControllerFeedback.ts     State → LEDs, RGB pads, level meters, FLX10 jog displays (pure functions, 30 Hz)
    profiles/ddjFlx4.ts       DDJ-FLX4: every MIDI-IN of the vendor list (377 bindings)
    profiles/ddjFlx10.ts      DDJ-FLX10: 4 decks, 960 bindings, each labelled with its source
  store/
    controlRouter.ts       The one place where UI and hardware events change the engine; LED feedback
    djStore / libraryStore / decomposerStore / dawStore / appStore (zustand)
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

The renderer is sandboxed with `contextIsolation`, no Node, and a strict CSP. It can read only the files the user opened or dropped, and can write only to locations chosen in a save or folder dialog, or to the app workspace. The stem server listens on `127.0.0.1` only.
