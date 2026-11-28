# ---------------------------------------------------------------------------
# RVC voice conversion with Applio: make a source recording sound like the voice.
# ---------------------------------------------------------------------------


def vs_main():
    with vs_step("setup"):
        rvc_setup()
    vs_gpu()

    model_dir = vs_unzip(INPUTS["voice"], f"{WORK}/voice")
    pth = f"{model_dir}/model.pth"
    index = f"{model_dir}/model.index"
    source = INPUTS["source"]

    with vs_step("isolate_vocals") as on:
        if on:
            source = vs_isolate_vocals(source)

    with vs_step("convert"):
        src_wav = vs_to_wav(source, f"{WORK}/source.wav", 44100, loudnorm=False)
        out = f"{OUT}/converted.wav"
        args = ["infer", "--input-path", src_wav, "--output-path", out, "--pth-path", pth,
                "--pitch", PARAMS["pitch"], "--f0-method", PARAMS["f0_method"],
                "--protect", PARAMS["protect"], "--export-format", "WAV"]
        if os.path.exists(index):
            args += ["--index-path", index, "--index-rate", PARAMS["index_rate"]]
        else:
            args += ["--index-path", "", "--index-rate", 0]
        rvc_core(*args)
        vs_artifact(out, "converted.wav", kind="audio", primary=True)
