// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Retired routes must not initialize any database, authorization lookup or provider.
vi.mock("@/lib/db/client", () => { throw new Error("Retired discussions must not load the database client"); });
vi.mock("@/lib/auth/request-guards", () => { throw new Error("Retired discussions must not load authentication lookups"); });
vi.mock("@/lib/platform/access", () => { throw new Error("Retired discussions must not read classroom access"); });
vi.mock("@openmaic/lib/ai/llm", () => { throw new Error("Retired discussions must not load AI providers"); });
vi.mock("@openmaic/lib/audio/asr-providers", () => { throw new Error("Retired discussions must not load ASR providers"); });
vi.mock("@openmaic/lib/server/provider-config", () => { throw new Error("Retired discussions must not load provider settings"); });

import * as discussion from "./route";
import * as settings from "./settings/route";
import * as transcription from "./transcription/route";

type RetiredHandler = (request: Request, context: { params: Promise<{ courseId: string }> }) => Response | Promise<Response>;
const routes: Array<[string, string, RetiredHandler]> = [
  ["", "GET", discussion.GET],
  ["", "POST", discussion.POST],
  ["", "PUT", discussion.PUT],
  ["", "PATCH", discussion.PATCH],
  ["", "DELETE", discussion.DELETE],
  ["", "OPTIONS", discussion.OPTIONS],
  ["/settings", "GET", settings.GET],
  ["/settings", "PUT", settings.PUT],
  ["/transcription", "POST", transcription.POST],
];

describe.each(["true", "false"])("retired public discussion APIs with legacy feature flag %s", enabled => {
  beforeEach(() => {
    vi.stubEnv("ENABLE_PUBLIC_DISCUSSION", enabled);
    vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Retired discussions must not make external requests"); }));
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

  it.each(routes)("returns 410 for %s %s without reading requests or invoking services", async (suffix, method, handler) => {
    const request = new Request(`http://localhost/api/courses/former-class/public-discussion${suffix}`, {
      method,
      ...(method === "GET" ? {} : { body: "legacy request that must not be parsed" }),
    });
    const json = vi.spyOn(request, "json");
    const formData = vi.spyOn(request, "formData");
    const response = await handler(request, { params: Promise.resolve({ courseId: "former-class" }) });

    expect(response.status).toBe(410);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    await expect(response.json()).resolves.toEqual({ code: "PUBLIC_DISCUSSION_RETIRED", message: "公开讨论功能已下线。" });
    expect(json).not.toHaveBeenCalled();
    expect(formData).not.toHaveBeenCalled();
    expect(request.bodyUsed).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });
});
