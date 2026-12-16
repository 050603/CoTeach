import { boundedFetch } from "@/lib/browser/bounded-fetch";

type WorkspaceRole = "teacher" | "student";
type WorkspaceIdentity = {
  user?: { sub?: string; id?: string; role: string; displayName?: string; username?: string } | null;
  organization?: { id: string; name: string } | null;
  ok: boolean;
  status: number;
};

const pending = new Map<WorkspaceRole, Promise<WorkspaceIdentity>>();

/** Navigation and the page can mount together. Share only their in-flight read. */
export async function readWorkspaceIdentity(role: WorkspaceRole, signal: AbortSignal): Promise<WorkspaceIdentity> {
  signal.throwIfAborted();
  let request = pending.get(role);
  if (!request) {
    request = boundedFetch(role === "teacher" ? "/api/auth/me" : "/api/platform/auth/student-profile", {
      cache: "no-store",
      headers: { "X-OpenPBL-Role": role },
    }).then(async response => ({
      ...await response.json(),
      status: response.status,
      ok: response.ok,
    })).finally(() => pending.delete(role));
    pending.set(role, request);
  }
  const result = await request;
  signal.throwIfAborted();
  return result;
}
