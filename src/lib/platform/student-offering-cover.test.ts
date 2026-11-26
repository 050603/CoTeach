import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthClaims } from "@/lib/auth/session";

const mocks = vi.hoisted(() => ({
  student: vi.fn(),
  enrollments: vi.fn(),
  covers: vi.fn(),
}));

vi.mock("./access", () => ({ requireStudentUser: mocks.student }));
vi.mock("@/lib/db/client", () => ({
  prisma: {
    enrollment: { findMany: mocks.enrollments },
    $queryRaw: mocks.covers,
  },
}));

import { listStudentOfferings, listStudentCourseCards } from "./repository";

const claims = { sub: "student-1", role: "student" } as AuthClaims;

function enrollment(offeringId: string, coverImageUrl: string | null, classroomCount = 1) {
  return {
    id: `enrollment-${offeringId}`,
    joinedAt: new Date("2026-01-01"),
    activityProgress: [],
    offering: {
      id: offeringId,
      name: "课程",
      description: null,
      coverImageUrl,
      status: "OPEN",
      settings: null,
      term: null,
      startsAt: null,
      endsAt: null,
      teachers: [],
      resources: [],
      chapters: [{
        id: `chapter-${offeringId}`,
        title: "单元",
        description: null,
        position: 1,
        isOpen: true,
        opensAt: null,
        archivedAt: null,
        activities: Array.from({ length: classroomCount }, (_, index) => ({
          id: `activity-${offeringId}-${index}`,
          type: "CLASSROOM",
          title: "课堂",
          description: null,
          position: index + 1,
          isOpen: true,
          opensAt: null,
          archivedAt: null,
          config: null,
          classroomInstances: [] as Array<{ status: string; templateVersionId?: string }>,
        })),
      }],
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.student.mockResolvedValue({ id: "student-1" });
  mocks.covers.mockResolvedValue([]);
});

it("projects the latest open classroom's state independently of the offering lifecycle", async () => {
  const row = enrollment("offering-1", "/custom-cover.webp", 3);
  const [finished, scheduled, locked] = row.offering.chapters[0].activities;
  finished.classroomInstances = [{ status: "FINISHED" }];
  scheduled.classroomInstances = [{ status: "scheduled" }];
  locked.classroomInstances = [{ status: "TEACHING" }];
  locked.isOpen = false;
  mocks.enrollments.mockResolvedValue([row]);

  const [course] = await listStudentOfferings(claims);

  const query = mocks.enrollments.mock.calls[0][0];
  expect(query.include.offering.include.chapters.include.activities.select.classroomInstances).toMatchObject({
    orderBy: { runNo: "desc" },
    take: 1,
    select: { status: true },
  });
  expect(course.status).toBe("open");
  expect(course.chapters[0].activities.map((activity) => activity.classroomStatus)).toEqual(["finished", "scheduled", undefined]);
  expect(mocks.covers).not.toHaveBeenCalled();
});

describe("student course cover", () => {
  it("uses the only classroom cover when the offering has no separate cover", async () => {
    const row = enrollment("offering-1", null);
    row.offering.chapters[0].activities[0].classroomInstances = [{ status: "TEACHING", templateVersionId: "cover-version" }];
    mocks.enrollments.mockResolvedValue([row]);
    mocks.covers.mockResolvedValue([{ id: "cover-version", cover: "/api/openmaic/classroom-media/template-cover-course-1/media/course-cover.webp" }]);

    const courses = await listStudentOfferings(claims);
    expect(courses[0].coverImageUrl).toBe("/api/openmaic/classroom-media/template-cover-course-1/media/course-cover.webp");
    expect(mocks.covers.mock.calls[0][0].values).toEqual(["cover-version"]);
  });

  it("keeps an offering's own cover and avoids choosing between multiple classrooms", async () => {
    mocks.enrollments.mockResolvedValue([
      enrollment("custom", "/custom-cover.webp"),
      enrollment("multiple", null, 2),
    ]);

    const courses = await listStudentOfferings(claims);
    expect(courses.map((course) => course.coverImageUrl)).toEqual(["/custom-cover.webp", null]);
    expect(mocks.covers).not.toHaveBeenCalled();
  });
});


it("looks up at most two enrollment IDs for a single-course automatic redirect", async () => {
  mocks.enrollments.mockResolvedValue([{ offeringId: "mine" }]);
  await expect(listStudentCourseCards(claims, true)).resolves.toEqual({ redirectOfferingId: "mine", cards: [] });
  expect(mocks.enrollments).toHaveBeenCalledExactlyOnceWith({
    where: expect.objectContaining({ userId: "student-1" }), select: { offeringId: true }, take: 2,
  });
  expect(mocks.covers).not.toHaveBeenCalled();
});

it("restricts detail to the requested offering and the student's visible enrollment", async () => {
  mocks.enrollments.mockResolvedValue([]);
  await expect(listStudentOfferings(claims, "foreign")).resolves.toEqual([]);
  expect(mocks.enrollments.mock.calls[0][0].where).toMatchObject({ userId: "student-1", offeringId: "foreign", status: { in: expect.any(Array) }, offering: { status: { in: expect.any(Array) } } });
});

it("returns only the card counts and gives teaching precedence over finished classrooms", async () => {
  const row = enrollment("open", "/cover", 3);
  row.offering.chapters[0].activities[0].classroomInstances = [{ status: "TEACHING" }];
  row.offering.chapters[0].activities[1].classroomInstances = [{ status: "FINISHED" }];
  mocks.enrollments.mockResolvedValue([{ ...row, activityProgress: [{ activityId: "activity-open-2" }] }]);
  const { cards: [card] } = await listStudentCourseCards(claims, false);
  expect(card).toMatchObject({ id: "open", chapterCount: 1, activityCount: 3, completedCount: 1, classroomStatus: "正在上课" });
  expect(card).not.toHaveProperty("chapters");
  expect(card).not.toHaveProperty("courseReferences");
  const select = mocks.enrollments.mock.calls[0][0].select.offering.select;
  expect(select).not.toHaveProperty("settings");
  expect(select.chapters.select.activities.select).not.toHaveProperty("config");
});
