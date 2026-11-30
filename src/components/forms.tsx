import { useState } from "react";
import { api } from "../lib/api";
import { useApp } from "../lib/app";
import { fmtBytes } from "../lib/format";
import type { Framework, Param, PickedFile, Task } from "../types";

export function ConnectBanner() {
  const app = useApp();
  if (!app.status || app.status.connected) return null;
  return (
    <div className="alert info row between">
      <span>
        <b>Connect Google Colab to use cloud GPUs.</b> Training and inference run on a Colab VM
        under your Google account.
      </span>
      <button className="btn dark sm" type="button" onClick={() => void app.connect()}>
        Connect account
      </button>
    </div>
  );
}

export function GpuPicker({
  gpus,
  selected,
  recommended,
  onChange,
}: {
  gpus: string[];
  selected: string;
  recommended: string;
  onChange: (gpu: string) => void;
}) {
  return (
    <>
      <div className="seg">
        {gpus.map((g) => (
          <button key={g} type="button" className={g === selected ? "on" : ""} onClick={() => onChange(g)}>
            {g}
            {g === recommended ? " ★" : ""}
          </button>
        ))}
      </div>
      <small style={{ display: "block", color: "var(--faint)", fontSize: 11, marginTop: 6 }}>
        ★ recommended. Availability depends on your Colab plan; free accounts usually get T4 only.
      </small>
    </>
  );
}

export function StepsPicker({
  task,
  chosen,
  onChange,
}: {
  task: Task;
  chosen: string[] | null;
  onChange: (steps: string[]) => void;
}) {
  const enabled = new Set(chosen ?? task.steps.filter((s) => s.default).map((s) => s.id));
  const toggle = (id: string, on: boolean) => {
    const next = new Set(enabled);
    if (on) next.add(id);
    else next.delete(id);
    onChange([...next]);
  };
  return (
    <div className="pipeline">
      {task.steps.map((s) => (
        <label key={s.id} className={`pstep ${s.optional ? "" : "req"}`}>
          <input
            type="checkbox"
            checked={s.optional ? enabled.has(s.id) : true}
            disabled={!s.optional}
            onChange={(e) => toggle(s.id, e.target.checked)}
          />
          <div>
            <div className="t">
              {s.label} {s.optional && <span className="tag gold">optional</span>}
            </div>
            {s.description && <div className="d">{s.description}</div>}
          </div>
        </label>
      ))}
    </div>
  );
}

function ParamField({
  param,
  value,
  onChange,
}: {
  param: Param;
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const v = value ?? param.default;
  const help = param.help ? <small>{param.help}</small> : null;
  switch (param.type) {
    case "bool":
      return (
        <label className="toggle field wide">
          <input type="checkbox" checked={!!v} onChange={(e) => onChange(e.target.checked)} />{" "}
          {param.label}
        </label>
      );
    case "select":
      return (
        <label className="field">
          <span className="lbl">{param.label}</span>
          <select value={String(v)} onChange={(e) => onChange(e.target.value)}>
            {(param.options ?? []).map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
          {help}
        </label>
      );
    case "textarea":
      return (
        <label className="field wide">
          <span className="lbl">{param.label}</span>
          <textarea value={String(v ?? "")} onChange={(e) => onChange(e.target.value)} />
          {help}
        </label>
      );
    case "int":
    case "float":
      return (
        <label className="field">
          <span className="lbl">{param.label}</span>
          <input
            type="number"
            value={String(v ?? "")}
            min={param.min ?? undefined}
            max={param.max ?? undefined}
            step={param.step ?? (param.type === "int" ? 1 : "any")}
            onChange={(e) => onChange(e.target.value === "" ? null : e.target.value)}
          />
          {help}
        </label>
      );
    default:
      return (
        <label className="field">
          <span className="lbl">{param.label}</span>
          <input type="text" value={String(v ?? "")} onChange={(e) => onChange(e.target.value)} />
          {help}
        </label>
      );
  }
}

export function ParamsBlock({
  task,
  values,
  onChange,
}: {
  task: Task;
  values: Record<string, unknown>;
  onChange: (values: Record<string, unknown>) => void;
}) {
  const basic = task.params.filter((p) => !p.advanced);
  const adv = task.params.filter((p) => p.advanced);
  const field = (p: Param) => (
    <ParamField key={p.key} param={p} value={values[p.key]} onChange={(v) => onChange({ ...values, [p.key]: v })} />
  );
  return (
    <>
      <div className="params">{basic.map(field)}</div>
      {adv.length > 0 && (
        <details className="adv">
          <summary>Advanced settings ({adv.length})</summary>
          <div className="params">{adv.map(field)}</div>
        </details>
      )}
    </>
  );
}

export function FrameworkGrid({
  frameworks,
  selected,
  caption,
  onSelect,
}: {
  frameworks: Framework[];
  selected: string;
  caption: (f: Framework) => { cat: string; text: string };
  onSelect: (id: string) => void;
}) {
  return (
    <div className="fw-grid">
      {frameworks.map((f) => {
        const c = caption(f);
        return (
          <button key={f.id} type="button" className={`fw ${f.id === selected ? "on" : ""}`} onClick={() => onSelect(f.id)}>
            <div className="cat">{c.cat}</div>
            <h4>{f.name}</h4>
            <p>{c.text}</p>
          </button>
        );
      })}
    </div>
  );
}

/** Opens the native file dialog; the webview only ever sees an opaque id. */
export function FilePicker({
  kind,
  label,
  sub,
  value,
  onChange,
}: {
  kind: "audio" | "voice";
  label: string;
  sub: string;
  value: PickedFile | null;
  onChange: (file: PickedFile | null) => void;
}) {
  const app = useApp();
  const [busy, setBusy] = useState(false);
  const pick = async () => {
    setBusy(true);
    try {
      const file = await api.pickFile(kind);
      if (file) onChange(file);
    } catch (e) {
      app.fail(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div
        className="drop"
        tabIndex={0}
        role="button"
        aria-label={label}
        aria-busy={busy}
        onClick={() => void pick()}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") void pick();
        }}
      >
        <div className="ico">
          <svg viewBox="0 0 24 24">
            <path
              d="M7 16a4 4 0 01-.88-7.9A5 5 0 1115.9 6h.1a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
        <div className="main">{label}</div>
        <div className="sub">
          or <b>browse your computer</b>
        </div>
        <div className="fmt">{sub}</div>
      </div>
      {value && (
        <div className="file-pill">
          <span className="name">✓ {value.name}</span>
          <span className="tag">{fmtBytes(value.size)}</span>
          <button className="linkbtn" type="button" onClick={() => onChange(null)}>
            Remove
          </button>
        </div>
      )}
    </>
  );
}

export function StepHead({ num, title, children }: { num?: string; title: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="step-head">
      {num && <span className="step-num">{num}</span>}
      <div>
        <h3>{title}</h3>
        {children && <p>{children}</p>}
      </div>
    </div>
  );
}
