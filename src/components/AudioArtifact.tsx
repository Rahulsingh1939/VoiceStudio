import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";

/** Loads a downloaded artifact through IPC and plays it from a blob URL. */
export function useArtifactUrl(jobId: string, name: string, enabled = true): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let revoked = false;
    let made: string | null = null;
    api
      .artifactBytes(jobId, name)
      .then((bytes) => {
        if (revoked) return;
        made = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
        setUrl(made);
      })
      .catch(() => setUrl(null));
    return () => {
      revoked = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [jobId, name, enabled]);
  return url;
}

export function AudioArtifact({ jobId, name }: { jobId: string; name: string }) {
  const url = useArtifactUrl(jobId, name);
  if (!url) return <div className="mono" style={{ fontSize: 11, color: "var(--faint)", marginTop: 6 }}>Loading audio…</div>;
  return <audio controls style={{ width: "100%", marginTop: 8 }} src={url} />;
}

/** The round play button of a library row. */
export function SamplePlayer({ jobId, name }: { jobId: string | null; name: string | null }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [wanted, setWanted] = useState(false);
  const url = useArtifactUrl(jobId ?? "", name ?? "", wanted && !!jobId && !!name);
  useEffect(() => {
    if (wanted && url) void audio.current?.play();
  }, [wanted, url]);
  return (
    <>
      <button
        className="play"
        type="button"
        disabled={!name}
        title={name ? "Play sample" : "No sample rendered"}
        onClick={() => {
          if (!wanted) setWanted(true);
          else if (audio.current) audio.current.paused ? void audio.current.play() : audio.current.pause();
        }}
      >
        <svg viewBox="0 0 24 24">
          <path d="M8 5v14l11-7z" />
        </svg>
      </button>
      {url && <audio ref={audio} className="hidden" src={url} />}
    </>
  );
}
