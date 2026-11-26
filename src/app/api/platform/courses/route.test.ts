import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  list: vi.fn(),
  cards: vi.fn(),
}));

vi.mock("@/lib/auth/request-guards", () => ({ authenticateRequest: mocks.auth }));
vi.mock("@/lib/platform/repository", () => ({
  listStudentOfferings: mocks.list,
  listStudentCourseCards: mocks.cards,
  PlatformError: class PlatformError extends Error {},
}));

import { GET } from "./route";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.mockResolvedValue({
    claims: { sub: "student-1", role: "student", studentName: "林晓雨", sv: 1 },
  });
  mocks.list.mockResolvedValue([{ id: "course-1", name: "城市生态" }]);
});

describe("student courses route", () => {
  it("returns the viewer with the backward-compatible courses payload", async () => {
    const response = await GET(new Request("https://app.test/api/platform/courses"));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      courses: [{ id: "course-1", name: "城市生态" }],
      viewer: { id: "student-1", displayName: "林晓雨" },
    });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
  it.each([["entry", true], ["cards", false]])("reads the narrow %s view", async (view, redirect) => {
    mocks.cards.mockResolvedValue({ cards: [], redirectOfferingId: null });
    await GET(new Request(`https://app.test/api/platform/courses?view=${view}`));
    expect(mocks.cards).toHaveBeenCalledWith(expect.objectContaining({ sub: "student-1" }), redirect);
    expect(mocks.list).not.toHaveBeenCalled();
  });
  it("passes the offering ID alongside the authenticated student", async () => {
    await GET(new Request("https://app.test/api/platform/courses?offeringId=c1"));
    expect(mocks.list).toHaveBeenCalledWith(expect.objectContaining({ sub: "student-1" }), "c1");
  });
});
