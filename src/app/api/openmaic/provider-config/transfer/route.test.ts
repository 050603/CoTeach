// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), csrf: vi.fn(), list: vi.fn(), save: vi.fn(), url: vi.fn(), after: vi.fn(), profile: vi.fn(), queue: vi.fn(), run: vi.fn() }));
vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("@/lib/auth/request-guards", () => ({ authenticateRequest: mocks.auth, requireSameOrigin: mocks.csrf }));
vi.mock("@/lib/openmaic-bridge/provider-config-editor", () => ({ listProviders: mocks.list, importProviderEntries: mocks.save }));
vi.mock("@/lib/openmaic/server/ssrf-guard", () => ({ validateUrlForSSRF: mocks.url }));
vi.mock("@/lib/textbook/embedding", () => ({ embeddingProfile: mocks.profile, isLocalOllamaEmbeddingEndpoint: (id: string, url: string) => id === "ollama-embedding" && url === "http://127.0.0.1:11434" }));
vi.mock("@/lib/textbook/service", () => ({ queueTextbookEmbeddingReindex: mocks.queue }));
vi.mock("@/lib/textbook/worker", () => ({ runTextbookIngestJob: mocks.run }));
import { POST } from "./route";
import { AI_CONFIG_MAX_BYTES, AI_CONFIG_SECTIONS } from "@/lib/teacher/ai-config-transfer";
const entry = { apiKey: "synthetic-secret", baseUrl: "https://gateway.example/v1", proxy: "http://127.0.0.1:17890", models: ["custom-model"], defaultModel: "custom-model", enabled: true, priority: 0, thinkingScenarioConfigs: { "course-planning": "max" } };
const bundle = () => ({ format: "coteach-ai-provider-config", version: 1, exportedAt: "2026-11-12T00:00:00.000Z", providers: [{ section: "providers", providerId: "openai", entry }] });
const request = (body: unknown) => new Request("http://localhost/api/openmaic/provider-config/transfer", { method: "POST", body: JSON.stringify(body) });
beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({ claims: { sub: "admin", role: "admin" } });
  mocks.csrf.mockReturnValue(null); mocks.url.mockResolvedValue(null);
  mocks.list.mockImplementation(async (section: string) => section === "providers" ? { openai: entry } : {});
});
describe("AI provider configuration transfer", () => {
  it("exports portable decrypted connections across all eight sections with no caching", async () => {
    const response = await POST(request({ action: "export" }));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("content-disposition")).toContain("attachment;");
    const exported = await response.json();
    expect(exported).toMatchObject({ format: "coteach-ai-provider-config", version: 1, providers: [{ section: "providers", providerId: "openai", entry }] });
    expect(mocks.list.mock.calls.map(([section]) => section)).toEqual([...AI_CONFIG_SECTIONS]);
    expect(mocks.auth).toHaveBeenCalledWith(expect.any(Request), "admin");
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("imports an exported bundle with every default and key intact", async () => {
    const exported = await (await POST(request({ action: "export" }))).json();
    const response = await POST(request({ action: "import", configuration: exported }));
    expect(await response.json()).toEqual({ ok: true, imported: 1 });
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith(exported.providers);
  });
  it("rejects unauthenticated and ordinary teacher access before reading secrets", async () => {
    for (const status of [401, 403]) {
      mocks.auth.mockResolvedValue({ response: new Response(null, { status }) });
      expect((await POST(request({ action: "export" }))).status).toBe(status);
      expect((await POST(request({ action: "import", configuration: bundle() }))).status).toBe(status);
    }
    expect(mocks.list).not.toHaveBeenCalled(); expect(mocks.save).not.toHaveBeenCalled();
  });
  it("requires same-origin protection even for export", async () => {
    mocks.csrf.mockReturnValue(new Response(null, { status: 403 }));
    expect((await POST(request({ action: "export" }))).status).toBe(403);
    expect(mocks.auth).not.toHaveBeenCalled(); expect(mocks.list).not.toHaveBeenCalled();
  });
  it("rejects unsupported versions, duplicates, extra fields and invalid calibration before saving", async () => {
    const original = bundle();
    for (const configuration of [
      { ...original, version: 2 },
      { ...original, providers: [...original.providers, ...original.providers] },
      { ...original, unexpected: true },
      { ...original, providers: [{ ...original.providers[0], providerId: "__proto__" }] },
      { ...original, providers: [{ ...original.providers[0], entry: { ...entry, timingCalibrations: [{}] } }] },
      { ...original, providers: [{ ...original.providers[0], entry: { ...entry, proxy: "not-a-url" } }] },
      { ...original, providers: [{ ...original.providers[0], entry: { ...entry, proxy: "file:///etc/passwd" } }] },
    ]) expect((await POST(request({ action: "import", configuration }))).status).toBe(400);
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it("validates all URLs before writing anything", async () => {
    mocks.url.mockResolvedValueOnce(null).mockResolvedValueOnce("blocked");
    const configuration = bundle();
    configuration.providers.push({ ...configuration.providers[0], providerId: "other" });
    const response = await POST(request({ action: "import", configuration }));
    expect(response.status).toBe(400); expect(mocks.save).not.toHaveBeenCalled();
    expect(await response.text()).not.toContain(entry.apiKey);
  });
  it("keeps the existing explicit loopback embedding exception and reindexes on change", async () => {
    mocks.profile.mockReturnValueOnce({ fingerprint: "before" }).mockReturnValueOnce({ fingerprint: "after" });
    mocks.queue.mockResolvedValue(["revision"]);
    const configuration = { ...bundle(), providers: [{ section: "embedding", providerId: "ollama-embedding", entry: { apiKey: "", baseUrl: "http://127.0.0.1:11434", dimensions: 1024 } }] };
    expect((await POST(request({ action: "import", configuration }))).status).toBe(200);
    expect(mocks.url).not.toHaveBeenCalled();
    await mocks.after.mock.calls[0][0]();
    expect(mocks.queue).toHaveBeenCalledWith("admin"); expect(mocks.run).toHaveBeenCalledWith("revision");
  });
  it("limits streamed input even without Content-Length", async () => {
    const response = await POST(new Request("http://localhost/api/openmaic/provider-config/transfer", { method: "POST", body: " ".repeat(AI_CONFIG_MAX_BYTES + 1) }));
    expect(response.status).toBe(413); expect(mocks.save).not.toHaveBeenCalled();
  });
  it("does not return secret-bearing storage errors", async () => {
    mocks.save.mockRejectedValue(new Error(`database failed: ${entry.apiKey}`));
    const response = await POST(request({ action: "import", configuration: bundle() }));
    expect(response.status).toBe(503); expect(await response.text()).not.toContain(entry.apiKey);
  });
  it("refuses an empty export or unreadable section rather than exporting a partial bundle", async () => {
    mocks.list.mockResolvedValue({});
    expect((await POST(request({ action: "export" }))).status).toBe(400);
    mocks.list.mockRejectedValue(new Error(entry.apiKey));
    const response = await POST(request({ action: "export" }));
    expect(response.status).toBe(503); expect(await response.text()).not.toContain(entry.apiKey);
  });
});
