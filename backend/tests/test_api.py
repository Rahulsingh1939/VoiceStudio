import json
import time

from fastapi.testclient import TestClient

from conftest import TOKEN, wait_for


def upload(client, name="voice.wav", data=b"RIFFfake"):
    r = client.post("/api/uploads", files={"file": (name, data, "audio/wav")})
    assert r.status_code == 200, r.text
    return r.json()["id"]


def calls(root):
    return [json.loads(l) for l in (root / "calls.log").read_text().splitlines()]


def test_token_required(client):
    raw = TestClient(client.app)
    assert raw.get("/api/health").status_code == 200
    assert raw.get("/api/frameworks").status_code == 401
    assert raw.get("/api/frameworks", headers={"X-VS-Token": "nope"}).status_code == 401
    assert raw.get(f"/api/frameworks?token={TOKEN}").status_code == 200


def test_frameworks_listing(client):
    data = client.get("/api/frameworks").json()
    ids = {f["id"] for f in data["frameworks"]}
    assert {"f5_tts", "rvc"} <= ids
    f5 = next(f for f in data["frameworks"] if f["id"] == "f5_tts")
    train = next(t for t in f5["tasks"] if t["id"] == "train")
    optional = {s["id"] for s in train["steps"] if s["optional"]}
    assert optional == {"isolate_vocals", "sample"}
    assert "A100" in data["gpus"]


def test_login_flow_via_gui(client, fake_colab):
    st = client.get("/api/colab/status").json()
    assert st["installed"] and st["version"] == "0.8.0" and not st["signed_in"]

    r = client.post("/api/colab/login").json()
    assert r["state"] == "awaiting_code"
    assert r["url"].startswith("https://accounts.google.com/")

    assert client.post("/api/colab/login/code", json={"code": "has space"}).status_code == 400
    client.post("/api/colab/login/code", json={"code": "GOOD-CODE"})
    for _ in range(100):
        snap = client.get("/api/colab/login").json()
        if snap["state"] in ("signed_in", "failed"):
            break
        time.sleep(0.05)
    assert snap["state"] == "signed_in" and snap["email"] == "tester@example.com"
    st = client.get("/api/colab/status").json()
    assert st["signed_in"] and st["email"] == "tester@example.com"


def test_train_job_end_to_end(client, fake_colab):
    uid = upload(client)
    r = client.post("/api/jobs", json={
        "framework": "f5_tts", "task": "train", "name": "Alex's Voice", "gpu": "A100",
        "steps": ["isolate_vocals"],  # opt into an optional step, opt out of "sample"
        "params": {"epochs": 20}, "inputs": {"audio": {"upload_id": uid}},
    })
    assert r.status_code == 200, r.text
    job = r.json()
    status = {s["id"]: s["status"] for s in job["steps"]}
    assert status["isolate_vocals"] == "pending" and status["sample"] == "skipped"

    res = wait_for(client, job["id"])
    j = res["job"]
    assert j["state"] == "completed", (j["error"], res["log"])
    assert j["progress"] == 1.0
    assert all(s["status"] in ("done", "skipped") for s in j["steps"])
    assert j["gpu_info"]["name"] == "Fake T4"
    art = j["artifacts"][0]
    assert art["primary"] and art["downloaded"] and art["name"] == "alex_s_voice_model.zip"
    dl = client.get(f"/api/jobs/{j['id']}/artifacts/{art['name']}")
    assert dl.status_code == 200 and dl.content == b"PK-fake-model"

    seq = [c[0] for c in calls(fake_colab)]
    assert seq[:4] == ["new", "url", "upload", "exec"]
    assert seq[-2:] == ["download", "stop"]
    new = next(c for c in calls(fake_colab) if c[0] == "new")
    assert "--gpu" in new and "A100" in new
    ex = next(c for c in calls(fake_colab) if c[0] == "exec")
    assert ex[ex.index("--timeout") + 1] == "0"

    voices = client.get("/api/voices?framework=f5_tts").json()["voices"]
    assert [v["id"] for v in voices] == [j["id"]]

    # Inference using the trained voice from the library.
    r = client.post("/api/jobs", json={
        "framework": "f5_tts", "task": "infer", "gpu": "T4",
        "params": {"text": "Hello there"}, "inputs": {"voice": {"voice_id": j["id"]}},
    })
    assert r.status_code == 200, r.text
    assert wait_for(client, r.json()["id"])["job"]["state"] == "completed"


def test_failed_step_marks_job_and_stops_vm(client, fake_colab, monkeypatch):
    monkeypatch.setenv("FAKE_COLAB_FAIL_STEP", "train")
    uid = upload(client)
    job = client.post("/api/jobs", json={"framework": "rvc", "task": "train", "name": "x",
                                         "gpu": "T4", "inputs": {"audio": {"upload_id": uid}}}).json()
    res = wait_for(client, job["id"])
    j = res["job"]
    assert j["state"] == "failed" and "exit code 1" in j["error"]
    assert {s["id"]: s["status"] for s in j["steps"]}["train"] == "failed"
    assert any("RuntimeError: boom" in l for l in res["log"]["lines"])
    assert calls(fake_colab)[-1][0] == "stop"


def test_no_gpu_quota_is_reported(client, fake_colab, monkeypatch):
    monkeypatch.setenv("FAKE_COLAB_NO_GPU", "1")
    uid = upload(client)
    job = client.post("/api/jobs", json={"framework": "rvc", "task": "train", "gpu": "H100",
                                         "inputs": {"audio": {"upload_id": uid}}}).json()
    j = wait_for(client, job["id"])["job"]
    assert j["state"] == "failed" and "no quota" in j["error"]
    assert "stop" not in [c[0] for c in calls(fake_colab)]  # nothing was allocated


def test_validation_errors(client):
    uid = upload(client)
    bad = [
        {"framework": "nope", "task": "train"},
        {"framework": "f5_tts", "task": "train"},  # missing audio
        {"framework": "f5_tts", "task": "train", "inputs": {"audio": {"upload_id": uid}}, "gpu": "V100"},
        {"framework": "f5_tts", "task": "train", "inputs": {"audio": {"upload_id": uid}}, "params": {"epochs": 0}},
        {"framework": "f5_tts", "task": "train", "inputs": {"audio": {"upload_id": uid}}, "params": {"bogus": 1}},
        {"framework": "f5_tts", "task": "infer", "params": {"text": "hi"}},  # no voice and no ref clip
        {"framework": "f5_tts", "task": "train", "inputs": {"audio": {"upload_id": "../../etc"}}},
    ]
    for body in bad:
        assert client.post("/api/jobs", json=body).status_code == 400, body
    r = client.post("/api/uploads", files={"file": ("evil.sh", b"x", "text/plain")})
    assert r.status_code == 400


def test_upload_filename_is_sanitized(client, tmp_path):
    r = client.post("/api/uploads", files={"file": ("../../x y.wav", b"abc", "audio/wav")}).json()
    assert r["name"] == "x_y.wav"


def test_cancel_running_job(client, fake_colab, monkeypatch):
    # Make `new` slow so we can cancel during provisioning.
    import voicestudio_backend.colab as colab_mod

    orig = colab_mod.ColabCLI.new

    def slow_new(self, *a, **k):
        time.sleep(1.0)
        return orig(self, *a, **k)

    monkeypatch.setattr(colab_mod.ColabCLI, "new", slow_new)
    uid = upload(client)
    job = client.post("/api/jobs", json={"framework": "rvc", "task": "train", "gpu": "T4",
                                         "inputs": {"audio": {"upload_id": uid}}}).json()
    time.sleep(0.2)
    client.post(f"/api/jobs/{job['id']}/cancel")
    j = wait_for(client, job["id"])["job"]
    assert j["state"] == "cancelled"
    assert calls(fake_colab)[-1][0] == "stop"  # VM released even though it was allocated
    assert client.delete(f"/api/jobs/{job['id']}").status_code == 200


def test_settings_roundtrip(client):
    assert client.put("/api/settings", json={"default_gpu": "L4"}).json()["default_gpu"] == "L4"
    assert client.put("/api/settings", json={"default_gpu": "X"}).status_code == 400
    assert client.put("/api/settings", json={"nope": 1}).status_code == 400
