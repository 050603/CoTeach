import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { createPblTemplateCourse } from "@/lib/platform/pbl-template";
const mocks = vi.hoisted(() => ({ auth: vi.fn(), course: vi.fn(), execute: vi.fn() }));
vi.mock("@/lib/ai-collaboration/legacy-scope", () => ({ authenticateLegacyAiStudent: mocks.auth }));
vi.mock("@/lib/session/server-store", () => ({ getCourse: mocks.course }));
vi.mock("@/lib/code-runner/client", async original => ({
  ...await original<typeof import("@/lib/code-runner/client")>(), executeCodeArtifact: mocks.execute,
}));
import { CodeRunnerBusyError } from "@/lib/code-runner/client";
import { POST } from "./route";
const entry = { windowId: "window", classroomId: "knowledge", enteredAt: "2026-09-27T08:00:00.000Z" };
const artifact = { version: 1, language: "python", activeFileId: "main", files: [{ id: "main", path: "main.py", content: "print(1)" }] };
function course() {
  const course = createPblTemplateCourse("course");
  course.status = "teaching"; course.currentStageIndex = 1; course.aiLearningClassroomId = "knowledge";
  course.earlyProjectAccess = { enabled: true, windowId: "window" };
  course.students = [{ id: "student", name: "Student", joinedAt: "", stageProgress: {}, earlyProjectEntry: entry },
    { id: "peer", name: "Peer", joinedAt: "", stageProgress: {}, earlyProjectEntry: entry }];
  return course;
}
const request = () => new NextRequest("http://localhost/api/ai-collaboration/code/run", {
  method: "POST", body: JSON.stringify({ courseId: "course", studentId: "student", stageKey: "make", language: "python", artifact }),
});
beforeEach(() => {
  vi.resetAllMocks(); mocks.auth.mockResolvedValue({ studentId: "student", participationId: "participation" });
  mocks.course.mockResolvedValue(course()); mocks.execute.mockResolvedValue({ stdout: "1\n", exitCode: 0 });
});
it("runs the unchanged project code for an authorized early entrant", async () => {
  const response = await POST(request()); expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ stdout: "1\n" });
  expect(mocks.execute).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ artifact, owner: "student" }));
});
it("reports bounded overload separately from service failure", async () => {
  mocks.execute.mockRejectedValueOnce(new CodeRunnerBusyError());
  const response = await POST(request());
  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe("2");
  expect(await response.json()).toMatchObject({ error: "RUNNER_BUSY" });
});
it.each(["missing", "old-window", "other-classroom", "disabled", "finished"])("rejects code execution after early access becomes %s", async state => {
  const current = course();
  if (state === "missing") current.students[0].earlyProjectEntry = undefined;
  if (state === "old-window") current.earlyProjectAccess!.windowId = "new-window";
  if (state === "other-classroom") current.aiLearningClassroomId = "other";
  if (state === "disabled") current.earlyProjectAccess!.enabled = false;
  if (state === "finished") current.status = "finished";
  mocks.course.mockResolvedValue(current);
  expect((await POST(request())).status).toBe(409); expect(mocks.execute).not.toHaveBeenCalled();
});
it("preserves the authenticated student identity before consulting any early entry", async () => {
  mocks.auth.mockResolvedValue(Response.json({ error: "FORBIDDEN" }, { status: 403 }));
  expect((await POST(request())).status).toBe(403);
  expect(mocks.course).not.toHaveBeenCalled(); expect(mocks.execute).not.toHaveBeenCalled();
});
