import { useApp } from "../lib/app";
import { fmtAgo } from "../lib/format";

export const STATE_TAG: Record<string, string> = {
  completed: "ok",
  failed: "bad",
  cancelled: "",
  queued: "run",
  provisioning: "run",
  uploading: "run",
  running: "run",
  downloading: "run",
  stopping: "run",
};

export function JobsPage() {
  const { jobs, frameworks } = useApp();
  return (
    <>
      <div className="list-head" style={{ marginTop: 0 }}>
        <h2>
          Jobs <span className="tag">{jobs.length}</span>
        </h2>
      </div>
      {jobs.length === 0 ? (
        <div className="empty">
          <h3>No jobs yet</h3>
          <p>Training and generation runs show up here with live logs.</p>
        </div>
      ) : (
        jobs.map((j) => {
          const fw = frameworks.find((f) => f.id === j.framework);
          const task = fw?.tasks.find((t) => t.id === j.task);
          const pct = Math.round(j.progress * 100);
          return (
            <a key={j.id} className="item" href={`#/job/${j.id}`} style={{ textDecoration: "none", color: "inherit" }}>
              <div className="meta">
                <h3>
                  {j.name} <span className={`tag ${STATE_TAG[j.state] ?? ""}`}>{j.state}</span>
                </h3>
                <div className="sub">
                  <span className="hl">
                    {fw?.name ?? j.framework} · {task?.label ?? j.task}
                  </span>
                  <span>•</span>
                  <span>{j.gpu}</span>
                  <span>•</span>
                  <span>{fmtAgo(j.createdAt)}</span>
                  <span>•</span>
                  <span>{j.phase}</span>
                </div>
              </div>
              <div style={{ width: 180 }}>
                <div className="bar">
                  <div style={{ width: `${pct}%` }} />
                </div>
                <div className="mono" style={{ fontSize: 10, color: "var(--faint)", marginTop: 4, textAlign: "right" }}>
                  {pct}%
                </div>
              </div>
            </a>
          );
        })
      )}
    </>
  );
}
