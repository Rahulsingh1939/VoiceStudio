"""Thin wrapper around the official Google Colab CLI (`colab`).

Every method shells out to the CLI with an argv list (never a shell string), so
user-provided values cannot be interpreted by a shell.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, List, Optional

EMAIL_RE = re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+")
AUTH_URL_RE = re.compile(r"https://accounts\.google\.com/\S+")
ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]")


class ColabError(RuntimeError):
    def __init__(self, message: str, output: str = ""):
        super().__init__(message)
        self.output = output


@dataclass
class CmdResult:
    returncode: int
    output: str

    @property
    def ok(self) -> bool:
        return self.returncode == 0


BOX_CHARS = set("─━│┃╭╮╰╯┌┐└┘├┤┬┴┼═║ ")


def _clean(text: str) -> str:
    return ANSI_RE.sub("", text)


def meaningful_lines(text: str) -> List[str]:
    """Lines with content, minus the CLI's rich box borders."""
    out = []
    for line in text.splitlines():
        stripped = line.strip().strip("│┃║").strip()
        if stripped and not set(stripped) <= BOX_CHARS:
            out.append(stripped)
    return out


def _cli_env() -> dict:
    env = dict(os.environ)
    # Plain, wide, uncoloured output so it can be parsed and shown in the GUI.
    env.update({"NO_COLOR": "1", "TERM": "dumb", "COLUMNS": "200", "PYTHONUNBUFFERED": "1"})
    return env


def find_colab_binary(explicit: str = "") -> Optional[str]:
    candidates = [explicit, os.environ.get("VOICESTUDIO_COLAB_BIN", "")]
    # The CLI installed into the backend's own environment (pyproject dependency).
    candidates.append(str(Path(sys.executable).parent / "colab"))
    for c in candidates:
        if c and Path(c).is_file() and os.access(c, os.X_OK):
            return c
    return shutil.which("colab")


class ColabCLI:
    def __init__(self, binary: str = "", auth_mode: str = "oauth2", state_file: Optional[str] = None):
        self.explicit_binary = binary
        self.auth_mode = auth_mode
        self.state_file = state_file

    # ---- plumbing -------------------------------------------------------
    @property
    def binary(self) -> Optional[str]:
        return find_colab_binary(self.explicit_binary)

    def _argv(self, args: List[str]) -> List[str]:
        b = self.binary
        if not b:
            raise ColabError("The Colab CLI is not installed. Install it from Settings or run: pip install google-colab-cli")
        argv = [b, "--auth", self.auth_mode]
        if self.state_file:
            argv += ["--config", self.state_file]
        return argv + args

    def run(self, args: List[str], timeout: float = 120, stdin_text: Optional[str] = None) -> CmdResult:
        try:
            p = subprocess.run(
                self._argv(args),
                input=stdin_text,
                stdin=None if stdin_text is not None else subprocess.DEVNULL,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                timeout=timeout,
                env=_cli_env(),
            )
        except subprocess.TimeoutExpired as e:
            out = e.output.decode() if isinstance(e.output, bytes) else (e.output or "")
            return CmdResult(124, _clean(out) + f"\n[timed out after {timeout:.0f}s]")
        return CmdResult(p.returncode, _clean(p.stdout or ""))

    def popen(self, args: List[str], stdin=subprocess.DEVNULL) -> subprocess.Popen:
        return subprocess.Popen(
            self._argv(args),
            stdin=stdin,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
            env=_cli_env(),
        )

    # ---- account --------------------------------------------------------
    def version(self) -> Optional[str]:
        if not self.binary:
            return None
        r = self.run(["version"], timeout=30)
        m = re.search(r"\d+\.\d+(?:\.\d+)?\S*", r.output)
        return m.group(0) if (r.ok and m) else None

    def whoami(self) -> CmdResult:
        # With stdin closed, an unauthenticated CLI prints the consent URL and
        # aborts at the code prompt instead of hanging.
        return self.run(["whoami"], timeout=45)

    def usage(self) -> CmdResult:
        return self.run(["usage"], timeout=60)

    def sessions(self) -> CmdResult:
        return self.run(["sessions"], timeout=60)

    def logout(self) -> CmdResult:
        r = self.run(["logout"], timeout=30)
        if r.ok:
            return r
        # Older CLI releases (<= 0.8) have no `logout`; clear the cached token
        # the same way the CLI stores it.
        msgs = []
        try:
            import keyring  # dependency of google-colab-cli

            keyring.delete_password("google-colab-cli", "oauth_token")
            msgs.append("Removed OAuth token from the OS keyring.")
        except Exception as e:  # noqa: BLE001 - report whatever the keyring says
            msgs.append(f"Keyring: {e}")
        legacy = Path.home() / ".config" / "colab-cli" / "token.json"
        if legacy.exists():
            legacy.unlink()
            msgs.append("Removed legacy token file.")
        return CmdResult(0, "\n".join(msgs))

    # ---- sessions & files ----------------------------------------------
    def new(self, session: str, gpu: Optional[str], high_mem: bool = False) -> CmdResult:
        args = ["new", "-s", session]
        if gpu:
            args += ["--gpu", gpu]
        if high_mem:
            args.append("--high-mem")
        return self.run(args, timeout=900)

    def stop(self, session: str) -> CmdResult:
        return self.run(["stop", "-s", session], timeout=180)

    def url(self, session: str) -> Optional[str]:
        r = self.run(["url", "-s", session], timeout=60)
        m = re.search(r"https://\S+", r.output)
        return m.group(0) if (r.ok and m) else None

    def upload(self, session: str, local: str, remote: str) -> CmdResult:
        return self.run(["upload", "-s", session, local, remote], timeout=6 * 3600)

    def download(self, session: str, remote: str, local: str) -> CmdResult:
        return self.run(["download", "-s", session, remote, local], timeout=6 * 3600)

    def exec_file(self, session: str, script: str) -> subprocess.Popen:
        # --timeout 0: training phases can be silent for a long time.
        return self.popen(["exec", "-s", session, "--timeout", "0", "-f", script])


class LoginFlow:
    """Drives the CLI's OAuth "remote" flow from the GUI.

    The CLI prints a Google consent URL, then waits for the authorization code
    on stdin. We surface the URL to the UI and feed back the code the user pastes.
    """

    def __init__(self, cli: ColabCLI):
        self.cli = cli
        self.state = "starting"  # starting | awaiting_code | verifying | signed_in | failed | cancelled
        self.url: Optional[str] = None
        self.email: Optional[str] = None
        self.message = ""
        self._out: List[str] = []
        self._lock = threading.Lock()
        self._proc: Optional[subprocess.Popen] = None
        self.started_at = time.time()

    def start(self) -> "LoginFlow":
        try:
            self._proc = self.cli.popen(["whoami"], stdin=subprocess.PIPE)
        except (ColabError, OSError) as e:
            self.state, self.message = "failed", str(e)
            return self
        threading.Thread(target=self._reader, daemon=True).start()
        return self

    def _reader(self) -> None:
        assert self._proc and self._proc.stdout
        for raw in self._proc.stdout:
            line = _clean(raw.rstrip("\n"))
            with self._lock:
                self._out.append(line)
                m = AUTH_URL_RE.search(line)
                if m and not self.url:
                    self.url = m.group(0)
                    self.state = "awaiting_code"
        rc = self._proc.wait()
        with self._lock:
            text = "\n".join(self._out)
            if self.state == "cancelled":
                return
            if rc == 0:
                self.state = "signed_in"
                m = EMAIL_RE.search(text)
                self.email = m.group(0) if m else None
                self.message = "Signed in to Google Colab."
            else:
                self.state = "failed"
                tail = meaningful_lines(text)[-3:]
                self.message = "\n".join(tail) or f"colab exited with {rc}"

    def submit_code(self, code: str) -> None:
        code = code.strip()
        if not code or any(c.isspace() for c in code):
            raise ValueError("Paste the authorization code exactly as Google shows it.")
        with self._lock:
            if self.state != "awaiting_code" or not self._proc or not self._proc.stdin:
                raise ValueError(f"Login is not waiting for a code (state: {self.state}).")
            self.state = "verifying"
        self._proc.stdin.write(code + "\n")
        self._proc.stdin.flush()
        self._proc.stdin.close()

    def cancel(self) -> None:
        with self._lock:
            self.state = "cancelled"
        if self._proc and self._proc.poll() is None:
            self._proc.kill()

    def snapshot(self) -> dict:
        with self._lock:
            return {"state": self.state, "url": self.url, "email": self.email, "message": self.message}


def stream_lines(proc: subprocess.Popen, on_line: Callable[[str], None]) -> int:
    assert proc.stdout
    for raw in proc.stdout:
        on_line(_clean(raw.rstrip("\n")))
    return proc.wait()
