"""Run the remote helper code locally (no GPU needed) to check its behaviour."""
import io
import json
import sys
import zipfile
from contextlib import redirect_stdout

import pytest

from voicestudio_backend.frameworks import REGISTRY
from voicestudio_backend.frameworks.base import REMOTE_DIR


def load_common(tmp_path, steps=("a",)):
    ns = {"CONFIG": {"params": {}, "inputs": {}, "steps": list(steps)}}
    src = (REMOTE_DIR / "common.py").read_text()
    src = src.replace('"/content/vs_work"', repr(str(tmp_path / "w"))).replace('"/content/vs_output"', repr(str(tmp_path / "o")))
    exec(compile(src, "common.py", "exec"), ns)
    return ns


def markers(out):
    return [json.loads(l[5:]) for l in out.splitlines() if l.startswith("@@VS ")]


def test_vs_run_progress_and_failure_detection(tmp_path):
    ns = load_common(tmp_path)
    code = "import sys\nfor i in range(1,5): print(f'Epoch {i}/4: 10%|##', flush=True)\nprint('ok')"
    buf = io.StringIO()
    with redirect_stdout(buf):
        ns["vs_run"]([sys.executable, "-c", code], step="a", progress_re=r"Epoch (\d+)/(\d+)")
    vals = [m["value"] for m in markers(buf.getvalue()) if m["type"] == "progress"]
    assert vals == [0.25, 0.5, 0.75, 1.0]

    with pytest.raises(RuntimeError, match="reported a failure"):
        with redirect_stdout(io.StringIO()):
            ns["vs_run"]([sys.executable, "-c", "print('Training failed for model x')"],
                         fail_re=r"failed for model")
    with pytest.raises(RuntimeError, match="exit code 3"):
        with redirect_stdout(io.StringIO()):
            ns["vs_run"]([sys.executable, "-c", "raise SystemExit(3)"])


def test_vs_step_skips_disabled_and_reports_failure(tmp_path):
    ns = load_common(tmp_path, steps=["on"])
    buf = io.StringIO()
    with redirect_stdout(buf):
        with ns["vs_step"]("off") as enabled:
            assert enabled is False
        with pytest.raises(ValueError):
            with ns["vs_step"]("on"):
                raise ValueError("x")
    ms = markers(buf.getvalue())
    assert [(m["id"], m["status"]) for m in ms] == [("on", "running"), ("on", "failed")]


def test_vs_unzip_blocks_path_traversal(tmp_path):
    ns = load_common(tmp_path)
    z = tmp_path / "evil.zip"
    with zipfile.ZipFile(z, "w") as f:
        f.writestr("../escape.txt", "x")
    with pytest.raises(RuntimeError, match="Unsafe path"):
        ns["vs_unzip"](str(z), str(tmp_path / "dst"))


def test_user_text_cannot_inject_code():
    fw = REGISTRY["f5_tts"]
    evil = "\")\nimport os; os.system('rm -rf /')\n#'''"
    _, steps, params = fw.normalize("infer", None, {"text": evil})
    src = fw.build_script("infer", {"job_id": "j", "voice_slug": "v", "params": params,
                                    "inputs": {"voice": None, "ref_audio": "/content/r.wav"}, "steps": steps})
    ns = {}
    header = src.split("\n# ----")[0]
    exec(header, ns)
    assert ns["CONFIG"]["params"]["text"] == evil
    assert "\nimport os; os.system" not in src
