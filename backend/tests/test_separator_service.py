"""
API and pipeline tests. The neural models are replaced by deterministic
test doubles (the real ones need PyTorch + multi-GB checkpoints), so these
tests exercise everything around them: job queue, progress streaming over
SSE and WebSocket, stage routing, phase alignment and WAV output.
"""

from __future__ import annotations

import json
import sys
import threading
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import separator_service as svc  # noqa: E402

SR = svc.TARGET_SR


class FakeDemucs:
    """Splits the input into fixed fractions of htdemucs_6s's six sources (they sum to the input)."""

    FRACTIONS = {"drums": 0.3, "bass": 0.2, "other": 0.1, "vocals": 0.15, "guitar": 0.15, "piano": 0.1}

    def __init__(self, shifts: int) -> None:
        self.shifts = shifts

    def separate(self, audio, work_dir, progress, cancel):
        for i in range(4):
            if cancel.is_set():
                raise svc.Cancelled()
            progress(i / 4, f"fake demucs {i}")
        return {k: audio * f for k, f in self.FRACTIONS.items()}


class FakeSeparatorModel:
    """Mimics audio-separator output labels for each checkpoint."""

    def __init__(self, model_filename: str) -> None:
        self.model_filename = model_filename

    def run(self, audio, work_dir, progress, cancel, label):
        progress(0.5, label)
        name = self.model_filename
        if name == svc.MODEL_FILES["drumsep"]:
            return {"kick": audio * 0.4, "snare": audio * 0.3, "toms": audio * 0.1, "hh": audio * 0.1, "ride": audio * 0.05, "crash": audio * 0.05}
        if name == svc.MODEL_FILES["karaoke"]:
            return {"vocals": audio * 0.7, "instrumental": audio * 0.3}
        return {"vocals": audio * 0.25, "instrumental": audio * 0.75}


@pytest.fixture()
def input_wav(tmp_path: Path) -> Path:
    t = np.arange(int(SR * 1.5)) / SR
    left = 0.5 * np.sin(2 * np.pi * 220 * t)
    right = 0.5 * np.sin(2 * np.pi * 330 * t)
    path = tmp_path / "Test Track.wav"
    sf.write(path, np.stack([left, right], axis=1).astype(np.float32), SR, subtype="FLOAT")
    return path


@pytest.fixture()
def client(tmp_path: Path):
    pipeline = svc.SeparationPipeline(demucs_factory=FakeDemucs, separator_factory=FakeSeparatorModel)
    app = svc.create_app(pipeline=pipeline, workspace=tmp_path / "ws")
    with TestClient(app) as c:
        yield c


def wait_for_done(client: TestClient, job_id: str) -> list[dict]:
    events = []
    with client.stream("GET", f"/jobs/{job_id}/events") as response:
        assert response.status_code == 200
        for line in response.iter_lines():
            if line.startswith("data: "):
                snap = json.loads(line[6:])
                events.append(snap)
                if snap["status"] in ("done", "error", "cancelled"):
                    break
    return events


def read_stem(client: TestClient, job_id: str, name: str) -> np.ndarray:
    response = client.get(f"/jobs/{job_id}/stems/{name}")
    assert response.status_code == 200
    import io

    data, sr = sf.read(io.BytesIO(response.content), dtype="float32", always_2d=True)
    assert sr == SR
    return data.T


def test_health_reports_device(client: TestClient):
    body = client.get("/health").json()
    assert body["status"] == "ok"
    assert body["device"] in {"cuda", "mps", "cpu", "unavailable"} or body["device"]


def test_demucs_job_streams_progress_and_writes_aligned_stems(client: TestClient, input_wav: Path):
    job = client.post("/jobs", json={"path": str(input_wav), "engine": "demucs", "output_format": "wav32f"}).json()
    events = wait_for_done(client, job["id"])
    assert events[-1]["status"] == "done", events[-1]
    progress = [e["progress"] for e in events]
    assert progress == sorted(progress), "progress must be monotonic"
    assert set(events[-1]["stems"]) == {"vocals", "drums", "bass", "guitar", "piano", "other"}

    mix, _ = sf.read(input_wav, dtype="float32", always_2d=True)
    total = np.zeros_like(mix.T)
    for name in events[-1]["stems"]:
        stem = read_stem(client, job["id"], name)
        assert stem.shape == mix.T.shape, "every stem must be sample-aligned with the mix"
        total += stem
    np.testing.assert_allclose(total, mix.T, atol=1e-5)


def test_roformer_with_vocal_and_drum_split(client: TestClient, input_wav: Path):
    job = client.post(
        "/jobs",
        json={"path": str(input_wav), "engine": "bs_roformer", "split_vocals": True, "split_drums": True, "output_format": "wav32f"},
    ).json()
    final = wait_for_done(client, job["id"])[-1]
    assert final["status"] == "done", final
    assert set(final["stems"]) == {"vocals_lead", "vocals_backing", "kick", "snare", "toms", "hihat_cymbals", "bass", "guitar", "piano", "other"}

    mix, _ = sf.read(input_wav, dtype="float32", always_2d=True)
    total = sum(read_stem(client, job["id"], n) for n in final["stems"])
    np.testing.assert_allclose(total, mix.T, atol=1e-4)


def test_websocket_progress(client: TestClient, input_wav: Path):
    job = client.post("/jobs", json={"path": str(input_wav)}).json()
    statuses = []
    with client.websocket_connect(f"/ws/jobs/{job['id']}") as ws:
        while True:
            snap = ws.receive_json()
            statuses.append(snap["status"])
            if snap["status"] in ("done", "error", "cancelled"):
                break
    assert statuses[-1] == "done"


def test_upload_endpoint(client: TestClient, input_wav: Path):
    with input_wav.open("rb") as f:
        job = client.post("/jobs/upload", files={"file": ("song.wav", f, "audio/wav")}, data={"engine": "demucs"}).json()
    assert wait_for_done(client, job["id"])[-1]["status"] == "done"


def test_rejects_missing_and_unsupported_files(client: TestClient, tmp_path: Path):
    assert client.post("/jobs", json={"path": str(tmp_path / "nope.wav")}).status_code == 400
    bad = tmp_path / "notes.txt"
    bad.write_text("hi")
    assert client.post("/jobs", json={"path": str(bad)}).status_code == 400
    assert client.get("/jobs/unknown").status_code == 404


def test_cancel_running_job(tmp_path: Path, input_wav: Path):
    gate = threading.Event()

    class SlowDemucs(FakeDemucs):
        def separate(self, audio, work_dir, progress, cancel):
            gate.set()
            cancel.wait(5)
            if cancel.is_set():
                raise svc.Cancelled()
            return super().separate(audio, work_dir, progress, cancel)

    app = svc.create_app(pipeline=svc.SeparationPipeline(demucs_factory=SlowDemucs), workspace=tmp_path / "ws")
    with TestClient(app) as client:
        job = client.post("/jobs", json={"path": str(input_wav)}).json()
        assert gate.wait(5)
        client.delete(f"/jobs/{job['id']}")
        assert wait_for_done(client, job["id"])[-1]["status"] == "cancelled"


def test_stage_weights_sum_to_one():
    for engine in svc.SeparationEngine:
        for sv in (False, True):
            for sd in (False, True):
                req = svc.JobRequest(path="x.wav", engine=engine, split_vocals=sv, split_drums=sd)
                assert abs(sum(s.weight for s in svc.SeparationPipeline.stages(req)) - 1) < 1e-9
