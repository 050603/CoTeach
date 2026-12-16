import { headers } from "next/headers";
import { authenticateRequest } from "@/lib/auth/request-guards";
import type { AuthClaims } from "@/lib/auth/session";

// Keep private work request-scoped. Speculative navigation must not load a class roster.
// If the initial read stalls, let the existing authenticated API supply the retry UI.
export async function initialTeacherRead<T>(load: (claims: AuthClaims) => Promise<T>): Promise<T | undefined> {
  const incoming = await headers();
  if (incoming.has("next-router-prefetch") || incoming.get("purpose") === "prefetch") return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const request = new Request("http://localhost/teacher/assignments", { headers: incoming });
  try {
    return await Promise.race([
      authenticateRequest(request, "teacher").then(auth => expired || "response" in auth ? undefined : load(auth.claims)),
      new Promise<undefined>(resolve => { timer = setTimeout(() => { expired = true; resolve(undefined); }, 5_000); }),
    ]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
