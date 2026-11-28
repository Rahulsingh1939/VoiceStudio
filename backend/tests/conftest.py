import os
import stat
import sys
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from voicestudio_backend.app import create_app

TOKEN = "test-token"


@pytest.fixture
def fake_colab(tmp_path, monkeypatch):
    root = tmp_path / "fakecolab"
    root.mkdir()
    wrapper = root / "colab"
    wrapper.write_text(f"#!/bin/sh\nexec {sys.executable} {Path(__file__).parent / 'fake_colab.py'} \"$@\"\n")
    wrapper.chmod(wrapper.stat().st_mode | stat.S_IEXEC)
    monkeypatch.setenv("FAKE_COLAB_ROOT", str(root))
    monkeypatch.setenv("VOICESTUDIO_COLAB_BIN", str(wrapper))
    return root


@pytest.fixture
def client(tmp_path, fake_colab):
    app = create_app(tmp_path / "data", TOKEN)
    with TestClient(app, headers={"X-VS-Token": TOKEN}) as c:
        yield c


def wait_for(client, job_id, states=("completed", "failed", "cancelled"), timeout=30):
    t0 = time.time()
    while time.time() - t0 < timeout:
        r = client.get(f"/api/jobs/{job_id}").json()
        if r["job"]["state"] in states:
            return r
        time.sleep(0.1)
    raise AssertionError(f"job did not reach {states}: {r['job']['state']}")
