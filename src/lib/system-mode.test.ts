import { describe, expect, it } from "vitest";
import {
  generationTemplateForSystemMode,
  getStagesForCourseStagePlan,
  getStagesForSystemMode,
  mapStageKeyToSystemMode,
  resolveOpenPblSystemMode,
} from "./system-mode";
import { normalizeCourse } from "./session/actions";
import { createPblTemplateCourse } from "./platform/pbl-template";
import { emptyResourcePackageDraft, type CourseStagePlan } from "./resource-package/types";

describe("current system contract", () => {
  it("uses project evaluation for new templates while keeping historical runtime stages on the old contract", () => {
    const template = createPblTemplateCourse("template");
    expect(normalizeCourse(template).stages[4]).toMatchObject({ key: "reflection", view: "pbl-evaluation", label: "项目评价" });
    expect(normalizeCourse({ ...template, evaluationContractVersion: undefined }).stages[4]).toMatchObject({ key: "reflection", view: "experiment-posttest", label: "后测" });
  });
  it("always exposes the five supported stages", () => {
    expect(resolveOpenPblSystemMode()).toBe("new");
    expect(resolveOpenPblSystemMode("legacy")).toBe("new");
    expect(getStagesForSystemMode().map((stage) => stage.key)).toEqual([
      "launch",
      "ai-learning",
      "make",
      "showcase",
      "reflection",
    ]);
  });

  it("uses the current generation contract and maps removed stages to practice", () => {
    expect(generationTemplateForSystemMode()).toBe("new-ai-learning-only");
    expect(mapStageKeyToSystemMode("proposal")).toBe("make");
    expect(mapStageKeyToSystemMode("showcase")).toBe("showcase");
  });

  it("keeps a selected subset and its order when a course is read again", () => {
    const draft = emptyResourcePackageDraft();
    const stagePlan: CourseStagePlan = {
      schemaVersion: 2, source: "resource-package", stageMode: "explicit", totalMinutes: 60,
      lessonCount: null, minutesPerLesson: null, evaluationCriteria: "", reflectionQuestions: [],
      stages: ["make", "launch"].map((key) => ({
        ...draft.stages.find((stage) => stage.key === key)!, durationMin: 30,
      })),
    };
    const course = createPblTemplateCourse("template");
    course.content.stagePlan = stagePlan;
    course.stages = getStagesForCourseStagePlan(stagePlan);
    course.currentStageIndex = 1;
    const normalized = normalizeCourse(course);
    expect(normalized.stages.map((stage) => stage.key)).toEqual(["make", "launch"]);
    expect(normalized.currentStageIndex).toBe(1);
    expect(normalized.stages).not.toEqual(expect.arrayContaining([expect.objectContaining({ key: "ai-learning" })]));
  });

  it.each([1, 2] as const)("keeps system stage names when importing lesson titles under evaluation contract %s", (evaluationContractVersion) => {
    const draft = emptyResourcePackageDraft();
    const titles = ["教师导入", "学生与AI讲师学习", "小组项目实践", "成果展示", "反思评价"];
    const stagePlan: CourseStagePlan = {
      schemaVersion: 2, source: "resource-package", totalMinutes: 150,
      lessonCount: null, minutesPerLesson: null, evaluationCriteria: "", reflectionQuestions: [],
      stages: draft.stages.map((stage, index) => ({
        ...stage, title: titles[index], durationMin: 30,
        requirements: `教案任务 ${index + 1}`, outputs: `阶段产出 ${index + 1}`,
      })),
    };
    const original = structuredClone(stagePlan);
    const course = createPblTemplateCourse("template");
    course.content.stagePlan = stagePlan;
    course.evaluationContractVersion = evaluationContractVersion === 2 ? 2 : undefined;
    const normalized = normalizeCourse(course);
    expect(normalized.stages.map(({ key, label, view }) => ({ key, label, view })))
      .toEqual(getStagesForSystemMode(undefined, evaluationContractVersion).map(({ key, label, view }) => ({ key, label, view })));
    expect(normalized.stages[1].description).toBe("教案任务 2\n成果要求：阶段产出 2");
    expect(stagePlan).toEqual(original);
    expect(normalized.content.stagePlan).toEqual(original);
  });
});
