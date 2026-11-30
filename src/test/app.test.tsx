import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import App from "../App";
import { resetFakeEngine } from "../dev/fake-engine";
import { clearDrafts } from "../lib/draft";
import { fmtAgo, fmtBytes, fmtDur, waveformBars } from "../lib/format";
import { parseHash } from "../lib/route";

beforeEach(() => {
  clearDrafts();
  window.location.hash = "#/clone";
});

describe("format helpers", () => {
  it("formats sizes, durations and ages", () => {
    expect(fmtBytes(0)).toBe("0 B");
    expect(fmtBytes(1536)).toBe("1.5 KB");
    expect(fmtDur(125)).toBe("2m 5s");
    expect(fmtDur(3700)).toBe("1h 1m");
    expect(fmtAgo(100, 130)).toBe("just now");
    expect(fmtAgo(100, 100 + 7200)).toBe("2h ago");
  });
  it("makes stable waveforms", () => {
    expect(waveformBars("abc")).toEqual(waveformBars("abc"));
    expect(waveformBars("abc")).toHaveLength(18);
  });
  it("parses hash routes", () => {
    const r = parseHash("#/generate?voice=job1");
    expect(r.page).toBe("generate");
    expect(r.query.get("voice")).toBe("job1");
    expect(parseHash("#/job/abc").id).toBe("abc");
    expect(parseHash("").page).toBe("clone");
  });
});

describe("app shell", () => {
  it("renders the sidebar, topbar and the clone page", async () => {
    resetFakeEngine();
    render(<App />);
    expect(await screen.findByText("Studio Precision")).toBeInTheDocument();
    for (const label of ["Voice Cloning", "Generate", "Voice Library", "Jobs", "Settings"]) {
      expect(screen.getByRole("link", { name: new RegExp(label) })).toBeInTheDocument();
    }
    expect(await screen.findByText("Choose a framework")).toBeInTheDocument();
    expect(await screen.findByText("Not connected.")).toBeInTheDocument();
  });

  it("connects, trains a voice and shows it in the library", async () => {
    resetFakeEngine();
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /choose an audio file/i }));
    await screen.findByText(/recording\.wav/);

    // Not connected: starting opens the sign-in flow, then the user can start.
    fireEvent.click(screen.getAllByRole("button", { name: /Connect Google account/i })[0]!);
    await waitFor(() => expect(screen.getByText("demo@example.com")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /Start training on Colab/ }));
    await waitFor(() => expect(window.location.hash).toMatch(/^#\/job\/job1$/));
    expect(await screen.findByText(/Done\./, undefined, { timeout: 15000 })).toBeInTheDocument();

    window.location.hash = "#/library";
    expect(await screen.findByText("1 trained")).toBeInTheDocument();
    expect(screen.getByText("My Voice Clone")).toBeInTheDocument();
  }, 30000);

  it("refuses to start without a file", async () => {
    resetFakeEngine({ connected: true });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /Start training on Colab/ }));
    expect(await screen.findByText("Add a training audio file first.")).toBeInTheDocument();
  });

  it("lists the voice on the generate page", async () => {
    resetFakeEngine({ connected: true });
    window.location.hash = "#/generate";
    render(<App />);
    expect(await screen.findByText("None (zero-shot)")).toBeInTheDocument();
  });
});
