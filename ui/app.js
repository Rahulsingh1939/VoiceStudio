/* VoiceStudio front-end. Plain JS, no build step.
 * Talks to the local Python backend over HTTP (token-protected) and to the
 * Tauri shell via window.__TAURI__ when running as a desktop app. */
"use strict";

const TAURI = window.__TAURI__ || null;
const S = {
  api: "", token: "", dataDir: "",
  frameworks: [], gpus: [], settings: {}, colab: null, voices: [], jobs: [],
  routeSeq: 0,
};
const draft = {
  clone: { framework: "f5_tts", upload: null, name: "My Voice Clone", gpu: null, steps: null, params: {} },
  gen: { framework: "f5_tts", voice: "", uploads: {}, gpu: null, steps: null, params: {} },
};

/* ---------------- utilities ---------------- */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function toast(msg, bad = false) {
  const el = document.createElement("div");
  el.className = "toast" + (bad ? " bad" : "");
  el.textContent = msg;
  $("#toasts").appendChild(el);
  setTimeout(() => el.remove(), bad ? 7000 : 3500);
}

function fmtBytes(n) {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB"]; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
}
function fmtAgo(ts) {
  if (!ts) return "";
  const s = Date.now() / 1000 - ts;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
function fmtDur(sec) {
  if (sec == null) return "";
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h ? `${h}h ${m}m` : m ? `${m}m ${s}s` : `${s}s`;
}

async function api(path, opts = {}) {
  const headers = Object.assign({ "X-VS-Token": S.token }, opts.headers || {});
  let body = opts.body;
  if (body && !(body instanceof FormData) && typeof body !== "string") {
    body = JSON.stringify(body);
    headers["Content-Type"] = "application/json";
  }
  const r = await fetch(S.api + path, { method: opts.method || "GET", headers, body });
  let data = null;
  try { data = await r.json(); } catch (_) { /* empty body */ }
  if (!r.ok) {
    const d = data && data.detail;
    throw new Error(typeof d === "string" ? d : Array.isArray(d) ? d.map((x) => x.msg).join("; ") : `HTTP ${r.status}`);
  }
  return data;
}

function artifactUrl(job, name) {
  return `${S.api}/api/jobs/${encodeURIComponent(job.id)}/artifacts/${encodeURIComponent(name)}?token=${encodeURIComponent(S.token)}`;
}

async function openExternal(url) {
  try {
    if (TAURI && TAURI.opener) return await TAURI.opener.openUrl(url);
  } catch (e) { console.warn(e); }
  window.open(url, "_blank", "noopener");
}

async function saveArtifact(job, art) {
  if (TAURI && TAURI.dialog) {
    const dest = await TAURI.dialog.save({ defaultPath: art.name, title: "Save " + art.name });
    if (!dest) return;
    await TAURI.core.invoke("export_artifact", { src: art.path, dest });
    toast("Saved to " + dest);
    return;
  }
  const a = document.createElement("a");
  a.href = artifactUrl(job, art.name); a.download = art.name;
  document.body.appendChild(a); a.click(); a.remove();
}

async function revealArtifact(art) {
  if (TAURI) {
    try { await TAURI.core.invoke("reveal_path", { path: art.path }); } catch (e) { toast(String(e), true); }
  } else {
    navigator.clipboard?.writeText(art.path);
    toast("Path copied: " + art.path);
  }
}

/* ---------------- boot ---------------- */
async function boot() {
  try {
    if (TAURI) {
      const info = await TAURI.core.invoke("backend_info");
      S.api = info.url; S.token = info.token; S.dataDir = info.data_dir;
    } else {
      // Browser mode: backend serves the UI, token passed as #token=...
      const m = location.hash.match(/token=([^&]+)/);
      if (m) { sessionStorage.setItem("vs-token", decodeURIComponent(m[1])); location.hash = "#/clone"; }
      S.api = location.origin; S.token = sessionStorage.getItem("vs-token") || "";
    }
    setEngine("run", "Starting backend…");
    for (let i = 0; ; i++) {
      try { await fetch(S.api + "/api/health"); break; } catch (_) {
        if (i > 120) throw new Error("The Python backend did not start. Check that Python 3.12+ and the backend dependencies are installed (see README).");
        await sleep(500);
      }
    }
    const fw = await api("/api/frameworks");
    S.frameworks = fw.frameworks; S.gpus = fw.gpus;
    S.settings = await api("/api/settings");
    setEngine("ok", "Backend ready");
    window.addEventListener("hashchange", route);
    if (!location.hash || location.hash === "#") location.hash = "#/clone";
    route();
    refreshColab();
    refreshJobs();
    setInterval(refreshJobs, 4000);
  } catch (e) {
    setEngine("bad", "Backend offline");
    $("#view").innerHTML = `<div class="alert bad"><b>VoiceStudio could not start.</b><br>${esc(e.message)}</div>`;
  }
}

function setEngine(kind, label) {
  $("#engine-dot").className = "dot " + kind;
  $("#engine-label").textContent = label;
}

async function refreshColab() {
  $("#acct-text").textContent = "Checking connection…";
  $("#acct-dot").className = "dot run";
  try {
    S.colab = await api("/api/colab/status");
  } catch (e) {
    S.colab = { installed: false, signed_in: false, message: e.message };
  }
  renderAccount();
  if (["clone", "generate", "settings"].includes(currentPage())) route();
}

function renderAccount() {
  const c = S.colab || {};
  const btn = $("#acct-btn");
  if (!c.installed) {
    $("#acct-dot").className = "dot bad";
    $("#acct-text").textContent = "Colab CLI is not installed.";
    btn.textContent = "Install Colab CLI";
    btn.onclick = () => openSignIn();
    $("#chip-colab").textContent = "Colab: not installed";
    $("#chip-colab").className = "tag bad";
  } else if (!c.signed_in) {
    $("#acct-dot").className = "dot bad";
    $("#acct-text").textContent = c.message || "Not connected.";
    btn.textContent = "Connect Google account";
    btn.className = "btn dark sm"; btn.style.width = "100%";
    btn.onclick = () => openSignIn();
    $("#chip-colab").textContent = "Colab: signed out";
    $("#chip-colab").className = "tag bad";
  } else {
    $("#acct-dot").className = "dot ok";
    $("#acct-text").textContent = (c.email || "Signed in") + ` · CLI ${c.version || ""}`;
    btn.textContent = "Account settings";
    btn.className = "btn sm"; btn.style.width = "100%";
    btn.onclick = () => (location.hash = "#/settings");
    $("#chip-colab").textContent = "Colab: connected";
    $("#chip-colab").className = "tag ok";
  }
  $("#chip-gpu").textContent = "Default GPU: " + (S.settings.default_gpu || "–");
  $("#engine-gpu").textContent = (S.settings.default_gpu || "") + " GPU";
}

async function refreshJobs() {
  try {
    S.jobs = (await api("/api/jobs")).jobs;
    const running = S.jobs.filter((j) => !["completed", "failed", "cancelled"].includes(j.state)).length;
    const el = $("#running-count");
    el.textContent = running; el.classList.toggle("hidden", !running);
    if (currentPage() === "jobs") renderJobs();
  } catch (_) { /* backend hiccup; retry next tick */ }
}

$("#usage-btn").addEventListener("click", async () => {
  $("#usage-text").textContent = "…";
  try {
    const r = await api("/api/colab/usage");
    const line = (r.output || "").split("\n").map((s) => s.replace(/[│╭╮╰╯─]/g, "").trim()).filter(Boolean);
    $("#usage-text").textContent = line.slice(0, 2).join(" · ") || "No data";
    if (!r.ok) toast(r.output || "Could not read usage", true);
  } catch (e) { $("#usage-text").textContent = ""; toast(e.message, true); }
});

/* ---------------- routing ---------------- */
function currentPage() { return (location.hash.replace(/^#\//, "").split(/[/?]/)[0]) || "clone"; }
function route() {
  const seq = ++S.routeSeq;
  const [path, query] = location.hash.replace(/^#\//, "").split("?");
  const parts = path.split("/");
  const params = new URLSearchParams(query || "");
  const page = parts[0] || "clone";
  $$("#nav a").forEach((a) => a.classList.toggle("active", a.dataset.page === page || (page === "job" && a.dataset.page === "jobs")));
  const titles = { clone: "Voice Cloning Studio", generate: "Generate", library: "Voice Library", jobs: "Jobs", job: "Job", settings: "Settings" };
  $("#page-title").textContent = titles[page] || "VoiceStudio";
  const pages = { clone: renderClone, generate: renderGenerate, library: renderLibrary, jobs: renderJobs, job: renderJob, settings: renderSettings };
  (pages[page] || renderClone)(seq, parts[1], params);
}
const stillHere = (seq) => seq === S.routeSeq;

/* ---------------- shared form pieces ---------------- */
const fwById = (id) => S.frameworks.find((f) => f.id === id);
const taskOf = (fwId, taskId) => (fwById(fwId)?.tasks || []).find((t) => t.id === taskId);

function colabBanner() {
  const c = S.colab;
  if (!c) return "";
  if (c.signed_in) return "";
  return `<div class="alert info row between"><span><b>Connect Google Colab to use cloud GPUs.</b> Training and inference run on a Colab VM under your Google account.</span>
    <button class="btn dark sm" data-act="signin" type="button">${c.installed ? "Connect account" : "Install Colab CLI"}</button></div>`;
}

function gpuPicker(selected, recommended) {
  return `<div class="seg" data-gpu>${S.gpus.map((g) => `<button type="button" data-v="${g}" class="${g === selected ? "on" : ""}">${g}${g === recommended ? " ★" : ""}</button>`).join("")}</div>
  <small style="display:block;color:var(--faint);font-size:11px;margin-top:6px">★ recommended. Availability depends on your Colab plan; free accounts usually get T4 only.</small>`;
}

function stepsPicker(task, enabled) {
  return `<div class="pipeline">${task.steps.map((s) => {
    const on = s.optional ? enabled.has(s.id) : true;
    return `<label class="pstep ${s.optional ? "" : "req"}"><input type="checkbox" data-step="${esc(s.id)}" ${on ? "checked" : ""} ${s.optional ? "" : "disabled"}>
      <div><div class="t">${esc(s.label)} ${s.optional ? '<span class="tag gold">optional</span>' : ""}</div>${s.description ? `<div class="d">${esc(s.description)}</div>` : ""}</div></label>`;
  }).join("")}</div>`;
}

function paramField(p, value) {
  const v = value ?? p.default;
  const help = p.help ? `<small>${esc(p.help)}</small>` : "";
  const attrs = `data-param="${esc(p.key)}" data-type="${p.type}"`;
  const num = (t) => `<input type="number" ${attrs} value="${esc(v)}" ${p.min != null ? `min="${p.min}"` : ""} ${p.max != null ? `max="${p.max}"` : ""} step="${p.step ?? (t === "int" ? 1 : "any")}">`;
  let ctl;
  switch (p.type) {
    case "int": case "float": ctl = num(p.type); break;
    case "bool": return `<label class="toggle field ${"wide"}"><input type="checkbox" ${attrs} ${v ? "checked" : ""}> ${esc(p.label)}</label>`;
    case "select": ctl = `<select ${attrs}>${p.options.map((o) => `<option ${String(o) === String(v) ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>`; break;
    case "textarea": return `<label class="field wide"><span class="lbl">${esc(p.label)}</span><textarea ${attrs}>${esc(v)}</textarea>${help}</label>`;
    default: ctl = `<input type="text" ${attrs} value="${esc(v)}">`;
  }
  return `<label class="field"><span class="lbl">${esc(p.label)}</span>${ctl}${help}</label>`;
}

function paramsBlock(task, values) {
  const basic = task.params.filter((p) => !p.advanced);
  const adv = task.params.filter((p) => p.advanced);
  return `<div class="params">${basic.map((p) => paramField(p, values[p.key])).join("")}</div>
    ${adv.length ? `<details class="adv"><summary>Advanced settings (${adv.length})</summary><div class="params">${adv.map((p) => paramField(p, values[p.key])).join("")}</div></details>` : ""}`;
}

function readParams(root) {
  const out = {};
  $$("[data-param]", root).forEach((el) => {
    const t = el.dataset.type;
    if (t === "bool") out[el.dataset.param] = el.checked;
    else if (t === "int") out[el.dataset.param] = el.value === "" ? null : parseInt(el.value, 10);
    else if (t === "float") out[el.dataset.param] = el.value === "" ? null : parseFloat(el.value);
    else out[el.dataset.param] = el.value;
  });
  return out;
}

function bindGpu(root, store) {
  $$("[data-gpu] button", root).forEach((b) => b.addEventListener("click", () => {
    store.gpu = b.dataset.v;
    $$("[data-gpu] button", root).forEach((x) => x.classList.toggle("on", x === b));
  }));
}

function dropzone({ accept, label, sub, onFile, current }) {
  const id = "dz" + Math.random().toString(36).slice(2, 8);
  const html = `<div class="drop" id="${id}" tabindex="0" role="button">
      <div class="ico"><svg viewBox="0 0 24 24"><path d="M7 16a4 4 0 01-.88-7.9A5 5 0 1115.9 6h.1a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
      <div class="main">${esc(label)}</div>
      <div class="sub">or <b>browse your computer</b></div>
      <div class="fmt">${esc(sub)}</div>
      <input type="file" accept="${esc(accept)}" class="hidden">
    </div>
    <div data-pill>${current ? filePill(current) : ""}</div>`;
  const bind = (root) => {
    const dz = $("#" + id, root), input = $("input", dz), pill = dz.nextElementSibling;
    const handle = async (file) => {
      if (!file) return;
      pill.innerHTML = `<div class="file-pill"><span class="name">${esc(file.name)}</span><span class="mono" style="font-size:11px" data-pct>0%</span></div><div class="bar" style="margin-top:6px"><div style="width:0%"></div></div>`;
      try {
        const up = await uploadFile(file, (p) => {
          const pct = Math.round(p * 100);
          const t = $("[data-pct]", pill); if (t) t.textContent = pct + "%";
          const b = $(".bar > div", pill); if (b) b.style.width = pct + "%";
        });
        up.objectUrl = URL.createObjectURL(file);
        pill.innerHTML = filePill(up);
        onFile(up);
        bindPill(pill, () => { onFile(null); pill.innerHTML = ""; });
      } catch (e) {
        pill.innerHTML = `<div class="alert bad" style="margin:10px 0 0">${esc(e.message)}</div>`;
      }
    };
    dz.addEventListener("click", () => input.click());
    dz.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") input.click(); });
    input.addEventListener("change", () => handle(input.files[0]));
    dz.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("over"); });
    dz.addEventListener("dragleave", () => dz.classList.remove("over"));
    dz.addEventListener("drop", (e) => { e.preventDefault(); dz.classList.remove("over"); handle(e.dataTransfer.files[0]); });
    if (current) bindPill(pill, () => { onFile(null); pill.innerHTML = ""; });
  };
  return { html, bind };
}

function filePill(up) {
  const player = up.kind === "audio" && up.objectUrl ? `<audio controls src="${esc(up.objectUrl)}"></audio>` : "";
  return `<div class="file-pill"><span class="name">✓ ${esc(up.name)}</span><span class="tag">${fmtBytes(up.size)}</span>${player}<button class="linkbtn" type="button" data-remove>Remove</button></div>`;
}
function bindPill(pill, onRemove) { const b = $("[data-remove]", pill); if (b) b.addEventListener("click", onRemove); }

function uploadFile(file, onProgress) {
  return new Promise((resolve, reject) => {
    const fd = new FormData(); fd.append("file", file, file.name);
    const xhr = new XMLHttpRequest();
    xhr.open("POST", S.api + "/api/uploads");
    xhr.setRequestHeader("X-VS-Token", S.token);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let d = {}; try { d = JSON.parse(xhr.responseText); } catch (_) { /* ignore */ }
      xhr.status === 200 ? resolve(d) : reject(new Error(d.detail || `Upload failed (HTTP ${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error("Upload failed: backend unreachable"));
    xhr.send(fd);
  });
}

function bindCommon(root) {
  $$("[data-act=signin]", root).forEach((b) => b.addEventListener("click", openSignIn));
}

function enabledSet(task, chosen) {
  return new Set(chosen || task.steps.filter((s) => s.default).map((s) => s.id));
}

async function submitJob(body, btn) {
  if (!S.colab?.signed_in) { openSignIn(); return; }
  btn.disabled = true;
  try {
    const job = await api("/api/jobs", { method: "POST", body });
    toast("Job started on Google Colab");
    refreshJobs();
    location.hash = "#/job/" + job.id;
  } catch (e) {
    toast(e.message, true);
  } finally { btn.disabled = false; }
}

/* ---------------- page: voice cloning (training) ---------------- */
function renderClone(seq) {
  const d = draft.clone;
  const fw = fwById(d.framework) || S.frameworks[0];
  d.framework = fw.id;
  const task = taskOf(fw.id, "train");
  d.gpu = d.gpu || S.settings.default_gpu || task.recommended_gpu;
  const enabled = enabledSet(task, d.steps);
  const dz = dropzone({
    accept: "audio/*,.wav,.mp3,.m4a,.flac,.ogg", label: "Drag & drop audio file here",
    sub: "WAV • FLAC • MP3 • M4A  ·  10–60 min optimal  ·  single speaker", current: d.upload,
    onFile: (up) => { d.upload = up; },
  });

  $("#view").innerHTML = `
    <section class="hero">
      <span class="eyebrow"><span class="dot run" style="background:#f59e0b;box-shadow:none"></span>Cloud GPU training</span>
      <h1>Clone Any Voice with<br><em>Studio Precision</em></h1>
      <p>Pick a framework, drop in your recordings and train on a Google Colab GPU. VoiceStudio handles the VM, the pipeline and the download.</p>
      <svg class="wave" viewBox="0 0 500 150" fill="none"><path d="M0,75 C60,10 90,130 150,75 C210,20 240,120 300,75 C360,30 400,110 500,60" stroke="#64748b" stroke-opacity=".3" stroke-width="1.5"/><path d="M0,85 C50,30 110,140 180,85 C240,30 270,130 330,80 C400,30 430,120 500,75" stroke="#B09455" stroke-opacity=".5" stroke-width="1.5"/></svg>
    </section>
    ${colabBanner()}
    <section class="card">
      <div class="section">
        <div class="step-head"><span class="step-num">01</span><div><h3>Choose a framework</h3><p>Each framework has its own pipeline and settings.</p></div></div>
        <div class="fw-grid">${S.frameworks.map((f) => `<button type="button" class="fw ${f.id === fw.id ? "on" : ""}" data-fw="${esc(f.id)}">
            <div class="cat">${esc(f.category)}</div><h4>${esc(f.name)}</h4><p>${esc(f.description)}</p></button>`).join("")}</div>
      </div>
      <div class="grid2">
        <div>
          <div class="section">
            <div class="step-head"><span class="step-num">02</span><div><h3>Upload training audio <span class="tag gold">Lossless input</span></h3><p>${esc(task.inputs[0].help)}</p></div></div>
            ${dz.html}
          </div>
          <div class="section">
            <div class="step-head"><span class="step-num">03</span><div><h3>Pipeline steps</h3><p>Optional steps can be switched on or off.</p></div></div>
            ${stepsPicker(task, enabled)}
          </div>
        </div>
        <div>
          <div class="section">
            <div class="step-head"><span class="step-num">04</span><div><h3>Name your voice</h3><p>Used for the model files and your library.</p></div></div>
            <input type="text" id="voice-name" value="${esc(d.name)}" placeholder="e.g. Alex's Podcast Voice" maxlength="80">
          </div>
          <div class="section">
            <div class="step-head"><span class="step-num">05</span><div><h3>Colab GPU</h3><p>${esc(task.eta)}</p></div></div>
            ${gpuPicker(d.gpu, task.recommended_gpu)}
          </div>
          <div class="section">
            <div class="step-head"><span class="step-num">06</span><div><h3>Training settings</h3><p>${esc(task.description)}</p></div></div>
            <div id="params">${paramsBlock(task, d.params)}</div>
          </div>
          <button class="btn dark big" id="start" type="button"><span class="spark">✦</span> Start training on Colab <span class="eta">${esc(d.gpu)}</span></button>
        </div>
      </div>
    </section>`;
  const root = $("#view");
  bindCommon(root);
  dz.bind(root);
  bindGpu(root, d);
  $$("[data-gpu] button", root).forEach((b) => b.addEventListener("click", () => { $("#start .eta").textContent = d.gpu; }));
  const keep = () => {
    d.name = $("#voice-name").value; d.params = readParams($("#params"));
    d.steps = $$("[data-step]", root).filter((x) => x.checked).map((x) => x.dataset.step);
  };
  $$("[data-fw]", root).forEach((b) => b.addEventListener("click", () => {
    keep(); d.framework = b.dataset.fw; d.params = {}; d.steps = null; renderClone(seq);
  }));
  $("#start").addEventListener("click", (e) => {
    keep();
    if (!d.upload) { toast("Add a training audio file first.", true); return; }
    submitJob({ framework: d.framework, task: "train", name: d.name, gpu: d.gpu, steps: d.steps,
      params: d.params, inputs: { audio: { upload_id: d.upload.id } } }, e.currentTarget);
  });
}

/* ---------------- page: generate (inference) ---------------- */
async function renderGenerate(seq, _id, query) {
  const d = draft.gen;
  if (query && query.get("voice")) {
    const v = S.jobs.find((j) => j.id === query.get("voice"));
    if (v) { d.framework = v.framework; d.voice = v.id; d.params = {}; d.steps = null; }
  }
  const fw = fwById(d.framework) || S.frameworks[0];
  d.framework = fw.id;
  const task = taskOf(fw.id, "infer");
  d.gpu = d.gpu || task.recommended_gpu;
  try { S.voices = (await api("/api/voices?framework=" + encodeURIComponent(fw.id))).voices; } catch (_) { S.voices = []; }
  if (!stillHere(seq)) return;
  if (d.voice && !S.voices.some((v) => v.id === d.voice)) d.voice = "";
  const enabled = enabledSet(task, d.steps);

  const zones = {};
  const inputsHtml = task.inputs.map((inp) => {
    if (inp.kind === "voice") {
      const z = dropzone({ accept: ".zip", label: "…or drop a model .zip", sub: "VoiceStudio model archive", current: d.uploads[inp.key],
        onFile: (up) => { d.uploads[inp.key] = up; } });
      zones[inp.key] = z;
      return `<div class="section"><label class="field"><span class="lbl">${esc(inp.label)} ${inp.required ? "" : '<span class="tag">optional</span>'}</span>
        <select data-voice="${esc(inp.key)}"><option value="">${inp.required ? "Select a trained voice…" : "None (zero-shot)"}</option>
        ${S.voices.map((v) => `<option value="${esc(v.id)}" ${v.id === d.voice ? "selected" : ""}>${esc(v.name)} · ${fmtAgo(v.finished_at)}</option>`).join("")}</select>
        <small>${esc(inp.help)}</small></label>
        <details class="adv" ${d.uploads[inp.key] ? "open" : ""}><summary>Use a model file instead</summary>${z.html}</details></div>`;
    }
    const z = dropzone({ accept: "audio/*,.wav,.mp3,.m4a,.flac,.ogg", label: `Drop ${inp.label.toLowerCase()}`, sub: inp.help, current: d.uploads[inp.key],
      onFile: (up) => { d.uploads[inp.key] = up; } });
    zones[inp.key] = z;
    return `<div class="section"><div class="step-head" style="margin-bottom:8px"><div><h3>${esc(inp.label)} ${inp.required ? "" : '<span class="tag">optional</span>'}</h3></div></div>${z.html}</div>`;
  }).join("");

  $("#view").innerHTML = `
    <section class="hero"><span class="eyebrow">Inference on Colab</span>
      <h1>Generate with <em>your voices</em></h1>
      <p>Run a trained voice (or zero-shot cloning) on a Colab GPU and get the audio back here.</p></section>
    ${colabBanner()}
    <section class="card">
      <div class="section"><div class="fw-grid">${S.frameworks.map((f) => `<button type="button" class="fw ${f.id === fw.id ? "on" : ""}" data-fw="${esc(f.id)}">
        <div class="cat">${esc(taskOf(f.id, "infer")?.label || "")}</div><h4>${esc(f.name)}</h4><p>${esc(taskOf(f.id, "infer")?.description || "")}</p></button>`).join("")}</div></div>
      <div class="grid2">
        <div>${inputsHtml}
          <div class="section"><div class="step-head" style="margin-bottom:8px"><div><h3>Steps</h3></div></div>${stepsPicker(task, enabled)}</div>
        </div>
        <div>
          <div class="section"><div class="step-head" style="margin-bottom:8px"><div><h3>Settings</h3><p>${esc(task.eta)}</p></div></div>
            <div id="params">${paramsBlock(task, d.params)}</div></div>
          <div class="section"><div class="step-head" style="margin-bottom:8px"><div><h3>Colab GPU</h3></div></div>${gpuPicker(d.gpu, task.recommended_gpu)}</div>
          <button class="btn dark big" id="start" type="button"><span class="spark">✦</span> ${esc(task.label)} on Colab</button>
        </div>
      </div>
    </section>`;
  const root = $("#view");
  bindCommon(root);
  Object.values(zones).forEach((z) => z.bind(root));
  bindGpu(root, d);
  const keep = () => {
    d.params = readParams($("#params"));
    d.steps = $$("[data-step]", root).filter((x) => x.checked).map((x) => x.dataset.step);
    const sel = $("[data-voice]", root); if (sel) d.voice = sel.value;
  };
  $$("[data-fw]", root).forEach((b) => b.addEventListener("click", () => {
    keep(); d.framework = b.dataset.fw; d.voice = ""; d.uploads = {}; d.params = {}; d.steps = null; renderGenerate(++S.routeSeq);
  }));
  $("#start").addEventListener("click", (e) => {
    keep();
    const inputs = {};
    for (const inp of task.inputs) {
      if (inp.kind === "voice" && d.uploads[inp.key]) inputs[inp.key] = { upload_id: d.uploads[inp.key].id };
      else if (inp.kind === "voice" && d.voice) inputs[inp.key] = { voice_id: d.voice };
      else if (d.uploads[inp.key]) inputs[inp.key] = { upload_id: d.uploads[inp.key].id };
      else if (inp.required) { toast(`${inp.label} is required.`, true); return; }
    }
    submitJob({ framework: d.framework, task: "infer", name: `${fw.name} ${task.label}`, gpu: d.gpu,
      steps: d.steps, params: d.params, inputs }, e.currentTarget);
  });
}

/* ---------------- page: library ---------------- */
function waveform(seed) {
  let x = 0; for (const c of seed) x = (x * 31 + c.charCodeAt(0)) >>> 0;
  const bars = [];
  for (let i = 0; i < 18; i++) { x = (x * 1103515245 + 12345) >>> 0; bars.push(`<i class="${i < 7 ? "g" : ""}" style="height:${8 + (x % 22)}px"></i>`); }
  return `<div class="waveform" aria-hidden="true">${bars.join("")}</div>`;
}

async function renderLibrary(seq) {
  let voices = [];
  try { voices = (await api("/api/voices")).voices; } catch (e) { toast(e.message, true); }
  if (!stillHere(seq)) return;
  $("#view").innerHTML = `
    <div class="list-head" style="margin-top:0"><h2>Your Cloned Voices <span class="tag">${voices.length} trained</span></h2>
      <a class="btn dark sm" href="#/clone"><span class="spark">✦</span> Train a new voice</a></div>
    ${voices.length ? voices.map((v) => {
      const fw = fwById(v.framework);
      const model = v.artifacts.find((a) => a.kind === "model" && a.downloaded);
      const sample = v.artifacts.find((a) => a.kind === "audio" && a.downloaded);
      return `<article class="item" data-id="${esc(v.id)}">
        <button class="play" type="button" data-play ${sample ? "" : "disabled title='No sample rendered'"}><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg></button>
        <div class="meta"><h3>${esc(v.name)} <span class="tag gold">${esc(fw?.name || v.framework)}</span>${v.gpu_info ? `<span class="tag">${esc(v.gpu_info.name)}</span>` : ""}</h3>
          <div class="sub"><span class="hl">${fmtBytes(model?.size)}</span><span>•</span><span>Trained ${fmtAgo(v.finished_at)}</span><span>•</span><span>${fmtDur(v.finished_at - v.started_at)} on ${esc(v.gpu)}</span></div></div>
        ${waveform(v.id)}
        <div class="row">
          <button class="btn sm soft" data-use type="button"><span style="color:#d97706">⚡</span> Use voice</button>
          <button class="btn sm" data-save type="button">Download model</button>
          <a class="btn sm" href="#/job/${esc(v.id)}">Details</a>
        </div>
        ${sample ? `<audio class="hidden" src="${esc(artifactUrl(v, sample.name))}"></audio>` : ""}
      </article>`;
    }).join("") : `<div class="empty"><h3>No voices yet</h3><p>Train your first voice and it will appear here, ready to download or use for generation.</p><a class="btn dark" href="#/clone">Start cloning</a></div>`}`;
  $$(".item").forEach((el) => {
    const v = voices.find((x) => x.id === el.dataset.id);
    const audio = $("audio", el);
    $("[data-play]", el).addEventListener("click", () => { if (audio) audio.paused ? audio.play() : audio.pause(); });
    $("[data-use]", el).addEventListener("click", () => { location.hash = "#/generate?voice=" + v.id; });
    $("[data-save]", el).addEventListener("click", () => saveArtifact(v, v.artifacts.find((a) => a.kind === "model")).catch((e) => toast(String(e), true)));
  });
}

/* ---------------- page: jobs ---------------- */
const STATE_TAG = { completed: "ok", failed: "bad", cancelled: "", queued: "run", provisioning: "run", uploading: "run", running: "run", downloading: "run", stopping: "run" };

function renderJobs() {
  const jobs = S.jobs;
  $("#view").innerHTML = `
    <div class="list-head" style="margin-top:0"><h2>Jobs <span class="tag">${jobs.length}</span></h2></div>
    ${jobs.length ? jobs.map((j) => {
      const fw = fwById(j.framework); const task = taskOf(j.framework, j.task);
      return `<a class="item" href="#/job/${esc(j.id)}" style="text-decoration:none;color:inherit">
        <div class="meta"><h3>${esc(j.name)} <span class="tag ${STATE_TAG[j.state] || ""}">${esc(j.state)}</span></h3>
          <div class="sub"><span class="hl">${esc(fw?.name || j.framework)} · ${esc(task?.label || j.task)}</span><span>•</span><span>${esc(j.gpu)}</span><span>•</span><span>${fmtAgo(j.created_at)}</span><span>•</span><span>${esc(j.phase)}</span></div></div>
        <div style="width:180px"><div class="bar"><div style="width:${Math.round(j.progress * 100)}%"></div></div>
          <div class="mono" style="font-size:10px;color:var(--faint);margin-top:4px;text-align:right">${Math.round(j.progress * 100)}%</div></div>
      </a>`;
    }).join("") : `<div class="empty"><h3>No jobs yet</h3><p>Training and generation runs show up here with live logs.</p></div>`}`;
}

/* ---------------- page: job detail ---------------- */
async function renderJob(seq, id) {
  let logFrom = 0, first = true;
  const view = $("#view");
  view.innerHTML = `<div class="boot">Loading job…</div>`;
  const ICON = { done: "✓", failed: "✕", running: "", pending: "", skipped: "" };
  while (stillHere(seq)) {
    let data;
    try { data = await api(`/api/jobs/${encodeURIComponent(id)}?log_from=${logFrom}`); } catch (e) {
      view.innerHTML = `<div class="alert bad">${esc(e.message)}</div>`; return;
    }
    if (!stillHere(seq)) return;
    const j = data.job; const fw = fwById(j.framework); const task = taskOf(j.framework, j.task);
    const live = !["completed", "failed", "cancelled"].includes(j.state);
    if (first) {
      view.innerHTML = `
        <div class="row between" style="margin-bottom:18px">
          <div><a href="#/jobs" class="linkbtn">← All jobs</a>
            <h1 style="margin:6px 0 4px;font-size:24px;letter-spacing:-0.02em">${esc(j.name)}</h1>
            <div class="row"><span class="tag gold">${esc(fw?.name || j.framework)} · ${esc(task?.label || j.task)}</span><span class="tag">${esc(j.gpu)}${j.high_mem ? " high-mem" : ""}</span><span class="tag" data-state></span></div></div>
          <div class="row" data-actions></div>
        </div>
        <div data-alert></div>
        <div class="grid2" style="grid-template-columns: 340px 1fr">
          <div>
            <div class="card" style="padding:20px">
              <div class="row between" style="margin-bottom:8px"><b data-phase style="font-size:13px"></b><span class="mono" data-pct style="font-size:12px"></span></div>
              <div class="bar lg"><div data-bar></div></div>
              <div class="job-steps" data-steps style="margin-top:14px"></div>
            </div>
            <div class="card" style="padding:20px" data-outputs></div>
            <div class="card" style="padding:20px"><dl class="kv" data-kv></dl></div>
          </div>
          <div class="card" style="padding:16px"><div class="row between" style="margin-bottom:10px"><b style="font-size:13px">Colab output</b>
            <label class="toggle" style="font-size:12px"><input type="checkbox" data-follow checked> Follow</label></div>
            <div class="console" data-console></div></div>
        </div>`;
      first = false;
    }
    const st = $("[data-state]", view); st.textContent = j.state; st.className = "tag " + (STATE_TAG[j.state] || "");
    $("[data-phase]", view).textContent = j.phase;
    $("[data-pct]", view).textContent = Math.round(j.progress * 100) + "%";
    $("[data-bar]", view).style.width = Math.round(j.progress * 100) + "%";
    $("[data-steps]", view).innerHTML = j.steps.map((s) => `<div class="jstep ${s.status}">
      <span class="st-ico ${s.status}">${ICON[s.status]}</span><span>${esc(s.label)}${s.status === "running" && s.progress > 0 ? ` <span class="mono" style="font-size:11px;color:var(--muted)">${Math.round(s.progress * 100)}%</span>` : ""}</span>
      <span class="mono" style="font-size:11px;color:var(--faint)">${s.seconds != null ? fmtDur(s.seconds) : s.status === "skipped" ? "skipped" : ""}</span></div>`).join("");
    $("[data-alert]", view).innerHTML = j.state === "failed" ? `<div class="alert bad"><b>Job failed.</b> ${esc(j.error || "")}</div>`
      : j.state === "completed" ? `<div class="alert ok"><b>Done.</b> Your files are downloaded and ready below.</div>`
      : j.state === "cancelled" ? `<div class="alert info">This job was cancelled and its Colab VM released.</div>` : "";
    const acts = $("[data-actions]", view);
    const wantActs = live ? "live" : "done";
    if (acts.dataset.mode !== wantActs) {
      acts.dataset.mode = wantActs;
      acts.innerHTML = (live ? `<button class="btn danger" data-cancel type="button">Cancel job</button>` : `<button class="btn danger" data-delete type="button">Delete</button>`)
        + (j.colab_url ? ` <button class="btn" data-colab type="button">Open in Colab</button>` : "");
      $("[data-cancel]", acts)?.addEventListener("click", async () => {
        if (!confirm("Cancel this job? The Colab VM will be released and progress lost.")) return;
        try { await api(`/api/jobs/${id}/cancel`, { method: "POST" }); } catch (e) { toast(e.message, true); }
      });
      $("[data-delete]", acts)?.addEventListener("click", async () => {
        if (!confirm("Delete this job and its downloaded files from this computer?")) return;
        try { await api(`/api/jobs/${id}`, { method: "DELETE" }); refreshJobs(); location.hash = "#/jobs"; } catch (e) { toast(e.message, true); }
      });
      $("[data-colab]", acts)?.addEventListener("click", () => openExternal(j.colab_url));
    }
    const outs = $("[data-outputs]", view);
    const sig = JSON.stringify(j.artifacts.map((a) => [a.name, a.downloaded]));
    if (outs.dataset.sig !== sig) {
      outs.dataset.sig = sig;
      outs.innerHTML = `<b style="font-size:13px">Outputs</b>` + (j.artifacts.length ? j.artifacts.map((a, i) => `
        <div style="margin-top:12px;padding-top:12px;border-top:1px solid #f1f5f9">
          <div class="row between"><span style="font-weight:500;font-size:13px">${a.primary ? "★ " : ""}${esc(a.name)}</span><span class="tag">${fmtBytes(a.size)}</span></div>
          ${a.downloaded && a.kind === "audio" ? `<audio controls style="width:100%;margin-top:8px" src="${esc(artifactUrl(j, a.name))}"></audio>` : ""}
          ${a.downloaded ? `<div class="row" style="margin-top:8px"><button class="btn sm dark" data-save="${i}" type="button">Download</button><button class="btn sm" data-reveal="${i}" type="button">${TAURI ? "Show in folder" : "Copy path"}</button></div>`
            : `<div class="mono" style="font-size:11px;color:var(--faint);margin-top:6px">${live ? "Will download when the job finishes" : "Not downloaded"}</div>`}
        </div>`).join("") : `<p style="font-size:12px;color:var(--muted);margin:8px 0 0">Files appear here when the pipeline produces them.</p>`);
      $$("[data-save]", outs).forEach((b) => b.addEventListener("click", () => saveArtifact(j, j.artifacts[+b.dataset.save]).catch((e) => toast(String(e), true))));
      $$("[data-reveal]", outs).forEach((b) => b.addEventListener("click", () => revealArtifact(j.artifacts[+b.dataset.reveal])));
    }
    $("[data-kv]", view).innerHTML = [
      ["Session", j.session || "–"], ["GPU", j.gpu_info ? `${j.gpu_info.name} · ${j.gpu_info.vram_gb} GB` : j.gpu],
      ["Started", j.started_at ? new Date(j.started_at * 1000).toLocaleString() : "–"],
      ["Duration", j.started_at ? fmtDur((j.finished_at || Date.now() / 1000) - j.started_at) : "–"],
      ["Job ID", j.id],
    ].map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("");
    const con = $("[data-console]", view);
    if (data.log.lines.length) {
      const frag = document.createDocumentFragment();
      for (const line of data.log.lines) {
        const div = document.createElement("div");
        if (line.startsWith("[voicestudio]")) div.className = "vs";
        else if (/error|traceback|exception/i.test(line)) div.className = "err";
        div.textContent = line;
        frag.appendChild(div);
      }
      con.appendChild(frag);
      while (con.childElementCount > 4000) con.firstChild.remove();
      if ($("[data-follow]", view).checked) con.scrollTop = con.scrollHeight;
    }
    logFrom = data.log.next;
    if (!live) { refreshJobs(); return; }
    await sleep(1500);
  }
}

/* ---------------- page: settings ---------------- */
async function renderSettings(seq) {
  const c = S.colab || {};
  const s = S.settings;
  $("#view").innerHTML = `
    <section class="card">
      <div class="step-head"><span class="step-num ${c.signed_in ? "done" : ""}">G</span><div><h3>Google Colab account</h3><p>VoiceStudio uses the official Colab CLI to rent GPUs under your account.</p></div></div>
      <dl class="kv" style="margin-bottom:16px">
        <dt>CLI</dt><dd>${c.installed ? `v${esc(c.version || "?")} · ${esc(c.binary)}` : "not installed"}</dd>
        <dt>Status</dt><dd>${c.signed_in ? `signed in${c.email ? " as " + esc(c.email) : ""}` : esc(c.message || "signed out")}</dd>
      </dl>
      <div class="row">
        ${!c.installed ? `<button class="btn dark" data-act="signin" type="button">Install Colab CLI</button>`
          : c.signed_in ? `<button class="btn danger" id="logout" type="button">Sign out</button>` : `<button class="btn dark" data-act="signin" type="button">Connect Google account</button>`}
        <button class="btn" id="recheck" type="button">Re-check</button>
      </div>
      <div style="margin-top:22px" class="grid2">
        <label class="field"><span class="lbl">Authentication method</span>
          <select id="auth-mode"><option value="oauth2" ${s.auth_mode === "oauth2" ? "selected" : ""}>Google sign-in (OAuth, recommended)</option>
          <option value="adc" ${s.auth_mode === "adc" ? "selected" : ""}>gcloud Application Default Credentials</option></select>
          <small>ADC needs the gcloud CLI. Run this once in a terminal:<code class="cmd mono">gcloud auth application-default login --scopes=openid,https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/userinfo.email,https://www.googleapis.com/auth/colaboratory</code></small></label>
        <label class="field"><span class="lbl">Colab CLI path (optional)</span><input type="text" id="colab-bin" value="${esc(s.colab_binary)}" placeholder="auto-detect">
          <small>Leave empty to use the CLI bundled with the backend or found on PATH.</small></label>
      </div>
    </section>
    <section class="card">
      <div class="step-head"><span class="step-num">⚙</span><div><h3>Defaults</h3><p>Applied to new jobs.</p></div></div>
      <label class="field"><span class="lbl">Default GPU</span>${gpuPicker(s.default_gpu, "")}</label>
      <label class="toggle field"><input type="checkbox" id="high-mem" ${s.high_mem ? "checked" : ""}> Request high-RAM machines (Colab Pro/Pro+)</label>
      <label class="toggle field"><input type="checkbox" id="keep" ${s.keep_session ? "checked" : ""}> Keep the Colab VM running after a job (for debugging; keeps using compute units)</label>
      <button class="btn dark" id="save" type="button">Save settings</button>
    </section>
    <section class="card">
      <div class="row between"><div class="step-head" style="margin:0"><span class="step-num">▣</span><div><h3>Colab sessions</h3><p>VMs currently allocated to your account. Stop leftovers to save compute units.</p></div></div>
        <button class="btn sm" id="list-sessions" type="button">Refresh</button></div>
      <pre class="out mono" id="sessions-out">Click Refresh to list sessions.</pre>
      <div class="row" style="margin-top:10px"><input type="text" id="stop-name" placeholder="session name, e.g. vs-1a2b3c4d" style="max-width:280px"><button class="btn sm danger" id="stop-session" type="button">Stop session</button></div>
    </section>
    <p class="mono" style="font-size:11px;color:var(--faint);margin-top:18px">Data folder: ${esc(S.dataDir || "(backend default)")} · Backend ${esc(S.api)}</p>`;
  const root = $("#view");
  bindCommon(root);
  const gpuStore = { gpu: s.default_gpu };
  bindGpu(root, gpuStore);
  $("#recheck").addEventListener("click", refreshColab);
  $("#logout")?.addEventListener("click", async () => {
    try { const r = await api("/api/colab/logout", { method: "POST" }); toast(r.output || "Signed out"); } catch (e) { toast(e.message, true); }
    refreshColab();
  });
  $("#save").addEventListener("click", async () => {
    try {
      S.settings = await api("/api/settings", { method: "PUT", body: {
        auth_mode: $("#auth-mode").value, colab_binary: $("#colab-bin").value.trim(), default_gpu: gpuStore.gpu,
        high_mem: $("#high-mem").checked, keep_session: $("#keep").checked } });
      draft.clone.gpu = null;
      toast("Settings saved");
      refreshColab();
    } catch (e) { toast(e.message, true); }
  });
  $("#list-sessions").addEventListener("click", async () => {
    $("#sessions-out").textContent = "Loading…";
    try { const r = await api("/api/colab/sessions"); $("#sessions-out").textContent = r.output || "(no sessions)"; } catch (e) { $("#sessions-out").textContent = e.message; }
  });
  $("#stop-session").addEventListener("click", async () => {
    const n = $("#stop-name").value.trim(); if (!n) return;
    try { const r = await api(`/api/colab/sessions/${encodeURIComponent(n)}/stop`, { method: "POST" }); toast(r.ok ? `Stopped ${n}` : r.output, !r.ok); } catch (e) { toast(e.message, true); }
  });
}

/* ---------------- sign-in modal ---------------- */
function openSignIn() {
  const c = S.colab || {};
  const bg = document.createElement("div");
  bg.className = "modal-bg";
  const close = () => { bg.remove(); };
  bg.addEventListener("click", (e) => { if (e.target === bg) close(); });

  if (!c.installed) {
    bg.innerHTML = `<div class="modal"><h2>Install the Colab CLI</h2>
      <p class="lead">VoiceStudio drives Google Colab through Google's official <span class="mono">colab</span> command-line tool (package <span class="mono">google-colab-cli</span>, Linux and macOS).</p>
      <pre class="out mono" id="inst-out">Not installed.</pre>
      <div class="row" style="margin-top:16px;justify-content:flex-end"><button class="btn" data-close type="button">Close</button><button class="btn dark" id="inst" type="button">Install now</button></div></div>`;
    document.body.appendChild(bg);
    $("[data-close]", bg).onclick = close;
    $("#inst", bg).onclick = async () => {
      $("#inst", bg).disabled = true;
      try {
        let st = await api("/api/colab/install", { method: "POST" });
        while (st.running) { $("#inst-out", bg).textContent = st.output; await sleep(1500); st = await api("/api/colab/install"); }
        $("#inst-out", bg).textContent = st.output;
        if (st.ok) { toast("Colab CLI installed"); close(); await refreshColab(); openSignIn(); }
      } catch (e) { $("#inst-out", bg).textContent = e.message; }
      $("#inst", bg).disabled = false;
    };
    return;
  }

  if (S.settings.auth_mode === "adc") {
    bg.innerHTML = `<div class="modal"><h2>Sign in with gcloud</h2>
      <p class="lead">You chose Application Default Credentials. Run this in a terminal, complete the browser sign-in, then click Re-check.</p>
      <code class="cmd mono">gcloud auth application-default login --scopes=openid,https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/userinfo.email,https://www.googleapis.com/auth/colaboratory</code>
      <div class="row" style="margin-top:16px;justify-content:flex-end"><button class="btn" data-close type="button">Close</button><button class="btn dark" id="re" type="button">Re-check</button></div></div>`;
    document.body.appendChild(bg);
    $("[data-close]", bg).onclick = close;
    $("#re", bg).onclick = async () => { await refreshColab(); if (S.colab.signed_in) { toast("Connected to Colab"); close(); } else toast(S.colab.message || "Still not signed in", true); };
    return;
  }

  bg.innerHTML = `<div class="modal"><h2>Connect your Google account</h2>
    <p class="lead">VoiceStudio signs in through the Colab CLI. Your credentials stay in your OS keyring; VoiceStudio never sees your password.</p>
    <ol><li>Click <b>Open Google sign-in</b> and approve access in your browser.</li><li>Google shows an authorization code. Copy it.</li><li>Paste it below and click <b>Verify</b>.</li></ol>
    <div id="si-state" class="alert info">Preparing sign-in link…</div>
    <div class="row" style="margin-bottom:12px"><button class="btn dark" id="si-open" type="button" disabled>Open Google sign-in ↗</button><button class="linkbtn" id="si-copy" type="button" disabled>Copy link</button></div>
    <label class="field"><span class="lbl">Authorization code</span><input type="text" id="si-code" placeholder="4/0Ab…" autocomplete="off" spellcheck="false"></label>
    <div class="row" style="justify-content:flex-end"><button class="btn" data-close type="button">Cancel</button><button class="btn dark" id="si-verify" type="button" disabled>Verify</button></div></div>`;
  document.body.appendChild(bg);
  const state = $("#si-state", bg);
  let url = null;
  $("[data-close]", bg).onclick = () => { api("/api/colab/login", { method: "DELETE" }).catch(() => {}); close(); };
  $("#si-open", bg).onclick = () => url && openExternal(url);
  $("#si-copy", bg).onclick = () => { navigator.clipboard?.writeText(url); toast("Link copied"); };
  $("#si-code", bg).addEventListener("input", (e) => { $("#si-verify", bg).disabled = !e.target.value.trim() || !url; });
  $("#si-verify", bg).onclick = async () => {
    $("#si-verify", bg).disabled = true;
    state.className = "alert info"; state.textContent = "Verifying with Google…";
    try {
      await api("/api/colab/login/code", { method: "POST", body: { code: $("#si-code", bg).value.trim() } });
      let snap;
      for (let i = 0; i < 120; i++) { snap = await api("/api/colab/login"); if (["signed_in", "failed"].includes(snap.state)) break; await sleep(500); }
      if (snap.state === "signed_in") { toast("Connected to Google Colab"); close(); refreshColab(); return; }
      state.className = "alert bad"; state.textContent = (snap.message || "Sign-in failed.") + " Start again to get a fresh link.";
      $("#si-open", bg).disabled = true;
      startFlow();
    } catch (e) { state.className = "alert bad"; state.textContent = e.message; }
  };
  const startFlow = async () => {
    try {
      const snap = await api("/api/colab/login", { method: "POST" });
      if (snap.state === "signed_in") { toast("Already connected"); close(); refreshColab(); return; }
      if (!snap.url) throw new Error(snap.message || "The Colab CLI did not return a sign-in link.");
      url = snap.url;
      $("#si-open", bg).disabled = false; $("#si-copy", bg).disabled = false;
      $("#si-verify", bg).disabled = !$("#si-code", bg).value.trim();
      if (!state.classList.contains("bad")) state.textContent = "Sign-in link ready.";
    } catch (e) { state.className = "alert bad"; state.textContent = e.message; }
  };
  startFlow();
}

boot();
