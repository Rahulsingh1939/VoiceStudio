from .base import Framework, Input, Param, Step, Task

APPLIO_VERSION = Param("applio_version", "Applio git tag/branch", "select", "3.7.2",
                       options=["3.7.2", "main"], advanced=True)
F0 = ["rmvpe", "crepe", "fcpe"]

TRAIN = Task(
    id="train",
    label="Train voice model",
    description="Train an RVC voice-conversion model (Applio). Works with 5-30 min of clean speech or singing.",
    scripts=["rvc_common.py", "rvc_train.py"],
    recommended_gpu="T4",
    eta="~30-90 min on T4 for 200 epochs",
    inputs=[Input("audio", "Training audio", "audio", help="Single speaker, as clean as possible.")],
    steps=[
        Step("setup", "Install Applio", "Clone Applio, install deps and pretrained models."),
        Step("isolate_vocals", "Isolate vocals (Demucs)", "Remove music/background first.",
             optional=True, default=False),
        Step("prepare_dataset", "Prepare dataset", "Convert to mono WAV at the training sample rate."),
        Step("preprocess", "Slice audio", "Applio cuts the audio into training segments."),
        Step("extract", "Extract features", "Pitch (F0) and ContentVec embeddings."),
        Step("train", "Train", "Train the generator and build the retrieval index."),
        Step("package", "Package model", "Zip .pth weights and .index for download."),
    ],
    params=[
        Param("epochs", "Epochs", "int", 200, min=1, max=10000),
        Param("batch_size", "Batch size", "int", 8, min=1, max=50),
        Param("save_every_epoch", "Save every N epochs", "int", 25, min=1, max=100, advanced=True),
        Param("sample_rate", "Sample rate", "select", "40000", options=["32000", "40000", "48000"]),
        Param("f0_method", "Pitch extractor", "select", "rmvpe", options=F0),
        Param("loudnorm", "Loudness-normalize input", "bool", True, advanced=True),
        APPLIO_VERSION,
    ],
)

INFER = Task(
    id="infer",
    label="Convert voice",
    description="Re-voice a recording (speech or singing) with a trained RVC model.",
    scripts=["rvc_common.py", "rvc_infer.py"],
    recommended_gpu="T4",
    eta="~5-8 min including setup",
    inputs=[
        Input("voice", "Trained voice", "voice", help="An RVC voice from your library or a .zip."),
        Input("source", "Source audio", "audio", help="The recording to convert."),
    ],
    steps=[
        Step("setup", "Install Applio"),
        Step("isolate_vocals", "Isolate vocals (Demucs)", "Convert only the vocals of a song.",
             optional=True, default=False),
        Step("convert", "Convert"),
    ],
    params=[
        Param("pitch", "Pitch shift (semitones)", "int", 0, min=-24, max=24,
              help="+12 for male-to-female, -12 for female-to-male."),
        Param("f0_method", "Pitch extractor", "select", "rmvpe", options=F0),
        Param("index_rate", "Index rate", "float", 0.3, min=0, max=1, step=0.05),
        Param("protect", "Protect consonants", "float", 0.33, min=0, max=0.5, step=0.01, advanced=True),
        APPLIO_VERSION,
    ],
)

RVC = Framework(
    id="rvc",
    name="RVC (Applio)",
    category="Retrieval-based voice conversion",
    description="Speech-to-speech conversion. Train a voice, then re-voice any recording or song.",
    homepage="https://github.com/IAHispano/Applio",
    tasks={"train": TRAIN, "infer": INFER},
)
