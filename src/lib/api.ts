import type {
  AppInfo,
  ConnectionStatus,
  FrameworksView,
  GoogleUser,
  Job,
  JobRequest,
  LogChunk,
  PickedFile,
  Quota,
  Settings,
  SettingsPatch,
} from "../types";
import { call } from "./ipc";

export const api = {
  appInfo: () => call<AppInfo>("app_info"),
  frameworks: () => call<FrameworksView>("frameworks_get"),
  authStatus: () => call<ConnectionStatus>("auth_status"),
  authConnect: () => call<GoogleUser>("auth_connect"),
  authCancel: () => call<void>("auth_cancel"),
  authDisconnect: () => call<void>("auth_disconnect"),
  quota: () => call<Quota>("quota_get"),
  settings: () => call<Settings>("settings_get"),
  updateSettings: (patch: SettingsPatch) => call<Settings>("settings_update", { patch }),
  jobs: () => call<Job[]>("jobs_list"),
  job: (id: string) => call<Job>("job_get", { id }),
  jobLogs: (id: string, since: number) => call<LogChunk>("job_logs", { id, since }),
  createJob: (request: JobRequest) => call<Job>("job_create", { request }),
  cancelJob: (id: string) => call<Job>("job_cancel", { id }),
  deleteJob: (id: string) => call<void>("job_delete", { id }),
  voices: (framework?: string) => call<Job[]>("voices_list", { framework: framework ?? null }),
  pickFile: (kind: "audio" | "voice") => call<PickedFile | null>("pick_file", { kind }),
  exportArtifact: (jobId: string, name: string) =>
    call<string | null>("artifact_export", { jobId, name }),
  revealArtifact: (jobId: string, name: string) => call<void>("artifact_reveal", { jobId, name }),
  artifactBytes: (jobId: string, name: string) =>
    call<ArrayBuffer>("artifact_bytes", { jobId, name }),
  openUrl: (url: string) => call<void>("open_url", { url }),
};
