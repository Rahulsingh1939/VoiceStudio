import { invoke } from "@tauri-apps/api/core";

/** A rejected command: `{ code, message, status? }` from the Rust shell. */
export class EngineError extends Error {
  readonly code: string;
  readonly status?: number;
  constructor(code: string, message: string, status?: number) {
    super(message);
    this.name = "EngineError";
    this.code = code;
    this.status = status;
  }
}

export const inTauri = (): boolean =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export function toEngineError(error: unknown): EngineError {
  if (error instanceof EngineError) return error;
  if (typeof error === "object" && error !== null && "message" in error) {
    const e = error as { code?: unknown; message: unknown; status?: unknown };
    return new EngineError(
      typeof e.code === "string" ? e.code : "internal",
      String(e.message),
      typeof e.status === "number" ? e.status : undefined,
    );
  }
  return new EngineError("internal", String(error));
}

/**
 * Call a shell command. Outside the desktop app (browser dev, tests) the
 * in-memory fake engine answers instead, so the UI runs without Colab.
 */
export async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    if (inTauri()) return await invoke<T>(command, args);
    const { fakeInvoke } = await import("../dev/fake-engine");
    return (await fakeInvoke(command, args)) as T;
  } catch (error) {
    throw toEngineError(error);
  }
}
