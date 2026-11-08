import { describe, expect, it } from "vitest";
import { courseGenerationDraftKey, courseGenerationSettingsKey, readCourseGenerationDraft, readCourseGenerationSettings, type CourseGenerationInputDraft } from "./course-generation-draft";

const draft: CourseGenerationInputDraft = {
  sourceKey: "package-1:3", jobId: "failed-job", brief: "保留教师未提交的要求",
  generationMode: "deep-interaction", generationScope: "test-lesson", assessmentMode: "constructed-response", studentTimeReservePercent: 15,
  options: { enableImageGeneration: true, enableTTS: false, enableVideoGeneration: false, enableInteractiveWhiteboard: false },
  referenceMaterials: [{ id: "reference-1", fileName: "案例.md" }],
  textbookSelections: [{ revisionId: "revision-1", primary: true, sectionIds: ["section-1"] }],
};

describe("generation input draft ownership", () => {
  it.each([15, 10, 0, null])("restores the selected reserve %s in both settings and drafts", (studentTimeReservePercent) => {
    const saved = { ...draft, studentTimeReservePercent };
    const storage = { getItem: () => JSON.stringify(saved) };
    expect(readCourseGenerationDraft(storage, "key", draft.sourceKey, draft.jobId)?.studentTimeReservePercent).toBe(studentTimeReservePercent);
    expect(readCourseGenerationSettings(storage, courseGenerationSettingsKey("teacher", "course", "resource-package"))?.studentTimeReservePercent).toBe(studentTimeReservePercent);
  });

  it("defaults old browser preferences to 15 percent without discarding their other choices", () => {
    const { studentTimeReservePercent: _, ...legacy } = draft;
    void _;
    expect(readCourseGenerationSettings({ getItem: () => JSON.stringify(legacy) }, "key")).toMatchObject({ studentTimeReservePercent: 15, generationMode: "deep-interaction" });
  });

  it.each([-1, 16, 25, 1.5, "10"])("rejects invalid browser reserve %s", (studentTimeReservePercent) => {
    expect(readCourseGenerationSettings({ getItem: () => JSON.stringify({ ...draft, studentTimeReservePercent }) }, "key")).toBeNull();
  });

  it("defaults older saved settings to enabled while preserving explicit opt-out", () => {
    const legacyOptions = { enableImageGeneration: true, enableTTS: false, enableVideoGeneration: false };
    const read = (options: unknown) => readCourseGenerationDraft({ getItem: () => JSON.stringify({ ...draft, options }) }, "key", draft.sourceKey, draft.jobId);
    expect(read(legacyOptions)?.options.enableInteractiveWhiteboard).toBe(true);
    expect(read(draft.options)?.options.enableInteractiveWhiteboard).toBe(false);
  });
  it("restores the full unsubmitted input only for the same teacher, course, source and task", () => {
    const key = courseGenerationDraftKey("teacher-a", "course-a");
    const storage = { getItem: (candidate: string) => candidate === key ? JSON.stringify(draft) : null };
    expect(readCourseGenerationDraft(storage, key, "package-1:3", "failed-job")).toEqual(draft);
    expect(readCourseGenerationDraft(storage, courseGenerationDraftKey("teacher-b", "course-a"), "package-1:3", "failed-job")).toBeNull();
    expect(readCourseGenerationDraft(storage, courseGenerationDraftKey("teacher-a", "course-b"), "package-1:3", "failed-job")).toBeNull();
    expect(readCourseGenerationDraft(storage, key, "package-1:4", "failed-job")).toBeNull();
    expect(readCourseGenerationDraft(storage, key, "package-1:3", "new-job")).toBeNull();
  });

  it("ignores unreadable or incomplete drafts", () => {
    expect(readCourseGenerationDraft({ getItem: () => "{" }, "key", "package-1:3", "failed-job")).toBeNull();
    expect(readCourseGenerationDraft({ getItem: () => JSON.stringify({ ...draft, options: null }) }, "key", "package-1:3", "failed-job")).toBeNull();
    expect(readCourseGenerationDraft({ getItem: () => { throw new Error("storage unavailable"); } }, "key", "package-1:3", "failed-job")).toBeNull();
  });
});
