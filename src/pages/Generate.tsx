import { useEffect, useState } from "react";
import { ConnectBanner, FilePicker, FrameworkGrid, GpuPicker, ParamsBlock, StepHead, StepsPicker } from "../components/forms";
import { api } from "../lib/api";
import { useApp } from "../lib/app";
import { useDraft } from "../lib/draft";
import { fmtAgo } from "../lib/format";
import type { Route } from "../lib/route";
import type { InputRef, Job, PickedFile } from "../types";

export function GeneratePage({ route }: { route: Route }) {
  const app = useApp();
  const [d, set] = useDraft("generate", {
    framework: "f5_tts",
    voice: "",
    uploads: {} as Record<string, PickedFile>,
    gpu: null as string | null,
    steps: null as string[] | null,
    params: {} as Record<string, unknown>,
  });
  const [voices, setVoices] = useState<Job[]>([]);

  // "Use voice" in the library links here with ?voice=<job id>.
  const wanted = route.query.get("voice");
  useEffect(() => {
    if (!wanted) return;
    const job = app.jobs.find((j) => j.id === wanted);
    if (job && (job.id !== d.voice || job.framework !== d.framework)) {
      set({ framework: job.framework, voice: job.id, params: {}, steps: null });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, app.jobs]);

  const fw = app.frameworks.find((f) => f.id === d.framework) ?? app.frameworks[0];
  const task = fw?.tasks.find((t) => t.id === "infer");
  const fwId = fw?.id;
  useEffect(() => {
    if (!fwId) return;
    let alive = true;
    api
      .voices(fwId)
      .then((list) => alive && setVoices(list))
      .catch(() => alive && setVoices([]));
    return () => {
      alive = false;
    };
  }, [fwId, app.jobs.length]);

  if (!fw || !task) return <div className="boot">Loading frameworks…</div>;
  const gpu = d.gpu ?? task.recommendedGpu;
  const voice = voices.some((v) => v.id === d.voice) ? d.voice : "";

  const start = () => {
    const inputs: Record<string, InputRef> = {};
    for (const inp of task.inputs) {
      const upload = d.uploads[inp.key];
      if (inp.kind === "voice" && upload) inputs[inp.key] = { uploadId: upload.id };
      else if (inp.kind === "voice" && voice) inputs[inp.key] = { voiceId: voice };
      else if (upload) inputs[inp.key] = { uploadId: upload.id };
      else if (inp.required) {
        app.toast(`${inp.label} is required.`, true);
        return;
      }
    }
    void app.startJob({
      framework: fw.id,
      task: "infer",
      name: `${fw.name} ${task.label}`,
      gpu,
      steps: d.steps,
      params: d.params,
      inputs,
    });
  };

  return (
    <>
      <section className="hero">
        <span className="eyebrow">Inference on Colab</span>
        <h1>
          Generate with <em>your voices</em>
        </h1>
        <p>Run a trained voice (or zero-shot cloning) on a Colab GPU and get the audio back here.</p>
      </section>
      <ConnectBanner />
      <section className="card">
        <div className="section">
          <FrameworkGrid
            frameworks={app.frameworks}
            selected={fw.id}
            caption={(f) => {
              const t = f.tasks.find((x) => x.id === "infer");
              return { cat: t?.label ?? "", text: t?.description ?? "" };
            }}
            onSelect={(id) => set({ framework: id, voice: "", uploads: {}, params: {}, steps: null })}
          />
        </div>
        <div className="grid2">
          <div>
            {task.inputs.map((inp) => (
              <div className="section" key={inp.key}>
                {inp.kind === "voice" ? (
                  <>
                    <label className="field">
                      <span className="lbl">
                        {inp.label} {!inp.required && <span className="tag">optional</span>}
                      </span>
                      <select aria-label={inp.label} value={voice} onChange={(e) => set({ voice: e.target.value })}>
                        <option value="">{inp.required ? "Select a trained voice…" : "None (zero-shot)"}</option>
                        {voices.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.name} · {fmtAgo(v.finishedAt)}
                          </option>
                        ))}
                      </select>
                      <small>{inp.help}</small>
                    </label>
                    <details className="adv" open={!!d.uploads[inp.key]}>
                      <summary>Use a model file instead</summary>
                      <FilePicker
                        kind="voice"
                        label="Choose a model .zip"
                        sub="VoiceStudio model archive"
                        value={d.uploads[inp.key] ?? null}
                        onChange={(f) => set({ uploads: withUpload(d.uploads, inp.key, f) })}
                      />
                    </details>
                  </>
                ) : (
                  <>
                    <div className="step-head" style={{ marginBottom: 8 }}>
                      <div>
                        <h3>
                          {inp.label} {!inp.required && <span className="tag">optional</span>}
                        </h3>
                      </div>
                    </div>
                    <FilePicker
                      kind="audio"
                      label={`Choose ${inp.label.toLowerCase()}`}
                      sub={inp.help}
                      value={d.uploads[inp.key] ?? null}
                      onChange={(f) => set({ uploads: withUpload(d.uploads, inp.key, f) })}
                    />
                  </>
                )}
              </div>
            ))}
            <div className="section">
              <div className="step-head" style={{ marginBottom: 8 }}>
                <div>
                  <h3>Steps</h3>
                </div>
              </div>
              <StepsPicker task={task} chosen={d.steps} onChange={(steps) => set({ steps })} />
            </div>
          </div>
          <div>
            <div className="section">
              <div className="step-head" style={{ marginBottom: 8 }}>
                <div>
                  <h3>Settings</h3>
                  <p>{task.eta}</p>
                </div>
              </div>
              <ParamsBlock task={task} values={d.params} onChange={(params) => set({ params })} />
            </div>
            <div className="section">
              <div className="step-head" style={{ marginBottom: 8 }}>
                <div>
                  <h3>Colab GPU</h3>
                </div>
              </div>
              <GpuPicker gpus={app.gpus} selected={gpu} recommended={task.recommendedGpu} onChange={(g) => set({ gpu: g })} />
            </div>
            <button className="btn dark big" id="start" type="button" onClick={start}>
              <span className="spark">✦</span> {task.label} on Colab
            </button>
          </div>
        </div>
      </section>
    </>
  );
}

function withUpload(
  uploads: Record<string, PickedFile>,
  key: string,
  file: PickedFile | null,
): Record<string, PickedFile> {
  const next = { ...uploads };
  if (file) next[key] = file;
  else delete next[key];
  return next;
}
