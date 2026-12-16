"""
Leffrel DJ — local AI stem separation server.

FastAPI service that splits a track into phase-aligned, sample-accurate
stems with Demucs (htdemucs_6s) and/or BS-RoFormer / Mel-Band RoFormer
(through `audio-separator`), on CUDA, Apple MPS or CPU.

Progress is real: the models' own tqdm progress bars (inference chunks and
checkpoint downloads) are captured per worker thread and mapped onto a
weighted list of stages. When a model reports nothing, the stage advances on
a time estimate and is flagged `estimated`. Snapshots carry stage statuses,
elapsed time, ETA and speed, and are streamed over Server-Sent Events, a
per-job WebSocket and an all-jobs WebSocket feed.

Finished separations are cached by content hash + options and survive
restarts (a manifest.json per job), so the same track is never separated
twice unless asked to.

Run standalone:  uvicorn separator_service:app --port 8765
The Electron app spawns it automatically on a free loopback port.
"""

from __future__ import annotations

import asyncio
import contextlib
import hashlib
import json
import logging
import os
import re
import shutil
import threading
import time
import uuid
from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path
from typing import Any, Callable, Literal, Optional, Protocol

import numpy as np
import soundfile as sf
from fastapi import FastAPI, File, Form, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field

__version__ = "0.2.0"
log = logging.getLogger("leffrel.separator")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

WORKSPACE = Path(os.environ.get("LEFFREL_WORKSPACE", Path(__file__).parent / "workspace")).resolve()
MODELS_DIR = Path(os.environ.get("LEFFREL_MODELS", WORKSPACE / "models")).resolve()
TARGET_SR = 44100  # Demucs and the RoFormer checkpoints are trained at 44.1 kHz
ALLOWED_SUFFIXES = {".wav", ".flac", ".mp3", ".aif", ".aiff", ".ogg", ".m4a"}

# audio-separator checkpoints (downloaded on first use into MODELS_DIR).
MODEL_FILES = {
    "bs_roformer": os.environ.get("LEFFREL_BS_ROFORMER", "model_bs_roformer_ep_317_sdr_12.9755.ckpt"),
    "mel_roformer": os.environ.get("LEFFREL_MEL_ROFORMER", "model_mel_band_roformer_ep_3005_sdr_11.4360.ckpt"),
    "karaoke": os.environ.get("LEFFREL_KARAOKE", "mel_band_roformer_karaoke_aufr33_viperx_sdr_10.1956.ckpt"),
    "drumsep": os.environ.get("LEFFREL_DRUMSEP", "MDX23C-DrumSep-aufr33-jarredou.ckpt"),
}
DEMUCS_MODEL = os.environ.get("LEFFREL_DEMUCS_MODEL", "htdemucs_6s")


# --------------------------------------------------------------------------- device


@dataclass
class DeviceInfo:
    device: str  # "cuda" | "mps" | "cpu" | "unavailable"
    torch_version: Optional[str]
    detail: str


_device_cache: Optional[DeviceInfo] = None


def detect_device() -> DeviceInfo:
    """Prefers CUDA, then Apple MPS, then CPU. Cached after the first call."""
    global _device_cache
    if _device_cache is not None:
        return _device_cache
    forced = os.environ.get("LEFFREL_DEVICE")
    try:
        import torch
    except ImportError:
        _device_cache = DeviceInfo("unavailable", None, "PyTorch is not installed — run `npm run backend:setup`.")
        return _device_cache
    if forced:
        _device_cache = DeviceInfo(forced, torch.__version__, f"Forced by LEFFREL_DEVICE={forced}")
    elif torch.cuda.is_available():
        _device_cache = DeviceInfo("cuda", torch.__version__, torch.cuda.get_device_name(0))
    elif getattr(torch.backends, "mps", None) is not None and torch.backends.mps.is_available():
        _device_cache = DeviceInfo("mps", torch.__version__, "Apple Metal (MPS)")
    else:
        _device_cache = DeviceInfo("cpu", torch.__version__, f"CPU ({os.cpu_count()} threads)")
    return _device_cache


def module_available(name: str) -> bool:
    import importlib.util

    return importlib.util.find_spec(name) is not None


# --------------------------------------------------------------------------- audio io


def read_audio(path: Path) -> tuple[np.ndarray, int]:
    """Reads audio as float32 (channels, samples). WAV/FLAC/AIFF/OGG via libsndfile; MP3/M4A via torchaudio fallback."""
    try:
        data, sr = sf.read(str(path), dtype="float32", always_2d=True)
        return np.ascontiguousarray(data.T), int(sr)
    except Exception as sf_error:  # noqa: BLE001 - try the next decoder
        try:
            import torchaudio

            wav, sr = torchaudio.load(str(path))
            return wav.numpy().astype(np.float32), int(sr)
        except Exception as ta_error:  # noqa: BLE001
            raise ValueError(f"Could not decode {path.name}: {sf_error}; {ta_error}") from ta_error


def to_stereo(audio: np.ndarray) -> np.ndarray:
    if audio.shape[0] == 1:
        return np.repeat(audio, 2, axis=0)
    if audio.shape[0] > 2:
        return audio[:2]
    return audio


def resample(audio: np.ndarray, sr_from: int, sr_to: int) -> np.ndarray:
    if sr_from == sr_to:
        return audio
    import torch
    import torchaudio.functional as AF

    return AF.resample(torch.from_numpy(audio), sr_from, sr_to).numpy()


def fit_length(audio: np.ndarray, length: int) -> np.ndarray:
    """Pads or trims to an exact sample count so every stem stays phase-aligned with the mix."""
    if audio.shape[1] == length:
        return audio
    if audio.shape[1] > length:
        return audio[:, :length]
    return np.pad(audio, ((0, 0), (0, length - audio.shape[1])))


OutputFormat = Literal["wav24", "wav32f", "wav16"]
SUBTYPES: dict[str, str] = {"wav24": "PCM_24", "wav32f": "FLOAT", "wav16": "PCM_16"}


def write_stem(path: Path, audio: np.ndarray, sr: int, fmt: OutputFormat) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(path), audio.T, sr, subtype=SUBTYPES[fmt])



# --------------------------------------------------------------------------- progress capture


class TqdmCapture:
    """
    Routes tqdm progress bars created on a given thread to a callback, so the
    models' own progress (Demucs splits, RoFormer chunks, checkpoint
    downloads) drives the job's progress bar. tqdm is patched once; bars on
    threads without a route behave exactly as before.
    """

    def __init__(self) -> None:
        self._routes: dict[int, Callable[[float, str, str], None]] = {}
        self._installed = False
        self._lock = threading.Lock()

    def _install(self) -> None:
        with self._lock:
            if self._installed:
                return
            try:
                import tqdm.std as tqdm_std
            except ImportError:  # tqdm ships with demucs / audio-separator; nothing to capture without it
                self._installed = True
                return
            original = tqdm_std.tqdm.update
            routes = self._routes

            def update(bar, n=1):  # type: ignore[no-untyped-def]
                result = original(bar, n)
                callback = routes.get(threading.get_ident())
                total = getattr(bar, "total", None)
                if callback is not None and total:
                    try:
                        callback(min(1.0, bar.n / total), str(getattr(bar, "unit", "it")), str(getattr(bar, "desc", "") or ""))
                    except Cancelled:
                        raise
                    except Exception:  # noqa: BLE001 - progress must never break inference
                        log.debug("progress callback failed", exc_info=True)
                return result

            tqdm_std.tqdm.update = update  # type: ignore[method-assign]
            self._installed = True

    @contextlib.contextmanager
    def route(self, callback: Callable[[float, str, str], None]):
        """While active, tqdm bars on this thread report (fraction, unit, description) to `callback`."""
        self._install()
        ident = threading.get_ident()
        previous = self._routes.get(ident)
        self._routes[ident] = callback
        try:
            yield
        finally:
            if previous is None:
                self._routes.pop(ident, None)
            else:
                self._routes[ident] = previous


TQDM = TqdmCapture()


def is_download(unit: str) -> bool:
    return unit in ("B", "iB", "KB", "MB")


# --------------------------------------------------------------------------- jobs


class JobStatus(str, Enum):
    queued = "queued"
    running = "running"
    done = "done"
    error = "error"
    cancelled = "cancelled"


TERMINAL = (JobStatus.done, JobStatus.error, JobStatus.cancelled)


class SeparationEngine(str, Enum):
    demucs = "demucs"
    bs_roformer = "bs_roformer"
    mel_roformer = "mel_roformer"


ENGINE_LABELS = {
    SeparationEngine.demucs: "Demucs htdemucs_6s",
    SeparationEngine.bs_roformer: "BS-RoFormer + Demucs",
    SeparationEngine.mel_roformer: "Mel-Band RoFormer + Demucs",
}


class JobRequest(BaseModel):
    path: str = Field(description="Absolute path of the audio file on this machine")
    engine: SeparationEngine = SeparationEngine.demucs
    split_vocals: bool = Field(False, description="Split vocals into lead and backing")
    split_drums: bool = Field(False, description="Split drums into kick, snare, toms, hi-hat/cymbals")
    output_format: OutputFormat = "wav24"
    shifts: int = Field(1, ge=0, le=10, description="Demucs random-shift passes (quality vs speed)")
    force: bool = Field(False, description="Separate again even if a cached result exists")

    def options(self) -> dict[str, Any]:
        return {
            "engine": self.engine.value,
            "split_vocals": self.split_vocals,
            "split_drums": self.split_drums,
            "output_format": self.output_format,
            "shifts": self.shifts,
        }


class Cancelled(Exception):
    pass


@dataclass
class Stage:
    id: str
    label: str
    weight: float
    #: Expected processing time in seconds per second of audio on CPU (time estimate when a model reports nothing).
    cpu_rtf: float = 0.0


class StageState(str, Enum):
    pending = "pending"
    running = "running"
    done = "done"


# GPUs and Apple Silicon run the networks roughly this much faster than CPU (rough, for time estimates only).
DEVICE_SPEEDUP = {"cuda": 12.0, "mps": 4.0, "cpu": 1.0}


class ProgressTracker:
    """
    Maps per-stage progress onto one monotonic 0..1 value, keeps stage
    statuses, and estimates progress for stages that report nothing.
    """

    def __init__(self, stages: list[Stage], audio_seconds: float, device: str, on_change: Callable[[], None]) -> None:
        self.stages = stages
        self.audio_seconds = audio_seconds
        self.speedup = DEVICE_SPEEDUP.get(device, 1.0)
        self.on_change = on_change
        self.state = {s.id: StageState.pending for s in stages}
        self.fraction = {s.id: 0.0 for s in stages}
        self.current: Optional[str] = None
        self.message = "Queued"
        self.detail: Optional[str] = None
        self.estimated = False
        self._stage_started = time.monotonic()
        self._last_real = time.monotonic()
        offsets = 0.0
        self.offsets: dict[str, float] = {}
        for stage in stages:
            self.offsets[stage.id] = offsets
            offsets += stage.weight
        self._lock = threading.Lock()

    @property
    def progress(self) -> float:
        total = 0.0
        for stage in self.stages:
            if self.state[stage.id] == StageState.done:
                total += stage.weight
            else:
                total += stage.weight * self.fraction[stage.id]
        return min(1.0, total)

    def begin(self, stage_id: str, message: Optional[str] = None) -> None:
        with self._lock:
            if self.current and self.current != stage_id and self.state[self.current] == StageState.running:
                self.state[self.current] = StageState.done
            self.current = stage_id
            self.state[stage_id] = StageState.running
            self.message = message or next(s.label for s in self.stages if s.id == stage_id)
            self.detail = None
            self.estimated = False
            self._stage_started = self._last_real = time.monotonic()
        self.on_change()

    def end(self, stage_id: str) -> None:
        with self._lock:
            self.state[stage_id] = StageState.done
            self.fraction[stage_id] = 1.0
            self.detail = None
            self.estimated = False
        self.on_change()

    def report(self, stage_id: str, fraction: Optional[float], message: Optional[str] = None, detail: Optional[str] = None) -> None:
        with self._lock:
            if fraction is not None:
                self.fraction[stage_id] = max(self.fraction[stage_id], max(0.0, min(1.0, fraction)))
                self._last_real = time.monotonic()
                self.estimated = False
            if message:
                self.message = message
            self.detail = detail
        self.on_change()

    def tick(self) -> None:
        """Advances a silent stage along a time estimate (asymptotically, never past 90 %)."""
        with self._lock:
            stage_id = self.current
            if stage_id is None or self.state[stage_id] != StageState.running:
                return
            stage = next(s for s in self.stages if s.id == stage_id)
            now = time.monotonic()
            if stage.cpu_rtf <= 0 or now - self._last_real < 1.5 or self.detail:
                return
            expected = max(1.0, self.audio_seconds * stage.cpu_rtf / self.speedup)
            elapsed = now - self._stage_started
            estimate = 0.9 * (1 - np.exp(-elapsed / expected * 1.6))
            if estimate > self.fraction[stage_id]:
                self.fraction[stage_id] = float(estimate)
                self.estimated = True
            else:
                return
        self.on_change()

    def stage_fn(self, stage_id: str) -> "StageProgress":
        return StageProgress(self, stage_id)

    def snapshot(self) -> list[dict[str, Any]]:
        return [
            {"id": s.id, "label": s.label, "weight": round(s.weight, 4), "status": self.state[s.id].value, "progress": round(self.fraction[s.id] if self.state[s.id] != StageState.done else 1.0, 4)}
            for s in self.stages
        ]


class StageProgress:
    """The `progress(fraction, message)` callable handed to a model for one stage; `.detail()` sets a sub-status line."""

    def __init__(self, tracker: ProgressTracker, stage_id: str) -> None:
        self.tracker = tracker
        self.stage_id = stage_id

    def __call__(self, fraction: Optional[float], message: Optional[str] = None) -> None:
        self.tracker.report(self.stage_id, fraction, message)

    def detail(self, text: Optional[str]) -> None:
        self.tracker.report(self.stage_id, None, None, text)

    def capture(self, start: float = 0.0, end: float = 1.0, message: Optional[str] = None):
        """Context manager: tqdm bars on this thread drive this stage between `start` and `end`; downloads go to the detail line."""

        def on_bar(fraction: float, unit: str, desc: str) -> None:
            if is_download(unit):
                self.detail(f"Downloading {desc or 'model'} — {fraction * 100:.0f}%")
            else:
                self.tracker.report(self.stage_id, start + (end - start) * fraction, message)

        return TQDM.route(on_bar)


ProgressFn = Callable[..., None]


def emit_detail(progress: ProgressFn, text: Optional[str]) -> None:
    detail = getattr(progress, "detail", None)
    if callable(detail):
        detail(text)


@contextlib.contextmanager
def capture_progress(progress: ProgressFn, start: float, end: float, message: Optional[str] = None):
    capture = getattr(progress, "capture", None)
    if callable(capture):
        with capture(start, end, message):
            yield
    else:
        yield


@dataclass
class Job:
    id: str
    request: JobRequest
    input_path: Path
    out_dir: Path
    key: str = ""
    status: JobStatus = JobStatus.queued
    progress: float = 0.0
    stage: str = "Queued"
    message: Optional[str] = None
    stems: dict[str, str] = field(default_factory=dict)
    sample_rate: Optional[int] = None
    duration: Optional[float] = None
    created_at: float = field(default_factory=time.time)
    started_at: Optional[float] = None
    finished_at: Optional[float] = None
    cached: bool = False
    tracker: Optional[ProgressTracker] = None
    cancel_event: threading.Event = field(default_factory=threading.Event)
    _eta: Optional[float] = None

    def timing(self) -> tuple[Optional[float], Optional[float], Optional[float]]:
        """(elapsed, eta, speed ×realtime)."""
        if self.started_at is None:
            return None, None, None
        end = self.finished_at or time.time()
        elapsed = max(0.0, end - self.started_at)
        if self.status != JobStatus.running:
            speed = (self.duration / elapsed) if (self.status == JobStatus.done and self.duration and elapsed > 0) else None
            return elapsed, (0.0 if self.status == JobStatus.done else None), speed
        eta = None
        if self.progress > 0.03 and elapsed > 1.0:
            raw = elapsed * (1 - self.progress) / self.progress
            # Smooth so the countdown doesn't jitter between updates.
            self._eta = raw if self._eta is None else 0.7 * self._eta + 0.3 * raw
            eta = self._eta
        speed = (self.duration * self.progress / elapsed) if (self.duration and elapsed > 1.0 and self.progress > 0) else None
        return elapsed, eta, speed

    def snapshot(self) -> dict[str, Any]:
        elapsed, eta, speed = self.timing()
        tracker = self.tracker
        return {
            "id": self.id,
            "status": self.status.value,
            "progress": round(self.progress, 4),
            "stage": self.stage,
            "stage_id": tracker.current if tracker else None,
            "stages": tracker.snapshot() if tracker else [],
            "detail": tracker.detail if tracker and self.status == JobStatus.running else None,
            "estimated": bool(tracker and tracker.estimated and self.status == JobStatus.running),
            "message": self.message,
            "stems": list(self.stems.keys()),
            "sample_rate": self.sample_rate,
            "duration": self.duration,
            "input_name": self.input_path.name,
            "engine": self.request.engine.value,
            "engine_label": ENGINE_LABELS[self.request.engine],
            "options": self.request.options(),
            "device": detect_device().device,
            "created_at": self.created_at,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
            "elapsed": None if elapsed is None else round(elapsed, 2),
            "eta": None if eta is None else round(eta, 1),
            "speed": None if speed is None else round(speed, 3),
            "cached": self.cached,
            "out_dir": str(self.out_dir),
        }

    def manifest(self) -> dict[str, Any]:
        return {
            "version": 1,
            "id": self.id,
            "key": self.key,
            "input_path": str(self.input_path),
            "request": self.request.model_dump(mode="json"),
            "stems": self.stems,
            "sample_rate": self.sample_rate,
            "duration": self.duration,
            "created_at": self.created_at,
            "started_at": self.started_at,
            "finished_at": self.finished_at,
        }


class StemBackend(Protocol):
    """A separation model. `audio` is float32 (2, n) at TARGET_SR; returns stem name -> (2, n)."""

    def separate(self, audio: np.ndarray, work_dir: Path, progress: ProgressFn, cancel: threading.Event) -> dict[str, np.ndarray]: ...


# --------------------------------------------------------------------------- demucs


class DemucsBackend:
    """htdemucs_6s → vocals, drums, bass, guitar, piano, other. Chunked so progress is real and memory bounded."""

    CHUNK_SECONDS = 40.0
    OVERLAP_SECONDS = 2.0

    def __init__(self, model_name: str = DEMUCS_MODEL, shifts: int = 1) -> None:
        self.model_name = model_name
        self.shifts = shifts
        self._model = None

    def _load(self, progress: ProgressFn):
        if self._model is None:
            from demucs.pretrained import get_model

            # torch.hub shows a byte-progress bar while downloading the checkpoint on first use.
            with capture_progress(progress, 0.0, 0.0):
                model = get_model(self.model_name)
            emit_detail(progress, None)
            model.eval()
            self._model = model
        return self._model

    def separate(self, audio: np.ndarray, work_dir: Path, progress: ProgressFn, cancel: threading.Event) -> dict[str, np.ndarray]:
        import torch
        from demucs.apply import apply_model

        device = detect_device().device
        progress(0.0, f"Loading {self.model_name}")
        model = self._load(progress)
        if model.samplerate != TARGET_SR:
            raise RuntimeError(f"{self.model_name} runs at {model.samplerate} Hz, expected {TARGET_SR}")
        model.to(device)

        wav = torch.from_numpy(audio)
        ref = wav.mean(0)
        mean, std = ref.mean(), ref.std() + 1e-8
        wav = (wav - mean) / std

        total = wav.shape[1]
        chunk = int(self.CHUNK_SECONDS * TARGET_SR)
        overlap = int(self.OVERLAP_SECONDS * TARGET_SR)
        step = chunk - overlap
        starts = list(range(0, max(1, total - overlap), step)) or [0]
        out = torch.zeros(len(model.sources), 2, total)
        weight = torch.zeros(total)

        with torch.inference_mode():
            for i, start in enumerate(starts):
                if cancel.is_set():
                    raise Cancelled()
                end = min(total, start + chunk)
                segment = wav[:, start:end]
                message = f"Demucs {self.model_name}: segment {i + 1}/{len(starts)} on {device}"
                progress(i / len(starts), message)
                # apply_model's own split progress bar refines the bar inside each segment.
                with capture_progress(progress, i / len(starts), (i + 1) / len(starts), message):
                    sources = apply_model(model, segment[None], device=device, shifts=self.shifts, split=True, overlap=0.25, progress=True)[0]
                sources = sources.float().cpu()
                n = end - start
                # Linear crossfade window across chunk overlaps (sums to 1).
                window = torch.ones(n)
                if start > 0:
                    fade = min(overlap, n)
                    window[:fade] = torch.linspace(0, 1, fade)
                if end < total:
                    fade = min(overlap, n)
                    window[n - fade :] = torch.minimum(window[n - fade :], torch.linspace(1, 0, fade))
                out[:, :, start:end] += sources * window
                weight[start:end] += window
        out = out / weight.clamp(min=1e-8)
        out = out * std + mean
        progress(1.0, "Demucs done")
        stems = {name: out[i].numpy().astype(np.float32) for i, name in enumerate(model.sources)}
        if device == "cuda":
            torch.cuda.empty_cache()
        return stems


# --------------------------------------------------------------------------- audio-separator (RoFormer / MDX23C)


STEM_LABEL = re.compile(r"\(([^)]+)\)")


class AudioSeparatorModel:
    """Wraps python-audio-separator for one checkpoint. Returns stems keyed by the model's own lower-cased labels."""

    def __init__(self, model_filename: str) -> None:
        self.model_filename = model_filename

    def run(self, audio: np.ndarray, work_dir: Path, progress: ProgressFn, cancel: threading.Event, label: str) -> dict[str, np.ndarray]:
        from audio_separator.separator import Separator

        if cancel.is_set():
            raise Cancelled()
        work_dir.mkdir(parents=True, exist_ok=True)
        source = work_dir / f"input_{uuid.uuid4().hex[:8]}.wav"
        write_stem(source, audio, TARGET_SR, "wav32f")
        out_dir = work_dir / f"out_{uuid.uuid4().hex[:8]}"
        out_dir.mkdir()
        progress(0.0, f"{label}: loading {self.model_filename}")
        separator = Separator(
            output_dir=str(out_dir),
            model_file_dir=str(MODELS_DIR),
            output_format="WAV",
            sample_rate=TARGET_SR,
            log_level=logging.WARNING,
        )
        # Checkpoints download on first use; their byte-progress shows on the detail line.
        with capture_progress(progress, 0.0, 0.05):
            separator.load_model(model_filename=self.model_filename)
        emit_detail(progress, None)
        progress(0.05, f"{label}: separating")
        with capture_progress(progress, 0.05, 0.95, f"{label}: separating"):
            files = separator.separate(str(source))
        if cancel.is_set():
            raise Cancelled()
        progress(0.95, f"{label}: reading results")
        stems: dict[str, np.ndarray] = {}
        for name in files:
            path = Path(name)
            if not path.is_absolute():
                path = out_dir / path
            match = STEM_LABEL.findall(path.stem)
            if not match:
                continue
            data, sr = read_audio(path)
            stems[match[-1].strip().lower()] = fit_length(to_stereo(resample(data, sr, TARGET_SR)), audio.shape[1])
        shutil.rmtree(out_dir, ignore_errors=True)
        source.unlink(missing_ok=True)
        progress(1.0, f"{label}: done")
        if not stems:
            raise RuntimeError(f"{self.model_filename} produced no stems")
        return stems


def pick(stems: dict[str, np.ndarray], *labels: str) -> np.ndarray:
    for label in labels:
        for key, value in stems.items():
            if key == label or key.startswith(label):
                return value
    raise KeyError(f"None of {labels} in model output {list(stems)}")


# --------------------------------------------------------------------------- pipeline


class SeparationPipeline:
    """
    Builds the granular stem set:

    * demucs        → htdemucs_6s on the full mix.
    * bs/mel_roformer → RoFormer isolates vocals (higher vocal SDR), then
                        htdemucs_6s splits the instrumental into drums, bass,
                        guitar, piano and other.
    * split_vocals  → karaoke RoFormer splits vocals into lead / backing.
    * split_drums   → MDX23C DrumSep splits drums into kick, snare, toms and
                      hi-hat/cymbals.
    """

    def __init__(
        self,
        demucs_factory: Callable[[int], StemBackend] | None = None,
        separator_factory: Callable[[str], AudioSeparatorModel] | None = None,
    ) -> None:
        self._demucs_factory = demucs_factory or (lambda shifts: DemucsBackend(shifts=shifts))
        self._separator_factory = separator_factory or AudioSeparatorModel
        self._demucs_cache: dict[int, StemBackend] = {}

    def demucs(self, shifts: int) -> StemBackend:
        if shifts not in self._demucs_cache:
            self._demucs_cache[shifts] = self._demucs_factory(shifts)
        return self._demucs_cache[shifts]

    @staticmethod
    def stages(request: JobRequest) -> list[Stage]:
        """Weighted stages; `cpu_rtf` is a rough CPU processing-time-per-audio-second used only for time estimates."""
        shifts = max(1, request.shifts)
        roformer = request.engine != SeparationEngine.demucs
        stages = [Stage("decode", "Decode & resample", 0.03)]
        if roformer:
            name = "BS-RoFormer" if request.engine == SeparationEngine.bs_roformer else "Mel-Band RoFormer"
            stages.append(Stage("vocals", f"Vocals — {name}", 0.34, cpu_rtf=1.6))
        stages.append(Stage("demucs", "Instruments — Demucs" if roformer else "6 stems — Demucs", 0.4 if not roformer else 0.3, cpu_rtf=0.45 * shifts))
        if request.split_vocals:
            stages.append(Stage("split_vocals", "Lead / backing vocals", 0.14, cpu_rtf=1.4))
        if request.split_drums:
            stages.append(Stage("split_drums", "Drum kit split", 0.12, cpu_rtf=0.9))
        stages.append(Stage("write", "Write stems", 0.04))
        total = sum(s.weight for s in stages)
        return [Stage(s.id, s.label, s.weight / total, s.cpu_rtf) for s in stages]

    def run(self, request: JobRequest, audio: np.ndarray, work_dir: Path, report: ProgressFn, cancel: threading.Event, tracker: Optional[ProgressTracker] = None) -> dict[str, np.ndarray]:
        """Runs the model stages. `tracker` (when given) receives per-stage progress; otherwise `report` gets overall fractions."""
        if tracker is None:
            tracker = ProgressTracker(self.stages(request), audio.shape[1] / TARGET_SR, "cpu", lambda: report(tracker.progress, tracker.message))  # type: ignore[has-type]

        def stage(stage_id: str) -> StageProgress:
            tracker.begin(stage_id)
            return tracker.stage_fn(stage_id)

        result: dict[str, np.ndarray] = {}
        if request.engine == SeparationEngine.demucs:
            six = self.demucs(request.shifts).separate(audio, work_dir, stage("demucs"), cancel)
            tracker.end("demucs")
            result.update({k: six[k] for k in ("vocals", "drums", "bass", "guitar", "piano", "other")})
        else:
            model_key = "bs_roformer" if request.engine == SeparationEngine.bs_roformer else "mel_roformer"
            label = "BS-RoFormer" if model_key == "bs_roformer" else "Mel-Band RoFormer"
            vocal_split = self._separator_factory(MODEL_FILES[model_key]).run(audio, work_dir, stage("vocals"), cancel, label)
            tracker.end("vocals")
            vocals = pick(vocal_split, "vocals")
            instrumental = audio - vocals  # exact complement keeps the set summing to the mix
            six = self.demucs(request.shifts).separate(instrumental, work_dir, stage("demucs"), cancel)
            tracker.end("demucs")
            result["vocals"] = vocals
            for key in ("drums", "bass", "guitar", "piano"):
                result[key] = six[key]
            # Demucs' residual "vocals" from an instrumental is bleed; fold it into "other".
            result["other"] = six["other"] + six["vocals"]

        if request.split_vocals:
            parts = self._separator_factory(MODEL_FILES["karaoke"]).run(result["vocals"], work_dir, stage("split_vocals"), cancel, "Lead/backing vocals")
            tracker.end("split_vocals")
            lead = pick(parts, "vocals", "lead")
            result["vocals_lead"] = lead
            result["vocals_backing"] = result["vocals"] - lead
            del result["vocals"]

        if request.split_drums:
            parts = self._separator_factory(MODEL_FILES["drumsep"]).run(result["drums"], work_dir, stage("split_drums"), cancel, "Drum split")
            tracker.end("split_drums")
            kick = pick(parts, "kick")
            snare = pick(parts, "snare")
            toms = pick(parts, "toms", "tom")
            result["kick"] = kick
            result["snare"] = snare
            result["toms"] = toms
            # Hi-hats, ride and crash are taken as the residual, so the kit sums exactly back to the drum stem.
            result["hihat_cymbals"] = result["drums"] - kick - snare - toms
            del result["drums"]

        length = audio.shape[1]
        return {name: fit_length(stem.astype(np.float32), length) for name, stem in result.items()}


# --------------------------------------------------------------------------- job manager


def file_digest(path: Path) -> str:
    digest = hashlib.sha1()
    with path.open("rb") as f:
        while chunk := f.read(1 << 20):
            digest.update(chunk)
    return digest.hexdigest()


def cache_key(digest: str, request: JobRequest) -> str:
    options = json.dumps(request.options(), sort_keys=True)
    return hashlib.sha1(f"{digest}|{DEMUCS_MODEL}|{json.dumps(MODEL_FILES, sort_keys=True)}|{options}".encode()).hexdigest()[:20]


class JobManager:
    """Runs one separation at a time on a worker thread and fans progress out to subscribers."""

    PUBLISH_INTERVAL = 0.1  # seconds between progress pushes per job
    TICK_INTERVAL = 0.25

    def __init__(self, pipeline: SeparationPipeline, workspace: Path = WORKSPACE) -> None:
        self.pipeline = pipeline
        self.workspace = workspace
        self.jobs: dict[str, Job] = {}
        self.queue: asyncio.Queue[str] = asyncio.Queue()
        self.subscribers: dict[str, set[asyncio.Queue[dict[str, Any]]]] = {}
        self.feed: set[asyncio.Queue[dict[str, Any]]] = set()
        self.loop: Optional[asyncio.AbstractEventLoop] = None
        self._worker: Optional[asyncio.Task[None]] = None
        self._ticker: Optional[asyncio.Task[None]] = None

    # ---- lifecycle
    def start(self) -> None:
        self.loop = asyncio.get_running_loop()
        self.load_history()
        self._worker = asyncio.create_task(self._run_worker())
        self._ticker = asyncio.create_task(self._run_ticker())

    async def stop(self) -> None:
        for task in (self._worker, self._ticker):
            if task:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task

    def load_history(self) -> None:
        """Restores finished separations from their manifests (survives restarts)."""
        root = self.workspace / "jobs"
        if not root.is_dir():
            return
        for manifest_path in root.glob("*/manifest.json"):
            try:
                data = json.loads(manifest_path.read_text())
                out_dir = manifest_path.parent
                stems = {k: v for k, v in data["stems"].items() if (out_dir / v).is_file()}
                if not stems or len(stems) != len(data["stems"]):
                    continue
                job = Job(
                    id=data["id"],
                    request=JobRequest(**data["request"]),
                    input_path=Path(data["input_path"]),
                    out_dir=out_dir,
                    key=data.get("key", ""),
                    status=JobStatus.done,
                    progress=1.0,
                    stage="Done",
                    stems=stems,
                    sample_rate=data.get("sample_rate"),
                    duration=data.get("duration"),
                    created_at=data.get("created_at", time.time()),
                    started_at=data.get("started_at"),
                    finished_at=data.get("finished_at"),
                )
                self.jobs[job.id] = job
            except Exception:  # noqa: BLE001 - a broken manifest just isn't listed
                log.warning("Skipping unreadable manifest %s", manifest_path, exc_info=True)

    # ---- jobs
    def find_cached(self, key: str) -> Optional[Job]:
        for job in sorted(self.jobs.values(), key=lambda j: j.finished_at or 0, reverse=True):
            if job.key == key and job.status == JobStatus.done and all((job.out_dir / f).is_file() for f in job.stems.values()):
                return job
        return None

    def create(self, request: JobRequest, input_path: Path) -> Job:
        key = cache_key(file_digest(input_path), request)
        if not request.force:
            cached = self.find_cached(key)
            if cached is not None:
                cached.cached = True
                self._publish(cached)
                return cached
        job_id = uuid.uuid4().hex[:12]
        job = Job(id=job_id, request=request, input_path=input_path, out_dir=self.workspace / "jobs" / job_id, key=key)
        job.tracker = ProgressTracker(self.pipeline.stages(request), 0.0, detect_device().device, lambda: self._on_progress(job))
        self.jobs[job_id] = job
        self.queue.put_nowait(job_id)
        self._publish(job)
        return job

    def get(self, job_id: str) -> Job:
        job = self.jobs.get(job_id)
        if job is None:
            raise HTTPException(404, f"Unknown job {job_id}")
        return job

    def cancel(self, job_id: str) -> Job:
        job = self.get(job_id)
        job.cancel_event.set()
        if job.status == JobStatus.queued:
            self._finish(job, JobStatus.cancelled, "Cancelled")
        return job

    def delete(self, job_id: str) -> None:
        """Cancels if needed, removes the job's files and forgets it."""
        job = self.get(job_id)
        if job.status not in TERMINAL:
            self.cancel(job_id)
        if job.status in TERMINAL:
            shutil.rmtree(job.out_dir, ignore_errors=True)
        self.jobs.pop(job_id, None)
        for q in list(self.feed):
            q.put_nowait({"type": "removed", "id": job_id})

    # ---- subscriptions
    def subscribe(self, job_id: str) -> asyncio.Queue[dict[str, Any]]:
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self.subscribers.setdefault(job_id, set()).add(q)
        q.put_nowait(self.get(job_id).snapshot())
        return q

    def unsubscribe(self, job_id: str, q: asyncio.Queue[dict[str, Any]]) -> None:
        self.subscribers.get(job_id, set()).discard(q)

    def subscribe_feed(self) -> asyncio.Queue[dict[str, Any]]:
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self.feed.add(q)
        q.put_nowait({"type": "snapshot", "jobs": self.list()})
        return q

    def unsubscribe_feed(self, q: asyncio.Queue[dict[str, Any]]) -> None:
        self.feed.discard(q)

    def list(self) -> list[dict[str, Any]]:
        return [job.snapshot() for job in sorted(self.jobs.values(), key=lambda j: j.created_at, reverse=True)]

    def _publish(self, job: Job) -> None:
        snap = job.snapshot()
        for q in list(self.subscribers.get(job.id, ())):
            q.put_nowait(snap)
        for q in list(self.feed):
            q.put_nowait({"type": "job", "job": snap})

    def _publish_threadsafe(self, job: Job) -> None:
        if self.loop is not None:
            self.loop.call_soon_threadsafe(self._publish, job)

    def _on_progress(self, job: Job) -> None:
        """Called from the worker thread whenever the tracker changes; throttled."""
        tracker = job.tracker
        if tracker is None or job.status != JobStatus.running:
            return
        job.progress = max(job.progress, min(0.99, tracker.progress))
        job.stage = tracker.message
        now = time.monotonic()
        last = getattr(job, "_last_publish", 0.0)
        if now - last >= self.PUBLISH_INTERVAL:
            job._last_publish = now  # type: ignore[attr-defined]
            self._publish_threadsafe(job)

    def _finish(self, job: Job, status: JobStatus, message: Optional[str]) -> None:
        job.status = status
        job.message = message
        job.finished_at = time.time()
        if status == JobStatus.done:
            job.progress = 1.0
            job.stage = "Done"
            if job.tracker:
                for stage in job.tracker.stages:
                    job.tracker.state[stage.id] = StageState.done
        elif status == JobStatus.cancelled:
            job.stage = "Cancelled"
        else:
            job.stage = "Failed"
        self._publish(job)

    async def _run_ticker(self) -> None:
        """Advances time-estimated progress and refreshes ETA while a job runs."""
        while True:
            await asyncio.sleep(self.TICK_INTERVAL)
            for job in list(self.jobs.values()):
                if job.status == JobStatus.running and job.tracker is not None:
                    job.tracker.tick()
                    self._publish(job)

    async def _run_worker(self) -> None:
        while True:
            job_id = await self.queue.get()
            job = self.jobs.get(job_id)
            if job is None or job.status != JobStatus.queued:
                continue
            job.status = JobStatus.running
            job.started_at = time.time()
            job.stage = "Reading audio"
            self._publish(job)
            try:
                await asyncio.to_thread(self._process, job)
                self._finish(job, JobStatus.done, None)
            except Cancelled:
                shutil.rmtree(job.out_dir, ignore_errors=True)
                self._finish(job, JobStatus.cancelled, "Cancelled")
            except Exception as error:  # noqa: BLE001 - reported to the UI
                log.exception("Job %s failed", job.id)
                self._finish(job, JobStatus.error, f"{type(error).__name__}: {error}")

    def _process(self, job: Job) -> None:
        tracker = job.tracker
        assert tracker is not None

        def check() -> None:
            if job.cancel_event.is_set():
                raise Cancelled()

        tracker.begin("decode")
        audio, sr = read_audio(job.input_path)
        check()
        audio = to_stereo(audio)
        audio = resample(audio, sr, TARGET_SR) if sr != TARGET_SR else audio
        job.sample_rate = TARGET_SR
        job.duration = audio.shape[1] / TARGET_SR
        tracker.audio_seconds = job.duration
        tracker.end("decode")

        # Every progress call from a model is also a cancellation point.
        original_report = tracker.report

        def report(*args: Any, **kwargs: Any) -> None:
            check()
            original_report(*args, **kwargs)

        tracker.report = report  # type: ignore[method-assign]
        work_dir = job.out_dir / "_work"
        stems = self.pipeline.run(job.request, audio, work_dir, lambda *_: None, job.cancel_event, tracker)
        check()

        tracker.begin("write")
        base = re.sub(r"[^\w\-. ]", "_", job.input_path.stem)
        for i, (name, data) in enumerate(stems.items()):
            filename = f"{base} - {name}.wav"
            write_stem(job.out_dir / filename, data, TARGET_SR, job.request.output_format)
            job.stems[name] = filename
            tracker.report("write", (i + 1) / len(stems), f"Writing {name}")
        shutil.rmtree(work_dir, ignore_errors=True)
        job.finished_at = time.time()
        (job.out_dir / "manifest.json").write_text(json.dumps(job.manifest(), indent=2))
        tracker.end("write")


# --------------------------------------------------------------------------- api


def checkpoint_status() -> dict[str, Any]:
    """Which checkpoints are already on disk (first use of a missing one downloads it)."""
    files = {key: (MODELS_DIR / name).is_file() for key, name in MODEL_FILES.items()}
    demucs_cached: Optional[bool] = None
    if module_available("torch"):
        try:
            import torch

            checkpoints = Path(torch.hub.get_dir()) / "checkpoints"
            demucs_cached = checkpoints.is_dir() and any(checkpoints.glob("*.th"))
        except Exception:  # noqa: BLE001
            demucs_cached = None
    return {"files": files, "demucs": demucs_cached}


def create_app(pipeline: Optional[SeparationPipeline] = None, workspace: Path = WORKSPACE) -> FastAPI:
    manager = JobManager(pipeline or SeparationPipeline(), workspace)

    @contextlib.asynccontextmanager
    async def lifespan(_: FastAPI):
        workspace.mkdir(parents=True, exist_ok=True)
        MODELS_DIR.mkdir(parents=True, exist_ok=True)
        manager.start()
        log.info("Stem server ready — workspace %s", workspace)
        yield
        await manager.stop()

    app = FastAPI(title="Leffrel DJ stem separator", version=__version__, lifespan=lifespan)
    # Electron loads the UI from file:// (origin "null") or the Vite dev server.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["null", "http://localhost:5173", "http://127.0.0.1:5173"],
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.state.manager = manager

    @app.get("/health")
    def health() -> dict[str, Any]:
        info = detect_device()
        return {
            "status": "ok",
            "version": __version__,
            "device": info.device,
            "device_detail": info.detail,
            "torch": info.torch_version,
            "engines": {
                "demucs": module_available("demucs"),
                "audio_separator": module_available("audio_separator"),
            },
            "test_mode": pipeline is not None,
        }

    @app.get("/models")
    def models() -> dict[str, Any]:
        status = checkpoint_status()
        files = status["files"]
        return {
            "engines": [
                {"id": "demucs", "label": ENGINE_LABELS[SeparationEngine.demucs], "requires": "demucs", "downloaded": status["demucs"]},
                {"id": "bs_roformer", "label": ENGINE_LABELS[SeparationEngine.bs_roformer], "requires": "audio_separator", "downloaded": files["bs_roformer"] and status["demucs"]},
                {"id": "mel_roformer", "label": ENGINE_LABELS[SeparationEngine.mel_roformer], "requires": "audio_separator", "downloaded": files["mel_roformer"] and status["demucs"]},
            ],
            "options": {
                "split_vocals": {"model": MODEL_FILES["karaoke"], "requires": "audio_separator", "downloaded": files["karaoke"]},
                "split_drums": {"model": MODEL_FILES["drumsep"], "requires": "audio_separator", "downloaded": files["drumsep"]},
            },
            "demucs_model": DEMUCS_MODEL,
            "models_dir": str(MODELS_DIR),
        }

    @app.post("/estimate")
    def estimate(request: JobRequest) -> dict[str, Any]:
        """Stage plan for a request, for the UI to preview before starting."""
        return {"stages": [{"id": s.id, "label": s.label, "weight": round(s.weight, 4)} for s in SeparationPipeline.stages(request)]}

    def validate(request: JobRequest) -> None:
        needs_separator = request.engine != SeparationEngine.demucs or request.split_vocals or request.split_drums
        if pipeline is None:
            if detect_device().device == "unavailable":
                raise HTTPException(503, detect_device().detail)
            if not module_available("demucs"):
                raise HTTPException(503, "Demucs is not installed — run `npm run backend:setup`.")
            if needs_separator and not module_available("audio_separator"):
                raise HTTPException(503, "audio-separator is not installed — run `npm run backend:setup`.")

    @app.post("/jobs", status_code=202)
    def create_job(request: JobRequest) -> dict[str, Any]:
        path = Path(request.path).expanduser().resolve()
        if not path.is_file():
            raise HTTPException(400, f"File not found: {path}")
        if path.suffix.lower() not in ALLOWED_SUFFIXES:
            raise HTTPException(400, f"Unsupported file type {path.suffix}")
        validate(request)
        return manager.create(request, path).snapshot()

    @app.post("/jobs/upload", status_code=202)
    async def upload_job(
        file: UploadFile = File(...),
        engine: SeparationEngine = Form(SeparationEngine.demucs),
        split_vocals: bool = Form(False),
        split_drums: bool = Form(False),
        output_format: OutputFormat = Form("wav24"),
        shifts: int = Form(1),
        force: bool = Form(False),
    ) -> dict[str, Any]:
        suffix = Path(file.filename or "upload.wav").suffix.lower()
        if suffix not in ALLOWED_SUFFIXES:
            raise HTTPException(400, f"Unsupported file type {suffix}")
        uploads = workspace / "uploads"
        uploads.mkdir(parents=True, exist_ok=True)
        safe_name = re.sub(r"[^\w\-. ]", "_", Path(file.filename or "upload").name)
        target = uploads / f"{uuid.uuid4().hex[:8]}_{safe_name}"
        with target.open("wb") as out:
            while chunk := await file.read(1 << 20):
                out.write(chunk)
        request = JobRequest(
            path=str(target), engine=engine, split_vocals=split_vocals, split_drums=split_drums, output_format=output_format, shifts=shifts, force=force
        )
        validate(request)
        job = manager.create(request, target)
        if job.cached and job.input_path != target:
            target.unlink(missing_ok=True)  # same audio already on disk
        return job.snapshot()

    @app.get("/jobs")
    def list_jobs() -> list[dict[str, Any]]:
        return manager.list()

    @app.get("/jobs/{job_id}")
    def get_job(job_id: str) -> dict[str, Any]:
        return manager.get(job_id).snapshot()

    @app.delete("/jobs/{job_id}")
    def cancel_job(job_id: str) -> dict[str, Any]:
        return manager.cancel(job_id).snapshot()

    @app.delete("/jobs/{job_id}/files", status_code=204)
    def delete_job(job_id: str) -> None:
        manager.delete(job_id)

    @app.get("/jobs/{job_id}/events")
    async def job_events(job_id: str) -> StreamingResponse:
        manager.get(job_id)

        async def stream():
            q = manager.subscribe(job_id)
            try:
                while True:
                    try:
                        snap = await asyncio.wait_for(q.get(), timeout=15)
                    except asyncio.TimeoutError:
                        yield ": keep-alive\n\n"
                        continue
                    yield f"event: progress\ndata: {json.dumps(snap)}\n\n"
                    if snap["status"] in (s.value for s in TERMINAL):
                        break
            finally:
                manager.unsubscribe(job_id, q)

        return StreamingResponse(stream(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})

    @app.websocket("/ws/jobs/{job_id}")
    async def job_socket(websocket: WebSocket, job_id: str) -> None:
        await websocket.accept()
        if job_id not in manager.jobs:
            await websocket.close(code=4404, reason="Unknown job")
            return
        q = manager.subscribe(job_id)
        try:
            while True:
                snap = await q.get()
                await websocket.send_json(snap)
                if snap["status"] in (s.value for s in TERMINAL):
                    break
            await websocket.close()
        except WebSocketDisconnect:
            pass
        finally:
            manager.unsubscribe(job_id, q)

    @app.websocket("/ws/jobs")
    async def feed_socket(websocket: WebSocket) -> None:
        """All jobs: a {"type": "snapshot"} list on connect, then {"type": "job"} / {"type": "removed"} updates."""
        await websocket.accept()
        q = manager.subscribe_feed()
        try:
            while True:
                await websocket.send_json(await q.get())
        except WebSocketDisconnect:
            pass
        finally:
            manager.unsubscribe_feed(q)

    @app.get("/jobs/{job_id}/stems/{stem}")
    def get_stem(job_id: str, stem: str) -> FileResponse:
        job = manager.get(job_id)
        filename = job.stems.get(stem)
        if job.status != JobStatus.done or filename is None:
            raise HTTPException(404, f"Stem {stem} not available")
        return FileResponse(job.out_dir / filename, media_type="audio/wav", filename=filename)

    @app.get("/jobs/{job_id}/input")
    def get_input(job_id: str) -> FileResponse:
        """The original audio, so a finished separation can be reopened with its mix."""
        job = manager.get(job_id)
        if not job.input_path.is_file():
            raise HTTPException(404, "The original file is no longer available")
        return FileResponse(job.input_path, filename=job.input_path.name)

    return app


app = create_app()
