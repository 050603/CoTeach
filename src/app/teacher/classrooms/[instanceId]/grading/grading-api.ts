import { useEffect, useState } from "react";
import { teacherPlatformFetch } from "@/lib/platform/client";

export async function gradingRequest<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("X-OpenPBL-Role", "teacher");
  if (init.body) headers.set("Content-Type", "application/json");
  const response = await teacherPlatformFetch(url, { ...init, cache: "no-store", headers });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new GradeRequestError(response.status, data?.message || "请求失败，请重试。");
  return data as T;
}

export class GradeRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

export function useGradingRead<T>(url: string) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ url: string; attempt: number; data?: T; error?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    void gradingRequest<T>(url, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setResult({ url, attempt, data }); })
      .catch(reason => { if (!controller.signal.aborted) setResult({ url, attempt, error: reason.message || "暂时无法读取批阅记录。" }); });
    return () => controller.abort();
  }, [url, attempt]);
  const current = result?.url === url && result.attempt === attempt ? result : undefined;
  return { data: current?.data, error: current?.error, retry: () => setAttempt(old => old + 1) };
}
