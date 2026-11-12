import { afterEach, describe, expect, it, vi } from "vitest";
import { isAllowedBrowserOrigin } from "./request-origin";

describe("browser origin validation", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("accepts the configured canonical origin", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PUBLIC_BASE_URL", "https://school.example");
    expect(isAllowedBrowserOrigin({ origin: "https://school.example", host: "internal:3000" })).toBe(true);
  });

  it("rejects an alternate proxy host when production has a configured canonical origin", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PUBLIC_BASE_URL", "http://172.16.1.10");
    expect(isAllowedBrowserOrigin({
      origin: "http://172.16.1.20:8080",
      host: "172.16.1.20:8080",
      forwardedProto: "http",
    })).toBe(false);
  });

  it("does not let Host or forwarded headers authorize the other deployment", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PUBLIC_BASE_URL", "https://campus.coteach.cn");
    expect(isAllowedBrowserOrigin({ origin: "https://coteach.cn", host: "coteach.cn",
      forwardedHost: "coteach.cn", forwardedProto: "https" })).toBe(false);
    expect(isAllowedBrowserOrigin({ origin: "https://coteach.cn", host: "campus.coteach.cn",
      forwardedHost: "coteach.cn", forwardedProto: "https" })).toBe(false);
  });

  it("retains development and unconfigured same-host compatibility", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("PUBLIC_BASE_URL", "https://campus.coteach.cn");
    expect(isAllowedBrowserOrigin({ origin: "http://localhost:3100", host: "localhost:3100" })).toBe(true);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PUBLIC_BASE_URL", "");
    expect(isAllowedBrowserOrigin({ origin: "https://school.example", host: "school.example" })).toBe(true);
  });

  it("rejects a cross-origin request even when a canonical address exists", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PUBLIC_BASE_URL", "https://school.example");
    expect(isAllowedBrowserOrigin({
      origin: "https://attacker.example",
      host: "school.example",
      forwardedProto: "https",
    })).toBe(false);
  });
});

