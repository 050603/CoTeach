import { beforeEach, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({ auth: vi.fn(), cards: vi.fn(), detail: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(`redirect:${url}`); } }));
vi.mock("@/lib/auth/request-guards", () => ({ authenticateRequest: reads.auth }));
vi.mock("@/lib/platform/repository", () => ({ listStudentCourseCards: reads.cards, listStudentOfferings: reads.detail }));
vi.mock("./student-course-list", () => ({ default: () => null }));
vi.mock("./courses/[offeringId]/student-course-detail", () => ({ default: () => null }));

import StudentHome from "./page";
import StudentDetail from "./courses/[offeringId]/page";

const claims = { role: "student", sub: "student-1", studentName: "学生" };
beforeEach(() => { vi.resetAllMocks(); reads.auth.mockResolvedValue({ claims }); });

it("redirects a single enrollment on the server using only the enrollment lookup", async () => {
  reads.cards.mockResolvedValue({ cards: [], redirectOfferingId: "course-1" });
  await expect(StudentHome({ searchParams: Promise.resolve({}) })).rejects.toThrow("redirect:/student/courses/course-1");
  expect(reads.cards).toHaveBeenCalledWith(claims, true);
  expect(reads.detail).not.toHaveBeenCalled();
});

it("serves the explicitly requested list, and scopes the detail to the authenticated enrollment", async () => {
  const cards = [{ id: "course-1", chapterCount: 2 }];
  reads.cards.mockResolvedValue({ cards, redirectOfferingId: null });
  expect((await StudentHome({ searchParams: Promise.resolve({ all: "1" }) })).props.initialCards).toEqual(cards);
  expect(reads.cards).toHaveBeenCalledWith(claims, false);
  reads.detail.mockResolvedValue([{ id: "course-1" }]);
  expect((await StudentDetail({ params: Promise.resolve({ offeringId: "course-1" }) })).props.initial).toEqual({
    course: { id: "course-1" }, viewer: { id: "student-1", displayName: "学生" },
  });
  expect(reads.detail).toHaveBeenCalledWith(claims, "course-1");
});

it("never loads private data when the session is invalid", async () => {
  reads.auth.mockResolvedValue({ response: new Response(null, { status: 401 }) });
  await StudentHome({ searchParams: Promise.resolve({}) });
  await StudentDetail({ params: Promise.resolve({ offeringId: "course-1" }) });
  expect(reads.cards).not.toHaveBeenCalled();
  expect(reads.detail).not.toHaveBeenCalled();
});
