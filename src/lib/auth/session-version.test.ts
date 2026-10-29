// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ findUnique: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ prisma: { user: { findUnique: mocks.findUnique } } }));
import { hasCurrentSessionVersion } from "./session-version";

beforeEach(() => vi.clearAllMocks());
describe("live administrator session validation", () => {
  const claims = { role: "admin" as const, sub: "administrator", username: "admin", displayName: "管理员", sv: 3 };
  it("accepts only a matching active administrator version", async () => {
    mocks.findUnique.mockResolvedValue({ role: "ADMIN", status: "ACTIVE", sessionVersion: 3 });
    expect(await hasCurrentSessionVersion(claims)).toBe(true);
    mocks.findUnique.mockResolvedValue({ role: "ADMIN", status: "ACTIVE", sessionVersion: 4 });
    expect(await hasCurrentSessionVersion(claims)).toBe(false);
  });
  it("rejects privilege forgery, changed roles, pending approval and disabled accounts", async () => {
    for (const account of [null, { role: "TEACHER", status: "ACTIVE", sessionVersion: 3 }, { role: "ADMIN", status: "DISABLED", sessionVersion: 3 }, { role: "TEACHER", status: "PENDING", sessionVersion: 3 }]) {
      mocks.findUnique.mockResolvedValue(account);
      expect(await hasCurrentSessionVersion(claims)).toBe(false);
    }
  });
});
