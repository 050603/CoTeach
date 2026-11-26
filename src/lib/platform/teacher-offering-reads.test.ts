import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthClaims } from "@/lib/auth/session";

const mocks = vi.hoisted(() => ({
  requireTeacher: vi.fn(), offerings: vi.fn(), offering: vi.fn(), activity: vi.fn(), covers: vi.fn(),
}));
vi.mock("./access", () => ({ requireTeacherUser: mocks.requireTeacher }));
vi.mock("@/lib/db/client", () => ({ prisma: {
  courseOffering: { findMany: mocks.offerings, findFirst: mocks.offering },
  activity: { findFirst: mocks.activity },
} }));
vi.mock("./classroom-version-covers", () => ({ readClassroomVersionCovers: mocks.covers }));

import { getTeacherExperimentActivity, getTeacherOfferingDetail, listTeacherOfferingCards } from "./repository";

const teacher = { sub: "teacher", role: "teacher" } as AuthClaims;
const membership = { teachers: { some: { userId: "teacher" } } };
beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireTeacher.mockResolvedValue({ id: "teacher", role: "teacher" });
});

describe("teacher offering page queries", () => {
  it("returns visible chapter and activity counts without loading activity or version data", async () => {
    mocks.offerings.mockResolvedValue([{
      id: "course", name: "科学", status: "OPEN", teachers: [], chapters: [{ _count: { activities: 5 } }, { _count: { activities: 2 } }],
    }]);
    const [card] = await listTeacherOfferingCards(teacher);
    expect(card).toMatchObject({ id: "course", status: "open", chapterCount: 2, activityCount: 7 });
    expect(card).not.toHaveProperty("chapters");
    expect(mocks.offerings.mock.calls[0][0]).toMatchObject({ where: membership, select: { chapters: {
      where: { archivedAt: null }, select: { _count: { select: { activities: { where: { archivedAt: null } } } } },
    } } });
  });

  it("restricts both class and experiment reads to the requested class and teacher", async () => {
    mocks.offering.mockResolvedValue(null);
    mocks.activity.mockResolvedValue(null);
    await expect(getTeacherOfferingDetail(teacher, "class")).rejects.toMatchObject({ status: 404 });
    await expect(getTeacherExperimentActivity(teacher, "class", "activity")).rejects.toMatchObject({ status: 404 });
    expect(mocks.offering.mock.calls[0][0].where).toEqual({ id: "class", ...membership });
    expect(mocks.activity.mock.calls[0][0].where).toMatchObject({ id: "activity", chapter: { offeringId: "class", offering: membership } });
    expect(mocks.covers).not.toHaveBeenCalled();
  });

  it("returns one classroom entry with a validated version cover and edit guards", async () => {
    mocks.offering.mockResolvedValue({
      id: "course", status: "OPEN", settings: {}, invitations: [], resources: [], _count: { enrollments: 3 },
      chapters: [{ id: "chapter", activities: [{ id: "activity", type: "CLASSROOM",
        _count: { submissions: 0, progress: 1 }, classroomInstances: [
          { id: "instance", status: "TEACHING", templateVersionId: "version", templateVersion: { template: { id: "template", title: "科学" } } },
        ],
      }] }],
    });
    mocks.covers.mockResolvedValue(new Map([["version", "/covers/science.webp"]]));
    const detail = await getTeacherOfferingDetail(teacher, "course");
    const activity = detail.chapters[0].activities[0];
    expect(activity).toMatchObject({
      type: "Classroom", hasResponses: true, templateId: "template", templateTitle: "科学",
      instances: [{ id: "instance", status: "teaching", coverImageUrl: "/covers/science.webp" }],
    });
    expect(activity).not.toHaveProperty("classroomInstances");
    expect(mocks.covers).toHaveBeenCalledWith(["version"]);
    expect(JSON.stringify(mocks.offering.mock.calls[0][0])).not.toContain("snapshot");
  });
});
