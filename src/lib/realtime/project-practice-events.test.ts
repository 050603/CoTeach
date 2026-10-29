import { describe, expect, it } from "vitest";
import { coverPracticeVersions, projectPracticeEventHint } from "./project-practice-events";

describe("project practice delivery routing", () => {
  const draft = { scope: "student", studentId: "student", actionType: "UPSERT_SUBMISSION", stageKey: "make", mutationVersion: 4 };
  it("routes only owned practice events and distinguishes final submissions", () => {
    expect(projectPracticeEventHint("course-updated", draft)).toEqual({ studentId: "student", immediate: false, mutationVersion: 4 });
    expect(projectPracticeEventHint("course-updated", { ...draft, submissionStatus: "submitted" })?.immediate).toBe(true);
    expect(projectPracticeEventHint("document_version_submitted", { scope: "student", studentId: "student" })?.immediate).toBe(true);
    expect(projectPracticeEventHint("companion-message", { scope: "student", studentId: "student", source: "ai-interaction-event", stageKey: "make" })?.immediate).toBe(false);
    for (const payload of [{ ...draft, scope: "course" }, { ...draft, studentId: "" }, { ...draft, stageKey: "learn" },
      { ...draft, actionType: "SET_STAGE" }]) expect(projectPracticeEventHint("course-updated", payload)).toBeUndefined();
  });
  it("consumes compact durable hints without sending persisted documents", () => {
    expect(projectPracticeEventHint("COURSE_ACTION", { scope: "student", studentId: "student",
      projectPractice: { studentId: "student", immediate: false, mutationVersion: 4 } })).toEqual({ studentId: "student", immediate: false, mutationVersion: 4 });
    expect(projectPracticeEventHint("COURSE_ACTION", { scope: "student", studentId: "student",
      projectPractice: { studentId: "other", immediate: false } })).toBeUndefined();
  });
  it("covers consecutive versions without hiding missing or unknown writes", () => {
    expect(coverPracticeVersions(3, [6, 4, 5, 5])).toBe(6);
    expect(coverPracticeVersions(3, [4, 6])).toBe(4);
    expect(coverPracticeVersions(3, [undefined, 5])).toBe(3);
    expect(coverPracticeVersions(3, [2, NaN, -1])).toBe(3);
  });
});
