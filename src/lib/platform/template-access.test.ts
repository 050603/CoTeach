import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ user: vi.fn(), template: vi.fn(), auth: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ prisma: { user: { findUnique: mocks.user }, classroomTemplate: { findUnique: mocks.template } } }));
vi.mock("@/lib/auth/request-guards", () => ({ authenticateRequest: mocks.auth, requireSameOrigin: () => null }));
import { authorizeTemplateRequest } from "./template-access";
const read = (method = "GET") => authorizeTemplateRequest(new Request("http://localhost/api/courses/template", { method }), "template");
beforeEach(() => {
  vi.resetAllMocks();
  mocks.auth.mockResolvedValue({ claims: { role: "admin", sub: "admin" } });
  mocks.user.mockResolvedValue({ id: "admin", role: "ADMIN", status: "ACTIVE", sessionVersion: 0 });
  mocks.template.mockResolvedValue({ ownerId: "teacher", status: "ACTIVE" });
});
describe("administrator template request authorization", () => {
  it("returns the real administrator actor for a foreign resource", async () => {
    expect(await read("PUT")).toBe("admin");
  });
  it("keeps archived writes and deleted reads unavailable", async () => {
    mocks.template.mockResolvedValue({ ownerId: "teacher", status: "ARCHIVED" });
    expect(await read()).toBe("admin");
    expect((await read("PUT") as Response).status).toBe(409);
    mocks.template.mockResolvedValue({ ownerId: "teacher", status: "DELETED" });
    expect((await read() as Response).status).toBe(404);
  });
  it("rejects an administrator claim that does not match the current account", async () => {
    mocks.user.mockResolvedValue({ id: "admin", role: "TEACHER", status: "ACTIVE" });
    expect((await read() as Response).status).toBe(401);
    expect(mocks.template).not.toHaveBeenCalled();
  });
  it("continues to deny foreign access for an ordinary teacher", async () => {
    mocks.auth.mockResolvedValue({ claims: { role: "teacher", sub: "other" } });
    mocks.user.mockResolvedValue({ id: "other", role: "TEACHER", status: "ACTIVE" });
    expect((await read("PUT") as Response).status).toBe(403);
  });
});
