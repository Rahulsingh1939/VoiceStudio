"""Job lifecycle: provision a Colab VM, upload inputs, run the generated
script, stream progress, download artifacts, release the VM."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import threading
import time
import uuid
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from .colab import ColabCLI, meaningful_lines, stream_lines
from .config import GPU_CHOICES, Paths
from .frameworks import get_framework, slugify

MARKER = "@@VS "
TERMINAL = {"completed", "failed", "cancelled"}
MAX_MEMORY_LOG = 5000
SAFE_NAME = re.compile(r"[^A-Za-z0-9._-]+")


def safe_filename(name: str, fallback: str = "file") -> str:
    base = Path(name).name
    cleaned = SAFE_NAME.sub("_", base).strip("._")
    return (cleaned or fallback)[:120]


@dataclass
class Artifact:
    name: str
    kind: str
    remote: str
    size: int = 0
    primary: bool = False
    path: Optional[str] = None  # local path once downloaded


@dataclass
class StepState:
    id: str
    label: str
    status: str = "pending"  # pending | running | done | failed | skipped
    progress: float = 0.0
    seconds: Optional[float] = None


@dataclass
class Job:
    id: str
    name: str
    framework: str
    task: str
    gpu: str
    high_mem: bool
    keep_session: bool
    params: Dict[str, Any]
    inputs: Dict[str, Optional[str]]  # key -> local file path
    steps: List[StepState]
    state: str = "queued"  # queued | provisioning | uploading | running | downloading | stopping | completed | failed | cancelled
    phase: str = "Queued"
    error: Optional[str] = None
    session: Optional[str] = None
    colab_url: Optional[str] = None
    gpu_info: Optional[dict] = None
    artifacts: List[Artifact] = field(default_factory=list)
    created_at: float = field(default_factory=time.time)
    started_at: Optional[float] = None
    finished_at: Optional[float] = None
    log_lines: int = 0

    @property
    def voice_slug(self) -> str:
        return slugify(self.name)

    def progress(self) -> float:
        active = [s for s in self.steps if s.status != "skipped"]
        if self.state == "completed":
            return 1.0
        if not active:
            return 0.0
        total = sum(1.0 if s.status in ("done", "failed") else s.progress for s in active)
        # Reserve 5% each for provisioning and downloading.
        return min(0.99, 0.05 + 0.9 * total / len(active))

    def to_dict(self) -> dict:
        d = asdict(self)
        d["progress"] = round(self.progress(), 4)
        d["voice_slug"] = self.voice_slug
        for a in d["artifacts"]:
            a["downloaded"] = bool(a.get("path"))
        return d


class JobManager:
    def __init__(self, paths: Paths, cli_factory: Callable[[], ColabCLI]):
        self.paths = paths
        self.cli_factory = cli_factory
        self._jobs: Dict[str, Job] = {}
        self._logs: Dict[str, List[str]] = {}
        self._procs: Dict[str, subprocess.Popen] = {}
        self._cancel: Dict[str, threading.Event] = {}
        self._lock = threading.RLock()
        self._load()

    # ---- persistence ----------------------------------------------------
    def job_dir(self, job_id: str) -> Path:
        return self.paths.jobs / job_id

    def _save(self, job: Job) -> None:
        d = self.job_dir(job.id)
        d.mkdir(parents=True, exist_ok=True)
        tmp = d / "job.json.tmp"
        tmp.write_text(json.dumps(asdict(job), indent=2), "utf-8")
        tmp.replace(d / "job.json")

    def _load(self) -> None:
        for f in sorted(self.paths.jobs.glob("*/job.json")):
            try:
                raw = json.loads(f.read_text("utf-8"))
                raw["steps"] = [StepState(**s) for s in raw.get("steps", [])]
                raw["artifacts"] = [Artifact(**a) for a in raw.get("artifacts", [])]
                job = Job(**raw)
            except (TypeError, ValueError, json.JSONDecodeError):
                continue
            if job.state not in TERMINAL:
                # The backend restarted mid-job; the VM may still be allocated.
                job.state = "failed"
                job.error = (f"VoiceStudio was closed while this job was running. Colab session "
                             f"'{job.session}' may still be active: stop it under Settings > Colab sessions.")
                job.finished_at = job.finished_at or time.time()
                self._save(job)
            self._jobs[job.id] = job
            log = f.parent / "log.txt"
            lines = log.read_text("utf-8", errors="replace").splitlines() if log.exists() else []
            self._logs[job.id] = lines[-MAX_MEMORY_LOG:]

    # ---- queries --------------------------------------------------------
    def list(self) -> List[Job]:
        with self._lock:
            return sorted(self._jobs.values(), key=lambda j: j.created_at, reverse=True)

    def get(self, job_id: str) -> Job:
        with self._lock:
            job = self._jobs.get(job_id)
        if not job:
            raise KeyError(job_id)
        return job

    def logs(self, job_id: str, since: int = 0) -> dict:
        with self._lock:
            job = self.get(job_id)
            lines = self._logs.get(job_id, [])
            offset = job.log_lines - len(lines)  # number of lines dropped from memory
            start = max(since - offset, 0)
            return {"next": job.log_lines, "lines": lines[start:]}

    def voices(self, framework: Optional[str] = None) -> List[Job]:
        out = []
        for j in self.list():
            if j.task == "train" and j.state == "completed" and self.primary_model(j):
                if framework is None or j.framework == framework:
                    out.append(j)
        return out

    @staticmethod
    def primary_model(job: Job) -> Optional[Artifact]:
        for a in job.artifacts:
            if a.kind == "model" and a.path and Path(a.path).exists():
                return a
        return None

    # ---- creation -------------------------------------------------------
    def create(self, *, framework: str, task: str, name: str, gpu: str, high_mem: bool,
               keep_session: bool, steps: Optional[List[str]], params: Dict[str, Any],
               inputs: Dict[str, Dict[str, str]], resolve_upload: Callable[[str], Path]) -> Job:
        fw = get_framework(framework)
        task_def, chosen, clean = fw.normalize(task, steps, params or {})
        if gpu not in GPU_CHOICES:
            raise ValueError(f"GPU must be one of {GPU_CHOICES}")
        name = (name or "").strip()[:80] or f"{fw.name} {task_def.label}"

        local_inputs: Dict[str, Optional[str]] = {}
        for inp in task_def.inputs:
            ref = (inputs or {}).get(inp.key) or {}
            path: Optional[Path] = None
            if ref.get("upload_id"):
                path = resolve_upload(ref["upload_id"])
            elif ref.get("voice_id") and inp.kind == "voice":
                src = self.get(ref["voice_id"])
                if src.framework != framework:
                    raise ValueError(f"'{src.name}' is a {src.framework} voice, not {framework}")
                art = self.primary_model(src)
                if not art:
                    raise ValueError(f"'{src.name}' has no downloaded model")
                path = Path(art.path)
            if path is None and inp.required:
                raise ValueError(f"Missing input: {inp.label}")
            local_inputs[inp.key] = str(path) if path else None
        if framework == "f5_tts" and task == "infer" and not (local_inputs.get("voice") or local_inputs.get("ref_audio")):
            raise ValueError("Choose a trained voice or upload a reference clip.")

        job = Job(
            id=uuid.uuid4().hex[:12], name=name, framework=framework, task=task, gpu=gpu,
            high_mem=bool(high_mem), keep_session=bool(keep_session), params=clean,
            inputs=local_inputs,
            steps=[StepState(s.id, s.label, "pending" if s.id in chosen else "skipped") for s in task_def.steps],
        )
        with self._lock:
            self._jobs[job.id] = job
            self._logs[job.id] = []
            self._cancel[job.id] = threading.Event()
        self._save(job)
        threading.Thread(target=self._run, args=(job.id,), daemon=True, name=f"job-{job.id}").start()
        return job

    def delete(self, job_id: str) -> None:
        job = self.get(job_id)
        if job.state not in TERMINAL:
            raise ValueError("Cancel the job before deleting it.")
        with self._lock:
            self._jobs.pop(job_id, None)
            self._logs.pop(job_id, None)
        shutil.rmtree(self.job_dir(job_id), ignore_errors=True)

    def cancel(self, job_id: str) -> Job:
        job = self.get(job_id)
        if job.state in TERMINAL:
            return job
        ev = self._cancel.get(job_id)
        if ev:
            ev.set()
        proc = self._procs.get(job_id)
        if proc and proc.poll() is None:
            proc.terminate()
        self._log(job, "[voicestudio] Cancellation requested")
        return job

    # ---- internals ------------------------------------------------------
    def _log(self, job: Job, line: str) -> None:
        with self._lock:
            buf = self._logs.setdefault(job.id, [])
            buf.append(line)
            if len(buf) > MAX_MEMORY_LOG:
                del buf[: len(buf) - MAX_MEMORY_LOG]
            job.log_lines += 1
        with open(self.job_dir(job.id) / "log.txt", "a", encoding="utf-8") as f:
            f.write(line + "\n")

    def _set(self, job: Job, state: str, phase: str) -> None:
        with self._lock:
            job.state, job.phase = state, phase
        self._log(job, f"[voicestudio] {phase}")
        self._save(job)

    def _check_cancel(self, job: Job) -> None:
        if self._cancel[job.id].is_set():
            raise _Cancelled()

    def _handle_marker(self, job: Job, payload: str) -> None:
        try:
            ev = json.loads(payload)
        except json.JSONDecodeError:
            return
        kind = ev.get("type")
        with self._lock:
            if kind == "step":
                for s in job.steps:
                    if s.id == ev.get("id"):
                        s.status = ev.get("status", s.status)
                        if s.status == "done":
                            s.progress = 1.0
                        s.seconds = ev.get("seconds", s.seconds)
                        job.phase = f"{s.label}…" if s.status == "running" else job.phase
            elif kind == "progress":
                for s in job.steps:
                    if s.id == ev.get("id"):
                        s.progress = float(ev.get("value", 0))
            elif kind == "artifact":
                job.artifacts.append(Artifact(
                    name=safe_filename(ev.get("name", "output")), kind=ev.get("kind", "file"),
                    remote=str(ev.get("remote")), size=int(ev.get("size", 0)),
                    primary=bool(ev.get("primary"))))
            elif kind == "info" and "gpu" in ev:
                job.gpu_info = ev["gpu"]
        if kind in ("step", "artifact", "info"):
            self._save(job)

    def _on_line(self, job: Job, line: str) -> None:
        idx = line.find(MARKER)
        if idx != -1:
            self._handle_marker(job, line[idx + len(MARKER):])
        else:
            self._log(job, line)

    def _cli_step(self, job: Job, result, what: str) -> None:
        for l in result.output.splitlines():
            if l.strip():
                self._log(job, l)
        if not result.ok:
            raise RuntimeError(f"{what} failed: " + (_last_line(result.output) or f"exit {result.returncode}"))

    def _run(self, job_id: str) -> None:
        job = self.get(job_id)
        cli = self.cli_factory()
        job.started_at = time.time()
        session_created = False
        final = ("failed", "Failed")
        try:
            fw = get_framework(job.framework)
            # 1. Provision.
            job.session = f"vs-{job.id[:8]}"
            self._set(job, "provisioning", f"Requesting a {job.gpu} runtime on Google Colab")
            self._check_cancel(job)
            r = cli.new(job.session, job.gpu, job.high_mem)
            self._cli_step(job, r, f"Allocating a {job.gpu} runtime")
            session_created = True
            job.colab_url = cli.url(job.session)

            # 2. Upload inputs.
            remote_inputs: Dict[str, Optional[str]] = {}
            for key, local in job.inputs.items():
                if not local:
                    remote_inputs[key] = None
                    continue
                self._check_cancel(job)
                remote = f"/content/vs_in_{key}_{safe_filename(Path(local).name)}"
                self._set(job, "uploading", f"Uploading {Path(local).name}")
                self._cli_step(job, cli.upload(job.session, local, remote), f"Uploading {key}")
                remote_inputs[key] = remote

            # 3. Execute the generated pipeline.
            config = {
                "job_id": job.id, "voice_slug": job.voice_slug, "params": job.params,
                "inputs": remote_inputs, "steps": [s.id for s in job.steps if s.status != "skipped"],
            }
            script = self.job_dir(job.id) / "remote_job.py"
            script.write_text(fw.build_script(job.task, config), "utf-8")
            self._check_cancel(job)
            self._set(job, "running", "Running pipeline on Colab")
            proc = cli.exec_file(job.session, str(script))
            self._procs[job.id] = proc
            rc = stream_lines(proc, lambda l: self._on_line(job, l))
            self._procs.pop(job.id, None)
            self._check_cancel(job)
            if rc != 0:
                for s in job.steps:
                    if s.status == "running":
                        s.status = "failed"
                raise RuntimeError(f"The pipeline failed on Colab (exit code {rc}). See the log for details.")

            # 4. Download artifacts.
            out_dir = self.job_dir(job.id) / "artifacts"
            out_dir.mkdir(exist_ok=True)
            for a in job.artifacts:
                self._check_cancel(job)
                self._set(job, "downloading", f"Downloading {a.name}")
                local = out_dir / a.name
                self._cli_step(job, cli.download(job.session, a.remote, str(local)), f"Downloading {a.name}")
                if not local.exists():
                    raise RuntimeError(f"Download of {a.name} reported success but no file was written")
                a.path, a.size = str(local), local.stat().st_size
            if not any(a.primary and a.path for a in job.artifacts):
                raise RuntimeError("The pipeline finished but produced no output file.")
            final = ("completed", "Completed")
        except _Cancelled:
            final = ("cancelled", "Cancelled")
        except Exception as e:  # noqa: BLE001 - surface every failure to the UI
            final = ("failed", "Failed")
            job.error = str(e)
            self._log(job, f"[voicestudio] ERROR: {e}")
        finally:
            self._procs.pop(job.id, None)
            if session_created and not job.keep_session:
                self._set(job, "stopping", f"Releasing Colab session {job.session}")
                r = cli.stop(job.session)
                if not r.ok:
                    self._log(job, f"[voicestudio] WARNING: could not stop session {job.session}: "
                                   f"{_last_line(r.output)}. Stop it under Settings > Colab sessions.")
            elif session_created:
                self._log(job, f"[voicestudio] Keeping Colab session {job.session} alive (stop it when done)")
            # Report the final state only once the VM has been released.
            job.state, job.phase = final
            job.finished_at = time.time()
            self._log(job, f"[voicestudio] Job {job.state}")
            self._save(job)


class _Cancelled(Exception):
    pass


def _last_line(text: str) -> str:
    lines = meaningful_lines(text)
    return lines[-1] if lines else ""
