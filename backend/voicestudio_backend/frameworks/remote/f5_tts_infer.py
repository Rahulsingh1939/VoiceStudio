# ---------------------------------------------------------------------------
# F5-TTS inference: speak new text in a cloned voice.
# Uses a fine-tuned VoiceStudio model zip, or zero-shot cloning from a
# reference clip with the base F5TTS_v1_Base model.
# ---------------------------------------------------------------------------
F5_DIR = "/content/F5-TTS"


def vs_main():
    with vs_step("setup"):
        vs_ensure_ffmpeg()
        vs_git_clone("https://github.com/SWivid/F5-TTS.git", F5_DIR, PARAMS["f5_version"])
        vs_pip("torchdiffeq", "pydub", "accelerate", "ema-pytorch", "hydra-core", "jieba", "librosa",
               "pypinyin", "safetensors", "soundfile", "tomli", "tqdm", "transformers", "unidecode",
               "vocos", "x-transformers", "cached-path", "faster-whisper")
        vs_pip("--no-deps", "rjieba", "transformers_stream_generator")
        vs_pip("--no-deps", "-e", F5_DIR)
    vs_gpu()

    ckpt = vocab = None
    ref_audio = INPUTS.get("ref_audio")
    ref_text = PARAMS["ref_text"].strip()
    if INPUTS.get("voice"):
        model_dir = vs_unzip(INPUTS["voice"], f"{WORK}/voice")
        ckpt, vocab = f"{model_dir}/model.pt", f"{model_dir}/vocab.txt"
        if not ref_audio:
            ref_audio = f"{model_dir}/ref.wav"
            with open(f"{model_dir}/ref.txt", encoding="utf-8") as f:
                ref_text = ref_text or f.read().strip()
    if not ref_audio:
        raise RuntimeError("Provide a reference clip or a trained F5-TTS voice.")

    if INPUTS.get("ref_audio"):
        clip = f"{WORK}/ref_24k.wav"
        # F5-TTS works best with a 5-12 s reference; trim long uploads.
        vs_run(["ffmpeg", "-y", "-loglevel", "error", "-i", ref_audio, "-t", "12", "-ac", "1",
                "-ar", "24000", clip])
        ref_audio = clip

    with vs_step("synthesize"):
        cmd = ["f5-tts_infer-cli", "--model", "F5TTS_v1_Base", "--ref_audio", ref_audio,
               "--gen_text", PARAMS["text"], "--output_dir", OUT, "--output_file", "output.wav",
               "--nfe_step", str(PARAMS["nfe_step"]), "--cfg_strength", str(PARAMS["cfg_strength"]),
               "--speed", str(PARAMS["speed"]),
               # Always pass it: when omitted the CLI falls back to its example
               # sentence. An empty string makes F5-TTS transcribe the clip.
               "--ref_text", ref_text]
        if ckpt:
            cmd += ["--ckpt_file", ckpt, "--vocab_file", vocab]
        if PARAMS["remove_silence"]:
            cmd.append("--remove_silence")
        vs_run(cmd, cwd=F5_DIR)
        vs_artifact(f"{OUT}/output.wav", "output.wav", kind="audio", primary=True)
