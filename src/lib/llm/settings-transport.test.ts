// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("node:fs/promises", () => ({ mkdir: vi.fn(), readFile: vi.fn().mockRejectedValue(new Error("missing")) }));
vi.mock("@/lib/openmaic-bridge/provider-config-editor", () => ({
  listProviders: async () => ({ deepseek: {
    apiKey: "test-key", defaultModel: "deepseek-chat",
    thinkingScenarioConfigs: { "course-planning": "high", "content-generation": "low" },
  }, openai: { apiKey: "student-test-key", defaultModel: "configured-model", baseUrl: "https://example.test/v1" },
  disabled: { apiKey: "disabled-key", defaultModel: "other", enabled: false },
  incomplete: { apiKey: "incomplete-key", models: ["not-pinned"] } }),
}));
vi.mock("@openmaic/lib/ai/providers", () => ({
  PROVIDERS: { deepseek: { defaultBaseUrl: "https://api.deepseek.com/v1" } },
}));
vi.mock("@openmaic/lib/server/provider-config", () => ({
  resolveProxy: (providerId: string) => providerId === "deepseek" ? "http://managed-proxy.internal:8080" : undefined,
}));

import { getActiveAiSettings, toPublicAiSettings } from "./settings";

describe("legacy LLM server transport configuration", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("keeps the selected provider's proxy server-side without exposing it to the settings UI", async () => {
    vi.stubEnv("OPENPBL_LLM_ENDPOINT", "");
    vi.stubEnv("OPENPBL_LLM_API_KEY", "");
    const settings = await getActiveAiSettings();
    expect(settings).toMatchObject({
      endpoint: "https://api.deepseek.com/v1", model: "deepseek-chat", proxy: "http://managed-proxy.internal:8080",
      providerId: "deepseek",
      thinkingScenarioConfigs: { "course-planning": "high", "content-generation": "low" },
    });
    expect(toPublicAiSettings(settings)).not.toHaveProperty("proxy");
    expect(toPublicAiSettings(settings)).not.toHaveProperty("thinkingScenarioConfigs");
    expect(toPublicAiSettings(settings)).not.toHaveProperty("providerId");
  });

  it("routes only student work and leaves general tasks on their configured provider", async () => {
    vi.stubEnv("OPENPBL_STUDENT_AI_PROVIDER", "openai");
    vi.stubEnv("OPENPBL_LLM_ENDPOINT", "https://legacy.internal/v1");
    vi.stubEnv("OPENPBL_LLM_API_KEY", "legacy-key");
    for (const scenario of ["lecture-chat", "project-teammate"] as const) {
      expect(await getActiveAiSettings(scenario)).toMatchObject({ providerId: "openai",
        model: "configured-model", apiKey: "student-test-key", endpoint: "https://example.test/v1" });
    }
    expect(await getActiveAiSettings()).toMatchObject({ endpoint: "https://legacy.internal/v1" });
  });

  it.each(["missing", "disabled", "incomplete"])("never falls through to another provider for %s", async provider => {
    vi.stubEnv("OPENPBL_STUDENT_AI_PROVIDER", provider);
    await expect(getActiveAiSettings("project-teammate")).rejects.toThrow("LLM_NOT_CONFIGURED");
  });

  it("keeps an independent legacy or environment endpoint at its own baseline", async () => {
    vi.stubEnv("OPENPBL_LLM_ENDPOINT", "https://legacy.internal/v1");
    vi.stubEnv("OPENPBL_LLM_API_KEY", "legacy-key");
    vi.stubEnv("OPENPBL_LLM_MODEL", "gpt-6.1-sol");
    const settings = await getActiveAiSettings();
    expect(settings).toMatchObject({ endpoint: "https://legacy.internal/v1", model: "gpt-6.1-sol" });
    expect(settings).not.toHaveProperty("providerId");
    expect(settings).not.toHaveProperty("thinkingScenarioConfigs");
  });
});
