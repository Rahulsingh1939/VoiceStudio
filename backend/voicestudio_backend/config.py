"""Data directory layout and persisted user settings."""

from __future__ import annotations

import json
import os
import threading
from dataclasses import asdict, dataclass, field
from pathlib import Path

GPU_CHOICES = ["T4", "L4", "G4", "A100", "H100"]
AUTH_MODES = ["oauth2", "adc"]


def default_data_dir() -> Path:
    env = os.environ.get("VOICESTUDIO_DATA_DIR")
    if env:
        return Path(env).expanduser()
    xdg = os.environ.get("XDG_DATA_HOME") or str(Path.home() / ".local" / "share")
    return Path(xdg) / "voicestudio"


@dataclass
class Settings:
    auth_mode: str = "oauth2"
    default_gpu: str = "T4"
    high_mem: bool = False
    # Keep the Colab VM alive after a job (useful for debugging, costs compute units).
    keep_session: bool = False
    # Optional explicit path to the `colab` binary.
    colab_binary: str = ""

    def validate(self) -> None:
        if self.auth_mode not in AUTH_MODES:
            raise ValueError(f"auth_mode must be one of {AUTH_MODES}")
        if self.default_gpu not in GPU_CHOICES:
            raise ValueError(f"default_gpu must be one of {GPU_CHOICES}")


@dataclass
class Paths:
    root: Path
    uploads: Path = field(init=False)
    jobs: Path = field(init=False)
    settings_file: Path = field(init=False)

    def __post_init__(self) -> None:
        self.root = Path(self.root)
        self.uploads = self.root / "uploads"
        self.jobs = self.root / "jobs"
        self.settings_file = self.root / "settings.json"
        for p in (self.root, self.uploads, self.jobs):
            p.mkdir(parents=True, exist_ok=True)


class SettingsStore:
    def __init__(self, path: Path):
        self._path = path
        self._lock = threading.Lock()
        self._settings = self._load()

    def _load(self) -> Settings:
        if self._path.exists():
            try:
                raw = json.loads(self._path.read_text("utf-8"))
                known = {k: v for k, v in raw.items() if k in Settings.__dataclass_fields__}
                s = Settings(**known)
                s.validate()
                return s
            except (ValueError, TypeError, json.JSONDecodeError):
                pass
        return Settings()

    def get(self) -> Settings:
        with self._lock:
            return Settings(**asdict(self._settings))

    def update(self, changes: dict) -> Settings:
        with self._lock:
            data = asdict(self._settings)
            for k, v in changes.items():
                if k not in data:
                    raise ValueError(f"Unknown setting: {k}")
                data[k] = v
            s = Settings(**data)
            s.validate()
            self._settings = s
            tmp = self._path.with_suffix(".tmp")
            tmp.write_text(json.dumps(asdict(s), indent=2), "utf-8")
            tmp.replace(self._path)
            return Settings(**asdict(s))
