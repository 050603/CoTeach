import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthClaims } from "@/lib/auth/session";

const mocks = vi.hoisted(() => ({ access: vi.fn(), user: vi.fn(), instance: vi.fn(), participants: vi.fn(), reports: vi.fn(), jobs: vi.fn() }));
vi.mock("@/lib/platform/access", () => ({ canAccessLegacyCourse: mocks.access, getPlatformUser: mocks.user }));
vi.mock("./latest-process-reports", () => ({ latestProcessReports: mocks.reports, PROCESS_REPORT_TYPE: "PBL_PROCESS_REPORT" }));
vi.mock("@/lib/db/client", () => ({ prisma: {
  classroomInstance: { findUnique: mocks.instance }, classroomParticipation: { findMany: mocks.participants },
  aiSupportRecord: { findMany: mocks.reports }, $queryRaw: mocks.jobs,
} }));
vi.mock("./process-evidence", () => ({ processObject: (value: unknown) => value && typeof value === "object" ? value : {}, processHash: vi.fn(), readProcessEvidence: vi.fn() }));
import { getProcessEvaluation } from "./process-service";
const claims = { sub: "teacher", role: "teacher", sv: 2 } as AuthClaims;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.access.mockResolvedValue(true);
  mocks.user.mockResolvedValue({ sessionVersion: 2 });
  mocks.instance.mockResolvedValue({ runtimeConfig: { evaluationContractVersion: 2 }, status: "TEACHING" });
  mocks.participants.mockResolvedValue([{ id: "participation", enrollment: { userId: "student", user: { displayName: "学生" } } }]);
  mocks.reports.mockResolvedValue([]);
  mocks.jobs.mockResolvedValue([]);
});
describe("process evidence read boundaries", () => {
  it("does not query original evidence when polling status for a fixed student", async () => {
    const result = await getProcessEvaluation(claims, "instance", "participation", { includeReports: false });
    expect(result.reports).toEqual([]);
    expect(mocks.reports).not.toHaveBeenCalled();
    const [sql, ...values] = mocks.jobs.mock.calls[0];
    expect(values).toContainEqual(["participation"]);
    expect(sql.join(" ")).toContain("input->>'participationId'");
    expect(sql.join(" ")).not.toMatch(/SELECT\s+\*|\boutput\b/);
  });
  it("rejects an invalid fixed student instead of reading another student's report", async () => {
    mocks.participants.mockResolvedValue([]);
    await expect(getProcessEvaluation(claims, "instance", "missing")).rejects.toMatchObject({ status: 404 });
    expect(mocks.reports).not.toHaveBeenCalled();
    expect(mocks.jobs).not.toHaveBeenCalled();
  });
  it("checks changed sessions before accessing private evidence", async () => {
    mocks.user.mockResolvedValue({ sessionVersion: 3 });
    await expect(getProcessEvaluation(claims, "instance")).rejects.toMatchObject({ status: 403 });
    expect(mocks.participants).not.toHaveBeenCalled();
  });
});
