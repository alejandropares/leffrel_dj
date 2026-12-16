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
import time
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


# --------------------------------------------------------------------------- v0.2: progress, cache, history, feed


class TqdmDemucs(FakeDemucs):
    """Reports progress only through a tqdm bar (like apply_model) and downloads a 'checkpoint' first."""

    steps = 20

    def separate(self, audio, work_dir, progress, cancel):
        from tqdm import tqdm

        with svc.capture_progress(progress, 0.0, 0.0):
            download = tqdm(total=1000, unit="B", desc="htdemucs_6s.th", mininterval=0)
            for _ in range(4):
                download.update(250)
                time.sleep(0.03)
            download.close()
        with svc.capture_progress(progress, 0.0, 1.0, "fake demucs"):
            for _ in tqdm(range(self.steps), mininterval=0):
                time.sleep(0.03)
        return {k: audio * f for k, f in self.FRACTIONS.items()}


def make_client(tmp_path: Path, demucs=FakeDemucs, workspace_name: str = "ws") -> TestClient:
    pipeline = svc.SeparationPipeline(demucs_factory=demucs, separator_factory=FakeSeparatorModel)
    return TestClient(svc.create_app(pipeline=pipeline, workspace=tmp_path / workspace_name))


def test_tqdm_progress_is_captured_with_stages_and_download_detail(tmp_path: Path, input_wav: Path):
    with make_client(tmp_path, TqdmDemucs) as client:
        job = client.post("/jobs", json={"path": str(input_wav)}).json()
        assert [s["id"] for s in job["stages"]] == ["decode", "demucs", "write"]
        events = wait_for_done(client, job["id"])
    final = events[-1]
    assert final["status"] == "done"
    demucs_progress = [e["progress"] for e in events if e["stage_id"] == "demucs" and e["status"] == "running"]
    # Many intermediate values inside the Demucs stage, not just its start and end.
    assert len({round(p, 3) for p in demucs_progress}) >= 5, demucs_progress
    assert [e["progress"] for e in events] == sorted(e["progress"] for e in events)
    assert any(e["detail"] and e["detail"].startswith("Downloading htdemucs_6s.th") for e in events)
    assert all(s["status"] == "done" for s in final["stages"])
    assert final["elapsed"] > 0 and final["speed"] > 0 and final["eta"] == 0
    assert final["engine_label"] == "Demucs htdemucs_6s"


def test_silent_stage_advances_on_a_time_estimate(tmp_path: Path, input_wav: Path):
    class SilentDemucs(FakeDemucs):
        def separate(self, audio, work_dir, progress, cancel):
            progress(0.0, "thinking")
            time.sleep(3.2)
            return {k: audio * f for k, f in self.FRACTIONS.items()}

    with make_client(tmp_path, SilentDemucs) as client:
        job = client.post("/jobs", json={"path": str(input_wav)}).json()
        events = wait_for_done(client, job["id"])
    estimated = [e for e in events if e["estimated"]]
    assert estimated, "the bar must keep moving while the model is silent"
    assert max(e["progress"] for e in estimated) > 0.1
    assert all(e["progress"] < 0.97 for e in estimated)
    assert any(e["eta"] is not None for e in events if e["status"] == "running")


def test_cached_result_is_reused_unless_forced(tmp_path: Path, input_wav: Path):
    with make_client(tmp_path) as client:
        first = client.post("/jobs", json={"path": str(input_wav)}).json()
        assert wait_for_done(client, first["id"])[-1]["status"] == "done"
        again = client.post("/jobs", json={"path": str(input_wav)}).json()
        assert again["id"] == first["id"] and again["cached"] and again["status"] == "done"
        other_options = client.post("/jobs", json={"path": str(input_wav), "split_drums": True}).json()
        assert other_options["id"] != first["id"]
        wait_for_done(client, other_options["id"])
        forced = client.post("/jobs", json={"path": str(input_wav), "force": True}).json()
        assert forced["id"] != first["id"] and not forced["cached"]
        wait_for_done(client, forced["id"])


def test_history_survives_restart_and_serves_input(tmp_path: Path, input_wav: Path):
    with make_client(tmp_path) as client:
        job = client.post("/jobs", json={"path": str(input_wav), "output_format": "wav32f"}).json()
        wait_for_done(client, job["id"])
    with make_client(tmp_path) as client:
        listed = client.get("/jobs").json()
        assert [j["id"] for j in listed] == [job["id"]]
        assert listed[0]["status"] == "done" and len(listed[0]["stems"]) == 6
        assert read_stem(client, job["id"], "bass").shape[1] == int(SR * 1.5)
        response = client.get(f"/jobs/{job['id']}/input")
        assert response.status_code == 200 and response.content == input_wav.read_bytes()
        # Re-posting the same file after a restart hits the cache.
        assert client.post("/jobs", json={"path": str(input_wav), "output_format": "wav32f"}).json()["cached"]


def test_all_jobs_feed_and_delete(tmp_path: Path, input_wav: Path):
    with make_client(tmp_path) as client:
        with client.websocket_connect("/ws/jobs") as ws:
            assert ws.receive_json() == {"type": "snapshot", "jobs": []}
            job = client.post("/jobs", json={"path": str(input_wav)}).json()
            seen = []
            while True:
                message = ws.receive_json()
                assert message["type"] == "job" and message["job"]["id"] == job["id"]
                seen.append(message["job"]["status"])
                if seen[-1] == "done":
                    break
            assert seen[0] == "queued" and "running" in seen
            out_dir = Path(message["job"]["out_dir"])
            assert (out_dir / "manifest.json").is_file()
            assert client.delete(f"/jobs/{job['id']}/files").status_code == 204
            assert ws.receive_json() == {"type": "removed", "id": job["id"]}
        assert not out_dir.exists()
        assert client.get(f"/jobs/{job['id']}").status_code == 404


def test_cancel_from_inside_a_progress_bar(tmp_path: Path, input_wav: Path):
    started = threading.Event()

    class EndlessDemucs(FakeDemucs):
        def separate(self, audio, work_dir, progress, cancel):
            from tqdm import tqdm

            with svc.capture_progress(progress, 0.0, 1.0):
                bar = tqdm(total=10_000, mininterval=0)
                started.set()
                for _ in range(10_000):  # never checks `cancel` itself
                    bar.update(1)
                    time.sleep(0.005)
            raise AssertionError("should have been cancelled by the progress hook")

    with make_client(tmp_path, EndlessDemucs) as client:
        job = client.post("/jobs", json={"path": str(input_wav)}).json()
        assert started.wait(5)
        client.delete(f"/jobs/{job['id']}")
        assert wait_for_done(client, job["id"])[-1]["status"] == "cancelled"


def test_stage_plan_endpoint(tmp_path: Path):
    with make_client(tmp_path) as client:
        plan = client.post("/estimate", json={"path": "x.wav", "engine": "mel_roformer", "split_vocals": True}).json()
    assert [s["id"] for s in plan["stages"]] == ["decode", "vocals", "demucs", "split_vocals", "write"]
    assert abs(sum(s["weight"] for s in plan["stages"]) - 1) < 1e-3
