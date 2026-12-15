import { describe, expect, it } from "vitest";
import type { SceneOutline } from "@openmaic/lib/types/generation";
import {
  canResumeAfterValidatedStage,
  canResumeAfterValidatedPositioning,
  canResumeAfterValidatedLessonOutline,
  canResumeAfterValidatedTeachingOutline,
  isSameCourseDesignRequest,
} from "./resume-policy";

const validOutline: SceneOutline = {
  id: "scene-1",
  type: "slide",
  title: "核心概念",
  description: "解释核心概念并给出案例",
  keyPoints: ["核心概念"],
  estimatedDuration: 180,
  targetDurationSec: 180,
  order: 0,
  stageKey: "ai-learning",
  audience: "student",
  generationPurpose: "knowledge-teaching",
  teachingObjective: "学生能够解释核心概念",
  knowledgePointIds: ["kp-1"],
};

const validOutlines: SceneOutline[] = [
  validOutline,
  { ...validOutline, id: "scene-2", title: "案例比较", order: 1 },
  { ...validOutline, id: "scene-3", type: "interactive", title: "迁移练习", order: 2 },
  { ...validOutline, id: "scene-4", type: "quiz", title: "主课达标测", order: 3, targetDurationSec: 90, estimatedDuration: 90 },
  ...["launch", "proposal", "make", "showcase"].map((stageKey, index): SceneOutline => ({
    ...validOutline,
    id: `teacher-${stageKey}`,
    title: `${stageKey} 教师资源`,
    order: index + 4,
    stageKey,
    audience: "teacher",
    generationPurpose: "teacher-resource",
  })),
];

describe("quick-design resume policy", () => {
  it('does not reuse a v67 course job as a new v68 request with different authoring contracts', () => {
    const saved = { courseId: 'course', teacherBrief: '同一份确认来源', outputBudgetPolicy: 'course-output-budget-v3',
      generationPolicyVersion: 'course-first-pass-v67-selected-materials-and-visible-grounding' };
    const fresh = { ...saved, generationPolicyVersion: 'course-first-pass-v68-coherent-source-and-presentation-contracts' };
    const before = structuredClone([saved, fresh]);
    expect(isSameCourseDesignRequest(saved, structuredClone(saved))).toBe(true);
    expect(isSameCourseDesignRequest(fresh, structuredClone(fresh))).toBe(true);
    expect(isSameCourseDesignRequest(saved, fresh)).toBe(false);
    expect(isSameCourseDesignRequest(fresh, saved)).toBe(false);
    expect([saved, fresh]).toEqual(before);
  });

  it("keeps reserve choices in the durable request identity and preserves missing historical values", () => {
    const legacy = { courseId: "course", teacherBrief: "同一来源" };
    for (const percent of [0, 10, 15]) {
      const selected = { ...legacy, studentTimeReservePercent: percent };
      expect(isSameCourseDesignRequest(selected, structuredClone(selected))).toBe(true);
      expect(isSameCourseDesignRequest(legacy, selected)).toBe(false);
      expect(isSameCourseDesignRequest(selected, { ...selected, studentTimeReservePercent: percent === 0 ? 15 : 0 })).toBe(false);
    }
    expect(isSameCourseDesignRequest(legacy, structuredClone(legacy))).toBe(true);
  });

  it('keeps missing saved pins equivalent to the exact previous contract and separates fresh contracts', () => {
    const legacy = { courseId: 'course', teacherBrief: '同一份确认来源' };
    const previous = { ...legacy, outputBudgetPolicy: 'course-output-budget-v2',
      generationPolicyVersion: 'course-first-pass-v35-measured-section-pagination' };
    const fresh = { ...legacy, outputBudgetPolicy: 'course-output-budget-v3',
      generationPolicyVersion: 'course-first-pass-v51-manuscript-first-visible-projection' };
    expect(isSameCourseDesignRequest(legacy, previous)).toBe(true);
    expect(isSameCourseDesignRequest(legacy, fresh)).toBe(false);
    expect(isSameCourseDesignRequest(fresh, fresh)).toBe(true);
  });
  it('preserves distinct saved50, saved49, saved48 and saved47 identities rather than adopting the fresh51 contract', () => {
    const base = { courseId: 'course', teacherBrief: '同一份确认来源', outputBudgetPolicy: 'course-output-budget-v3' };
    const saved48 = { ...base, generationPolicyVersion: 'course-first-pass-v48-consistent-contract-and-draft-continuation' };
    const saved47 = { ...base, generationPolicyVersion: 'course-first-pass-v47-editable-evidence-and-task-timing' };
    const saved49 = { ...base, generationPolicyVersion: 'course-first-pass-v49-explicit-evidence-and-visible-task-plan' };
    const saved50 = { ...base, generationPolicyVersion: 'course-first-pass-v50-scoped-context-and-prerequisite-continuation' };
    const fresh51 = { ...base, generationPolicyVersion: 'course-first-pass-v51-manuscript-first-visible-projection' };
    const before = structuredClone([saved50, saved49, saved48, saved47, fresh51]);
    for (const saved of [saved50, saved49, saved48, saved47]) {
      expect(isSameCourseDesignRequest(saved, structuredClone(saved))).toBe(true);
      expect(isSameCourseDesignRequest(saved, fresh51)).toBe(false);
      expect(isSameCourseDesignRequest(fresh51, saved)).toBe(false);
    }
    expect(isSameCourseDesignRequest(saved48, saved47)).toBe(false);
    expect(isSameCourseDesignRequest(saved47, saved48)).toBe(false);
    expect(isSameCourseDesignRequest(saved49, saved48)).toBe(false);
    expect(isSameCourseDesignRequest(saved50, saved49)).toBe(false);
    expect([saved50, saved49, saved48, saved47, fresh51]).toEqual(before);
  });
  it('keeps progressive section authoring distinct from paid requests without the lecture policy', () => {
    const legacy = { courseId: 'course', teacherBrief: '同一教学要求' };
    const current = { ...legacy, sectionLecturePolicy: 'progressive-explanation-v1' };
    const revised = { ...legacy, sectionLecturePolicy: 'progressive-explanation-v2' };
    const audioFirst = { ...legacy, sectionLecturePolicy: 'progressive-explanation-v3' };
    const guided = { ...legacy, sectionLecturePolicy: 'progressive-explanation-v4' };
    expect(isSameCourseDesignRequest(guided, audioFirst)).toBe(false);
    expect(isSameCourseDesignRequest(guided, { ...guided })).toBe(true);
    expect(isSameCourseDesignRequest(audioFirst, revised)).toBe(false);
    expect(isSameCourseDesignRequest(legacy, audioFirst)).toBe(false);
    expect(isSameCourseDesignRequest(audioFirst, { ...audioFirst })).toBe(true);
    expect(isSameCourseDesignRequest(current, revised)).toBe(false);
    expect(isSameCourseDesignRequest(revised, legacy)).toBe(false);
    expect(isSameCourseDesignRequest(revised, { ...revised })).toBe(true);
    expect(isSameCourseDesignRequest(legacy, current)).toBe(false);
    expect(isSameCourseDesignRequest(current, legacy)).toBe(false);
    expect(isSameCourseDesignRequest(current, { ...current })).toBe(true);
  });

  it('compares the saved first-pass authoring version without adding a default to legacy requests', () => {
    const previous = { courseId: 'course', teacherBrief: '保留首稿', teachingAnimationPolicy: 'teaching-animation-v5' };
    const planned = { ...previous, teachingAnimationAuthoringVersion: 'planned-first-pass-v1' };
    const structured = { ...previous, teachingAnimationAuthoringVersion: 'planned-first-pass-v2' };
    const pptRouting = { ...previous, teachingAnimationAuthoringVersion: 'planned-ppt-routing-v1' };
    expect(isSameCourseDesignRequest(previous, { ...previous })).toBe(true);
    expect(isSameCourseDesignRequest(planned, { ...planned })).toBe(true);
    expect(isSameCourseDesignRequest(structured, { ...structured })).toBe(true);
    for (const legacy of [previous, planned, pptRouting]) {
      expect(isSameCourseDesignRequest(legacy, structured)).toBe(false);
      expect(isSameCourseDesignRequest(structured, legacy)).toBe(false);
    }
    expect(isSameCourseDesignRequest(previous, planned)).toBe(false);
    expect(isSameCourseDesignRequest(planned, previous)).toBe(false);
    expect(isSameCourseDesignRequest(pptRouting, { ...pptRouting })).toBe(true);
    expect(isSameCourseDesignRequest(pptRouting, previous)).toBe(false);
    expect(isSameCourseDesignRequest(previous, pptRouting)).toBe(false);
    expect(isSameCourseDesignRequest(pptRouting, planned)).toBe(false);
    expect(isSameCourseDesignRequest(planned, pptRouting)).toBe(false);
    expect(previous).not.toHaveProperty('teachingAnimationAuthoringVersion');
  });
  it('keeps budgeted concrete entry separate without migrating an unpinned paid request', () => {
    const previous = { courseId: 'course', teacherBrief: '保留已付费知识规划',
      generationPolicyVersion: 'course-first-pass-v70-concrete-learning-entry' };
    const pinned = { ...previous, learningEntryPolicy: 'budgeted-concrete-learning-entry-v1' };
    expect(isSameCourseDesignRequest(previous, { ...previous })).toBe(true);
    expect(isSameCourseDesignRequest(pinned, { ...pinned })).toBe(true);
    expect(isSameCourseDesignRequest(previous, pinned)).toBe(false);
    expect(isSameCourseDesignRequest(pinned, previous)).toBe(false);
    expect(previous).not.toHaveProperty('learningEntryPolicy');
  });

  it("treats changing the whiteboard option as a new request and keeps the legacy default", () => {
    const previous = { courseId: 'course', teacherBrief: '保留已保存首稿' };
    const enabled = { ...previous, options: { enableInteractiveWhiteboard: true } };
    const disabled = { ...previous, options: { enableInteractiveWhiteboard: false } };
    expect(isSameCourseDesignRequest(previous, enabled)).toBe(true);
    expect(isSameCourseDesignRequest(previous, disabled)).toBe(false);
    expect(isSameCourseDesignRequest(disabled, disabled)).toBe(true);
  });
  it("preserves the pinned whiteboard contract when matching saved requests", () => {
    const legacy = { courseId: 'course', teacherBrief: '保留已保存首稿' };
    const pinned = { ...legacy, whiteboardTeachingPolicy: 'reasoning-board-v1' };
    const animated = { ...pinned, whiteboardDemonstrationPolicy: 'demonstration-board-v1' };
    const resource = { ...pinned, teachingAnimationPolicy: 'teaching-animation-v1' };
    expect(isSameCourseDesignRequest(resource, { ...resource })).toBe(true);
    const html = { ...pinned, teachingAnimationPolicy: 'teaching-animation-v2' };
    const authored = { ...pinned, teachingAnimationPolicy: 'teaching-animation-v3' };
    const designed = { ...pinned, teachingAnimationPolicy: 'teaching-animation-v4' };
    expect(isSameCourseDesignRequest(designed, { ...designed })).toBe(true);
    for (const previous of [legacy, pinned, animated, resource, html, authored]) {
      expect(isSameCourseDesignRequest(designed, previous)).toBe(false);
      expect(isSameCourseDesignRequest(previous, designed)).toBe(false);
    }
    expect(isSameCourseDesignRequest(authored, { ...authored })).toBe(true);
    expect(isSameCourseDesignRequest(html, authored)).toBe(false);
    expect(isSameCourseDesignRequest(authored, html)).toBe(false);
    expect(isSameCourseDesignRequest(html, { ...html })).toBe(true);
    expect(isSameCourseDesignRequest(html, resource)).toBe(false);
    expect(isSameCourseDesignRequest(resource, html)).toBe(false);
    expect(isSameCourseDesignRequest(legacy, html)).toBe(false);
    expect(isSameCourseDesignRequest(resource, animated)).toBe(false);
    expect(isSameCourseDesignRequest(pinned, resource)).toBe(false);
    expect(isSameCourseDesignRequest(animated, { ...animated })).toBe(true);
    expect(isSameCourseDesignRequest(pinned, animated)).toBe(false);
    expect(isSameCourseDesignRequest(animated, pinned)).toBe(false);
    expect(isSameCourseDesignRequest(legacy, { ...legacy })).toBe(true);
    expect(isSameCourseDesignRequest(pinned, { ...pinned })).toBe(true);
    expect(isSameCourseDesignRequest(legacy, pinned)).toBe(false);
    expect(isSameCourseDesignRequest(pinned, legacy)).toBe(false);
  });

  it("reuses any saved middle-stage checkpoint only when its hard gate still passes", () => {
    const trace = [
      { step: "knowledgePoints", status: "completed" },
      { step: "projectDesign", status: "completed" },
    ];
    expect(canResumeAfterValidatedStage({ trace, step: "knowledgePoints", qualityPassed: true })).toBe(true);
    expect(canResumeAfterValidatedStage({ trace, step: "projectDesign", qualityPassed: false })).toBe(false);
    expect(canResumeAfterValidatedStage({ trace, step: "evaluationPlan", qualityPassed: true })).toBe(false);
  });

  it("does not regenerate a still-valid positioning checkpoint during managed recovery", () => {
    expect(canResumeAfterValidatedPositioning({
      trace: [{ step: "base", status: "completed" }],
      positioningPassed: true,
    })).toBe(true);
    expect(canResumeAfterValidatedPositioning({
      trace: [{ step: "base", status: "completed" }],
      positioningPassed: false,
    })).toBe(false);
  });
  it("requires both a completed trace entry and a still-valid saved outline", () => {
    expect(canResumeAfterValidatedLessonOutline({
      trace: [{ step: "lessonOutline", status: "completed" }],
      outlines: validOutlines,
    })).toBe(true);
    expect(canResumeAfterValidatedLessonOutline({
      trace: [],
      outlines: validOutlines,
    })).toBe(false);
    expect(canResumeAfterValidatedLessonOutline({
      trace: [{ step: "lessonOutline", status: "completed" }],
      outlines: [],
    })).toBe(false);
  });

  it("does not reuse a stage that was recorded as failed", () => {
    expect(canResumeAfterValidatedLessonOutline({
      trace: [{ step: "lessonOutline", status: "failed" }],
      outlines: validOutlines,
    })).toBe(false);
  });

  it("resumes at lesson generation only when every saved upstream gate is still valid", () => {
    const valid = {
      trace: [{ step: "teachingOutline", status: "completed" }],
      positioningPassed: true,
      projectDesignPassed: true,
      evaluationPlanPassed: true,
      knowledgePointCount: 10,
      knowledgeGraphNodeCount: 10,
      teachingOutlineCount: 6,
      timingPlanConfirmed: true,
    };
    expect(canResumeAfterValidatedTeachingOutline(valid)).toBe(true);
    expect(canResumeAfterValidatedTeachingOutline({
      ...valid,
      timingPlanConfirmed: false,
    })).toBe(false);
    expect(canResumeAfterValidatedTeachingOutline({
      ...valid,
      trace: [{ step: "teachingOutline", status: "failed" }],
    })).toBe(false);
  });

  it("preserves checkpoints only when the retried design request is unchanged", () => {
    const request = {
      courseId: "course-1",
      teacherBrief: "设计一节人工智能课程",
      options: {
        enableImageGeneration: true,
        enableTTS: true,
        enableVideoGeneration: false,
      },
    };
    expect(isSameCourseDesignRequest(request, { ...request })).toBe(true);
    expect(isSameCourseDesignRequest(request, { ...request, priorTeachingEvidencePolicy: 'direct-spoken-prerequisites-v1' })).toBe(false);
    expect(isSameCourseDesignRequest(request, {
      ...request,
      teacherBrief: "设计一节机器人课程",
    })).toBe(false);
    expect(isSameCourseDesignRequest(request, {
      ...request,
      generationMode: "deep-interaction",
    })).toBe(false);
    expect(isSameCourseDesignRequest({
      ...request,
      generationModelString: "deepseek:deepseek-v4-flash",
    }, {
      ...request,
      generationModelString: "openai:gpt-5",
    })).toBe(false);
    expect(isSameCourseDesignRequest({
      ...request,
      generationMode: "standard",
    }, request)).toBe(true);
    expect(isSameCourseDesignRequest(request, {
      ...request,
      generationScope: "test-lesson",
    })).toBe(false);
    expect(isSameCourseDesignRequest({
      ...request,
      generationContractVersion: 2,
      assessmentMode: "adaptive",
    }, {
      ...request,
      generationContractVersion: 2,
      assessmentMode: "constructed-response",
    })).toBe(false);
    expect(isSameCourseDesignRequest(request, {
      ...request,
      assessmentMode: "adaptive",
    })).toBe(true);
    expect(isSameCourseDesignRequest({
      ...request,
      referenceMaterials: [{ id: "reference-1", fileName: "资料一.md" }],
    }, {
      ...request,
      referenceMaterials: [{ id: "reference-2", fileName: "资料二.md" }],
    })).toBe(false);
    expect(isSameCourseDesignRequest({
      ...request,
      referenceMaterials: [
        { id: "reference-2", fileName: "资料二.md" },
        { id: "reference-1", fileName: "资料一.md" },
      ],
    }, {
      ...request,
      referenceMaterials: [
        { id: "reference-1", fileName: "资料一.md" },
        { id: "reference-2", fileName: "资料二.md" },
      ],
    })).toBe(true);
  });

  it('compares confirmed content across JSONB object ordering without ignoring teaching order or identity', () => {
    const reorderObjects = (value: unknown): unknown => Array.isArray(value) ? value.map(reorderObjects)
      : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).reverse().map(([key, nested]) => [key, reorderObjects(nested)])) : value;
    const request = { courseId: 'course-1', teacherBrief: '', confirmedPreparation: {
      sessionId: 'preparation-1', revision: 3, confirmedAt: '2026-10-23T00:00:00Z', confirmedBy: 'teacher-1',
      referenceIds: [], textbookSelections: [],
      plan: { courseName: '蒸发', grade: '七年级', knowledgePoints: [{ id: 'first', depth: '观察现象' }, { id: 'second', depth: '解释条件' }],
        stagePlan: { stages: [{ key: 'launch', durationMin: 5 }, { key: 'ai-learning', durationMin: 15 }] } },
    } };
    const roundTripped = JSON.parse(JSON.stringify(reorderObjects(request)));
    expect(JSON.stringify(roundTripped.confirmedPreparation)).not.toBe(JSON.stringify(request.confirmedPreparation));
    expect(isSameCourseDesignRequest(request, roundTripped)).toBe(true);
    expect(isSameCourseDesignRequest(request, { ...roundTripped,
      confirmedPreparation: { ...roundTripped.confirmedPreparation, revision: 4 } })).toBe(false);
    roundTripped.confirmedPreparation.plan.knowledgePoints.reverse();
    expect(isSameCourseDesignRequest(request, roundTripped)).toBe(false);
    roundTripped.confirmedPreparation.plan.knowledgePoints.reverse();
    roundTripped.confirmedPreparation.plan.knowledgePoints[0].depth = '新增未确认深度';
    expect(isSameCourseDesignRequest(request, roundTripped)).toBe(false);

    const packageRequest = { courseId: 'course-1', teacherBrief: '', resourcePackage: { id: 'package', revision: 1,
      source: { id: 'zip', fileName: 'course.zip' }, draft: { grade: '七年级', stages: [{ key: 'launch', durationMin: 5 }] } } };
    expect(isSameCourseDesignRequest(packageRequest, reorderObjects(packageRequest))).toBe(true);
    expect(isSameCourseDesignRequest(packageRequest, { ...packageRequest,
      resourcePackage: { ...packageRequest.resourcePackage, revision: 2 } })).toBe(false);
  });
});
