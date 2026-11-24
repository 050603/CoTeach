import { describe, expect, it } from "vitest";
import { prepareExperiment, validateExperiment } from "@/components/platform/experiment-question-builder";
import { EXPERIMENT_QUESTION_LIMIT, ExperimentConfigSchema, composeExperimentForms, gradeExperimentAnswers, groupExperimentQuestions, publicExperimentQuestions } from "./experiment";
import { exportExperimentConfigJson, importExperimentConfigJson, parseExperimentQuestionRows } from "./experiment-bulk";
import { COTEACH_COMMUNITY_REFERENCE, COTEACH_SYSTEM_REFERENCE, COTEACH_TEACHER_REFERENCE, EXPERIMENT_ASSESSMENT_TEMPLATES, createAgentDecisionAssessmentTemplate, createAgentInteractionAssessmentTemplate, createCoTeachAssessmentTemplate } from "./experiment-templates";

describe("实验课程2：智能体决策知识前后测", () => {
  it("uses the same nine required knowledge questions and supplied answer key in both phases", () => {
    const config = prepareExperiment(createAgentDecisionAssessmentTemplate());
    expect(validateExperiment(config)).toBeNull();
    expect(config.pretest).toEqual([]);
    expect(config.posttest).toEqual([]);
    expect(config.scenarioPair).toBeUndefined();
    expect(config.pretestMinutes).toBeUndefined();
    expect(config.posttestMinutes).toBeUndefined();
    const forms = composeExperimentForms(config, "none", () => { throw new Error("Keep source order"); });
    expect(forms.pretest).toHaveLength(9);
    expect(forms.posttest).toEqual(forms.pretest);
    expect(forms.pretest[0].prompt).toBe("智能体决策在系统中的主要作用是什么？");
    expect(forms.pretest.at(-1)?.prompt).toBe("在教育智能体应用中，保留教师审校与调整权限的主要作用是什么？");
    expect(forms.pretest.every((question) => question.type === "single-choice" && question.category === "knowledge" && !question.optional && question.options?.length === 5 && question.options[4] === "我不知道")).toBe(true);
    expect(forms.pretest.map((question) => String.fromCharCode(65 + question.options!.indexOf(question.correctAnswer as string)))).toEqual(["C", "B", "D", "A", "B", "A", "D", "C", "B"]);
    const correct = Object.fromEntries(forms.pretest.map((question) => [question.id, question.correctAnswer]));
    const unknown = Object.fromEntries(forms.pretest.map((question) => [question.id, "我不知道"]));
    for (const phase of ["pretest", "posttest"] as const) {
      expect(gradeExperimentAnswers(forms[phase], correct)).toMatchObject({ objectiveScore: 9, objectiveTotal: 9 });
      expect(gradeExperimentAnswers(forms[phase], unknown)).toMatchObject({ objectiveScore: 0, objectiveTotal: 9 });
      expect(gradeExperimentAnswers(forms[phase], {})).toBeNull();
      expect(publicExperimentQuestions(forms[phase]).every((question) => !Object.hasOwn(question, "correctAnswer"))).toBe(true);
    }
  });

  it("preserves the knowledge-only forms and scoring when copied or exported for another course", () => {
    const template = createAgentDecisionAssessmentTemplate();
    let id = 0;
    const restored = importExperimentConfigJson(exportExperimentConfigJson(template), () => `copied-${++id}`);
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(validateExperiment(restored.config)).toBeNull();
    const content = (config: typeof template) => config.sharedQuestions.map((question) => ({ ...question, id: undefined, group: { ...question.group, id: undefined } }));
    expect(content(restored.config)).toEqual(content(template));
    expect(restored.config.sharedQuestions[0].id).not.toBe(template.sharedQuestions[0].id);
    const forms = composeExperimentForms(restored.config, "none", () => 0);
    expect(forms.posttest).toEqual(forms.pretest);
    expect(forms.pretest).toHaveLength(9);
    const answers = Object.fromEntries(forms.posttest.map((question) => [question.id, question.correctAnswer]));
    expect(gradeExperimentAnswers(forms.posttest, answers)).toMatchObject({ objectiveScore: 9, objectiveTotal: 9 });
    const original = structuredClone(template);
    template.sharedQuestions[0].options![0] = "changed";
    template.sharedQuestions[0].group!.title = "changed";
    expect(createAgentDecisionAssessmentTemplate()).toEqual(original);
  });
});

describe("实验课程3：智能体交互知识前后测与 C-SUS", () => {
  it("shares the source knowledge questions and appends only the existing C-SUS items to the posttest", () => {
    const template = EXPERIMENT_ASSESSMENT_TEMPLATES.find(({ title }) => title === "实验课程3")!;
    const config = prepareExperiment(template.createConfig());
    expect(validateExperiment(config)).toBeNull();
    const forms = composeExperimentForms(config, "none", () => { throw new Error("Keep source order"); });
    expect(forms.pretest).toHaveLength(9);
    expect(forms.posttest).toHaveLength(19);
    expect(forms.posttest.slice(0, 9)).toEqual(forms.pretest);
    expect(forms.pretest.every((question) => question.type === "single-choice" && question.category === "knowledge" && !question.optional && question.options?.length === 5 && question.options[4] === "我不知道")).toBe(true);
    expect(forms.pretest.map((question) => String.fromCharCode(65 + question.options!.indexOf(question.correctAnswer as string)))).toEqual(["C", "A", "D", "B", "C", "B", "A", "D", "B"]);
    const usability = createCoTeachAssessmentTemplate().posttest.filter((question) => question.group?.id === "coteach-sus");
    expect(usability).toHaveLength(10);
    expect(forms.posttest.slice(9)).toEqual(usability);
    expect(groupExperimentQuestions(forms.posttest).map((section) => section.group?.title)).toEqual([
      "智能体交互知识测验（共9题）",
      "系统使用体验问卷（C-SUS）",
    ]);
  });

  it("requires the SUS responses while scoring only knowledge and hiding the answer key from students", () => {
    const forms = composeExperimentForms(createAgentInteractionAssessmentTemplate(), "none", () => 0);
    const correct = Object.fromEntries(forms.pretest.map((question) => [question.id, question.correctAnswer]));
    const unknown = Object.fromEntries(forms.pretest.map((question) => [question.id, "我不知道"]));
    const ratings = Object.fromEntries(forms.posttest.slice(9).map((question) => [question.id, "3"]));
    expect(gradeExperimentAnswers(forms.pretest, correct)).toMatchObject({ objectiveScore: 9, objectiveTotal: 9 });
    expect(gradeExperimentAnswers(forms.pretest, unknown)).toMatchObject({ objectiveScore: 0, objectiveTotal: 9 });
    expect(gradeExperimentAnswers(forms.posttest, correct)).toBeNull();
    expect(gradeExperimentAnswers(forms.posttest, { ...correct, ...ratings })).toMatchObject({ objectiveScore: 9, objectiveTotal: 9 });
    expect(gradeExperimentAnswers(forms.posttest, { ...unknown, ...ratings })).toMatchObject({ objectiveScore: 0, objectiveTotal: 9 });
    for (const questions of [forms.pretest, forms.posttest]) {
      expect(publicExperimentQuestions(questions).every((question) => !Object.hasOwn(question, "correctAnswer"))).toBe(true);
    }
  });
});

describe("CoTeach knowledge, CoI and C-SUS template", () => {
  it("keeps the 53 required posttest questions in document order and appends separate optional feedback", () => {
    const config = prepareExperiment(createCoTeachAssessmentTemplate());
    expect(validateExperiment(config)).toBeNull();
    const randomIndex = () => { throw new Error("Document order must not be randomized"); };
    const forms = composeExperimentForms(config, "none", randomIndex);
    expect(forms.pretest).toHaveLength(9);
    expect(forms.posttest).toHaveLength(54);
    expect(forms.posttest.slice(0, 9)).toEqual(forms.pretest);
    expect(groupExperimentQuestions(forms.posttest).map((section) => section.questions.length)).toEqual([9, 13, 9, 12, 10, 1]);
    expect(forms.pretest.every((question) => question.options?.length === 5 && question.options[4] === "不知道")).toBe(true);
    expect(forms.posttest.slice(9, 53).every((question) => question.scale?.min === 1 && question.scale.max === 5 && question.scale.minLabel === "非常不同意" && question.scale.maxLabel === "非常同意")).toBe(true);
    expect(forms.posttest.find((question) => question.id === "CoI15")?.prompt).toBe("我能够对一些课程参与者形成清晰的印象。");
    expect(forms.posttest.find((question) => question.id === "S06")?.prompt).toBe("在使用该系统的过程中，我发现很多操作结果和预想功能不一致。");
    expect(forms.posttest.every((question) => !/^(?:K|CoI|S)\d+/.test(question.prompt))).toBe(true);
    expect(config).not.toHaveProperty("scenarioPair");
    expect(config).not.toHaveProperty("posttestMinutes");
    expect(forms.posttest.slice(0, 53).every((question) => !question.optional && question.correctAnswer === undefined)).toBe(true);
    expect(forms.posttest.at(-1)).toMatchObject({ id: "F01", type: "short-answer", optional: true, group: { title: "意见与建议（选填）" } });
    expect(forms.posttest.at(-1)?.skipReasonRequired).toBeFalsy();
    const answers = Object.fromEntries(forms.posttest.filter((question) => !question.optional).map((question) => [question.id, question.type === "scale" ? "4" : "不知道"]));
    expect(gradeExperimentAnswers(forms.posttest, answers)).toMatchObject({ answers, objectiveTotal: 0 });
    expect(gradeExperimentAnswers(forms.posttest, { ...answers, F01: "" })?.answers).toEqual(answers);
    const feedback = { ...answers, F01: "希望系统能更清晰地显示学习进度。" };
    expect(gradeExperimentAnswers(forms.posttest, feedback)).toMatchObject({ answers: feedback, objectiveTotal: 0 });
  });

  it("preserves all referents through editing preparation, public projection and JSON reuse", () => {
    const config = prepareExperiment(createCoTeachAssessmentTemplate());
    let id = 0;
    const restored = importExperimentConfigJson(exportExperimentConfigJson(config), () => `copied-${++id}`);
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    const publicQuestions = publicExperimentQuestions(composeExperimentForms(restored.config, "none", () => 0).posttest);
    expect(publicQuestions).toHaveLength(54);
    expect(publicQuestions.at(-1)).toMatchObject({ type: "short-answer", optional: true, group: { title: "意见与建议（选填）" } });
    expect(publicQuestions[9].group?.referenceNote).toBe(COTEACH_TEACHER_REFERENCE);
    expect(publicQuestions[22].group?.referenceNote).toBe(COTEACH_COMMUNITY_REFERENCE);
    expect(publicQuestions[43].group?.referenceNote).toBe(COTEACH_SYSTEM_REFERENCE);
    expect(publicQuestions[43].group?.instruction).toContain("1＝非常不同意；5＝非常同意");
    expect(publicQuestions[43].group?.instruction).not.toMatch(/量表：|来源：|DOI/);
    expect(publicQuestions.every((question) => !Object.hasOwn(question, "correctAnswer"))).toBe(true);
    expect(publicQuestions.map((question) => question.prompt)).toEqual([...config.sharedQuestions, ...config.posttest].map((question) => question.prompt));
    expect(publicQuestions[9].id).not.toBe(config.posttest[0].id);
  });

  it("keeps the reusable template independent from edits in an applied draft", () => {
    const draft = createCoTeachAssessmentTemplate();
    draft.sharedQuestions[0].options![0] = "changed";
    draft.posttest[0].group!.referenceNote = "changed";
    const next = createCoTeachAssessmentTemplate();
    expect(next.sharedQuestions[0].options![0]).not.toBe("changed");
    expect(next.posttest[0].group!.referenceNote).toBe(COTEACH_TEACHER_REFERENCE);
  });

  it("accepts all 44 pasted rating items while rejecting combined forms over the shared limit", () => {
    const template = createCoTeachAssessmentTemplate();
    const rows = template.posttest.filter((question) => question.type === "scale").map((question) => `量表题\t${question.prompt}\t1-5`).join("\n");
    const imported = parseExperimentQuestionRows(rows);
    expect(imported.ok && imported.questions.length).toBe(44);
    const overflow = { ...template, posttest: Array.from({ length: EXPERIMENT_QUESTION_LIMIT - template.sharedQuestions.length + 1 }, (_, index) => ({ id: `rating-${index}`, type: "scale", prompt: "体验", scale: { min: 1, max: 5 } })) };
    expect(ExperimentConfigSchema.safeParse(overflow).success).toBe(false);
    expect(validateExperiment(overflow as typeof template)).toContain(`合计最多 ${EXPERIMENT_QUESTION_LIMIT} 题`);
  });

  it("rejects conflicting reference explanations inside one group", () => {
    const config = createCoTeachAssessmentTemplate();
    config.posttest[1].group = { ...config.posttest[1].group!, referenceNote: "只指真人教师" };
    expect(ExperimentConfigSchema.safeParse(config).success).toBe(false);
    expect(validateExperiment(config)).toContain("指代说明必须一致");
  });
});
