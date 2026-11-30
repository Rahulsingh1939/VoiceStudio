import { useEffect, useState } from "react";
import { SamplePlayer } from "../components/AudioArtifact";
import { api } from "../lib/api";
import { useApp } from "../lib/app";
import { fmtAgo, fmtBytes, fmtDur, waveformBars } from "../lib/format";
import { go } from "../lib/route";
import type { Job } from "../types";

export function LibraryPage() {
  const app = useApp();
  const [voices, setVoices] = useState<Job[] | null>(null);
  const { fail } = app;
  useEffect(() => {
    let alive = true;
    api
      .voices()
      .then((list) => alive && setVoices(list))
      .catch((e) => {
        if (alive) {
          setVoices([]);
          fail(e);
        }
      });
    return () => {
      alive = false;
    };
  }, [fail, app.jobs.length]);

  if (voices === null) return <div className="boot">Loading voices…</div>;
  return (
    <>
      <div className="list-head" style={{ marginTop: 0 }}>
        <h2>
          Your Cloned Voices <span className="tag">{voices.length} trained</span>
        </h2>
        <a className="btn dark sm" href="#/clone">
          <span className="spark">✦</span> Train a new voice
        </a>
      </div>
      {voices.length === 0 ? (
        <div className="empty">
          <h3>No voices yet</h3>
          <p>Train your first voice and it will appear here, ready to download or use for generation.</p>
          <a className="btn dark" href="#/clone">
            Start cloning
          </a>
        </div>
      ) : (
        voices.map((v) => <VoiceRow key={v.id} voice={v} />)
      )}
    </>
  );
}

function VoiceRow({ voice: v }: { voice: Job }) {
  const app = useApp();
  const fw = app.frameworks.find((f) => f.id === v.framework);
  const model = v.artifacts.find((a) => a.kind === "model" && a.downloaded);
  const sample = v.artifacts.find((a) => a.kind === "audio" && a.downloaded);
  const bars = waveformBars(v.id);
  const save = async () => {
    if (!model) return;
    try {
      const dest = await api.exportArtifact(v.id, model.name);
      if (dest) app.toast(`Saved to ${dest}`);
    } catch (e) {
      app.fail(e);
    }
  };
  return (
    <article className="item">
      <SamplePlayer jobId={sample ? v.id : null} name={sample?.name ?? null} />
      <div className="meta">
        <h3>
          {v.name} <span className="tag gold">{fw?.name ?? v.framework}</span>
          {v.gpuInfo?.name && <span className="tag">{v.gpuInfo.name}</span>}
        </h3>
        <div className="sub">
          <span className="hl">{fmtBytes(model?.size)}</span>
          <span>•</span>
          <span>Trained {fmtAgo(v.finishedAt)}</span>
          <span>•</span>
          <span>
            {fmtDur((v.finishedAt ?? 0) - (v.startedAt ?? 0))} on {v.gpu}
          </span>
        </div>
      </div>
      <div className="waveform" aria-hidden="true">
        {bars.map((h, i) => (
          <i key={i} className={i < 7 ? "g" : ""} style={{ height: h }} />
        ))}
      </div>
      <div className="row">
        <button className="btn sm soft" type="button" onClick={() => go(`#/generate?voice=${v.id}`)}>
          <span style={{ color: "#d97706" }}>⚡</span> Use voice
        </button>
        <button className="btn sm" type="button" disabled={!model} onClick={() => void save()}>
          Download model
        </button>
        <a className="btn sm" href={`#/job/${v.id}`}>
          Details
        </a>
      </div>
    </article>
  );
}
