import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { DEFAULT_STAGES } from "@/lib/session/types";

const mocks = vi.hoisted(() => ({ query: vi.fn(), design: vi.fn() }));
vi.mock("@/lib/db/classroom-design-cache", () => ({ readClassroomDesign: mocks.design }));
import { assertEarlyProjectWriteAccess } from "./early-project-write-scope";

const tx = { $queryRaw: mocks.query } as unknown as Prisma.TransactionClient;
const access = { enabled: true, windowId: "window", lockedAt: "2026-11-09T00:00:00Z" };
const entry = { windowId: "window", classroomId: "lecture", enteredAt: "2026-11-09T00:00:00Z" };
function row() { return { status: "TEACHING", runtimeConfig: { currentStageIndex: 1, earlyProjectAccess: access },
  templateVersionId: "version", templateStatus: "PUBLISHED", entry, hasReceipt: false }; }

describe("early project guard on saved project writes", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.query.mockResolvedValue([row()]);
    mocks.design.mockResolvedValue({ stages: DEFAULT_STAGES, aiLearningClassroomId: "lecture", content: {} });
  });

  it("admits the student's current entry without starting the classroom clock or writing any state", async () => {
    expect(await assertEarlyProjectWriteAccess(tx, "course", "student", "make")).toBe(true);
    expect(mocks.query).toHaveBeenCalledOnce();
    expect(mocks.query.mock.calls[0][0].join("")).toContain('p."stageProgress"');
    expect(mocks.query.mock.calls[0][0].join("")).not.toMatch(/UPDATE|INSERT/);
  });

  it.each([
    { entry: null },
    { entry: { ...entry, windowId: "old" } },
    { entry: { ...entry, classroomId: "another-course" } },
    { runtimeConfig: { currentStageIndex: 1 } },
    { runtimeConfig: { currentStageIndex: 1, earlyProjectAccess: { ...access, enabled: false } } },
  ])("rejects an unapproved project write: %j", async change => {
    mocks.query.mockResolvedValue([{ ...row(), ...change }]);
    await expect(assertEarlyProjectWriteAccess(tx, "course", "student", "make"))
      .rejects.toMatchObject({ code: "EARLY_PROJECT_ENTRY_REQUIRED", status: 409 });
  });

  it("keeps committed receipt replays and formal project writes on their existing authorization path", async () => {
    mocks.query.mockResolvedValueOnce([{ ...row(), entry: null, hasReceipt: true }]);
    expect(await assertEarlyProjectWriteAccess(tx, "course", "student", "make", "receipt")).toBe(false);
    mocks.query.mockResolvedValueOnce([{ ...row(), runtimeConfig: { currentStageIndex: 2 } }]);
    expect(await assertEarlyProjectWriteAccess(tx, "course", "student", "make")).toBe(false);
    expect(mocks.query.mock.calls[0]).toContain("receipt");
    mocks.query.mockClear();
    expect(await assertEarlyProjectWriteAccess(tx, "course", "student", "launch")).toBe(false);
    expect(mocks.query).not.toHaveBeenCalled();
  });

  it("preserves infrastructure errors instead of claiming the student is ineligible", async () => {
    mocks.query.mockRejectedValueOnce(new Error("database offline"));
    await expect(assertEarlyProjectWriteAccess(tx, "course", "student", "make")).rejects.toThrow("database offline");
  });
});
