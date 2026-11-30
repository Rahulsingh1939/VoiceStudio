import { useEffect, useState } from "react";
import { GpuPicker } from "../components/forms";
import { useApp } from "../lib/app";

export function SettingsPage() {
  const app = useApp();
  const { settings, status } = app;
  const [gpu, setGpu] = useState(settings.defaultGpu);
  const [highMem, setHighMem] = useState(settings.highMem);
  const [keepVm, setKeepVm] = useState(settings.keepVm);
  const [keepAlive, setKeepAlive] = useState(settings.keepAlive);
  useEffect(() => {
    setGpu(settings.defaultGpu);
    setHighMem(settings.highMem);
    setKeepVm(settings.keepVm);
    setKeepAlive(settings.keepAlive);
  }, [settings]);
  const connected = !!status?.connected;

  return (
    <>
      <section className="card">
        <div className="step-head">
          <span className={`step-num ${connected ? "done" : ""}`}>G</span>
          <div>
            <h3>Google Colab account</h3>
            <p>VoiceStudio signs in with Google and rents GPUs under your account. No CLI needed.</p>
          </div>
        </div>
        <dl className="kv" style={{ marginBottom: 16 }}>
          <dt>Status</dt>
          <dd>
            {connected
              ? `signed in${status?.email ? ` as ${status.email}` : ""}`
              : status?.reason === "token_expired"
                ? "sign-in expired"
                : status?.reason === "revoked"
                  ? "access was revoked"
                  : "signed out"}
          </dd>
          <dt>Credentials</dt>
          <dd>{status?.storage ?? "–"}</dd>
        </dl>
        {status?.warning && <div className="alert info">{status.warning}</div>}
        <div className="row">
          {connected ? (
            <button className="btn danger" type="button" onClick={() => void app.disconnect()}>
              Sign out
            </button>
          ) : (
            <button className="btn dark" type="button" disabled={app.connecting} onClick={() => void app.connect()}>
              Connect Google account
            </button>
          )}
          <button className="btn" type="button" onClick={() => void app.refreshStatus()}>
            Re-check
          </button>
        </div>
      </section>

      <section className="card">
        <div className="step-head">
          <span className="step-num">⚙</span>
          <div>
            <h3>Defaults</h3>
            <p>Applied to new jobs.</p>
          </div>
        </div>
        <div className="field">
          <span className="lbl">Default GPU</span>
          <GpuPicker gpus={app.gpus} selected={gpu} recommended="" onChange={setGpu} />
        </div>
        <label className="toggle field">
          <input type="checkbox" checked={highMem} onChange={(e) => setHighMem(e.target.checked)} /> Request high-RAM
          machines (Colab Pro/Pro+)
        </label>
        <label className="toggle field">
          <input type="checkbox" checked={keepVm} onChange={(e) => setKeepVm(e.target.checked)} /> Keep the Colab VM
          running after a job (for debugging; keeps using compute units)
        </label>
        <label className="toggle field">
          <input type="checkbox" checked={keepAlive} onChange={(e) => setKeepAlive(e.target.checked)} /> Keep-alive ping
          so Colab does not idle out a running VM
        </label>
        <button
          className="btn dark"
          type="button"
          onClick={() => void app.saveSettings({ defaultGpu: gpu, highMem, keepVm, keepAlive })}
        >
          Save settings
        </button>
      </section>

      <p className="mono" style={{ fontSize: 11, color: "var(--faint)", marginTop: 18 }}>
        Data folder: {app.dataDir || "(unknown)"}
      </p>
    </>
  );
}
