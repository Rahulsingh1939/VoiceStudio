import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { ConnectionStatus, Framework, Job, JobRequest, Quota, Settings } from "../types";
import { isLive } from "../types";
import { api } from "./api";
import { EngineError } from "./ipc";
import { go } from "./route";

export interface Toast {
  id: number;
  text: string;
  bad: boolean;
}

interface AppContext {
  ready: boolean;
  bootError: string | null;
  frameworks: Framework[];
  gpus: string[];
  settings: Settings;
  status: ConnectionStatus | null;
  jobs: Job[];
  quota: Quota | null;
  dataDir: string;
  connecting: boolean;
  toasts: Toast[];
  toast: (text: string, bad?: boolean) => void;
  fail: (error: unknown) => void;
  refreshStatus: () => Promise<void>;
  refreshJobs: () => Promise<void>;
  saveSettings: (patch: Partial<Settings>) => Promise<void>;
  connect: () => Promise<void>;
  cancelConnect: () => void;
  disconnect: () => Promise<void>;
  loadQuota: () => Promise<void>;
  startJob: (request: JobRequest) => Promise<void>;
}

const Ctx = createContext<AppContext | null>(null);

export function useApp(): AppContext {
  const value = useContext(Ctx);
  if (!value) throw new Error("useApp outside AppProvider");
  return value;
}

const DEFAULT_SETTINGS: Settings = {
  keepAlive: true,
  keepAliveIntervalSeconds: 60,
  keepVm: false,
  defaultGpu: "T4",
  highMem: false,
};

export function AppProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [frameworks, setFrameworks] = useState<Framework[]>([]);
  const [gpus, setGpus] = useState<string[]>([]);
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [status, setStatus] = useState<ConnectionStatus | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [quota, setQuota] = useState<Quota | null>(null);
  const [dataDir, setDataDir] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);

  const toast = useCallback((text: string, bad = false) => {
    const id = ++seq.current;
    setToasts((t) => [...t, { id, text, bad }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), bad ? 7000 : 3500);
  }, []);
  const fail = useCallback(
    (error: unknown) => toast(error instanceof Error ? error.message : String(error), true),
    [toast],
  );

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await api.authStatus());
    } catch (e) {
      fail(e);
    }
  }, [fail]);

  const refreshJobs = useCallback(async () => {
    try {
      setJobs(await api.jobs());
    } catch {
      /* retried on the next tick */
    }
  }, []);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [view, current, info] = await Promise.all([
          api.frameworks(),
          api.settings(),
          api.appInfo(),
        ]);
        if (!alive) return;
        setFrameworks(view.frameworks);
        setGpus(view.gpus);
        setSettings(current);
        setDataDir(info.dataDir);
        setReady(true);
        void refreshStatus();
        void refreshJobs();
      } catch (e) {
        if (alive) setBootError(e instanceof Error ? e.message : String(e));
      }
    })();
    const timer = setInterval(() => void refreshJobs(), 4000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [refreshJobs, refreshStatus]);

  const saveSettings = useCallback(
    async (patch: Partial<Settings>) => {
      try {
        setSettings(await api.updateSettings(patch));
        toast("Settings saved");
      } catch (e) {
        fail(e);
      }
    },
    [fail, toast],
  );

  const connect = useCallback(async () => {
    setConnecting(true);
    try {
      const user = await api.authConnect();
      toast(`Connected as ${user.email}`);
    } catch (e) {
      if (!(e instanceof EngineError && e.code === "cancelled")) fail(e);
    } finally {
      setConnecting(false);
      await refreshStatus();
    }
  }, [fail, refreshStatus, toast]);

  const cancelConnect = useCallback(() => {
    void api.authCancel();
  }, []);

  const disconnect = useCallback(async () => {
    try {
      await api.authDisconnect();
      setQuota(null);
      toast("Disconnected");
    } catch (e) {
      fail(e);
    } finally {
      await refreshStatus();
    }
  }, [fail, refreshStatus, toast]);

  const loadQuota = useCallback(async () => {
    try {
      setQuota(await api.quota());
    } catch (e) {
      fail(e);
    }
  }, [fail]);

  const startJob = useCallback(
    async (request: JobRequest) => {
      if (!status?.connected) {
        void connect();
        return;
      }
      try {
        const job = await api.createJob({
          ...request,
          highMem: request.highMem ?? settings.highMem,
          keepSession: request.keepSession ?? settings.keepVm,
        });
        toast("Job started on Google Colab");
        void refreshJobs();
        go(`#/job/${job.id}`);
      } catch (e) {
        fail(e);
      }
    },
    [connect, fail, refreshJobs, settings.highMem, settings.keepVm, status?.connected, toast],
  );

  const value = useMemo<AppContext>(
    () => ({
      ready,
      bootError,
      frameworks,
      gpus,
      settings,
      status,
      jobs,
      quota,
      dataDir,
      connecting,
      toasts,
      toast,
      fail,
      refreshStatus,
      refreshJobs,
      saveSettings,
      connect,
      cancelConnect,
      disconnect,
      loadQuota,
      startJob,
    }),
    [
      ready, bootError, frameworks, gpus, settings, status, jobs, quota, dataDir, connecting,
      toasts, toast, fail, refreshStatus, refreshJobs, saveSettings, connect, cancelConnect,
      disconnect, loadQuota, startJob,
    ],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export const runningCount = (jobs: Job[]): number => jobs.filter(isLive).length;
