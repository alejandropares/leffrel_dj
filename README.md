# Leffrel DJ

A cross-platform desktop studio for music production, AI stem separation and live DJ mixing. It is built with **Electron + React (TypeScript) + Tailwind CSS** and a local **Python FastAPI** server for AI inference (Demucs / RoFormer).

One audio engine, one master clock and one asset library are shared by four workspaces:

| Workspace | Status (phase 1) |
| --- | --- |
| **DJ Decks** — Pioneer DDJ-FLX4 / DDJ-FLX10 virtual controllers + Web MIDI hardware | ✅ Working |
| **Stem Decomposer** — Demucs htdemucs_6s, BS-RoFormer, Mel-Band RoFormer, lead/backing vocals, drum kit split | ✅ Working |
| **Arrange (DAW)** — receives aligned stems from the Decomposer (volume / mute / solo, synced playback) | 🟡 First slice; editing, MIDI, insert FX, project save and export come in phase 2 |
| **Instruments** — synth, drum machine, piano roll, bounce | ⏳ Phase 3 |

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
      deck-player.worklet.ts  Stem playback: per-stem gain/phase, rate, scratch, pitch bend, loops, key lock
      wsola.ts                WSOLA time-stretcher used for key lock (tempo change without pitch change)
      peak-meter.worklet.ts   Sample-peak / RMS meter
      protocol.ts             Main-thread ↔ worklet message types
    Deck.ts                CDJ-style cue, hot cues, quantised loops, beat jump, tempo/sync, jog, Part ISO
    MixerChannel.ts        Trim → 3-band EQ → Smart bass → Sound Color FX → fader → crossfader (+ cue, meter)
    fx/ColorFx.ts          Space, Dub Echo, Sweep, Noise, Crush, Filter, Smart CFX
    fx/BeatFx.ts           Tempo-synced Delay, Echo, Ping-Pong, Reverb, Flanger, Phaser
    MasterClock.ts         Global BPM / beat clock (follows the master deck or runs freely)
    CueOutput.ts           Headphone mix routed to a second audio device (setSinkId)
    analysis/              Web Worker: 3-band RGB waveform + BPM / beatgrid detection
    wav.ts                 16/24/32-bit float WAV encoder
  midi/
    MidiControllerManager.ts  Web MIDI: auto-detect, 7/14-bit + relative decoding, LED feedback, MIDI learn
    profiles/ddjFlx4.ts       DDJ-FLX4 map
    profiles/ddjFlx10.ts      DDJ-FLX10 map (4 decks, Part ISO stem buttons)
  store/
    controlRouter.ts       The one place where UI and hardware events change the engine; LED feedback
    djStore / libraryStore / decomposerStore / dawStore / appStore (zustand)
  services/                Backend client (REST + SSE), audio import
  components/              Workspace switcher, DJ controllers, Decomposer, Arrange, shared controls
backend/
  separator_service.py     FastAPI stem server (see below)
  requirements.txt         Runtime deps (PyTorch is installed by the setup script)
  tests/                   pytest suite (models replaced by deterministic test doubles)
scripts/                   setup-backend.mjs, run-backend.mjs
tests/                     Vitest suites for the worklet DSP, analysis, mixer curves, WAV, MIDI
```

---

## Stem server API (`backend/separator_service.py`)

| Method | Path | |
| --- | --- | --- |
| GET | `/health` | Status, device (`cuda` / `mps` / `cpu`), installed engines |
| GET | `/models` | Engines and model checkpoints |
| POST | `/jobs` | `{ path, engine, split_vocals, split_drums, output_format, shifts }` — separates a local file |
| POST | `/jobs/upload` | Same, multipart upload (browser mode) |
| GET | `/jobs/{id}` | Snapshot |
| GET | `/jobs/{id}/events` | **Server-Sent Events** progress stream |
| WS | `/ws/jobs/{id}` | **WebSocket** progress stream |
| DELETE | `/jobs/{id}` | Cancel |
| GET | `/jobs/{id}/stems/{name}` | Download a stem WAV |

**Pipeline**

- `demucs`: htdemucs_6s on the full mix → vocals, drums, bass, guitar, piano, other. The mix is processed in 40 s chunks with 2 s crossfades, so progress is real and memory stays bounded.
- `bs_roformer` / `mel_roformer`: RoFormer isolates the vocals (the best vocal quality). The instrumental is the exact complement (mix − vocals), and htdemucs_6s then splits it.
- `split_vocals`: a karaoke Mel-Band RoFormer splits the vocals into `vocals_lead` + `vocals_backing`.
- `split_drums`: MDX23C DrumSep splits the drums into `kick`, `snare`, `toms` and `hihat_cymbals`. Hats and cymbals are taken as the residual, so the kit sums exactly back to the drum stem.

Every stem is resampled to 44.1 kHz, padded or trimmed to the mix length, and written as 16/24-bit or 32-bit float WAV, so the stems stay phase-aligned. Jobs run one at a time on a worker thread. CUDA is used first, then Apple MPS, then CPU (`LEFFREL_DEVICE` forces one). Checkpoint names can be overridden with `LEFFREL_BS_ROFORMER`, `LEFFREL_MEL_ROFORMER`, `LEFFREL_KARAOKE`, `LEFFREL_DRUMSEP` and `LEFFREL_DEMUCS_MODEL`.

---

## DJ engine notes

- **Signal path per deck:** AudioWorklet deck player (up to 16 stems) → trim → EQ (low 220 Hz shelf / mid 1 kHz bell / high 3.8 kHz shelf; −26 dB…+6 dB on the FLX4, near-full kill on the FLX10) → Sound Color FX → channel fader → constant-power crossfader → master → safety limiter.
- **Key lock** uses a WSOLA time-stretcher inside the worklet. The tests check that a 440 Hz tone at +25 % tempo stays at 440 Hz.
- **Waveforms** are frequency-coloured (red = bass, green = mids, blue = highs, blended additively) and drawn every animation frame. They include beatgrid, hot cue, memory cue and loop overlays.
- **BPM / beatgrid:** an onset envelope + autocorrelation gives a first estimate; a fine tempo comb across the whole track refines it. The tests require ≤ 0.1 BPM error on synthetic material.
- **Sync** matches tempo (with half/double-time folding) and snaps the beat phase on press, then follows the master's tempo.
- **Headphone cue:** pick an output device in the mixer. The cue/master blend plays through it via `setSinkId`.

### MIDI hardware

Plug in the controller. A port whose name matches `DDJ-FLX4` or `DDJ-FLX10` is detected and attached automatically. Every control goes through the same router as the on-screen UI, and LEDs (play, cue, sync, loops, pad modes, hot cues, sampler, Part ISO, Beat FX, Smart CFX/Fader) follow the engine state.

> **Mapping provenance:** the core **DDJ-FLX4** addresses (transport, loop, jog, tempo, mixer, crossfader, pads on channels 7/9, pad modes, Beat FX, browse/load) were cross-checked against the Mixxx DDJ-FLX4 mapping. A few are marked *unverified* in the MIDI map panel: headphone CUE, Smart CFX, Smart Fader, browse push, shifted pad layers and jog search. The **DDJ-FLX10** map follows the shared Pioneer DDJ layout but **has not been checked on real FLX10 hardware**. If a control doesn't respond, open **DJ Decks → MIDI map & learn**, click *Learn* and move the control; the new address is saved. The FLX10's on-jog displays use a proprietary protocol, so they are drawn on screen only.

---

## Security model

The renderer is sandboxed with `contextIsolation`, no Node, and a strict CSP. It can read only the files the user opened or dropped, and can write only to locations chosen in a save or folder dialog, or to the app workspace. The stem server listens on `127.0.0.1` only.
