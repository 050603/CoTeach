import { boundedFetch } from "@/lib/browser/bounded-fetch";

export const registerPath = "/api/platform/auth/teacher-register";
export const registerCheckPath = `${registerPath}/check`;
export const applicationPath = "/api/platform/auth/teacher-application";

export type TeacherApplication = {
  id: string;
  version: number;
  status: "PENDING" | "APPROVED" | "REJECTED";
  displayName: string;
  school: string;
  contact: string;
  organization?: { id: string; name: string } | null;
  reason?: string | null;
  history?: Array<{
    version: number;
    status: string;
    reason?: string | null;
    reviewedAt?: string | null;
    reviewerName?: string | null;
  }>;
};

export class RegistrationRequestError extends Error {
  constructor(public code: string | undefined, message: string) { super(message); }
}

export async function sendRegistrationRequest<T>(path: string, body: unknown, options?: {
  method?: "POST" | "PATCH"; signal?: AbortSignal;
}): Promise<T> {
  const response = await boundedFetch(path, {
    method: options?.method ?? "POST",
    cache: "no-store",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: options?.signal,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw new RegistrationRequestError(data?.code, data?.message || "操作未完成，请重试。");
  }
  return data;
}
