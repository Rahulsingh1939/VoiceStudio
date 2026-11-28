#!/usr/bin/env python3
"""Stand-in for the `colab` CLI used by the tests.

The fake VM's /content lives in $FAKE_COLAB_ROOT/vm. Calls are appended to
$FAKE_COLAB_ROOT/calls.log. `exec` does not run the script; it reads the injected
CONFIG and emits the same @@VS markers a real run would.
"""
import ast
import json
import os
import re
import shutil
import sys
from pathlib import Path

ROOT = Path(os.environ["FAKE_COLAB_ROOT"])
VM = ROOT / "vm"
SIGNED = ROOT / "signed_in"


def vm_path(remote):
    assert remote.startswith("/content/"), remote
    return VM / remote[len("/content/"):]


def main(argv):
    # strip global options
    while argv and argv[0].startswith("--"):
        argv = argv[2:] if argv[0] in ("--auth", "--config") else argv[1:]
    cmd, rest = argv[0], argv[1:]
    with open(ROOT / "calls.log", "a") as f:
        f.write(json.dumps([cmd] + rest) + "\n")
    opts = {}
    pos = []
    i = 0
    while i < len(rest):
        if rest[i] in ("-s", "--gpu", "-f", "--timeout"):
            opts[rest[i]] = rest[i + 1]
            i += 2
        elif rest[i].startswith("--"):
            opts[rest[i]] = True
            i += 1
        else:
            pos.append(rest[i])
            i += 1

    if cmd == "version":
        print("Version: 0.8.0")
    elif cmd == "whoami":
        if SIGNED.exists():
            print("Email: tester@example.com")
            return 0
        print("To authorize colab-cli, visit this URL in any browser:\n")
        print("  https://accounts.google.com/o/oauth2/auth?client_id=fake&state=x\n", flush=True)
        sys.stdout.write("Enter the authorization code: ")
        sys.stdout.flush()
        code = sys.stdin.readline().strip()
        if code == "GOOD-CODE":
            SIGNED.touch()
            print("\nEmail: tester@example.com")
            return 0
        print("\nAborted.")
        return 1
    elif cmd == "logout":
        print("No such command 'logout'.")
        return 2
    elif cmd == "new":
        if os.environ.get("FAKE_COLAB_NO_GPU"):
            print("Error: 400 no quota for accelerator")
            return 1
        VM.mkdir(parents=True, exist_ok=True)
        print(f"Created session {opts['-s']} ({opts.get('--gpu', 'CPU')})")
    elif cmd == "url":
        print(f"https://colab.research.google.com/fake#{opts['-s']}")
    elif cmd == "upload":
        dst = vm_path(pos[1])
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(pos[0], dst)
        print(f"Uploaded {pos[0]} -> {pos[1]}")
    elif cmd == "download":
        shutil.copy(vm_path(pos[0]), pos[1])
        print(f"Downloaded {pos[0]}")
    elif cmd == "stop":
        print(f"Stopped {opts['-s']}")
    elif cmd == "sessions":
        print("vs-abc  T4  IDLE")
    elif cmd == "usage":
        print("Balance: 100 compute units")
    elif cmd == "exec":
        src = Path(opts["-f"]).read_text()
        lit = re.search(r"CONFIG = _vs_json\.loads\((.*)\)\n", src).group(1)
        config = json.loads(ast.literal_eval(lit))
        for key, remote in config["inputs"].items():
            if remote and not vm_path(remote).exists():
                print(f"missing input {remote}")
                return 1
        fail_at = os.environ.get("FAKE_COLAB_FAIL_STEP")
        for step in config["steps"]:
            print("@@VS " + json.dumps({"type": "step", "id": step, "status": "running"}), flush=True)
            print(f"working on {step}")
            print("@@VS " + json.dumps({"type": "progress", "id": step, "value": 0.5}))
            if step == fail_at:
                print("@@VS " + json.dumps({"type": "step", "id": step, "status": "failed"}))
                print("Traceback (most recent call last):\nRuntimeError: boom")
                return 1
            print("@@VS " + json.dumps({"type": "step", "id": step, "status": "done", "seconds": 1.0}))
        out = VM / "vs_output"
        out.mkdir(parents=True, exist_ok=True)
        name = f"{config['voice_slug']}_model.zip"
        (out / name).write_bytes(b"PK-fake-model")
        print("@@VS " + json.dumps({"type": "artifact", "remote": f"/content/vs_output/{name}",
                                    "name": name, "kind": "model", "size": 13, "primary": True}))
        print("@@VS " + json.dumps({"type": "info", "gpu": {"name": "Fake T4", "vram_gb": 15.0, "bf16": False}}))
    else:
        print(f"No such command '{cmd}'.")
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
