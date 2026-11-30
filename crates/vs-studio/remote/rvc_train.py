# ---------------------------------------------------------------------------
# RVC voice model training with Applio.
# ---------------------------------------------------------------------------
VOICE = CONFIG["voice_slug"]


def _final_weights(exp_dir):
    cands = [p for p in glob.glob(f"{exp_dir}/*.pth")
             if not os.path.basename(p).startswith(("G_", "D_"))]
    if not cands:
        raise RuntimeError(f"Training produced no voice weights in {exp_dir}")

    def epoch_of(p):
        m = re.search(r"_(\d+)e_", os.path.basename(p))
        return int(m.group(1)) if m else -1

    return max(cands, key=lambda p: (epoch_of(p), os.path.getmtime(p)))


def vs_main():
    with vs_step("setup"):
        rvc_setup()
    vs_gpu()
    sr = PARAMS["sample_rate"]
    cores = str(max(1, (os.cpu_count() or 2)))

    audio = INPUTS["audio"]
    with vs_step("isolate_vocals") as on:
        if on:
            audio = vs_isolate_vocals(audio)

    dataset = f"{WORK}/rvc_dataset"
    with vs_step("prepare_dataset"):
        shutil.rmtree(dataset, ignore_errors=True)
        os.makedirs(dataset, exist_ok=True)
        vs_to_wav(audio, f"{dataset}/{VOICE}.wav", int(sr), loudnorm=PARAMS["loudnorm"])

    with vs_step("preprocess"):
        rvc_core("preprocess", "--model-name", VOICE, "--dataset-path", dataset,
                 "--sample-rate", sr, "--cpu-cores", cores, "--cut-preprocess", "Automatic")

    with vs_step("extract"):
        rvc_core("extract", "--model-name", VOICE, "--f0-method", PARAMS["f0_method"],
                 "--cpu-cores", cores, "--gpu", "0", "--sample-rate", sr,
                 "--embedder-model", "contentvec")

    with vs_step("train"):
        rvc_core("train", "--model-name", VOICE, "--save-every-epoch", PARAMS["save_every_epoch"],
                 "--total-epoch", PARAMS["epochs"], "--sample-rate", sr,
                 "--batch-size", PARAMS["batch_size"], "--gpu", "0", "--vocoder", "HiFi-GAN",
                 "--index-algorithm", "Auto", "--save-only-latest",
                 step="train", progress_re=r"epoch=(\d+)", total=PARAMS["epochs"])

    with vs_step("package"):
        exp = f"{APPLIO_LOGS}/{VOICE}"
        weights = _final_weights(exp)
        index = f"{exp}/{VOICE}.index"
        files = [(weights, "model.pth")]
        if os.path.exists(index):
            files.append((index, "model.index"))
        else:
            vs_log("No .index file was produced; the model still works with index rate 0.")
        manifest = {"framework": "rvc", "voice": VOICE, "engine": "Applio",
                    "applio_version": PARAMS["applio_version"], "sample_rate": int(sr),
                    "epochs": PARAMS["epochs"], "weights": os.path.basename(weights)}
        with open(f"{OUT}/voicestudio.json", "w") as f:
            json.dump(manifest, f, indent=2)
        files.append((f"{OUT}/voicestudio.json", "voicestudio.json"))
        zip_path = vs_zip(f"{OUT}/{VOICE}_rvc.zip", files)
        vs_artifact(zip_path, kind="model", primary=True)
