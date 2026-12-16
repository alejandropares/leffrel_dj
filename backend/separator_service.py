"""
Leffrel DJ — local AI stem separation server.

FastAPI service that splits a track into phase-aligned, sample-accurate
stems with Demucs (htdemucs_6s) and/or BS-RoFormer / Mel-Band RoFormer
(through `audio-separator`), on CUDA, Apple MPS or CPU. Progress is streamed
to the UI over Server-Sent Events and WebSockets.

Run standalone:  uvicorn separator_service:app --port 8765
The Electron app spawns it automatically on a free loopback port.
"""

from __future__ import annotations

import asyncio
import contextlib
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

__version__ = "0.1.0"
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


# --------------------------------------------------------------------------- jobs


class JobStatus(str, Enum):
    queued = "queued"
    running = "running"
    done = "done"
    error = "error"
    cancelled = "cancelled"


class SeparationEngine(str, Enum):
    demucs = "demucs"
    bs_roformer = "bs_roformer"
    mel_roformer = "mel_roformer"


class JobRequest(BaseModel):
    path: str = Field(description="Absolute path of the audio file on this machine")
    engine: SeparationEngine = SeparationEngine.demucs
    split_vocals: bool = Field(False, description="Split vocals into lead and backing")
    split_drums: bool = Field(False, description="Split drums into kick, snare, toms, hi-hat/cymbals")
    output_format: OutputFormat = "wav24"
    shifts: int = Field(1, ge=0, le=10, description="Demucs random-shift passes (quality vs speed)")


class Cancelled(Exception):
    pass


@dataclass
class Job:
    id: str
    request: JobRequest
    input_path: Path
    out_dir: Path
    status: JobStatus = JobStatus.queued
    progress: float = 0.0
    stage: str = "Queued"
    message: Optional[str] = None
    stems: dict[str, str] = field(default_factory=dict)
    sample_rate: Optional[int] = None
    duration: Optional[float] = None
    created_at: float = field(default_factory=time.time)
    finished_at: Optional[float] = None
    cancel_event: threading.Event = field(default_factory=threading.Event)

    def snapshot(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "status": self.status.value,
            "progress": round(self.progress, 4),
            "stage": self.stage,
            "message": self.message,
            "stems": list(self.stems.keys()),
            "sample_rate": self.sample_rate,
            "duration": self.duration,
            "input_name": self.input_path.name,
            "engine": self.request.engine.value,
            "created_at": self.created_at,
            "finished_at": self.finished_at,
        }


ProgressFn = Callable[[float, str], None]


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

    def _load(self):
        if self._model is None:
            from demucs.pretrained import get_model

            model = get_model(self.model_name)
            model.eval()
            self._model = model
        return self._model

    def separate(self, audio: np.ndarray, work_dir: Path, progress: ProgressFn, cancel: threading.Event) -> dict[str, np.ndarray]:
        import torch
        from demucs.apply import apply_model

        device = detect_device().device
        progress(0.0, f"Loading {self.model_name}")
        model = self._load()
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
                progress(i / len(starts), f"Demucs {self.model_name}: segment {i + 1}/{len(starts)} on {device}")
                sources = apply_model(model, segment[None], device=device, shifts=self.shifts, split=True, overlap=0.25, progress=False)[0]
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
        separator.load_model(model_filename=self.model_filename)
        progress(0.1, f"{label}: separating")
        files = separator.separate(str(source))
        if cancel.is_set():
            raise Cancelled()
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


@dataclass
class Stage:
    name: str
    weight: float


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
        stages: list[Stage] = []
        if request.engine != SeparationEngine.demucs:
            stages.append(Stage("vocals", 0.35))
        stages.append(Stage("demucs", 0.45 if request.engine == SeparationEngine.demucs else 0.35))
        if request.split_vocals:
            stages.append(Stage("split_vocals", 0.15))
        if request.split_drums:
            stages.append(Stage("split_drums", 0.15))
        total = sum(s.weight for s in stages)
        return [Stage(s.name, s.weight / total) for s in stages]

    def run(self, request: JobRequest, audio: np.ndarray, work_dir: Path, report: ProgressFn, cancel: threading.Event) -> dict[str, np.ndarray]:
        stages = self.stages(request)
        offsets: dict[str, tuple[float, float]] = {}
        acc = 0.0
        for stage in stages:
            offsets[stage.name] = (acc, stage.weight)
            acc += stage.weight

        def stage_progress(name: str) -> ProgressFn:
            start, weight = offsets[name]
            return lambda fraction, message: report(start + weight * max(0.0, min(1.0, fraction)), message)

        result: dict[str, np.ndarray] = {}
        if request.engine == SeparationEngine.demucs:
            six = self.demucs(request.shifts).separate(audio, work_dir, stage_progress("demucs"), cancel)
            result.update({k: six[k] for k in ("vocals", "drums", "bass", "guitar", "piano", "other")})
        else:
            model_key = "bs_roformer" if request.engine == SeparationEngine.bs_roformer else "mel_roformer"
            label = "BS-RoFormer" if model_key == "bs_roformer" else "Mel-Band RoFormer"
            vocal_split = self._separator_factory(MODEL_FILES[model_key]).run(audio, work_dir, stage_progress("vocals"), cancel, label)
            vocals = pick(vocal_split, "vocals")
            instrumental = audio - vocals  # exact complement keeps the set summing to the mix
            six = self.demucs(request.shifts).separate(instrumental, work_dir, stage_progress("demucs"), cancel)
            result["vocals"] = vocals
            for key in ("drums", "bass", "guitar", "piano"):
                result[key] = six[key]
            # Demucs' residual "vocals" from an instrumental is bleed; fold it into "other".
            result["other"] = six["other"] + six["vocals"]

        if request.split_vocals:
            parts = self._separator_factory(MODEL_FILES["karaoke"]).run(result["vocals"], work_dir, stage_progress("split_vocals"), cancel, "Lead/backing vocals")
            lead = pick(parts, "vocals", "lead")
            result["vocals_lead"] = lead
            result["vocals_backing"] = result["vocals"] - lead
            del result["vocals"]

        if request.split_drums:
            parts = self._separator_factory(MODEL_FILES["drumsep"]).run(result["drums"], work_dir, stage_progress("split_drums"), cancel, "Drum split")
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


class JobManager:
    """Runs one separation at a time on a worker thread and fans progress out to subscribers."""

    def __init__(self, pipeline: SeparationPipeline, workspace: Path = WORKSPACE) -> None:
        self.pipeline = pipeline
        self.workspace = workspace
        self.jobs: dict[str, Job] = {}
        self.queue: asyncio.Queue[str] = asyncio.Queue()
        self.subscribers: dict[str, set[asyncio.Queue[dict[str, Any]]]] = {}
        self.loop: Optional[asyncio.AbstractEventLoop] = None
        self._worker: Optional[asyncio.Task[None]] = None

    def start(self) -> None:
        self.loop = asyncio.get_running_loop()
        self._worker = asyncio.create_task(self._run_worker())

    async def stop(self) -> None:
        if self._worker:
            self._worker.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._worker

    def create(self, request: JobRequest, input_path: Path) -> Job:
        job_id = uuid.uuid4().hex[:12]
        job = Job(id=job_id, request=request, input_path=input_path, out_dir=self.workspace / "jobs" / job_id)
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

    def subscribe(self, job_id: str) -> asyncio.Queue[dict[str, Any]]:
        q: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self.subscribers.setdefault(job_id, set()).add(q)
        q.put_nowait(self.get(job_id).snapshot())
        return q

    def unsubscribe(self, job_id: str, q: asyncio.Queue[dict[str, Any]]) -> None:
        self.subscribers.get(job_id, set()).discard(q)

    def _publish(self, job: Job) -> None:
        snap = job.snapshot()
        for q in list(self.subscribers.get(job.id, ())):
            q.put_nowait(snap)

    def _publish_threadsafe(self, job: Job) -> None:
        if self.loop is not None:
            self.loop.call_soon_threadsafe(self._publish, job)

    def _finish(self, job: Job, status: JobStatus, message: Optional[str]) -> None:
        job.status = status
        job.message = message
        job.finished_at = time.time()
        if status == JobStatus.done:
            job.progress = 1.0
            job.stage = "Done"
        elif status == JobStatus.cancelled:
            job.stage = "Cancelled"
        else:
            job.stage = "Failed"
        self._publish(job)

    async def _run_worker(self) -> None:
        while True:
            job_id = await self.queue.get()
            job = self.jobs.get(job_id)
            if job is None or job.status != JobStatus.queued:
                continue
            job.status = JobStatus.running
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
        last_emit = 0.0

        def report(progress: float, stage: str) -> None:
            nonlocal last_emit
            if job.cancel_event.is_set():
                raise Cancelled()
            job.progress = max(job.progress, min(0.99, progress))
            job.stage = stage
            now = time.monotonic()
            if now - last_emit > 0.1:
                last_emit = now
                self._publish_threadsafe(job)

        audio, sr = read_audio(job.input_path)
        audio = to_stereo(audio)
        audio = resample(audio, sr, TARGET_SR) if sr != TARGET_SR else audio
        job.sample_rate = TARGET_SR
        job.duration = audio.shape[1] / TARGET_SR
        report(0.0, "Starting separation")
        work_dir = job.out_dir / "_work"
        stems = self.pipeline.run(job.request, audio, work_dir, report, job.cancel_event)
        report(0.99, "Writing stems")
        base = re.sub(r"[^\w\-. ]", "_", job.input_path.stem)
        for name, data in stems.items():
            filename = f"{base} - {name}.wav"
            write_stem(job.out_dir / filename, data, TARGET_SR, job.request.output_format)
            job.stems[name] = filename
        shutil.rmtree(work_dir, ignore_errors=True)


# --------------------------------------------------------------------------- api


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
        }

    @app.get("/models")
    def models() -> dict[str, Any]:
        return {
            "engines": [
                {"id": "demucs", "label": "Demucs htdemucs_6s", "requires": "demucs"},
                {"id": "bs_roformer", "label": "BS-RoFormer vocals + Demucs", "requires": "audio_separator"},
                {"id": "mel_roformer", "label": "Mel-Band RoFormer vocals + Demucs", "requires": "audio_separator"},
            ],
            "options": {
                "split_vocals": {"model": MODEL_FILES["karaoke"], "requires": "audio_separator"},
                "split_drums": {"model": MODEL_FILES["drumsep"], "requires": "audio_separator"},
            },
            "demucs_model": DEMUCS_MODEL,
            "models_dir": str(MODELS_DIR),
        }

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
            path=str(target), engine=engine, split_vocals=split_vocals, split_drums=split_drums, output_format=output_format, shifts=shifts
        )
        validate(request)
        return manager.create(request, target).snapshot()

    @app.get("/jobs")
    def list_jobs() -> list[dict[str, Any]]:
        return [job.snapshot() for job in sorted(manager.jobs.values(), key=lambda j: j.created_at, reverse=True)]

    @app.get("/jobs/{job_id}")
    def get_job(job_id: str) -> dict[str, Any]:
        return manager.get(job_id).snapshot()

    @app.delete("/jobs/{job_id}")
    def cancel_job(job_id: str) -> dict[str, Any]:
        return manager.cancel(job_id).snapshot()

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
                    if snap["status"] in (JobStatus.done.value, JobStatus.error.value, JobStatus.cancelled.value):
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
                if snap["status"] in (JobStatus.done.value, JobStatus.error.value, JobStatus.cancelled.value):
                    break
            await websocket.close()
        except WebSocketDisconnect:
            pass
        finally:
            manager.unsubscribe(job_id, q)

    @app.get("/jobs/{job_id}/stems/{stem}")
    def get_stem(job_id: str, stem: str) -> FileResponse:
        job = manager.get(job_id)
        filename = job.stems.get(stem)
        if job.status != JobStatus.done or filename is None:
            raise HTTPException(404, f"Stem {stem} not available")
        return FileResponse(job.out_dir / filename, media_type="audio/wav", filename=filename)

    return app


app = create_app()
