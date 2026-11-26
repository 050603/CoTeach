import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  readAuth: vi.fn(), findUser: vi.fn(), passwordResets: vi.fn(), applicationCount: vi.fn(),
}));
vi.mock("@/lib/auth/session", async (original) => ({
  ...await original<typeof import("@/lib/auth/session")>(), readAuthFromRequest: mocks.readAuth,
}));
vi.mock("@/lib/db/client", () => ({ prisma: {
  user: { findUnique: mocks.findUser },
  studentPasswordResetRequest: { findMany: mocks.passwordResets },
  teacherApplication: { count: mocks.applicationCount },
} }));

import { GET } from "./route";

const request = new Request("http://localhost/api/platform/workspace/reminders");
const claims = { sub: "teacher-1", role: "teacher", sv: 2 };
const enrollmentStatus = { in: ["ACTIVE", "active", "COMPLETED", "completed"] };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.readAuth.mockResolvedValue(claims);
  mocks.findUser.mockResolvedValue({ role: "TEACHER", status: "ACTIVE", sessionVersion: 2 });
  mocks.passwordResets.mockResolvedValue([]);
});

describe("teacher workspace reminders", () => {
  it("selects pending, unexpired requests with one actionable enrollment in this teacher's courses", async () => {
    mocks.passwordResets.mockResolvedValue([{ id: "r1", user: {
      displayName: "李同学", enrollments: [{ id: "en1", offering: { id: "o1", name: "一班" } }],
    } }]);
    const response = await GET(request);
    expect(mocks.readAuth).toHaveBeenCalledWith(request, "teacher");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    await expect(response.json()).resolves.toEqual({ teacherApplicationCount: 0, passwordResets: [{
      id: "r1", studentName: "李同学", offeringName: "一班", offeringId: "o1", enrollmentId: "en1",
    }] });
    const scope = { status: enrollmentStatus, offering: { teachers: { some: { userId: claims.sub } } } };
    const [query] = mocks.passwordResets.mock.calls[0];
    expect(query.where).toEqual({
      approvedAt: null, cancelledAt: null, usedAt: null, expiresAt: { gt: expect.any(Date) },
      user: { role: { in: ["STUDENT", "student"] }, status: { in: ["ACTIVE", "active"] }, enrollments: { some: scope } },
    });
    expect(query.select.user.select.enrollments).toMatchObject({ where: scope, take: 1 });
    expect(mocks.applicationCount).not.toHaveBeenCalled();
  });

  it("counts actionable registrations but limits administrator reset reminders to courses they teach", async () => {
    mocks.readAuth.mockResolvedValue({ ...claims, sub: "admin-1", role: "admin" });
    mocks.findUser.mockResolvedValue({ role: "ADMIN", status: "ACTIVE", sessionVersion: 2 });
    mocks.applicationCount.mockResolvedValue(3);
    await expect((await GET(request)).json()).resolves.toEqual({ teacherApplicationCount: 3, passwordResets: [] });
    const [query] = mocks.passwordResets.mock.calls[0];
    const scope = { status: enrollmentStatus, offering: { teachers: { some: { userId: "admin-1" } } } };
    expect(query.where.user.enrollments.some).toEqual(scope);
    expect(query.select.user.select.enrollments.where).toEqual(scope);
    expect(mocks.applicationCount).toHaveBeenCalledWith({ where: {
      status: "PENDING", user: { role: { in: ["TEACHER", "teacher"] }, status: { in: ["PENDING", "pending"] } },
    } });
  });

  it.each([
    [null, "TEACHER", 2, 401],
    [claims, "TEACHER", 3, 401],
    [{ ...claims, role: "student" }, "STUDENT", 2, 403],
  ] as const)("rejects unavailable and non-teacher sessions before querying reminders", async (session, role, version, status) => {
    mocks.readAuth.mockResolvedValue(session);
    mocks.findUser.mockResolvedValue({ role, status: "ACTIVE", sessionVersion: version });
    expect((await GET(request)).status).toBe(status);
    expect(mocks.passwordResets).not.toHaveBeenCalled();
    expect(mocks.applicationCount).not.toHaveBeenCalled();
  });

  it("reports a failed read separately from an empty inbox", async () => {
    mocks.passwordResets.mockRejectedValue(new Error("database unavailable"));
    expect((await GET(request)).status).toBe(503);
  });
});
