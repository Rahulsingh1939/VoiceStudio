# ---------------------------------------------------------------------------
# Shared Applio (RVC) setup. Concatenated after common.py for RVC tasks.
# ---------------------------------------------------------------------------
APPLIO_DIR = "/content/Applio"
APPLIO_LOGS = "/content/applio_logs"
APPLIO_ENV = {"APPLIO_LOGS_DIR": APPLIO_LOGS}


def rvc_setup():
    vs_ensure_ffmpeg()
    vs_git_clone("https://github.com/IAHispano/Applio.git", APPLIO_DIR, PARAMS["applio_version"])
    # Install Applio's engine requirements without replacing Colab's CUDA torch build.
    req = f"{APPLIO_DIR}/requirements-engine.txt"
    keep = []
    for line in open(req):
        name = re.split(r"[=<>;\s\[]", line.strip(), maxsplit=1)[0].lower()
        if name and not name.startswith(("-", "#")) and name not in ("torch", "torchaudio", "torchvision"):
            keep.append(line.strip())
    filtered = f"{WORK}/applio-requirements.txt"
    with open(filtered, "w") as f:
        f.write("\n".join(keep) + "\n")
    vs_pip("-r", filtered)
    vs_run([sys.executable, "core.py", "prerequisites", "--pretraineds-hifigan", "--models", "--no-exe"],
           cwd=APPLIO_DIR, env=APPLIO_ENV)


def rvc_core(*args, step=None, progress_re=None, total=None):
    # core.py prints "... failed ..." and still exits 0, so match failures in the output.
    vs_run([sys.executable, "core.py", *[str(a) for a in args]], cwd=APPLIO_DIR, env=APPLIO_ENV,
           step=step, progress_re=progress_re, total=total,
           fail_re=r"(?i)(failed for model|traceback \(most recent call last\))")
