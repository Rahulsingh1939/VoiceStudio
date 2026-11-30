import { ConnectBanner, FilePicker, FrameworkGrid, GpuPicker, ParamsBlock, StepHead, StepsPicker } from "../components/forms";
import { useApp } from "../lib/app";
import { useDraft } from "../lib/draft";
import type { PickedFile } from "../types";

export function ClonePage() {
  const app = useApp();
  const [d, set] = useDraft("clone", {
    framework: "f5_tts",
    upload: null as PickedFile | null,
    name: "My Voice Clone",
    gpu: null as string | null,
    steps: null as string[] | null,
    params: {} as Record<string, unknown>,
  });
  const fw = app.frameworks.find((f) => f.id === d.framework) ?? app.frameworks[0];
  const task = fw?.tasks.find((t) => t.id === "train");
  if (!fw || !task) return <div className="boot">Loading frameworks…</div>;
  const gpu = d.gpu ?? app.settings.defaultGpu ?? task.recommendedGpu;

  const start = () => {
    if (!d.upload) {
      app.toast("Add a training audio file first.", true);
      return;
    }
    void app.startJob({
      framework: fw.id,
      task: "train",
      name: d.name,
      gpu,
      steps: d.steps,
      params: d.params,
      inputs: { audio: { uploadId: d.upload.id } },
    });
  };

  return (
    <>
      <section className="hero">
        <span className="eyebrow">
          <span className="dot run" style={{ background: "#f59e0b", boxShadow: "none" }} />
          Cloud GPU training
        </span>
        <h1>
          Clone Any Voice with
          <br />
          <em>Studio Precision</em>
        </h1>
        <p>
          Pick a framework, drop in your recordings and train on a Google Colab GPU. VoiceStudio
          handles the VM, the pipeline and the download.
        </p>
        <svg className="wave" viewBox="0 0 500 150" fill="none">
          <path d="M0,75 C60,10 90,130 150,75 C210,20 240,120 300,75 C360,30 400,110 500,60" stroke="#64748b" strokeOpacity=".3" strokeWidth="1.5" />
          <path d="M0,85 C50,30 110,140 180,85 C240,30 270,130 330,80 C400,30 430,120 500,75" stroke="#B09455" strokeOpacity=".5" strokeWidth="1.5" />
        </svg>
      </section>
      <ConnectBanner />
      <section className="card">
        <div className="section">
          <StepHead num="01" title="Choose a framework">Each framework has its own pipeline and settings.</StepHead>
          <FrameworkGrid
            frameworks={app.frameworks}
            selected={fw.id}
            caption={(f) => ({ cat: f.category, text: f.description })}
            onSelect={(id) => set({ framework: id, params: {}, steps: null })}
          />
        </div>
        <div className="grid2">
          <div>
            <div className="section">
              <StepHead num="02" title={<>Upload training audio <span className="tag gold">Lossless input</span></>}>
                {task.inputs[0]?.help}
              </StepHead>
              <FilePicker
                kind="audio"
                label="Click to choose an audio file"
                sub="WAV • FLAC • MP3 • M4A  ·  10–60 min optimal  ·  single speaker"
                value={d.upload}
                onChange={(upload) => set({ upload })}
              />
            </div>
            <div className="section">
              <StepHead num="03" title="Pipeline steps">Optional steps can be switched on or off.</StepHead>
              <StepsPicker task={task} chosen={d.steps} onChange={(steps) => set({ steps })} />
            </div>
          </div>
          <div>
            <div className="section">
              <StepHead num="04" title="Name your voice">Used for the model files and your library.</StepHead>
              <input
                type="text"
                aria-label="Voice name"
                value={d.name}
                placeholder="e.g. Alex's Podcast Voice"
                maxLength={80}
                onChange={(e) => set({ name: e.target.value })}
              />
            </div>
            <div className="section">
              <StepHead num="05" title="Colab GPU">{task.eta}</StepHead>
              <GpuPicker gpus={app.gpus} selected={gpu} recommended={task.recommendedGpu} onChange={(g) => set({ gpu: g })} />
            </div>
            <div className="section">
              <StepHead num="06" title="Training settings">{task.description}</StepHead>
              <ParamsBlock task={task} values={d.params} onChange={(params) => set({ params })} />
            </div>
            <button className="btn dark big" id="start" type="button" onClick={start}>
              <span className="spark">✦</span> Start training on Colab <span className="eta">{gpu}</span>
            </button>
          </div>
        </div>
      </section>
    </>
  );
}
