import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthClaims } from "@/lib/auth/session";
import type { ActionEnvelope } from "./contracts";

const mocks = vi.hoisted(() => {
  const tx = {
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
    classroomInstance: {
      findUnique: vi.fn(),
      update: vi.fn(),
    },
    domainEvent: {
      findUnique: vi.fn(),
      create: vi.fn(),
    },
  };
  return {
    tx,
    lockProjectedCourse: vi.fn(),
    publishCourseEvent: vi.fn(),
    canAccessLegacyCourse: vi.fn(),
  };
});

vi.mock("@/lib/db/transaction-retry", () => ({
  runMutationTransaction: async (operation: (tx: typeof mocks.tx) => unknown) => operation(mocks.tx),
}));
vi.mock("@/lib/db/session-repository", () => ({
  lockProjectedCourse: mocks.lockProjectedCourse,
  loadCourse: vi.fn(),
  mutateProjectedCourse: vi.fn(),
}));
vi.mock("@/lib/platform/access", () => ({
  canAccessLegacyCourse: mocks.canAccessLegacyCourse,
}));
vi.mock("@/lib/realtime/event-bus", () => ({
  publishCourseEvent: mocks.publishCourseEvent,
}));

import { executeCourseAction } from "./action-service";

const claims: AuthClaims = {
  role: "teacher",
  sub: "teacher-1",
  username: "teacher",
  displayName: "教师",
  sv: 1,
};

function projectionEnvelope(requestId = "018f47a2-89d4-7c12-a4f4-18f244f6ec0b"): ActionEnvelope {
  return {
    requestId,
    action: {
      type: "SET_UI_STATE",
      payload: {
        courseId: "course-1",
        projectionControl: { clientId: "tab-1", baseStageVersion: 4, stageKey: "launch" },
        patch: {
          resourceProjection: {
            resourceId: "resource-1",
            stageKey: "launch",
            title: "课堂视频",
            startedAt: "2026-09-10T00:00:00.000Z",
            viewState: {
              mediaTime: 8,
              mediaPlaying: true,
              updatedAt: "2020-01-01T00:00:00.000Z",
              revision: 2,
            },
          },
        },
      },
    },
  };
}

// Inspect persisted values, not just acknowledgement DTOs.
function writtenRuntime() { return JSON.parse(mocks.tx.$executeRaw.mock.calls[0][1]); }
function writtenReceipt() { return JSON.parse(mocks.tx.$executeRaw.mock.calls[0].at(-1)); }

describe("projection course action", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.canAccessLegacyCourse.mockResolvedValue(true);
    mocks.tx.domainEvent.findUnique.mockResolvedValue(null);
    mocks.tx.domainEvent.create.mockResolvedValue({});
    mocks.tx.$queryRaw.mockResolvedValue([{
      runtimeConfig: { version: 5, stageVersion: 4, uiState: { projectionVersion: 7 } },
      instanceStatus: "TEACHING", templateStages: [{ key: "launch" }, { key: "showcase" }],
      offeringId: "offering-1", userStatus: "ACTIVE", userRole: "TEACHER",
      sessionVersion: 1, isTeacher: true, receipt: null,
    }]);
    mocks.tx.$executeRaw.mockResolvedValue(1);
    mocks.publishCourseEvent.mockResolvedValue(undefined);
  });

  it("commits a monotonic snapshot before broadcasting it", async () => {
    const ack = await executeCourseAction("course-1", projectionEnvelope(), claims);

    expect(mocks.canAccessLegacyCourse).not.toHaveBeenCalled();
    expect(mocks.tx.$queryRaw).toHaveBeenCalledOnce();
    expect(mocks.lockProjectedCourse.mock.invocationCallOrder[0]).toBeLessThan(mocks.tx.$queryRaw.mock.invocationCallOrder[0]);
    expect(ack.courseVersion).toBe(6);
    expect(ack.projection).toMatchObject({
      projectionVersion: 8,
      courseVersion: 6,
      resourceProjection: {
        viewState: { revision: 8 },
      },
    });
    expect(writtenRuntime()).toMatchObject({ version: 6, uiState: { projectionVersion: 8 } });
    expect(mocks.tx.$executeRaw).toHaveBeenCalledOnce();
    expect(mocks.tx.$executeRaw.mock.calls[0][0].join("?")).toContain('FROM updated');
    expect(mocks.publishCourseEvent).toHaveBeenCalledWith(
      "course-1",
      expect.objectContaining({
        type: "projection-changed",
        payload: expect.objectContaining({ projectionVersion: 8 }),
      }),
    );
    expect(mocks.tx.$executeRaw.mock.invocationCallOrder[0])
      .toBeLessThan(mocks.publishCourseEvent.mock.invocationCallOrder[0]);
  });

  it("allows a live administrator to control a foreign classroom and records the administrator as controller", async () => {
    const [scope] = await mocks.tx.$queryRaw();
    scope.userRole = "ADMIN";
    scope.isTeacher = false;
    const admin = { ...claims, role: "admin", sub: "administrator" } as AuthClaims;
    await executeCourseAction("course-1", projectionEnvelope(), admin);
    expect(writtenRuntime()).toMatchObject({ uiState: { projectionController: { teacherId: "administrator", clientId: "tab-1" } } });
    expect(mocks.tx.$executeRaw.mock.calls[0]).toContain("administrator");
  });

  it("does not accept a forged admin role or a revoked admin session in the locked projection scope", async () => {
    const admin = { ...claims, role: "admin", sub: "administrator" } as AuthClaims;
    await expect(executeCourseAction("course-1", projectionEnvelope(), admin)).rejects.toMatchObject({ code: "FORBIDDEN" });
    const [scope] = await mocks.tx.$queryRaw();
    scope.userRole = "ADMIN";
    scope.isTeacher = false;
    scope.sessionVersion = 2;
    await expect(executeCourseAction("course-1", projectionEnvelope(), admin)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mocks.tx.$executeRaw).not.toHaveBeenCalled();
  });

  it("returns an idempotent receipt without writing the projection twice", async () => {
    const first = await executeCourseAction("course-1", projectionEnvelope(), claims);
    const storedPayload = writtenReceipt();
    const [scope] = await mocks.tx.$queryRaw();
    scope.receipt = storedPayload;

    const second = await executeCourseAction("course-1", projectionEnvelope(), claims);

    expect(second).toEqual(first);
    expect(mocks.tx.$executeRaw).toHaveBeenCalledTimes(1);
  });

  it("does not broadcast when the transaction fails", async () => {
    mocks.tx.$executeRaw.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(executeCourseAction("course-1", projectionEnvelope(), claims))
      .rejects.toThrow("database unavailable");
    expect(mocks.publishCourseEvent).not.toHaveBeenCalled();
  });

  it("rejects student projection control before entering the transaction", async () => {
    const student: AuthClaims = {
      role: "student",
      sub: "student-1",
      studentName: "学生",
      sv: 1,
    };
    await expect(executeCourseAction("course-1", projectionEnvelope(), student))
      .rejects.toMatchObject({ code: "FORBIDDEN_ACTION", status: 403 });
    expect(mocks.lockProjectedCourse).not.toHaveBeenCalled();
  });

  it("requires explicit takeover for another teacher or browser tab", async () => {
    const [instance] = await mocks.tx.$queryRaw();
    instance.runtimeConfig.uiState.projectionController = { teacherId: "teacher-2", clientId: "tab-2" };
    await expect(executeCourseAction("course-1", projectionEnvelope(), claims))
      .rejects.toMatchObject({ code: "PROJECTION_CONTROL_CONFLICT", status: 409 });
    expect(mocks.tx.$executeRaw).not.toHaveBeenCalled();
    const envelope = projectionEnvelope();
    if (envelope.action.type === "SET_UI_STATE") envelope.action.payload.projectionControl = { clientId: "tab-1", takeover: true, baseStageVersion: 4, stageKey: "launch" };
    await executeCourseAction("course-1", envelope, claims);
    expect(writtenRuntime()).toMatchObject({ uiState: { projectionController: { teacherId: "teacher-1", clientId: "tab-1" } } });
  });

  it("releases ownership when the controller stops projecting", async () => {
    const [instance] = await mocks.tx.$queryRaw();
    instance.runtimeConfig.uiState.projectionController = { teacherId: "teacher-1", clientId: "tab-1" };
    const envelope = projectionEnvelope();
    if (envelope.action.type === "SET_UI_STATE") envelope.action.payload.patch = { resourceProjection: null, teacherResourceProjection: null };
    await executeCourseAction("course-1", envelope, claims);
    expect(writtenRuntime()).toMatchObject({ uiState: { projectionController: null } });
  });

  it("rejects a delayed resource stop while a student work owns the projection", async () => {
    const [instance] = await mocks.tx.$queryRaw();
    instance.showcaseActive = true;
    instance.runtimeConfig.uiState.projectionController = { teacherId: "teacher-1", clientId: "tab-1" };
    const envelope = projectionEnvelope();
    if (envelope.action.type === "SET_UI_STATE") envelope.action.payload.patch = { resourceProjection: null, teacherResourceProjection: null };
    await expect(executeCourseAction("course-1", envelope, claims)).rejects.toMatchObject({ code: "SHOWCASE_ACTIVE", status: 409 });
    expect(mocks.tx.$executeRaw).not.toHaveBeenCalled();
  });

  it("rejects a delayed nonempty resource write from the same controller while student work is active", async () => {
    const [instance] = await mocks.tx.$queryRaw();
    instance.showcaseActive = true;
    instance.runtimeConfig.uiState.projectionController = { teacherId: "teacher-1", clientId: "tab-1" };
    const envelope = projectionEnvelope();
    if (envelope.action.type === "SET_UI_STATE") envelope.action.payload.projectionControl!.takeover = true;
    await expect(executeCourseAction("course-1", envelope, claims)).rejects.toMatchObject({ code: "SHOWCASE_ACTIVE", status: 409 });
    expect(mocks.tx.$executeRaw).not.toHaveBeenCalled();
    expect(mocks.publishCourseEvent).not.toHaveBeenCalled();
  });

  it.each(["FINISHED", "SCHEDULED"])("rejects resource writes when the classroom is %s", async status => {
    const [instance] = await mocks.tx.$queryRaw();
    instance.instanceStatus = status;
    await expect(executeCourseAction("course-1", projectionEnvelope(), claims)).rejects.toMatchObject({ code: "CLASSROOM_STAGE_CONFLICT", status: 409 });
    expect(mocks.tx.$executeRaw).not.toHaveBeenCalled();
  });

  it("rejects a stage-one request released after the classroom enters stage four", async () => {
    const [instance] = await mocks.tx.$queryRaw();
    instance.runtimeConfig.currentStageIndex = 1;
    instance.runtimeConfig.stageVersion = 5;
    await expect(executeCourseAction("course-1", projectionEnvelope(), claims)).rejects.toMatchObject({ code: "CLASSROOM_STAGE_CONFLICT", status: 409 });
    expect(mocks.tx.$executeRaw).not.toHaveBeenCalled();
  });

  it("rejects a request from an earlier visit to the same stage", async () => {
    const [instance] = await mocks.tx.$queryRaw();
    instance.runtimeConfig.stageVersion = 6;
    await expect(executeCourseAction("course-1", projectionEnvelope(), claims)).rejects.toMatchObject({ code: "CLASSROOM_STAGE_CONFLICT", status: 409 });
    expect(mocks.tx.$executeRaw).not.toHaveBeenCalled();
  });

  it("rejects a wrong-stage resource even when the control token names the current stage", async () => {
    const envelope = projectionEnvelope();
    if (envelope.action.type === "SET_UI_STATE") envelope.action.payload.patch.resourceProjection!.stageKey = "showcase";
    await expect(executeCourseAction("course-1", envelope, claims)).rejects.toMatchObject({ code: "CLASSROOM_STAGE_CONFLICT", status: 409 });
    expect(mocks.tx.$executeRaw).not.toHaveBeenCalled();
  });

  it("safely rejects legacy requests without a stage token", async () => {
    const envelope = projectionEnvelope();
    if (envelope.action.type === "SET_UI_STATE") delete envelope.action.payload.projectionControl;
    await expect(executeCourseAction("course-1", envelope, claims)).rejects.toMatchObject({ code: "PROJECTION_STAGE_REQUIRED", status: 400 });
    expect(mocks.tx.$executeRaw).not.toHaveBeenCalled();
  });

  it("rejects forged control ownership and mixed projection patches", async () => {
    const forged = projectionEnvelope();
    if (forged.action.type === "SET_UI_STATE") forged.action.payload.patch.projectionController = { teacherId: "teacher-1", clientId: "tab-1" };
    await expect(executeCourseAction("course-1", forged, claims)).rejects.toMatchObject({ code: "FORBIDDEN_ACTION" });
    const mixed = projectionEnvelope();
    if (mixed.action.type === "SET_UI_STATE") mixed.action.payload.patch.projectionVersion = 100;
    await expect(executeCourseAction("course-1", mixed, claims)).rejects.toMatchObject({ code: "INVALID_PROJECTION_PATCH" });
  });
  it.each([
    { userStatus: "DISABLED" }, { userRole: "STUDENT" },
    { sessionVersion: 2 }, { isTeacher: false },
  ])("rejects changed authorization before new writes and old receipt replay: %j", async change => {
    const envelope = projectionEnvelope();
    await executeCourseAction("course-1", envelope, claims);
    const [scope] = await mocks.tx.$queryRaw();
    Object.assign(scope, change, { receipt: writtenReceipt() });
    await expect(executeCourseAction("course-1", envelope, claims)).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    scope.receipt = null;
    await expect(executeCourseAction("course-1", projectionEnvelope("new-request"), claims)).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    expect(mocks.tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(mocks.publishCourseEvent).toHaveBeenCalledTimes(1);
  });

  it("denies missing course or current actor without publishing a stored receipt", async () => {
    mocks.tx.$queryRaw.mockResolvedValue([]);
    await expect(executeCourseAction("foreign-course", projectionEnvelope(), claims)).rejects.toMatchObject({ code: "FORBIDDEN", status: 403 });
    expect(mocks.tx.$executeRaw).not.toHaveBeenCalled();
    expect(mocks.publishCourseEvent).not.toHaveBeenCalled();
  });

});
