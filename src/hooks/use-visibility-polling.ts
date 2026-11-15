"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type Options<T> = {
  scopeKey: string;
  enabled?: boolean;
  paused?: boolean;
  intervalMs: number | false;
  initialDelayMs?: number;
  timeoutMs?: number;
  request: (signal: AbortSignal) => Promise<T>;
  onData: (value: T) => void;
};

/** Poll reads only. Aborting a read never cancels the durable background job. */
export function useVisibilityPolling<T>({ scopeKey, enabled = true, paused = false, intervalMs,
  initialDelayMs = 0, timeoutMs = 15_000, request, onData }: Options<T>) {
  const [state, setState] = useState<{ scopeKey: string; error?: string; syncing: boolean; lastSyncedAt: number | null }>({
    scopeKey, syncing: false, lastSyncedAt: null,
  });
  const config = useRef({ paused, intervalMs, request, onData });
  const controls = useRef<{ refresh: () => Promise<T | undefined>; invalidate: () => void; configure: () => void } | null>(null);
  useEffect(() => {
    config.current = { paused, intervalMs, request, onData };
  }, [paused, intervalMs, request, onData]);
  useEffect(() => { controls.current?.configure(); }, [paused, intervalMs]);

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;
    let inFlight: Promise<T | undefined> | undefined;
    let failed = false;
    let started = false;
    const visible = () => document.visibilityState !== "hidden" && navigator.onLine !== false;
    const clearTimer = () => { clearTimeout(timer); timer = undefined; };
    const cancel = () => {
      clearTimer();
      controller?.abort();
      controller = undefined;
      inFlight = undefined;
    };
    const schedule = () => {
      clearTimer();
      if (disposed || config.current.paused || !visible() || inFlight) return;
      const delay = !started ? initialDelayMs : config.current.intervalMs || (failed ? 2_500 : false);
      if (delay !== false) timer = setTimeout(() => { void run(); }, delay);
    };
    const run = (explicit = false): Promise<T | undefined> => {
      if (disposed || !visible() || (!explicit && config.current.paused)) return Promise.resolve(undefined);
      if (inFlight) return inFlight;
      clearTimer();
      started = true;
      const active = new AbortController();
      controller = active;
      setState(previous => ({ scopeKey, syncing: true,
        error: previous.scopeKey === scopeKey ? previous.error : undefined,
        lastSyncedAt: previous.scopeKey === scopeKey ? previous.lastSyncedAt : null,
      }));
      let timedOut = false;
      let rejectAborted!: () => void;
      const aborted = new Promise<never>((_, reject) => {
        rejectAborted = () => reject(active.signal.reason ?? new DOMException("Aborted", "AbortError"));
        active.signal.addEventListener("abort", rejectAborted, { once: true });
      });
      const timeout = setTimeout(() => {
        timedOut = true;
        active.abort(new Error("状态同步超时，请重新同步"));
      }, timeoutMs);
      const pending = (async () => {
        try {
          const value = await Promise.race([Promise.resolve().then(() => config.current.request(active.signal)), aborted]);
          // A response may still arrive after abort (cached/custom transports).
          if (disposed || active.signal.aborted || controller !== active) return undefined;
          config.current.onData(value);
          failed = false;
          setState({ scopeKey, syncing: true, lastSyncedAt: Date.now() });
          return value;
        } catch (cause) {
          if (!disposed && (!active.signal.aborted || timedOut) && controller === active) {
            failed = true;
            setState(previous => ({ ...previous, scopeKey,
              error: cause instanceof Error ? cause.message : "状态暂时无法同步",
            }));
          }
          return undefined;
        } finally {
          clearTimeout(timeout);
          active.signal.removeEventListener("abort", rejectAborted);
          if (!disposed && controller === active) {
            controller = undefined;
            inFlight = undefined;
            setState(previous => ({ ...previous, syncing: false }));
            schedule();
          }
        }
      })();
      inFlight = pending;
      return pending;
    };
    const wake = () => {
      if (!visible()) {
        cancel();
        setState(previous => ({ ...previous, syncing: false }));
      } else if (!config.current.paused) void run();
    };
    const offline = () => {
      cancel();
      failed = true;
      setState(previous => ({ scopeKey, syncing: false,
        lastSyncedAt: previous.scopeKey === scopeKey ? previous.lastSyncedAt : null,
        error: "网络已离线，联网后将自动同步",
      }));
    };
    const currentControls = {
      refresh: () => run(true),
      invalidate: () => { cancel(); setState(previous => ({ ...previous, syncing: false })); schedule(); },
      configure: () => {
        if (config.current.paused) { cancel(); setState(previous => ({ ...previous, syncing: false })); }
        else schedule();
      },
    };
    controls.current = currentControls;
    if (navigator.onLine === false) timer = setTimeout(offline, 0);
    else schedule();
    window.addEventListener("focus", wake);
    window.addEventListener("online", wake);
    window.addEventListener("offline", offline);
    document.addEventListener("visibilitychange", wake);
    return () => {
      disposed = true;
      cancel();
      if (controls.current === currentControls) controls.current = null;
      window.removeEventListener("focus", wake);
      window.removeEventListener("online", wake);
      window.removeEventListener("offline", offline);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [scopeKey, enabled, initialDelayMs, timeoutMs]);

  const refresh = useCallback(() => controls.current?.refresh() ?? Promise.resolve(undefined), []);
  const invalidate = useCallback(() => controls.current?.invalidate(), []);
  const currentState = state.scopeKey === scopeKey ? state : { error: undefined, syncing: false, lastSyncedAt: null };
  return { ...currentState, refresh, invalidate };
}
