"""HTTP API used by the Tauri UI. Bound to 127.0.0.1 and protected by a
per-launch token (header `X-VS-Token`, or `?token=` for download links)."""

from __future__ import annotations

import hmac
import subprocess
import sys
import threading
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, File, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import __version__
from .colab import ColabCLI, EMAIL_RE, LoginFlow, meaningful_lines
from .config import GPU_CHOICES, Paths, SettingsStore
from .frameworks import REGISTRY
from .jobs import JobManager, safe_filename

AUDIO_EXT = {".wav", ".mp3", ".m4a", ".flac", ".ogg", ".opus", ".aac", ".webm"}
MODEL_EXT = {".zip"}
MAX_UPLOAD = 2 * 1024**3  # 2 GiB
TAURI_ORIGINS = ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"]


class JobRequest(BaseModel):
    framework: str
    task: str
    name: str = ""
    gpu: Optional[str] = None
    high_mem: Optional[bool] = None
    keep_session: Optional[bool] = None
    steps: Optional[List[str]] = None
    params: Dict[str, Any] = Field(default_factory=dict)
    inputs: Dict[str, Dict[str, str]] = Field(default_factory=dict)


class CodeRequest(BaseModel):
    code: str


def create_app(data_dir: Path, token: str, ui_dir: Optional[Path] = None) -> FastAPI:
    paths = Paths(data_dir)
    settings = SettingsStore(paths.settings_file)

    def cli() -> ColabCLI:
        s = settings.get()
        return ColabCLI(binary=s.colab_binary, auth_mode=s.auth_mode)

    jobs = JobManager(paths, cli)
    login: Dict[str, Optional[LoginFlow]] = {"flow": None}
    install_state = {"running": False, "output": "", "ok": None}

    app = FastAPI(title="VoiceStudio backend", version=__version__)
    app.add_middleware(CORSMiddleware, allow_origins=TAURI_ORIGINS, allow_methods=["*"],
                       allow_headers=["*"])

    @app.middleware("http")
    async def require_token(request: Request, call_next):
        if request.url.path.startswith("/api/") and request.method != "OPTIONS" \
                and request.url.path != "/api/health":
            supplied = request.headers.get("x-vs-token") or request.query_params.get("token") or ""
            if not hmac.compare_digest(supplied, token):
                return JSONResponse({"detail": "Invalid or missing token"}, status_code=401)
        return await call_next(request)

    def bad(e: Exception, code: int = 400):
        raise HTTPException(status_code=code, detail=str(e))

    # ---- meta -----------------------------------------------------------
    @app.get("/api/health")
    def health():
        return {"ok": True, "version": __version__}

    @app.get("/api/frameworks")
    def frameworks():
        return {"frameworks": [f.describe() for f in REGISTRY.values()], "gpus": GPU_CHOICES}

    @app.get("/api/settings")
    def get_settings():
        return settings.get().__dict__

    @app.put("/api/settings")
    def put_settings(changes: Dict[str, Any]):
        try:
            return settings.update(changes).__dict__
        except (ValueError, TypeError) as e:
            bad(e)

    # ---- Colab account --------------------------------------------------
    @app.get("/api/colab/status")
    def colab_status(check_auth: bool = True):
        c = cli()
        binary = c.binary
        out: Dict[str, Any] = {"installed": bool(binary), "binary": binary, "version": None,
                               "auth_mode": c.auth_mode, "signed_in": False, "email": None, "message": ""}
        if not binary:
            out["message"] = "Colab CLI not found."
            return out
        out["version"] = c.version()
        if check_auth:
            r = c.whoami()
            out["signed_in"] = r.ok
            if r.ok:
                m = EMAIL_RE.search(r.output)
                out["email"] = m.group(0) if m else None
            elif "accounts.google.com" in r.output or not r.output.strip():
                out["message"] = "Not signed in."
            else:
                out["message"] = (meaningful_lines(r.output) or ["Not signed in."])[-1]
        return out

    @app.post("/api/colab/install")
    def colab_install():
        if install_state["running"]:
            return install_state

        def work():
            p = subprocess.run([sys.executable, "-m", "pip", "install", "--upgrade", "google-colab-cli"],
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            install_state.update(running=False, ok=p.returncode == 0, output=p.stdout[-4000:])

        install_state.update(running=True, ok=None, output="Installing google-colab-cli…")
        threading.Thread(target=work, daemon=True).start()
        return install_state

    @app.get("/api/colab/install")
    def colab_install_state():
        return install_state

    @app.post("/api/colab/login")
    def login_start():
        old = login["flow"]
        if old and old.snapshot()["state"] in ("starting", "awaiting_code", "verifying"):
            old.cancel()
        flow = LoginFlow(cli()).start()
        login["flow"] = flow
        return _wait_for_url(flow)

    @app.get("/api/colab/login")
    def login_state():
        f = login["flow"]
        return f.snapshot() if f else {"state": "idle"}

    @app.post("/api/colab/login/code")
    def login_code(req: CodeRequest):
        f = login["flow"]
        if not f:
            bad(ValueError("Start the sign-in first."))
        try:
            f.submit_code(req.code)
        except ValueError as e:
            bad(e)
        return f.snapshot()

    @app.delete("/api/colab/login")
    def login_cancel():
        f = login["flow"]
        if f:
            f.cancel()
        return {"state": "cancelled"}

    @app.post("/api/colab/logout")
    def logout():
        r = cli().logout()
        return {"ok": r.ok, "output": r.output}

    @app.get("/api/colab/usage")
    def usage():
        r = cli().usage()
        return {"ok": r.ok, "output": r.output.strip()}

    @app.get("/api/colab/sessions")
    def sessions():
        r = cli().sessions()
        return {"ok": r.ok, "output": r.output.strip()}

    @app.post("/api/colab/sessions/{name}/stop")
    def stop_session(name: str):
        if not all(ch.isalnum() or ch in "-_" for ch in name):
            bad(ValueError("Invalid session name"))
        r = cli().stop(name)
        return {"ok": r.ok, "output": r.output.strip()}

    # ---- uploads --------------------------------------------------------
    @app.post("/api/uploads")
    async def upload(file: UploadFile = File(...)):
        name = safe_filename(file.filename or "upload")
        ext = Path(name).suffix.lower()
        if ext not in AUDIO_EXT | MODEL_EXT:
            bad(ValueError(f"Unsupported file type '{ext}'. Use audio ({', '.join(sorted(AUDIO_EXT))}) or a model .zip"))
        uid = uuid.uuid4().hex
        d = paths.uploads / uid
        d.mkdir(parents=True)
        dst = d / name
        size = 0
        with open(dst, "wb") as out:
            while chunk := await file.read(1024 * 1024):
                size += len(chunk)
                if size > MAX_UPLOAD:
                    out.close()
                    dst.unlink()
                    d.rmdir()
                    bad(ValueError("File is larger than 2 GB"), 413)
                out.write(chunk)
        return {"id": uid, "name": name, "size": size, "kind": "model" if ext in MODEL_EXT else "audio"}

    def resolve_upload(uid: str) -> Path:
        if not uid.isalnum():
            raise ValueError("Invalid upload id")
        files = list((paths.uploads / uid).glob("*"))
        if not files:
            raise ValueError("Upload not found; please add the file again")
        return files[0]

    # ---- jobs -----------------------------------------------------------
    @app.post("/api/jobs")
    def create_job(req: JobRequest):
        s = settings.get()
        try:
            job = jobs.create(
                framework=req.framework, task=req.task, name=req.name, gpu=req.gpu or s.default_gpu,
                high_mem=s.high_mem if req.high_mem is None else req.high_mem,
                keep_session=s.keep_session if req.keep_session is None else req.keep_session,
                steps=req.steps, params=req.params, inputs=req.inputs, resolve_upload=resolve_upload)
        except (ValueError, KeyError) as e:
            bad(e)
        return job.to_dict()

    @app.get("/api/jobs")
    def list_jobs():
        return {"jobs": [j.to_dict() for j in jobs.list()]}

    def _job(job_id: str):
        try:
            return jobs.get(job_id)
        except KeyError:
            raise HTTPException(404, "Job not found") from None

    @app.get("/api/jobs/{job_id}")
    def get_job(job_id: str, log_from: int = 0):
        job = _job(job_id)
        return {"job": job.to_dict(), "log": jobs.logs(job_id, log_from)}

    @app.post("/api/jobs/{job_id}/cancel")
    def cancel_job(job_id: str):
        _job(job_id)
        return jobs.cancel(job_id).to_dict()

    @app.delete("/api/jobs/{job_id}")
    def delete_job(job_id: str):
        _job(job_id)
        try:
            jobs.delete(job_id)
        except ValueError as e:
            bad(e)
        return {"ok": True}

    @app.get("/api/jobs/{job_id}/artifacts/{name}")
    def artifact(job_id: str, name: str):
        job = _job(job_id)
        for a in job.artifacts:
            if a.name == name and a.path and Path(a.path).exists():
                media = "audio/wav" if name.endswith(".wav") else "application/octet-stream"
                return FileResponse(a.path, filename=a.name, media_type=media)
        raise HTTPException(404, "Artifact not found")

    @app.get("/api/voices")
    def voices(framework: Optional[str] = None):
        return {"voices": [j.to_dict() for j in jobs.voices(framework)]}

    if ui_dir and ui_dir.is_dir():
        # Browser mode (no Tauri): serve the UI from the same origin.
        app.mount("/", StaticFiles(directory=str(ui_dir), html=True), name="ui")

    return app


def _wait_for_url(flow: LoginFlow, timeout: float = 20.0) -> dict:
    import time

    t0 = time.time()
    while time.time() - t0 < timeout:
        snap = flow.snapshot()
        if snap["state"] != "starting":
            return snap
        time.sleep(0.1)
    return flow.snapshot()
