import { describe, expect, it } from "vitest";
import type { Course } from "@/lib/session/types";
import { getStagesForSystemMode } from "@/lib/system-mode";
import { emptyResourcePackageDraft, getEnabledResourcePackageStages, RESOURCE_PACKAGE_STAGE_LABELS, type ResourcePackageStageKey } from "@/lib/resource-package/types";
import {
  buildNewSystemAiTimingPlan,
  applyKnowledgeLectureStudentTimeReserve,
  buildNewSystemAiTeachingOutline,
  buildNewSystemTimingPlan,
  getNewSystemCourseReadiness,
  isNewSystemCourseReady,
  isNewSystemAiTimingPlan,
  hasExactKnowledgeLecturePageBudget,
  hasCompatibleKnowledgeLecturePageBudget,
} from "./new-system-course";

function readyCourse(): Course {
  const timingPlan = buildNewSystemTimingPlan(27, "2026-08-30T00:00:00.000Z");
  // This fixture represents a published course from before the content reserve policy.
  delete timingPlan.knowledgeLectureContentBudget;
  return {
    id: "course-new-ready",
    name: "校园节能",
    subject: "科学",
    grade: "初中",
    hours: 1.5,
    summary: "理解节能知识并完成课堂项目。",
    drivingQuestion: "如何改善校园节能？",
    status: "ready",
    stages: getStagesForSystemMode("new"),
    currentStageIndex: 0,
    content: {
      pblOutline: "",
      knowledgePoints: [{ id: "kp-1", name: "能耗", description: "理解能耗", level: "core" }],
      teachingOutline: [],
      lessonOutline: [],
      evaluationPlan: { dimensions: [], overallRubric: "" },
      moduleTimingPlan: timingPlan,
      _openmaicClassroomId: "classroom-ai",
      _openmaicSceneOutlines: [{
        id: "scene-ai",
        title: "能耗基础",
        stageKey: "ai-learning",
        audience: "student",
      }],
    },
    aiLearningClassroomId: "classroom-ai",
    students: [],
    createdAt: "2026-08-30T00:00:00.000Z",
    updatedAt: "2026-08-30T00:00:00.000Z",
  };
}

describe("new-system course contract", () => {
  it("always checks AI assets for configurable plans while ignoring disabled optional stages", () => {
    const course = readyCourse();
    course.hours = 135 / 60;
    course.content.stagePlan = { schemaVersion: 1, source: "resource-package", stageMode: "configurable", totalMinutes: 135,
      lessonCount: 3, minutesPerLesson: 45, evaluationCriteria: "", reflectionQuestions: [],
      stages: emptyResourcePackageDraft().stages.map((stage) => ({ ...stage, enabled: stage.key === "ai-learning" })) };
    course.stages = getStagesForSystemMode().filter((stage) => getEnabledResourcePackageStages(course.content.stagePlan!).some(({ key }) => key === stage.key));
    course.resources = [];
    const checks = getNewSystemCourseReadiness(course);
    expect(checks.some((check) => check.id === "launch-resources")).toBe(false);
    expect(checks.find((check) => check.id === "timing")).toMatchObject({ ok: true, label: "知识讲授时长（整课 20%–40%）" });
    expect(isNewSystemCourseReady(course)).toBe(true);
    course.aiLearningClassroomId = undefined;
    course.content._openmaicClassroomId = undefined;
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "ai-classroom")?.ok).toBe(false);
  });

  it("keeps the explicit knowledge budget for configurable stages without requiring a five-stage time sum", () => {
    const course = readyCourse();
    course.hours = 135 / 60;
    course.content.stagePlan = { schemaVersion: 1, source: "resource-package", stageMode: "configurable", totalMinutes: 135,
      lessonCount: 3, minutesPerLesson: 45, evaluationCriteria: "", reflectionQuestions: [],
      stages: emptyResourcePackageDraft().stages.map((stage) => ({ ...stage, enabled: stage.key === "ai-learning", durationMin: stage.key === "ai-learning" ? 60 : null })) };
    course.stages = getStagesForSystemMode().filter((stage) => stage.key === "ai-learning");
    course.content.moduleTimingPlan = buildNewSystemTimingPlan(60);
    expect(isNewSystemCourseReady(course)).toBe(true);
    course.content.stagePlan.stages[1].enabled = false;
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "stages")?.ok).toBe(false);
  });
  function explicitCourse(keys: ResourcePackageStageKey[]): Course {
    const course = readyCourse();
    const stages = keys.map((key) => ({ key, title: RESOURCE_PACKAGE_STAGE_LABELS[key], durationMin: key === "ai-learning" ? 27 : 15,
      requirements: `${RESOURCE_PACKAGE_STAGE_LABELS[key]}的实际教学活动`, outputs: "", teacherActions: "", aiActions: "" }));
    course.content.stagePlan = { schemaVersion: 1, source: "resource-package", stageMode: "explicit", stages,
      totalMinutes: stages.reduce((total, stage) => total + stage.durationMin, 0), lessonCount: null, minutesPerLesson: null,
      evaluationCriteria: "", reflectionQuestions: [] };
    course.hours = course.content.stagePlan.totalMinutes / 60;
    course.stages = keys.map((key) => getStagesForSystemMode().find((stage) => stage.key === key)!);
    course.resources = [{ id: "launch", title: "启动资料", type: "PDF", size: "1 MB", url: "/api/uploads/launch", stageKey: "launch", downloadedBy: [] }];
    if (!keys.includes("ai-learning")) {
      course.aiLearningClassroomId = undefined;
      course.content._openmaicClassroomId = undefined;
      course.content._openmaicSceneOutlines = undefined;
      course.content.moduleTimingPlan = undefined;
      course.content.knowledgePoints = [];
    }
    return course;
  }

  it("accepts only the confirmed teaching-stage subset while retaining AI asset checks when selected", () => {
    const course = explicitCourse(["make", "ai-learning"]);
    expect(isNewSystemCourseReady(course)).toBe(true);
    course.stages.reverse();
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "stages")?.ok).toBe(false);
    course.stages.reverse();
    course.content._openmaicSceneOutlines = [];
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "ai-outline")?.ok).toBe(false);
  });

  it.each([
    ["launch", "make", "showcase", "reflection"], ["make"], ["reflection"],
  ] as ResourcePackageStageKey[][])("accepts a non-AI plan without inventing media for %s", (...keys) => {
    const course = explicitCourse(keys);
    course.content.stagePlan!.schemaVersion = 2;
    course.content.qualityReviewRequired = true;
    const checks = getNewSystemCourseReadiness(course);
    expect(checks.some((check) => ["timing", "ai-outline", "ai-classroom", "teacher-review"].includes(check.id))).toBe(false);
    expect(isNewSystemCourseReady(course)).toBe(true);
    expect(course.aiLearningClassroomId).toBeUndefined();
  });

  it("requires actual launch resources and stage instructions only when those stages are selected", () => {
    const course = explicitCourse(["launch", "make"]);
    course.resources = [];
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "launch-resources")?.ok).toBe(false);
    course.content.stagePlan!.stages[1].requirements = "";
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "stage-content")?.ok).toBe(false);
    expect(isNewSystemCourseReady(explicitCourse(["make"]))).toBe(true);
  });

  it("rejects empty, duplicate or mismatched non-AI plans", () => {
    const course = explicitCourse(["make"]);
    course.content.stagePlan!.totalMinutes += 1;
    expect(isNewSystemCourseReady(course)).toBe(false);
    const duplicate = explicitCourse(["make", "make"]);
    expect(isNewSystemCourseReady(duplicate)).toBe(false);
    expect(isNewSystemCourseReady(explicitCourse([]))).toBe(false);
  });

  it("blocks publishing while a downstream design artifact is stale", () => {
    const course = readyCourse();
    course.content.designWorkspaceRevision = {
      schemaVersion: 1,
      revision: 2,
      updatedAt: "2026-09-20T00:00:00.000Z",
      sections: {},
      pendingUpdates: [{
        id: "2:knowledge:classroom",
        source: "knowledge",
        target: "classroom",
        reason: "知识结构已修改",
        affectedSectionIds: ["section-1"],
        affectedOutlineIds: ["scene-ai"],
        includesManualEdits: true,
        createdAt: "2026-09-20T00:00:00.000Z",
      }],
    };
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "design-workspace-freshness"))
      .toMatchObject({ ok: false, label: "课程设计依赖" });
    expect(isNewSystemCourseReady(course)).toBe(false);
  });

  it("keeps measured duration deviation advisory while requiring complete usable audio evidence", () => {
    const course = readyCourse();
    course.content.teachingBlueprint = { assessmentMode: "adaptive" } as Course["content"]["teachingBlueprint"];
    course.content.teachingTimingAudit = {
      schemaVersion: 1, totalBudgetSec: 1_620, plannedSubstantiveTeachingSec: 1_100,
      plannedAssessmentSec: 320, plannedLearnerActivitySec: 200,
      substantiveTeachingDurationSec: 1_400, assessmentAudioDurationSec: 0,
      narrationDurationSource: "actual-audio", measuredSegmentCount: 2, narrationSegmentCount: 2,
      complete: true, substantiveTeachingRatio: 0.8642, teachingRatioValid: false,
      generatedAt: "2026-09-20T00:00:00Z",
    };
    expect(isNewSystemCourseReady(course)).toBe(true);
    expect(course.content.teachingTimingAudit.teachingRatioValid).toBe(false);

    const audit = course.content.teachingTimingAudit;
    for (const patch of [
      { complete: false }, { measuredSegmentCount: 1 }, { narrationSegmentCount: 0, measuredSegmentCount: 0 },
      { substantiveTeachingDurationSec: 0 }, { substantiveTeachingDurationSec: Number.NaN },
    ]) {
      const incomplete = { ...course, content: { ...course.content, teachingTimingAudit: { ...audit, ...patch } } };
      expect(getNewSystemCourseReadiness(incomplete).find((check) => check.id === "timing")?.ok).toBe(false);
    }
    delete course.content.teachingTimingAudit;
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "timing"))
      .toMatchObject({ ok: false, message: expect.stringContaining("重新核查全部音频") });
  });

  it("preserves the confirmed page budget even when narration duration is only advisory", () => {
    const course = readyCourse();
    course.content.knowledgeLectureSections = [{ id: "section", title: "节能", order: 0, knowledgePointIds: ["kp-1"], sceneOutlineIds: ["scene-ai"], quizOutlineId: "quiz", estimatedMinutes: 27 }];
    course.content._openmaicSceneOutlines![0]!.targetDurationSec = 120;
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "timing")?.ok).toBe(false);
  });

  it("recognizes teacher confirmation without an optional quality report", () => {
    const course = readyCourse();
    course.content.qualityReviewRequired = true;
    course.content.teacherReview = { schemaVersion: 1, courseId: course.id, classroomId: "classroom-ai", signature: "a".repeat(64), teacherId: "teacher", confirmedAt: "2026-09-14", acceptedIssueIds: [], seal: "b".repeat(64) };
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "teacher-review")?.ok).toBe(true);
    course.content.teacherReview.classroomId = "old-classroom";
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "teacher-review")?.ok).toBe(false);
  });
  it.each([false, true])("shows an inherited content review for an audio publication (teaching run: %s)", (teachingRun) => {
    const course = readyCourse();
    course.content.qualityReviewRequired = true;
    course.content.teacherReview = { schemaVersion: 1, courseId: course.id, classroomId: "old-classroom", signature: "a".repeat(64),
      teacherId: "teacher", confirmedAt: "2026-09-14", acceptedIssueIds: [], seal: "b".repeat(64) };
    course.content.teachingRevisionState = { schemaVersion: 1, changeType: "narration", baseClassroomRevision: 1,
      classroomRevision: 1, affectedSceneIds: [], invalidated: [], updatedAt: "2026-10-14", audioPublication: {
        schemaVersion: 1, kind: "course-audio-publication", courseId: course.id, teacherId: "teacher", classroomId: "classroom-ai",
        teacherReviewSeal: course.content.teacherReview.seal, seal: "c".repeat(64),
      } as never };
    if (teachingRun) {
      course.platformContext = { offeringId: "offering", activityId: "activity", templateId: course.id, templateVersionId: "published-version" };
      course.id = "teaching-run";
    }
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "teacher-review"))
      .toMatchObject({ ok: true, message: "已沿用原内容终审，音频已更新并重新同步页面动作。" });
    expect(isNewSystemCourseReady(course)).toBe(true);
    const publication = course.content.teachingRevisionState.audioPublication!;
    publication.courseId = "another-template";
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "teacher-review")?.ok).toBe(false);
    publication.courseId = course.platformContext?.templateId ?? course.id;
    course.content.teachingRevisionState.audioPublication!.teacherId = "another-teacher";
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "teacher-review")?.ok).toBe(false);
    publication.teacherId = "teacher";
    publication.classroomId = "another-classroom";
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "teacher-review")?.ok).toBe(false);
    publication.classroomId = "classroom-ai";
    publication.teacherReviewSeal = "another-review";
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "teacher-review")?.ok).toBe(false);
    publication.teacherReviewSeal = course.content.teacherReview.seal;
    delete course.content.teacherReview;
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "teacher-review")?.ok).toBe(false);
  });
  it.each([false, true])("keeps authorized wording publication ready with its original review (teaching run: %s)", (teachingRun) => {
    const course = readyCourse();
    course.content.qualityReviewRequired = true;
    course.content.teacherReview = { schemaVersion: 1, courseId: course.id, classroomId: "old-classroom", signature: "a".repeat(64),
      teacherId: "teacher", confirmedAt: "2026-09-14", acceptedIssueIds: [], seal: "b".repeat(64) };
    course.content.teachingRevisionState = { schemaVersion: 1, changeType: "mixed", baseClassroomRevision: 1,
      classroomRevision: 1, affectedSceneIds: [], invalidated: [], updatedAt: "2026-11-09", wordingPublication: {
        schemaVersion: 1, kind: "course-wording-publication", courseId: course.id, teacherId: "teacher", classroomId: "classroom-ai",
        teacherReviewSeal: course.content.teacherReview.seal, seal: "c".repeat(64),
      } as never };
    if (teachingRun) {
      course.platformContext = { offeringId: "offering", activityId: "activity", templateId: course.id, templateVersionId: "published-version" };
      course.id = "teaching-run";
    }
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "teacher-review"))
      .toMatchObject({ ok: true, message: "已完成授权的局部措辞修订，保留原终审依据。" });
    expect(isNewSystemCourseReady(course)).toBe(true);
    const publication = course.content.teachingRevisionState.wordingPublication!;
    publication.classroomId = "another-classroom";
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "teacher-review")?.ok).toBe(false);
    publication.classroomId = "classroom-ai"; publication.teacherReviewSeal = "another-review";
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "teacher-review")?.ok).toBe(false);
    publication.teacherReviewSeal = course.content.teacherReview.seal; publication.courseId = "another-template";
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "teacher-review")?.ok).toBe(false);
  });
  it("keeps a single-lesson production sample out of the publishable state", () => {
    const course = readyCourse();
    course.content.classroomGenerationRun = {
      scope: "test-lesson",
      status: "completed",
      generatedOutlineIds: ["scene-ai"],
      fullOutlineCount: 8,
      testLesson: { sectionId: "section-1", sectionTitle: "第一节", sceneOutlineIds: ["scene-ai"], durationSeconds: 300 },
    };
    const check = getNewSystemCourseReadiness(course).find((item) => item.id === "full-classroom-generation");
    expect(check).toMatchObject({ ok: false, label: "完整课程生成" });
    expect(check?.message).toContain("测试样本");

    course.content.classroomGenerationRun = {
      scope: "full-course",
      status: "completed",
      generatedOutlineIds: ["scene-ai"],
      fullOutlineCount: 1,
    };
    expect(getNewSystemCourseReadiness(course).find((item) => item.id === "full-classroom-generation")?.ok).toBe(true);
  });
  it("builds an AI-only compatibility plan without fixed five-stage ratios", () => {
    const plan = buildNewSystemTimingPlan(90, "2026-08-30T00:00:00.000Z");
    expect(plan.status).toBe("confirmed");
    expect(plan.allocations.map((item) => item.stageKey)).toEqual(["ai-learning"]);
    expect(plan.allocations.reduce((sum, item) => sum + item.durationMin, 0)).toBe(90);
    expect(plan.recommendationSource).toBe("deterministic-fallback");
    expect(plan.recommendedStageTotals.knowledge).toBe(90);
    expect(plan.recommendedStageTotals.launch).toBe(0);
    expect(plan.recommendedStageTotals.proposal).toBe(0);
  });

  it("turns the AI judgment into exact shared knowledge-cluster budgets", () => {
    const points = [
      { id: "kp-1", name: "概念", description: "理解概念", level: "foundation" as const },
      { id: "kp-2", name: "应用", description: "完成应用", level: "application" as const },
    ];
    const plan = buildNewSystemAiTimingPlan({
      durationMin: 42,
      rationale: "第二个知识点需要操作与反馈。",
      confidence: "high",
      teachingClusterBudgets: [
        { clusterId: "foundation", title: "概念基础", knowledgePointIds: ["kp-1"], durationMin: 12, rationale: "建立概念" },
        { clusterId: "application", title: "应用判断", knowledgePointIds: ["kp-2"], durationMin: 30, rationale: "操作与检测" },
      ],
      evidence: ["一条依赖链"],
      assumptions: [],
    }, points, "2026-08-30T00:00:00.000Z");

    expect(plan.totalMinutes).toBe(42);
    expect(plan.knowledgeLectureContentBudget).toEqual({
      totalDurationSec: 2520, contentDurationSec: 1890, studentReserveDurationSec: 630,
      contentRatio: 0.75, policyVersion: "ai-lecture-content-75-percent-v1",
    });
    expect(plan.allocations.map((item) => item.durationMin)).toEqual([12, 30]);
    expect(plan.allocations.every((item) => item.stageKey === "ai-learning")).toBe(true);
    expect(plan.recommendedStageTotals.knowledge).toBe(42);
  });

  it.each([0, 10, 15])("adopts a %s percent reserve without changing saved cluster shares", (percent) => {
    const legacy = buildNewSystemTimingPlan(60, "2026-08-30T00:00:00.000Z");
    const before = structuredClone(legacy);
    const adopted = applyKnowledgeLectureStudentTimeReserve(legacy, percent);
    expect(adopted.knowledgeLectureContentBudget).toMatchObject({ contentRatio: (100 - percent) / 100,
      totalDurationSec: 3600, contentDurationSec: 36 * (100 - percent), studentReserveDurationSec: 36 * percent });
    expect(adopted.allocations).toBe(legacy.allocations);
    expect(adopted.totalMinutes).toBe(60);
    expect(adopted.generatedAt).toBe(legacy.generatedAt);
    expect(legacy).toEqual(before);
    expect(applyKnowledgeLectureStudentTimeReserve(adopted, percent)).toBe(adopted);
    const outlines = [{ targetDurationSec: adopted.knowledgeLectureContentBudget!.contentDurationSec }];
    expect(hasCompatibleKnowledgeLecturePageBudget(outlines, adopted)).toBe(true);
    expect(hasCompatibleKnowledgeLecturePageBudget([{ targetDurationSec: 2700 }], adopted)).toBe(false);
    expect(hasCompatibleKnowledgeLecturePageBudget(outlines, { ...adopted,
      knowledgeLectureContentBudget: { ...adopted.knowledgeLectureContentBudget!, studentReserveDurationSec: 0 } })).toBe(percent === 0);
  });

  it("stores a fresh reserve in the timing-plan factory", () => {
    const plan = buildNewSystemAiTimingPlan({ durationMin: 60, rationale: "共享解释", confidence: "high",
      teachingClusterBudgets: [{ clusterId: "shared", title: "共享知识", knowledgePointIds: ["kp"], durationMin: 60, rationale: "讲解与检测" }],
      evidence: [], assumptions: [] }, [{ id: "kp", name: "概念", description: "定义" }], "2026-11-08T00:00:00.000Z", 15);
    expect(plan.knowledgeLectureContentBudget).toMatchObject({ contentRatio: 0.85, contentDurationSec: 3060, studentReserveDurationSec: 540 });
    expect(plan.allocations[0]?.durationMin).toBe(60);
  });

  it("does not add a semicolon after a strategy sentence's period", () => {
    const plan = buildNewSystemAiTimingPlan({
      durationMin: 10,
      rationale: "共同讲解。",
      confidence: "high",
      teachingClusterBudgets: [{
        clusterId: "cluster-1",
        title: "共同关系",
        knowledgePointIds: ["kp-1"],
        durationMin: 10,
        rationale: "建立概念。",
        difficultyStrategies: [{
          requirementId: "req-1",
          learnerObstacle: "容易混淆两个概念。",
          teachingApproach: "用正反例对照。",
          understandingEvidence: "能够说明差异。",
        }],
      }],
      evidence: [],
      assumptions: [],
    }, [{ id: "kp-1", name: "概念", description: "理解概念", level: "foundation" }]);

    expect(plan.allocations[0]?.notes).toContain(
      "难点策略：容易混淆两个概念；用正反例对照；理解证据：能够说明差异。",
    );
    expect(plan.allocations[0]?.notes).not.toContain("。；");
  });

  it("stores several related knowledge points in one non-additive timing allocation", () => {
    const points = Array.from({ length: 4 }, (_, index) => ({
      id: `kp-${index + 1}`,
      name: `相关知识 ${index + 1}`,
      description: "共同解释同一关系",
      groupId: "shared-group",
      groupName: "共同关系",
    }));
    const plan = buildNewSystemAiTimingPlan({
      durationMin: 10,
      rationale: "使用同一关系图共同讲解。",
      confidence: "high",
      teachingClusterBudgets: [{
        clusterId: "teaching-cluster-1",
        title: "共同关系",
        knowledgePointIds: points.map((point) => point.id),
        durationMin: 10,
        rationale: "共享引入、关系图和案例。",
      }],
      evidence: [],
      assumptions: [],
    }, points);

    expect(plan.allocations).toHaveLength(1);
    expect(plan.allocations[0]).toMatchObject({
      durationMin: 10,
      knowledgePointIds: points.map((point) => point.id),
    });
    expect(plan.totalMinutes).toBe(10);
  });

  it("creates only the AI授知 teaching outline during preparation", () => {
    const plan = buildNewSystemTimingPlan(60);
    const outline = buildNewSystemAiTeachingOutline(plan, [
      { id: "kp-1", name: "知识点", description: "说明", level: "core" },
    ]);
    expect(outline).toHaveLength(1);
    expect(outline[0]).toMatchObject({
      stageKey: "ai-learning",
      durationMin: 60,
      openMaicUse: "student-ai-learning",
      knowledgePointIds: ["kp-1"],
    });
  });

  it("blocks publishing when any generated page leaks into another stage", () => {
    const course = readyCourse();
    expect(isNewSystemCourseReady(course)).toBe(true);
    const invalid = {
      ...course,
      content: {
        ...course.content,
        _openmaicSceneOutlines: [
          ...(course.content._openmaicSceneOutlines ?? []),
          { id: "teacher-launch", title: "启动", stageKey: "launch", audience: "teacher" as const },
        ],
      },
    };
    expect(isNewSystemCourseReady(invalid)).toBe(false);
    expect(getNewSystemCourseReadiness(invalid).find((item) => item.id === "ai-outline")?.ok)
      .toBe(false);
  });

  it("accepts a lecture duration within 20–40 percent of the course", () => {
    const course = readyCourse();
    course.content.moduleTimingPlan = buildNewSystemTimingPlan(30);
    expect(course.hours * 60).toBe(90);
    expect(getNewSystemCourseReadiness(course).find((item) => item.id === "timing")?.ok)
      .toBe(true);
  });

  it.each([12, 79, 120])("rejects an out-of-range %i minute saved plan for a 120 minute course", (minutes) => {
    const course = readyCourse();
    course.hours = 2;
    course.content.moduleTimingPlan = buildNewSystemTimingPlan(minutes);
    expect(isNewSystemAiTimingPlan(course.content.moduleTimingPlan, course.hours)).toBe(false);
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "timing")?.ok).toBe(false);
  });

  it.each([24, 36, 48])("accepts a valid saved %i minute plan", (minutes) => {
    expect(isNewSystemAiTimingPlan(buildNewSystemTimingPlan(minutes), 2)).toBe(true);
  });

  it("requires all page and quiz durations to sum to the approved total", () => {
    expect(hasExactKnowledgeLecturePageBudget([{ targetDurationSec: 1260 }, { targetDurationSec: 180 }], 24)).toBe(true);
    expect(hasExactKnowledgeLecturePageBudget([{ targetDurationSec: 1440 }, { targetDurationSec: 180 }], 24)).toBe(false);
    expect(hasExactKnowledgeLecturePageBudget([{ targetDurationSec: NaN }], 24)).toBe(false);
    expect(hasExactKnowledgeLecturePageBudget([], 24)).toBe(false);
  });

  it("uses a 45-minute page budget for a new 60-minute AI stage without reducing the stage time", () => {
    const timing = buildNewSystemTimingPlan(60);
    expect(hasCompatibleKnowledgeLecturePageBudget([{ targetDurationSec: 2400 }, { targetDurationSec: 300 }], timing)).toBe(true);
    expect(hasCompatibleKnowledgeLecturePageBudget([{ targetDurationSec: 2100 }, { targetDurationSec: 300 }], timing)).toBe(false);
    expect(hasCompatibleKnowledgeLecturePageBudget([{ targetDurationSec: 3300 }, { targetDurationSec: 300 }], timing)).toBe(false);
    expect(timing.totalMinutes).toBe(60);
    expect(timing.allocations.reduce((sum, allocation) => sum + allocation.durationMin, 0)).toBe(60);
  });

  it("keeps saved full-stage pages usable only when their timing plan has no content policy marker", () => {
    const timing = buildNewSystemTimingPlan(60);
    delete timing.knowledgeLectureContentBudget;
    expect(hasCompatibleKnowledgeLecturePageBudget([{ targetDurationSec: 3600 }], timing)).toBe(true);
    expect(hasCompatibleKnowledgeLecturePageBudget([{ targetDurationSec: 2700 }], timing)).toBe(true);
    expect(hasCompatibleKnowledgeLecturePageBudget([{ targetDurationSec: 2400 }], timing)).toBe(false);
  });

  it.each([
    { totalDurationSec: 3601 }, { contentDurationSec: 3600 }, { studentReserveDurationSec: 0 },
    { contentRatio: 1 }, { policyVersion: "unknown" },
  ])("rejects a content policy that does not match the nominal budget: %j", (patch) => {
    const timing = buildNewSystemTimingPlan(60);
    Object.assign(timing.knowledgeLectureContentBudget!, patch);
    expect(hasCompatibleKnowledgeLecturePageBudget([{ targetDurationSec: 2700 }], timing)).toBe(false);
  });

  it("checks the content budget during publishing and preserves exact old courses", () => {
    const course = readyCourse();
    course.hours = 2.5;
    course.content.moduleTimingPlan = buildNewSystemTimingPlan(60);
    course.content.knowledgeLectureSections = [{ id: "section", title: "节能", order: 0,
      knowledgePointIds: ["kp-1"], sceneOutlineIds: ["scene-ai"], quizOutlineId: "quiz", estimatedMinutes: 45 }];
    course.content._openmaicSceneOutlines = [
      { id: "scene-ai", title: "讲解", type: "slide", stageKey: "ai-learning", audience: "student", targetDurationSec: 2400 },
      { id: "quiz", title: "检测", type: "quiz", stageKey: "ai-learning", audience: "student", targetDurationSec: 300 },
    ];
    const timingReady = () => getNewSystemCourseReadiness(course).find((check) => check.id === "timing")?.ok;
    expect(timingReady()).toBe(true);
    course.content._openmaicSceneOutlines[0]!.targetDurationSec = 2100;
    expect(timingReady()).toBe(false);
    course.content._openmaicSceneOutlines[0]!.targetDurationSec = 3300;
    expect(timingReady()).toBe(false);
    delete course.content.moduleTimingPlan.knowledgeLectureContentBudget;
    expect(timingReady()).toBe(true);
  });

  it("requires light questions in normal mode and one short answer in deep-response mode", () => {
    const course = readyCourse();
    course.content.knowledgeLectureSections = [{
      id: "section-1", title: "第一节", order: 0, knowledgePointIds: ["kp-1"],
      sceneOutlineIds: ["teach-1"], quizOutlineId: "quiz-1", estimatedMinutes: 27,
    }];
    course.content._openmaicSceneOutlines = [
      { id: "teach-1", type: "slide", title: "讲解", stageKey: "ai-learning", audience: "student", targetDurationSec: 1_300 },
      { id: "quiz-1", type: "quiz", title: "检测", stageKey: "ai-learning", audience: "student", targetDurationSec: 320,
        quizConfig: { questionCount: 2, questionTypes: ["single", "true_false", "fill_blank", "matching"], minShortAnswerQuestions: 0, maxShortAnswerQuestions: 0 } },
    ];
    course.content.teachingBlueprint = { assessmentMode: "adaptive" } as Course["content"]["teachingBlueprint"];
    course.content.teachingTimingAudit = {
      schemaVersion: 1, totalBudgetSec: 1_620, plannedSubstantiveTeachingSec: 1_102,
      plannedAssessmentSec: 320, plannedLearnerActivitySec: 198, substantiveTeachingDurationSec: 1_102,
      assessmentAudioDurationSec: 0, narrationDurationSource: "estimated-script", measuredSegmentCount: 0,
      narrationSegmentCount: 2, complete: true, substantiveTeachingRatio: 0.6802, teachingRatioValid: true,
      generatedAt: "2026-09-17T00:00:00Z",
    };
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "ai-outline")?.ok).toBe(true);
    (course.content._openmaicSceneOutlines[1]!.quizConfig as { questionTypes: string[] }).questionTypes.push("short_answer");
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "ai-outline")?.ok).toBe(false);
    course.content.teachingBlueprint = { assessmentMode: "constructed-response" } as Course["content"]["teachingBlueprint"];
    course.content._openmaicSceneOutlines[1]!.quizConfig = { questionCount: 1, questionTypes: ["short_answer"], minShortAnswerQuestions: 1, maxShortAnswerQuestions: 1 };
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "ai-outline")?.ok).toBe(true);
  });

  it("accepts two to four normal-mode questions when teaching targets require them", () => {
    const course = readyCourse();
    course.content.knowledgeLectureSections = [{
      id: "section-1", title: "第一节", order: 0, knowledgePointIds: ["kp-1", "kp-2", "kp-3"],
      sceneOutlineIds: ["teach-1"], quizOutlineId: "quiz-1", estimatedMinutes: 27,
    }];
    course.content._openmaicSceneOutlines = [
      { id: "teach-1", type: "slide", title: "讲解", stageKey: "ai-learning", audience: "student", targetDurationSec: 1_300 },
      {
        id: "quiz-1", type: "quiz", title: "检测", stageKey: "ai-learning", audience: "student", targetDurationSec: 320,
        knowledgePointIds: ["kp-1", "kp-2", "kp-3"],
        assessmentTargets: [
          { unitId: "unit-1", knowledgePointId: "kp-1", unitTitle: "一", learningOutcome: "识别一" },
          { unitId: "unit-2", knowledgePointId: "kp-2", unitTitle: "二", learningOutcome: "识别二" },
          { unitId: "unit-3", knowledgePointId: "kp-3", unitTitle: "三", learningOutcome: "识别三" },
        ],
        quizConfig: { questionCount: 3, questionTypes: ["single", "matching", "true_false", "fill_blank"], minShortAnswerQuestions: 0, maxShortAnswerQuestions: 0 },
      },
    ];
    course.content.teachingBlueprint = { assessmentMode: "adaptive" } as Course["content"]["teachingBlueprint"];
    course.content.teachingTimingAudit = {
      schemaVersion: 1, totalBudgetSec: 1_620, plannedSubstantiveTeachingSec: 1_102,
      plannedAssessmentSec: 320, plannedLearnerActivitySec: 198, substantiveTeachingDurationSec: 1_102,
      assessmentAudioDurationSec: 0, narrationDurationSource: "estimated-script", measuredSegmentCount: 0,
      narrationSegmentCount: 2, complete: true, substantiveTeachingRatio: 0.6802, teachingRatioValid: true,
      generatedAt: "2026-09-17T00:00:00Z",
    };

    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "ai-outline")?.ok).toBe(true);
    (course.content._openmaicSceneOutlines[1]!.quizConfig as { questionCount: number }).questionCount = 4;
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "ai-outline")?.ok).toBe(true);
    (course.content._openmaicSceneOutlines[1]!.quizConfig as { questionCount: number }).questionCount = 5;
    expect(getNewSystemCourseReadiness(course).find((check) => check.id === "ai-outline")?.ok).toBe(false);
  });
});
