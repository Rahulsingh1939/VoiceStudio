"""Entry point: python -m voicestudio_backend --port 8765 --token <secret>"""

from __future__ import annotations

import argparse
import os
import secrets
from pathlib import Path

import uvicorn

from .app import create_app
from .config import default_data_dir


def main() -> None:
    ap = argparse.ArgumentParser(prog="voicestudio_backend")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--token", default=os.environ.get("VOICESTUDIO_TOKEN", ""),
                    help="API token (generated and printed if omitted)")
    ap.add_argument("--data-dir", type=Path, default=default_data_dir())
    ap.add_argument("--ui-dir", type=Path, default=None,
                    help="Serve the web UI from this folder (browser mode, without Tauri)")
    args = ap.parse_args()

    if args.host not in ("127.0.0.1", "localhost", "::1"):
        print("WARNING: binding to a non-loopback address exposes the API to the network.")
    token = args.token or secrets.token_urlsafe(24)
    if not args.token:
        print(f"VoiceStudio API token: {token}")
        if args.ui_dir:
            print(f"Open: http://{args.host}:{args.port}/#token={token}")
    app = create_app(args.data_dir, token, args.ui_dir)
    print(f"VOICESTUDIO_READY http://{args.host}:{args.port}", flush=True)
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
