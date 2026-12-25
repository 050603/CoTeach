import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPblTemplateCourse } from "@/lib/platform/pbl-template";
import type { SceneOutline } from "@/lib/openmaic/types/generation";
import type { Course, TeachingBlueprint } from "@/lib/session/types";
import type { CourseTextbookFigureResource } from "@/lib/textbook/course-evidence-types";
import { emptyResourcePackageDraft, type CourseStagePlan } from "@/lib/resource-package/types";
import { buildNewSystemTimingPlan } from "@/lib/classroom/new-system-course";

const mocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  load: vi.fn(),
  updateCourse: vi.fn(),
  designJob: vi.fn(),
  contentJob: vi.fn(),
  publication: vi.fn(),
  figures: vi.fn(),
  hydrate: vi.fn(),
  audit: vi.fn(),
}));

vi.mock("@/lib/platform/template-access", () => ({ authorizeTemplateRequest: mocks.authorize }));
vi.mock("@/lib/platform/pbl-template-repository", () => ({
  loadPblTemplateCourse: mocks.load,
  getPblTemplatePublicationState: mocks.publication,
}));
vi.mock("@/lib/session/server-store", () => ({ updateCourse: mocks.updateCourse }));
vi.mock("@/lib/course-generation/recovery", () => ({
  courseGenerationRecoveryCapability: async () => ({ available: false, action: 'inspect', reason: 'PRIVATE_DIAGNOSTIC' }),
}));
vi.mock("@/lib/course-generation/job-storage", () => ({
  designGenerationJobs: { findUnique: mocks.designJob },
  contentGenerationJobs: { findUnique: mocks.contentJob, replace: vi.fn() },
}));
vi.mock("@/lib/course-generation/job-runner", () => ({
  estimatePersistedCourseGenerationSeconds: vi.fn(() => 10),
  runQueuedCourseGenerationToCompletion: vi.fn(),
}));
vi.mock("@/lib/course-generation/capability", () => ({ isBackgroundCourseGenerationEnabled: vi.fn(() => true) }));
vi.mock("@/lib/openmaic/server/classroom-storage", () => ({ readClassroom: vi.fn(), updatePersistedClassroomForEditing: vi.fn() }));
vi.mock("@/lib/course-generation/teacher-review-items", () => ({ collectGeneratedTeacherReviewItems: vi.fn(() => []), teacherReviewSummary: vi.fn(() => "") }));
vi.mock("@/lib/openmaic/server/classroom-asset-generation", () => ({ summarizeTeachingTimingAudit: vi.fn() }));
vi.mock("@/lib/textbook/course-evidence", () => ({
  resolveCourseTextbookFigures: mocks.figures,
  hydrateCourseEvidenceFigureReferences: mocks.hydrate,
}));
vi.mock("@/lib/course-generation/resource-audit-server", () => ({ auditCourseGeneratedResources: mocks.audit }));

import { readClassroom, updatePersistedClassroomForEditing } from '@/lib/openmaic/server/classroom-storage';
import { animationResourceSourceFingerprint } from '@/lib/course-generation/teaching-animation-resource-state';
import { GET, PATCH } from "./route";
import { runQueuedCourseGenerationToCompletion } from "@/lib/course-generation/job-runner";
import { contentGenerationJobs } from "@/lib/course-generation/job-storage";
import { fingerprintGenerationValue } from "@/lib/course-generation/page-checkpoints";
import { COURSE_GENERATION_POLICY_VERSION } from "@/lib/openmaic/generation/course-generation-policy";
import { bindTeachingManuscript, teachingManuscripts } from "@/lib/course-design/teaching-manuscript";
import { PPT_PAGE_PLANNING_VERSION } from "@/lib/course-design/ppt-page-planning-contract";
import { teachingBlueprintToOutlines } from "@/lib/course-design/teaching-blueprint";

function fixture(): Course {
  const course = createPblTemplateCourse("course-1", {
    name: "原课程",
    subject: "科学",
    grade: "七年级",
    hours: 1,
    learningObjectives: ["原目标"],
  });
  course.version = 10;
  course.status = "ready";
  course.aiLearningClassroomId = "classroom-1";
  course.content._openmaicClassroomId = "classroom-1";
  course.content.knowledgePoints = [{ id: "kp-1", name: "知识", description: "说明" }];
  return course;
}

function spokenBlueprint(): TeachingBlueprint {
  return {
    schemaVersion: 3, inputFingerprint: "accepted-source", assessmentMode: "adaptive", createdAt: "2026-10-03",
    budget: { totalDurationSec: 600, teachingDurationSec: 480, learnerActivityDurationSec: 0, assessmentDurationSec: 120, teachingRatio: 0.8, assessmentRatio: 0.2 },
    sections: [{ id: "section-1", contentMode: "spoken", title: "过程", order: 0, knowledgePointIds: ["kp-1"],
      learningObjective: "解释过程", assessmentFocus: ["过程"],
      sharedContext: { learningPurpose: "理解过程", caseId: "", caseFacts: [], stableTerms: [], fixedWording: [], conceptBoundaries: [] },
      understandingCriteria: { goals: ["理解过程"], answerEssentials: ["说明关系"], misconceptions: [], supportingUnitIds: ["unit-1"] },
      teachingDurationSec: 480, learnerActivityDurationSec: 0, assessmentDurationSec: 120,
      units: [{ id: "unit-1", title: "过程", knowledgePointIds: ["kp-1"], learningOutcome: "理解过程",
        explanation: "旧解释副本", mechanism: "旧推理副本", workedExample: "旧案例副本", conditions: [], misconceptions: [],
        sourceKind: "course-source", evidenceQuotes: [], explanationNodes: [{ id: "node-1", kind: "concept", content: "原始讲稿。",
          knowledgePointIds: ["kp-1"], prerequisiteNodeIds: [], provenance: "course-source", sourceBindings: [] }] }],
      pages: [{ id: "page-1", title: "过程", type: "slide", unitIds: ["unit-1"], knowledgePointIds: ["kp-1"],
        description: "说明过程", keyPoints: ["旧页面要点"], teachingObjective: "解释过程", introducesNodeIds: ["node-1"],
        presentationItems: [{ text: "屏幕简述", nodeIds: ["node-1"], role: "key-point" }] }],
    }],
  };
}

function fullSpokenBlueprint(): TeachingBlueprint {
  const blueprint = spokenBlueprint(), base = blueprint.sections[0]!;
  blueprint.sections = [6, 7, 13, 10, 9].map((count, index) => {
    const section = structuredClone(base), unitId = `unit-${index + 1}`;
    section.id = `section-${index + 1}`;
    section.order = index;
    section.title = `旧小节名${index + 1}`;
    section.teachingDurationSec = count * 120;
    section.assessmentDurationSec = 180;
    section.units[0]!.id = unitId;
    section.understandingCriteria.supportingUnitIds = [unitId];
    section.units[0]!.explanationNodes = Array.from({ length: count }, (_, pageIndex) => ({
      ...structuredClone(base.units[0]!.explanationNodes![0]!), id: `node-${index + 1}-${pageIndex + 1}`,
      content: `小节${index + 1}第${pageIndex + 1}页的原始讲稿。`,
    }));
    section.pages = Array.from({ length: count }, (_, pageIndex) => ({ ...structuredClone(base.pages[0]!),
      id: `page-${index + 1}-${pageIndex + 1}`, title: `小节${index + 1}页面${pageIndex + 1}`, unitIds: [unitId],
      introducesNodeIds: [`node-${index + 1}-${pageIndex + 1}`],
      presentationItems: [{ text: '屏幕简述', nodeIds: [`node-${index + 1}-${pageIndex + 1}`], role: 'key-point' as const }],
    }));
    return section;
  });
  blueprint.budget.teachingDurationSec = 45 * 120;
  blueprint.budget.assessmentDurationSec = 5 * 180;
  blueprint.budget.totalDurationSec = blueprint.budget.teachingDurationSec + blueprint.budget.assessmentDurationSec;
  blueprint.budget.teachingRatio = blueprint.budget.teachingDurationSec / blueprint.budget.totalDurationSec;
  blueprint.budget.assessmentRatio = blueprint.budget.assessmentDurationSec / blueprint.budget.totalDurationSec;
  return blueprint;
}

describe("course design workspace route", () => {
  let course: Course;
  beforeEach(() => {
    vi.clearAllMocks();
    course = fixture();
    mocks.authorize.mockResolvedValue("teacher-1");
    mocks.load.mockImplementation(async () => course);
    mocks.designJob.mockResolvedValue(null);
    mocks.contentJob.mockResolvedValue(null);
    mocks.publication.mockResolvedValue({ latestVersion: 2, publishedVersion: 1, draftVersion: 2 });
    mocks.figures.mockResolvedValue([]);
    mocks.hydrate.mockImplementation(async (items) => items);
    mocks.audit.mockResolvedValue({ issues: [] });
    vi.mocked(readClassroom).mockReset();
    vi.mocked(updatePersistedClassroomForEditing).mockReset();
    mocks.updateCourse.mockImplementation(async (_id: string, updater: (value: Course) => Course) => {
      course = { ...updater(course), version: (course.version ?? 0) + 1 };
      return { courses: [course] };
    });
  });

  function testLessonCourse() {
    course.content.teachingBlueprint = fullSpokenBlueprint();
    const full = teachingBlueprintToOutlines(course.content.teachingBlueprint, '中文');
    const selected = full.filter((outline) => outline.lectureSectionId === 'section-1');
    course.content._openmaicSceneOutlines = selected;
    course.content.classroomGenerationRun = { scope: 'test-lesson', status: 'completed',
      generatedOutlineIds: selected.map((outline) => outline.id), fullOutlineCount: full.length,
      enableInteractiveWhiteboard: false,
      testLesson: { sectionId: 'section-1', sectionTitle: '旧小节名1',
        sceneOutlineIds: selected.map((outline) => outline.id), durationSeconds: 900 } };
    course.content.designWorkspaceRevision = { schemaVersion: 1, revision: 2,
      updatedAt: '2026-11-08', sections: {}, pendingUpdates: [] };
    return { full, selected };
  }

  it('invalidates saved material selection when the teacher changes the knowledge responsibility', async () => {
    const point = course.content.knowledgePoints[0]!;
    point.teachingSelection = { schemaVersion: 1, purpose: '解释原范围', status: 'selected',
      excerptRefs: [{ evidenceItemId: 'e', sourceBlockId: 'b', excerptId: 'whole' }] };
    const response = await PATCH(new Request('http://localhost/api/courses/course-1/design-workspace', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'save', section: 'knowledge', expectedVersion: 10,
        data: { knowledgePoints: [{ ...point, description: '扩大到新的比较与应用范围' }],
          knowledgeGraph: { nodes: [{ id: point.id, label: point.name }], edges: [] } } }),
    }), { params: Promise.resolve({ courseId: course.id }) });
    expect(response.status).toBe(200);
    expect(course.content.knowledgePoints[0]!.description).toBe('扩大到新的比较与应用范围');
    expect(course.content.knowledgePoints[0]!.teachingSelection?.status).toBe('unresolved');
    expect(course.content.knowledgePoints[0]!.teachingSelection?.purpose).toBe('解释原范围');
  });

  it('queues one licensed simulation after the selected page, without editing the existing classroom', async () => {
    const { selected } = testLessonCourse();
    const anchor = selected.find(page => page.type === 'slide')!;
    const source = { requirement: '原课程', generationModelString: 'test:model', generationMode: 'standard', enableTTS: false };
    mocks.contentJob.mockResolvedValue({ id: 'job', version: 5, status: 'completed', request: source });
    vi.mocked(readClassroom).mockResolvedValue({ id: 'classroom-1', revision: 3,
      scenes: [{ id: 'original', outlineId: anchor.id }] } as never);
    const response = await PATCH(new Request('http://localhost/api/courses/course-1/design-workspace', {
      method: 'PATCH', body: JSON.stringify({ action: 'generate-interactive-supplement', expectedVersion: 10, anchorId: anchor.id }),
    }), { params: Promise.resolve({ courseId: course.id }) });
    expect(response.status).toBe(202);
    expect(contentGenerationJobs.replace).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'job', version: 5, status: 'completed' },
      data: expect.objectContaining({ totalScenes: 1, request: expect.objectContaining({ generationModelString: 'test:model',
        generationMode: 'standard',
        updateTarget: expect.objectContaining({ insertAfterOutlineId: anchor.id, interactiveGenerationPolicy: 'baseline-interactive-v3',
          baseClassroomRevision: 3, affectedOutlineIds: [expect.stringMatching(/^explore-/)] }) }) }) }));
    expect(updatePersistedClassroomForEditing).not.toHaveBeenCalled();
  });

  it.each([true, false])('adopts a single simulation only with complete narration (voiced=%s)', async voiced => {
    const { selected } = testLessonCourse();
    const anchor = selected.find(page => page.type === 'slide')!;
    const outline = { ...anchor, id: 'explore-page', type: 'interactive' as const, targetDurationSec: 60 };
    const originalIds = selected.map(page => page.id);
    const expectedIds = [...originalIds];
    expectedIds.splice(originalIds.indexOf(anchor.id) + 1, 0, outline.id);
    course.content.designWorkspaceRevision!.candidateUpdates = [{ id: 'candidate', target: 'classroom',
      classroomId: 'candidate-room', baseClassroomId: 'classroom-1', baseClassroomRevision: 3, baseRevision: 2,
      affectedSectionIds: ['section-1'], affectedOutlineIds: [outline.id], generatedAt: '2026-11-25',
      baseSourceFingerprint: fingerprintGenerationValue(anchor), supplementalPage: { after: anchor.id, outline } }];
    const base = { id: 'classroom-1', revision: 3, stage: { id: 'classroom-1' },
      scenes: selected.map(page => ({ id: 'old-' + page.id, outlineId: page.id, stageId: 'classroom-1' })) };
    const addition = { id: 'simulation', outlineId: outline.id, content: { type: 'interactive',
      widgetType: 'simulation', html: '<canvas></canvas>' }, actions: [{ type: 'speech', id: 'voice', text: '观察。',
      ...(voiced ? { audioUrl: '/api/openmaic/classroom-media/candidate-room/audio/voice.wav' } : {}) },
      { type: 'speech', id: 'learner-turn', text: '' }] };
    const generated = { id: 'candidate-room', revision: 1, scenes: [addition] };
    vi.mocked(readClassroom).mockImplementation(async id => (id === base.id ? base : generated) as never);
    vi.mocked(updatePersistedClassroomForEditing).mockResolvedValue({ ...generated, revision: 2 } as never);
    const response = await PATCH(new Request('http://localhost/api/courses/course-1/design-workspace', {
      method: 'PATCH', body: JSON.stringify({ action: 'adopt-classroom-candidate', candidateId: 'candidate', expectedVersion: 10 }),
    }), { params: Promise.resolve({ courseId: course.id }) });
    if (!voiced) {
      expect(await response.json()).toMatchObject({ error: 'CANDIDATE_INCOMPLETE' });
      expect(response.status).toBe(409);
      expect(updatePersistedClassroomForEditing).not.toHaveBeenCalled();
      expect(course.aiLearningClassroomId).toBe(base.id);
      return;
    }
    expect(response.status).toBe(200);
    expect(course.aiLearningClassroomId).toBe(generated.id);
    expect(course.content._openmaicSceneOutlines!.map(page => page.id)).toEqual(expectedIds);
    expect(course.content.classroomGenerationRun).toMatchObject({ generatedOutlineIds: expectedIds,
      fullOutlineCount: 51, testLesson: { sceneOutlineIds: expectedIds, durationSeconds: 960 } });
    const merged = vi.mocked(updatePersistedClassroomForEditing).mock.calls[0]![1].scenes!;
    expect(merged.map(scene => scene.outlineId)).toEqual(expectedIds);
    expect(merged.find(scene => scene.outlineId === outline.id)).toMatchObject(addition);
    expect(merged.filter(scene => scene.outlineId !== outline.id).map(scene => scene.id)).toEqual(base.scenes.map(scene => scene.id));
  });

  it('queues the adopted section with its original budget while retiring copied experimental pins', async () => {
    const { selected } = testLessonCourse();
    const previous = { requirement: '原要求', generationModelString: 'provider:original-model',
      generationPolicyVersion: 'course-first-pass-v63-goal-led-instructional-design',
      inputEncodingPolicy: 'lossless-records-v1', generationSchedulingVersion: 'dependency-ready-v1',
      outputBudgetPolicy: 'course-output-budget-v2', resourcePipelineVersion: 'section-resource-pipeline-v1',
      resourcePackageIdentity: { id: 'confirmed-package', revision: 2 }, enableInteractiveWhiteboard: false };
    mocks.contentJob.mockResolvedValue({ id: 'content-job', version: 74, status: 'completed', request: previous });
    vi.mocked(readClassroom).mockResolvedValue({ id: 'classroom-1', revision: 3, scenes: [] } as never);
    const original = structuredClone(course);
    const response = await PATCH(new Request('http://localhost/api/courses/course-1/design-workspace', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'generate-classroom-candidate', expectedVersion: 10, sectionIds: ['section-1'] }),
    }), { params: Promise.resolve({ courseId: course.id }) });
    expect(response.status).toBe(202);
    expect(contentGenerationJobs.replace).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'content-job', version: 74, status: 'completed' },
      data: expect.objectContaining({ totalScenes: 7, request: expect.objectContaining({
        generationScope: 'test-lesson', fullSceneCount: 50, testLesson: original.content.classroomGenerationRun!.testLesson,
        generationModelString: previous.generationModelString, outputBudgetPolicy: previous.outputBudgetPolicy,
        generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION,
        resourcePipelineVersion: previous.resourcePipelineVersion, resourcePackageIdentity: previous.resourcePackageIdentity,
        enableInteractiveWhiteboard: false, authoringRequestId: expect.any(String), sceneOutlines: selected,
        updateTarget: { baseDesignRevision: 2, baseClassroomId: 'classroom-1', baseClassroomRevision: 3,
          baseBlueprintFingerprint: fingerprintGenerationValue(original.content.teachingBlueprint),
          affectedSectionIds: ['section-1'], affectedOutlineIds: selected.map((outline) => outline.id) },
      }) }),
    }));
    const queued = vi.mocked(contentGenerationJobs.replace).mock.lastCall?.[0]?.data?.request;
    expect(JSON.stringify(queued)).not.toMatch(/inputEncodingPolicy|generationSchedulingVersion/);
    expect(previous.inputEncodingPolicy).toBe('lossless-records-v1');
    expect(previous.generationSchedulingVersion).toBe('dependency-ready-v1');
    expect(course).toEqual(original);
    expect(updatePersistedClassroomForEditing).not.toHaveBeenCalled();
  });

  it('rejects a candidate request outside the selected test section before replacing a job', async () => {
    testLessonCourse();
    const response = await PATCH(new Request('http://localhost/api/courses/course-1/design-workspace', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'generate-classroom-candidate', expectedVersion: 10, sectionIds: ['section-2'] }),
    }), { params: Promise.resolve({ courseId: course.id }) });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'TEST_LESSON_SCOPE_CONFLICT' });
    expect(contentGenerationJobs.replace).not.toHaveBeenCalled();
  });

  it.each(['test-lesson', 'full-course'] as const)('adopts a candidate while retaining the %s run boundary', async (scope) => {
    const { full, selected } = testLessonCourse();
    if (scope === 'full-course') {
      course.content._openmaicSceneOutlines = full;
      course.content.classroomGenerationRun = { scope, status: 'completed', fullOutlineCount: full.length,
        generatedOutlineIds: full.map((outline) => outline.id) };
    }
    const run = structuredClone(course.content.classroomGenerationRun!);
    const candidate = { id: 'candidate', target: 'classroom' as const, classroomId: 'candidate-room',
      baseClassroomId: 'classroom-1', baseClassroomRevision: 3, baseRevision: 2,
      affectedSectionIds: ['section-1'], affectedOutlineIds: selected.map((outline) => outline.id), generatedAt: '2026-11-08' };
    course.content.designWorkspaceRevision!.candidateUpdates = [candidate];
    course.content.courseMindMap = { schemaVersion: 1, sourceFingerprint: 'old-lecture-source', bindingFingerprint: '',
      rootId: 'old', nodes: [{ id: 'old', label: '旧讲授', knowledgePointIds: [] }], relations: [], bindings: [], diagnostics: [] };
    const base = { id: 'classroom-1', revision: 3, stage: { id: 'classroom-1', name: '教师确认的课堂配置' },
      scenes: (scope === 'full-course' ? full : selected)
        .map((outline) => ({ id: `old-${outline.id}`, outlineId: outline.id, stageId: 'classroom-1',
          actions: [{ id: 'manual-action', type: 'laser' },
            { id: 'old-audio', type: 'speech', audioUrl: '/api/openmaic/classroom-media/classroom-1/audio/old.wav' }] })) };
    const generated = { id: 'candidate-room', revision: 1, stage: { id: 'candidate-room', name: '生成的临时配置' },
      scenes: selected.map((outline) => ({ id: `new-${outline.id}`, outlineId: outline.id, stageId: 'candidate-room',
        actions: [{ id: 'new-audio', type: 'speech', audioUrl: '/api/openmaic/classroom-media/candidate-room/audio/new.wav' }] })) };
    const originalBase = structuredClone(base);
    vi.mocked(readClassroom).mockImplementation(async (id) => (id === base.id ? base : generated) as never);
    vi.mocked(updatePersistedClassroomForEditing).mockResolvedValue({ ...generated, revision: 2 } as never);
    const response = await PATCH(new Request('http://localhost/api/courses/course-1/design-workspace', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'adopt-classroom-candidate', expectedVersion: 10, candidateId: 'candidate' }),
    }), { params: Promise.resolve({ courseId: course.id }) });
    expect(response.status).toBe(200);
    expect(course.content.classroomGenerationRun).toMatchObject({ ...run,
      generatedOutlineIds: (scope === 'full-course' ? full : selected).map((outline) => outline.id) });
    expect(course.content._openmaicScenesCount).toBe(scope === 'full-course' ? 50 : 7);
    expect(course.aiLearningClassroomId).toBe('candidate-room');
    expect(course.content.courseMindMap).toBeUndefined();
    const scenes = (scope === 'full-course' ? [...generated.scenes, ...base.scenes.slice(selected.length)] : generated.scenes)
      .map((scene) => ({ ...scene, stageId: 'candidate-room' }));
    const stage = { ...base.stage, id: 'candidate-room' };
    expect(updatePersistedClassroomForEditing).toHaveBeenCalledWith('candidate-room', { stage, scenes }, 1);
    expect(mocks.audit).toHaveBeenCalledWith(course.id, expect.objectContaining({
      classroom: expect.objectContaining({ id: 'candidate-room', stage, scenes }),
    }));
    expect(base).toEqual(originalBase);
  });

  it('rejects a candidate from another section even when its base revision matches', async () => {
    testLessonCourse();
    course.content.designWorkspaceRevision!.candidateUpdates = [{ id: 'candidate', target: 'classroom',
      classroomId: 'candidate-room', baseClassroomId: 'classroom-1', baseRevision: 2,
      affectedSectionIds: ['section-2'], affectedOutlineIds: ['page-2-1'], generatedAt: '2026-11-08' }];
    const response = await PATCH(new Request('http://localhost/api/courses/course-1/design-workspace', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'adopt-classroom-candidate', expectedVersion: 10, candidateId: 'candidate' }),
    }), { params: Promise.resolve({ courseId: course.id }) });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'TEST_LESSON_SCOPE_CONFLICT' });
    expect(updatePersistedClassroomForEditing).not.toHaveBeenCalled();
    expect(mocks.updateCourse).not.toHaveBeenCalled();
  });

  it('saves the full blueprint while preserving the selected eight-page test projection and existing classroom resources', async () => {
    course.content.teachingBlueprint = fullSpokenBlueprint();
    const full = teachingBlueprintToOutlines(course.content.teachingBlueprint, '中文');
    const selected = full.filter(outline => outline.lectureSectionId === 'section-2');
    expect(full).toHaveLength(50);
    expect(selected).toHaveLength(8);
    course.content._openmaicSceneOutlines = selected;
    course.content._openmaicScenesCount = 8;
    course.content.moduleTimingPlan = buildNewSystemTimingPlan(105);
    course.content.classroomGenerationRun = { scope: 'test-lesson', status: 'completed', generatedAt: '2026-11-08T02:00:00.000Z',
      generatedOutlineIds: selected.map(outline => outline.id), fullOutlineCount: 50,
      enableInteractiveWhiteboard: false, teachingAnimationPolicy: 'teaching-animation-v5',
      testLesson: { sectionId: 'section-2', sectionTitle: '旧小节名2', sceneOutlineIds: selected.map(outline => outline.id), durationSeconds: 1020 } };
    const original = structuredClone(course), edited = structuredClone(course.content.teachingBlueprint);
    edited.sections.forEach((section, index) => { section.title = `知识主题${index + 1}`; });
    const response = await PATCH(new Request('http://localhost/api/courses/course-1/design-workspace', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'save', section: 'blueprint', expectedVersion: 10, data: edited }),
    }), { params: Promise.resolve({ courseId: course.id }) });
    expect(response.status).toBe(200);
    expect(course.content.teachingBlueprint!.sections.map(section => section.title)).toEqual(edited.sections.map(section => section.title));
    expect(course.content._openmaicSceneOutlines).toHaveLength(8);
    expect(course.content._openmaicSceneOutlines!.every(outline => outline.lectureSectionId === 'section-2')).toBe(true);
    expect(course.content._openmaicSceneOutlines!.map(outline => outline.id)).toEqual(selected.map(outline => outline.id));
    expect(course.content._openmaicScenesCount).toBe(8);
    expect(course.content.lessonOutline).toHaveLength(8);
    expect(course.content.knowledgeLectureSections).toHaveLength(1);
    expect(course.content.knowledgeLectureSections![0]).toMatchObject({ id: 'section-2', title: '知识主题2' });
    expect(course.content.classroomGenerationRun).toEqual({ ...original.content.classroomGenerationRun,
      fullOutlineCount: 50, testLesson: { ...original.content.classroomGenerationRun!.testLesson!, sectionTitle: '知识主题2',
        sceneOutlineIds: selected.map(outline => outline.id) } });
    expect(course.content.moduleTimingPlan).toEqual(original.content.moduleTimingPlan);
    expect(course.content.knowledgePoints).toEqual(original.content.knowledgePoints);
    expect(course.content.teachingBlueprint!.sections.map(section => section.units)).toEqual(original.content.teachingBlueprint!.sections.map(section => section.units));
    expect(course.aiLearningClassroomId).toBe(original.aiLearningClassroomId);
    expect(course.content._openmaicClassroomId).toBe(original.content._openmaicClassroomId);
    expect(updatePersistedClassroomForEditing).not.toHaveBeenCalled();
    expect(runQueuedCourseGenerationToCompletion).not.toHaveBeenCalled();
  });

  it('retains the full outline projection for a full-course run', async () => {
    course.content.teachingBlueprint = fullSpokenBlueprint();
    const full = teachingBlueprintToOutlines(course.content.teachingBlueprint, '中文');
    course.content.classroomGenerationRun = { scope: 'full-course', status: 'completed',
      generatedOutlineIds: full.map(outline => outline.id), fullOutlineCount: 49, generatedAt: '2026-11-08T02:00:00.000Z' };
    const response = await PATCH(new Request('http://localhost/api/courses/course-1/design-workspace', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'save', section: 'blueprint', expectedVersion: 10, data: course.content.teachingBlueprint }),
    }), { params: Promise.resolve({ courseId: course.id }) });
    expect(response.status).toBe(200);
    expect(course.content._openmaicSceneOutlines).toHaveLength(50);
    expect(course.content.lessonOutline).toHaveLength(50);
    expect(course.content.knowledgeLectureSections).toHaveLength(5);
    expect(course.content.classroomGenerationRun).toMatchObject({ scope: 'full-course', status: 'completed', fullOutlineCount: 50,
      generatedOutlineIds: full.map(outline => outline.id), generatedAt: '2026-11-08T02:00:00.000Z' });
  });

  it.each(['missing', 'unknown', 'empty'] as const)('rejects a test run with %s section identity without broadening its projection', async mode => {
    course.content.teachingBlueprint = fullSpokenBlueprint();
    course.content._openmaicSceneOutlines = teachingBlueprintToOutlines(course.content.teachingBlueprint, '中文')
      .filter(outline => outline.lectureSectionId === 'section-2');
    course.content.classroomGenerationRun = { scope: 'test-lesson', status: 'completed', fullOutlineCount: 50, generatedOutlineIds: [],
      ...(mode === 'missing' ? {} : { testLesson: { sectionId: mode === 'empty' ? '' : 'not-a-section', sectionTitle: '旧小节',
        sceneOutlineIds: course.content._openmaicSceneOutlines.map(outline => outline.id), durationSeconds: 1020 } }) };
    const original = structuredClone(course);
    const response = await PATCH(new Request('http://localhost/api/courses/course-1/design-workspace', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'save', section: 'blueprint', expectedVersion: 10, data: course.content.teachingBlueprint }),
    }), { params: Promise.resolve({ courseId: course.id }) });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'TEST_LESSON_SCOPE_CONFLICT' });
    expect(course).toEqual(original);
    expect(updatePersistedClassroomForEditing).not.toHaveBeenCalled();
    expect(runQueuedCourseGenerationToCompletion).not.toHaveBeenCalled();
  });

  it.each([true, false])("recomputes the content reserve when a teacher edits a marked timing plan (submitted marker: %s)", async (includeMarker) => {
    course.hours = 2.5;
    course.content.moduleTimingPlan = buildNewSystemTimingPlan(60);
    course.content.moduleTimingPlan.allocations[0]!.knowledgePointIds = ["kp-1"];
    const edited = structuredClone(course.content.moduleTimingPlan);
    edited.totalMinutes = 40;
    edited.allocations[0]!.durationMin = 40;
    if (!includeMarker) delete edited.knowledgeLectureContentBudget;
    const response = await PATCH(new Request("http://localhost/api/courses/course-1/design-workspace", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "save", section: "timing", expectedVersion: 10, data: edited }),
    }), { params: Promise.resolve({ courseId: course.id }) });

    expect(response.status).toBe(200);
    expect(course.content.moduleTimingPlan).toMatchObject({ totalMinutes: 40, status: "confirmed", recommendationSource: "teacher",
      knowledgeLectureContentBudget: { totalDurationSec: 2400, contentDurationSec: 1800, studentReserveDurationSec: 600,
        contentRatio: 0.75, policyVersion: "ai-lecture-content-75-percent-v1" } });
    expect(course.content.teachingOutline?.[0]?.durationMin).toBe(40);
  });

  it.each([0, 10, 15])("retains the adopted %s percent reserve after a timing edit", async (percent) => {
    const { knowledgeLectureContentBudget } = await import("@/lib/classroom/knowledge-lecture-budget");
    course.hours = 2.5;
    course.content.moduleTimingPlan = buildNewSystemTimingPlan(60);
    course.content.moduleTimingPlan.knowledgeLectureContentBudget = knowledgeLectureContentBudget(3600, percent);
    course.content.moduleTimingPlan.allocations[0]!.knowledgePointIds = ["kp-1"];
    const edited = structuredClone(course.content.moduleTimingPlan);
    edited.totalMinutes = 40;
    edited.allocations[0]!.durationMin = 40;
    // An incidental client marker cannot replace the adopted reserve.
    edited.knowledgeLectureContentBudget = knowledgeLectureContentBudget(3600, percent === 0 ? 15 : 0);
    const response = await PATCH(new Request("http://localhost/api/courses/course-1/design-workspace", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "save", section: "timing", expectedVersion: 10, data: edited }),
    }), { params: Promise.resolve({ courseId: course.id }) });
    expect(response.status).toBe(200);
    expect(course.content.moduleTimingPlan.knowledgeLectureContentBudget).toEqual(knowledgeLectureContentBudget(2400, percent));
  });

  it("preserves a saved timing plan without introducing the new reserve policy during a teacher edit", async () => {
    course.content.moduleTimingPlan = buildNewSystemTimingPlan(30);
    delete course.content.moduleTimingPlan.knowledgeLectureContentBudget;
    course.content.moduleTimingPlan.allocations[0]!.knowledgePointIds = ["kp-1"];
    const edited = structuredClone(course.content.moduleTimingPlan);
    edited.totalMinutes = 20;
    edited.allocations[0]!.durationMin = 20;
    const response = await PATCH(new Request("http://localhost/api/courses/course-1/design-workspace", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "save", section: "timing", expectedVersion: 10, data: edited }),
    }), { params: Promise.resolve({ courseId: course.id }) });

    expect(response.status).toBe(200);
    expect(course.content.moduleTimingPlan?.totalMinutes).toBe(20);
    expect(course.content.moduleTimingPlan?.knowledgeLectureContentBudget).toBeUndefined();
    expect(course.content.teachingOutline?.[0]?.durationMin).toBe(20);
  });

  it("saves configurable optional-stage edits without invalidating the generated lecture", async () => {
    const plan: CourseStagePlan = { schemaVersion: 2, source: "resource-package", stageMode: "configurable", totalMinutes: 135,
      lessonCount: null, minutesPerLesson: null, evaluationCriteria: "", reflectionQuestions: [],
      stages: emptyResourcePackageDraft().stages.map((stage) => ({ ...stage, enabled: stage.key === "ai-learning", durationMin: stage.key === "ai-learning" ? 60 : null })) };
    course.hours = 2.25;
    course.content.stagePlan = structuredClone(plan);
    plan.stages.find((stage) => stage.key === "make")!.enabled = true;
    plan.stages.find((stage) => stage.key === "make")!.requirements = "教师补充的实践任务";
    const response = await PATCH(new Request("http://localhost/api/courses/course-1/design-workspace", { method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "save", section: "stage-plan", expectedVersion: 10, data: plan }),
    }), { params: Promise.resolve({ courseId: "course-1" }) });
    expect(response.status).toBe(200);
    expect(course.content.stagePlan?.stages).toHaveLength(5);
    expect(course.stages.map((stage) => stage.key)).toEqual(["ai-learning", "make"]);
    expect(course.aiLearningClassroomId).toBe("classroom-1");
    expect(course.content.designWorkspaceRevision?.pendingUpdates).toEqual([]);
    expect(runQueuedCourseGenerationToCompletion).not.toHaveBeenCalled();
  });

  it("saves the selected stage order, including a plan with no AI lecture", async () => {
    const draft = emptyResourcePackageDraft();
    const stagePlan: CourseStagePlan = {
      schemaVersion: 2, source: "resource-package", stageMode: "explicit", totalMinutes: 60,
      lessonCount: null, minutesPerLesson: null, evaluationCriteria: "", reflectionQuestions: [],
      stages: ["make", "launch"].map((key) => ({
        ...draft.stages.find((stage) => stage.key === key)!, durationMin: 30,
        requirements: "", outputs: "", teacherActions: "", aiActions: "",
      })),
    };
    course.content.resourcePackage = {
      schemaVersion: 2, id: "package-1", revision: 1,
      source: { id: "source-1", fileName: "教学.zip", url: "/api/uploads/source-1" }, documents: {}, draft,
    };
    const response = await PATCH(new Request("http://localhost/api/courses/course-1/design-workspace", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "save", section: "stage-plan", expectedVersion: 10, data: stagePlan }),
    }), { params: Promise.resolve({ courseId: course.id }) });
    expect(response.status).toBe(200);
    expect(course.content.stagePlan).toEqual(stagePlan);
    expect(course.stages.map((stage) => stage.key)).toEqual(["make", "launch"]);
    expect(course.currentStageIndex).toBe(1);
    expect(course.content.resourcePackage?.draft.stageMode).toBe("explicit");
    expect(course.content.resourcePackage?.draft.stages.map((stage) => stage.key)).toEqual(["make", "launch"]);
    expect(runQueuedCourseGenerationToCompletion).not.toHaveBeenCalled();
  });

  it.each(["unknown", "duplicate", "duration", "default-subset"])("rejects an invalid selected stage plan (%s)", async (change) => {
    const stage = { ...emptyResourcePackageDraft().stages[0]!, durationMin: 30 };
    const stagePlan = {
      schemaVersion: 2, source: "resource-package", stageMode: "explicit", totalMinutes: 30,
      lessonCount: null, minutesPerLesson: null, evaluationCriteria: "", reflectionQuestions: [], stages: [stage],
    };
    if (change === "unknown") Object.assign(stage, { key: "teacher-review" });
    if (change === "duplicate") { stagePlan.stages.push({ ...stage }); stagePlan.totalMinutes = 60; }
    if (change === "duration") stagePlan.totalMinutes = 31;
    if (change === "default-subset") stagePlan.stageMode = "default";
    const response = await PATCH(new Request("http://localhost/api/courses/course-1/design-workspace", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "save", section: "stage-plan", expectedVersion: 10, data: stagePlan }),
    }), { params: Promise.resolve({ courseId: course.id }) });
    expect(response.status).toBe(400);
    expect(course.version).toBe(10);
    expect(course.content.stagePlan).toBeUndefined();
  });

  it("reads only supplemental input metadata from a failed task without writing or starting generation", async () => {
    const packageFileId = "123e4567-e89b-42d3-a456-426614174000";
    const referenceId = "123e4567-e89b-42d3-a456-426614174001";
    const source = { id: "package-current", revision: 3, documents: { knowledge: { id: packageFileId } } };
    course.content.resourcePackage = source as NonNullable<Course["content"]["resourcePackage"]>;
    mocks.designJob.mockResolvedValue({ status: "failed", step: "knowledge", message: "失败草稿", progress: 5,
      request: { resourcePackage: { ...source, draft: { confidential: "资料正文" } }, teacherBrief: "保留本地案例。", options: { provider: "private" }, referenceMaterials: [
        { id: packageFileId, fileName: "knowledge.docx", content: "包内正文" },
        { id: `${packageFileId}:part-1`, fileName: "knowledge-part.docx", content: "包内分片正文" },
        { id: referenceId, fileName: "补充案例.pdf", mimeType: "application/pdf", content: "私有资料全文", storageKey: "private-key" },
        { id: referenceId, fileName: "重复文件.pdf", content: "私有正文" },
      ] } });
    const response = await GET(new Request("http://localhost/api/courses/course-1/design-workspace"), { params: Promise.resolve({ courseId: course.id }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const payload = await response.json();
    expect(payload.generationInput).toEqual({ sourceStatus: "current", resourcePackageId: source.id, resourcePackageRevision: 3,
      taskStatus: "failed", teacherBrief: "保留本地案例。", referenceMaterials: [{ id: referenceId, fileName: "补充案例.pdf", mimeType: "application/pdf" }] });
    expect(JSON.stringify(payload.generationInput)).not.toMatch(/content|storageKey|options|私有资料全文|资料正文/);
    expect(payload.jobs.design.error).toBe('课程生成异常中断，已保存当前进度，请联系管理员处理。');
    expect(JSON.stringify(payload.jobs)).not.toMatch(/PRIVATE_DIAGNOSTIC|失败草稿/);
    expect(mocks.updateCourse).not.toHaveBeenCalled();
    expect(runQueuedCourseGenerationToCompletion).not.toHaveBeenCalled();
  });

  it.each(["different-package", "different-revision", "missing-source"])("does not present inputs from %s as current course materials", async (mismatch) => {
    course.content.resourcePackage = { id: "package-current", revision: 3 } as NonNullable<Course["content"]["resourcePackage"]>;
    mocks.designJob.mockResolvedValue({ status: "completed", step: "completed", message: "已完成", progress: 100,
      request: { resourcePackage: mismatch === "missing-source" ? undefined : { id: mismatch === "different-package" ? "package-old" : "package-current", revision: mismatch === "different-revision" ? 2 : 3 },
        teacherBrief: "另一版课程的要求", referenceMaterials: [{ id: "123e4567-e89b-42d3-a456-426614174001", fileName: "旧版资料.pdf" }] } });
    const response = await GET(new Request("http://localhost/api/courses/course-1/design-workspace"), { params: Promise.resolve({ courseId: course.id }) });
    expect((await response.json()).generationInput).toMatchObject({ sourceStatus: mismatch === "missing-source" ? "unavailable" : "stale", teacherBrief: "", referenceMaterials: [] });
    expect(mocks.updateCourse).not.toHaveBeenCalled();
  });

  it.each([403, 409])("retains the existing permission and archive guard before reading supplemental files (%s)", async (status) => {
    mocks.authorize.mockResolvedValue(Response.json({ error: "ACCESS_DENIED" }, { status }));
    const response = await GET(new Request("http://localhost/api/courses/course-1/design-workspace"), { params: Promise.resolve({ courseId: course.id }) });
    expect(response.status).toBe(status);
    expect(mocks.load).not.toHaveBeenCalled();
    expect(mocks.designJob).not.toHaveBeenCalled();
  });

  it.each([false, true])("saves independent textbook lists with a retained diagnostic for a missing adopted item (missing=%s)", async (missing) => {
    const figureLabels = ["图流程甲", "图流程乙", "图流程丙", "图流程丁", "图流程戊", "图流程己"];
    const sourceLabels = ["正文步骤甲", "正文步骤乙", "正文步骤丙", "正文步骤丁", "正文步骤戊"];
    const visible = [`图流程有6个环节：${figureLabels.join("、")}`, `正文流程有5个环节：${(missing ? sourceLabels.slice(0, -1) : sourceLabels).join("、")}`];
    course.content.courseEvidence = { items: [{ id: "e-source", content: "正文流程", source: { sectionPath: ["操作步骤"] },
      sourceSequences: [{ anchorSourceBlockId: "source-first", kind: "ordered-steps",
        steps: sourceLabels.map((label, index) => ({ label, sourceBlockId: `source-${index}` })) }] }], mappings: [] } as unknown as NonNullable<Course["content"]["courseEvidence"]>;
    course.content.knowledgePoints[0]!.evidenceItemIds = ["e-source"];
    const figure: CourseTextbookFigureResource = {
      id: "figure-resource", figureId: "figure-id", assetId: "figure-asset", src: "/api/uploads/figure-asset",
      status: "available", relation: "direct", required: true, pageNumber: 1, evidenceItemIds: [],
      knowledgePointIds: ["kp-1"], sourceTitle: "教材",
      orderedSteps: figureLabels.map((label, index) => ({ label, sourceBlockId: `figure-${index}` })),
    };
    mocks.figures.mockResolvedValue([figure]);
    const blueprint: TeachingBlueprint = {
      schemaVersion: 3, inputFingerprint: "accepted", assessmentMode: "adaptive", createdAt: "2026-09-30",
      budget: { totalDurationSec: 600, teachingDurationSec: 480, learnerActivityDurationSec: 0, assessmentDurationSec: 120, teachingRatio: 0.8, assessmentRatio: 0.2 },
      sections: [{ id: "section-1", title: "两类流程", order: 0, knowledgePointIds: ["kp-1"],
        learningObjective: "分别说明两类流程", assessmentFocus: ["分别说明两类流程"],
        sharedContext: { learningPurpose: "分别说明流程", caseId: "", caseFacts: [], stableTerms: [], fixedWording: [], conceptBoundaries: [] },
        understandingCriteria: { goals: ["分别说明流程"], answerEssentials: ["各自步骤完整"], misconceptions: ["混合数量"], supportingUnitIds: ["unit-1"] },
        teachingDurationSec: 480, learnerActivityDurationSec: 0, assessmentDurationSec: 120,
        units: [{ id: "unit-1", title: "两类流程", knowledgePointIds: ["kp-1"], learningOutcome: "分别说明流程",
          explanation: visible.join("。"), mechanism: "两类流程各有独立步骤。", workedExample: "分别执行两类流程。",
          conditions: [], misconceptions: [], sourceKind: "course-source", evidenceQuotes: [] }],
        pages: [{ id: "page-1", title: "两类流程", type: "slide", unitIds: ["unit-1"], knowledgePointIds: ["kp-1"],
          description: visible.join("。"), keyPoints: visible, teachingObjective: "分别说明两类流程" }],
      }],
    };
    const response = await PATCH(new Request("http://localhost/api/courses/course-1/design-workspace", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "save", section: "blueprint", expectedVersion: 10, data: blueprint }),
    }), { params: Promise.resolve({ courseId: "course-1" }) });
    expect(response.status).toBe(200);
    if (missing) expect(course.content.teachingBlueprint?.qualityDiagnostics?.join('\n')).toContain("正文步骤戊");
    expect(course.content.teachingBlueprint?.sections[0]?.pages[0]?.keyPoints).toEqual(visible);
  });

  it.each([
    [false, 'progressive-explanation-v1'], [true, 'progressive-explanation-v2'], [false, 'progressive-explanation-v3'], [true, 'progressive-explanation-v4'],
  ] as const)('round-trips native page duties and the adopted lecture policy (stale=%s, policy=%s)', async (staleProjection, policy) => {
    course.content.teachingBlueprint = spokenBlueprint();
    course.content.teachingBlueprint.sections[0]!.pptPlanningVersion = PPT_PAGE_PLANNING_VERSION;
    course.content.teachingBlueprint.sections[0]!.sectionLecturePolicy = policy;
    delete course.content.teachingBlueprint.sections[0]!.pages[0]!.presentationItems;
    const nodes = structuredClone(course.content.teachingBlueprint.sections[0]!.units);
    for (let round = 0; round < 2; round++) {
      const edited = structuredClone(course.content.teachingBlueprint);
      const page = edited.sections[0]!.pages[0]!;
      page.description = `第${round + 1}次编辑：定义和案例共同说明过程`;
      page.keyPoints = ['共同认识', '成立条件与观察依据'];
      if (staleProjection) page.presentationItems = [{ text: '过时投影不能覆盖职责', role: 'key-point', nodeIds: ['node-1'] }];
      const response = await PATCH(new Request('http://localhost/api/courses/course-1/design-workspace', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save', section: 'blueprint', expectedVersion: course.version, data: edited }),
      }), { params: Promise.resolve({ courseId: 'course-1' }) });
      expect(response.status).toBe(200);
      const saved = course.content.teachingBlueprint.sections[0]!;
      expect(saved.pptPlanningVersion).toBe(PPT_PAGE_PLANNING_VERSION);
      expect(saved.pages[0]!).toMatchObject({ description: page.description, keyPoints: page.keyPoints });
      expect(saved.pages[0]!.presentationItems).toBeUndefined();
      expect(saved.units).toEqual(nodes);
      expect(course.content._openmaicSceneOutlines?.[0]).toMatchObject({ description: page.description,
        keyPoints: page.keyPoints, teachingBrief: { pptPlanningVersion: PPT_PAGE_PLANNING_VERSION, sectionLecturePolicy: policy } });
      const quiz = course.content._openmaicSceneOutlines?.find(outline => outline.type === 'quiz');
      expect(quiz).toBeDefined();
      expect(quiz?.teachingBrief?.sectionLecturePolicy).toBe(policy === 'progressive-explanation-v1' ? undefined : policy);
      expect(bindTeachingManuscript(course.content._openmaicSceneOutlines![0]! as SceneOutline,
        teachingManuscripts(course.content.teachingBlueprint)).segments[0]?.text).toBe('原始讲稿。');
    }
  });

  it.each(['remove', 'change', 'upgrade', 'upgrade-lecture'] as const)('rejects a client-side native planning contract %s', async (change) => {
    course.content.teachingBlueprint = spokenBlueprint();
    if (change !== 'upgrade') course.content.teachingBlueprint.sections[0]!.pptPlanningVersion = PPT_PAGE_PLANNING_VERSION;
    const original = structuredClone(course.content.teachingBlueprint);
    const edited = structuredClone(original);
    if (change === 'remove') delete edited.sections[0]!.pptPlanningVersion;
    else if (change === 'upgrade') edited.sections[0]!.pptPlanningVersion = PPT_PAGE_PLANNING_VERSION;
    else if (change === 'upgrade-lecture') edited.sections[0]!.sectionLecturePolicy = 'progressive-explanation-v1';
    else Object.assign(edited.sections[0]!, { pptPlanningVersion: 'different-policy' });
    const response = await PATCH(new Request('http://localhost/api/courses/course-1/design-workspace', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'save', section: 'blueprint', expectedVersion: course.version, data: edited }),
    }), { params: Promise.resolve({ courseId: 'course-1' }) });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'BLUEPRINT_SOURCE_CONFLICT' });
    expect(course.content.teachingBlueprint).toEqual(original);
  });

  it.each(['unchanged', 'reordered', 'concept-edited', 'edited', 'deleted'] as const)(
    'reconciles protected material when saving the blueprint (%s)', async change => {
      const saved = spokenBlueprint(), section = saved.sections[0]!, page = section.pages[0]!;
      section.pptPlanningVersion = PPT_PAGE_PLANNING_VERSION;
      const material = { kind: 'statement' as const, text: '比较时保持设备状态相同。' };
      const concept = { kind: 'statement' as const, text: '观察条件与结果的关系。' };
      page.displayGroups = [material, concept];
      page.teachingMaterialDisplayGroups = [material];
      course.content.teachingBlueprint = saved;
      const edited = structuredClone(saved), target = edited.sections[0]!.pages[0]!;
      if (change === 'reordered') target.displayGroups = [concept, material];
      if (change === 'concept-edited') target.displayGroups = [material, { ...concept, text: '教师调整概念讲解。' }];
      if (change === 'edited') {
        target.displayGroups = [{ ...material, text: '教师修改后的设备状态。' }, concept];
        // Client-provided replacement markers cannot inherit saved protection.
        target.teachingMaterialDisplayGroups = [target.displayGroups[0]!];
      }
      if (change === 'deleted') target.displayGroups = [concept];
      const response = await PATCH(new Request('http://localhost/api/courses/course-1/design-workspace', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'save', section: 'blueprint', expectedVersion: 10, data: edited }),
      }), { params: Promise.resolve({ courseId: course.id }) });
      expect(response.status).toBe(200);
      const result = course.content.teachingBlueprint!, resultPage = result.sections[0]!.pages[0]!;
      expect(resultPage.displayGroups).toEqual(target.displayGroups);
      expect(resultPage.teachingMaterialDisplayGroups).toEqual(change === 'edited' || change === 'deleted' ? undefined : [material]);
      expect(result.qualityDiagnostics?.some(item => item.includes('原材料保护已失效')) ?? false)
        .toBe(change === 'edited' || change === 'deleted');
      expect(course.content._openmaicSceneOutlines?.[0]?.teachingMaterialDisplayGroups)
        .toEqual(resultPage.teachingMaterialDisplayGroups);
      expect(runQueuedCourseGenerationToCompletion).not.toHaveBeenCalled();
    });

  it("saves the teacher's canonical lecture and independently derives display points", async () => {
    course.content.teachingBlueprint = spokenBlueprint();
    const edited = structuredClone(course.content.teachingBlueprint);
    edited.sections[0]!.units[0]!.explanationNodes![0]!.content = "教师说明：在这些条件下，先观察，再比较结果。";
    edited.sections[0]!.pages[0]!.presentationItems![0]!.text = "先观察，再比较";
    const response = await PATCH(new Request("http://localhost/api/courses/course-1/design-workspace", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "save", section: "blueprint", expectedVersion: 10, data: edited }),
    }), { params: Promise.resolve({ courseId: "course-1" }) });
    expect(response.status).toBe(200);
    expect(course.content.teachingBlueprint?.sections[0]?.units[0]?.explanationNodes?.[0]?.content)
      .toBe("教师说明：在这些条件下，先观察，再比较结果。");
    expect(course.content.teachingBlueprint?.sections[0]?.pages[0]?.keyPoints).toEqual(["先观察，再比较"]);
    expect(course.content._openmaicSceneOutlines?.[0]?.keyPoints).toEqual(["先观察，再比较"]);
    expect(course.content._openmaicSceneOutlines?.[0]?.teachingBrief?.manuscript).toMatchObject({ segmentIds: ["node-1"] });
    expect(bindTeachingManuscript(course.content._openmaicSceneOutlines![0]! as SceneOutline, teachingManuscripts(course.content.teachingBlueprint)).segments[0]?.text)
      .toBe("教师说明：在这些条件下，先观察，再比较结果。");
    expect(course.aiLearningClassroomId).toBe("classroom-1");
  });

  it.each(["source", "mode", "identity", "empty", "unassigned", "duplicate"] as const)("rejects invalid spoken edits (%s) without replacing the saved lecture", async (change) => {
    course.content.teachingBlueprint = spokenBlueprint();
    const edited = structuredClone(course.content.teachingBlueprint);
    const section = edited.sections[0]!;
    const node = section.units[0]!.explanationNodes![0]!;
    if (change === "source") node.provenance = "constructed";
    if (change === "mode") delete section.contentMode;
    if (change === "identity") node.id = "forged-node";
    if (change === "empty") node.content = " ";
    if (change === "unassigned") section.pages[0]!.introducesNodeIds = [];
    if (change === "duplicate") section.pages[0]!.introducesNodeIds = [node.id, node.id];
    const response = await PATCH(new Request("http://localhost/api/courses/course-1/design-workspace", {
      method: "PATCH", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "save", section: "blueprint", expectedVersion: 10, data: edited }),
    }), { params: Promise.resolve({ courseId: "course-1" }) });
    expect(response.status).toBe(change === "source" || change === "mode" ? 409 : 400);
    expect(course.content.teachingBlueprint).toEqual(spokenBlueprint());
  });

  it("saves teacher edits as a draft while preserving generated classroom data", async () => {
    const response = await PATCH(new Request("http://localhost/api/courses/course-1/design-workspace", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "save",
        section: "materials",
        expectedVersion: 10,
        data: {
          name: "更新课程",
          subject: "科学",
          grade: "七年级",
          hours: 1,
          summary: "简介",
          drivingQuestion: "为什么？",
          expectedOutcome: "研究报告",
          learningObjectives: ["更新目标"],
        },
      }),
    }), { params: Promise.resolve({ courseId: "course-1" }) });
    expect(response.status).toBe(200);
    expect(course.name).toBe("更新课程");
    expect(course.status).toBe("preparing");
    expect(course.aiLearningClassroomId).toBe("classroom-1");
    expect(course.content.designWorkspaceRevision?.pendingUpdates.some((item) => item.target === "classroom")).toBe(true);
  });

  it.each(['classroom', 'source'])('rejects an animation candidate after a direct %s change without adopting it', async (changed) => {
    course.content._openmaicSceneOutlines = [{ id: 'page', title: '原讲授', type: 'slide' }];
    const fingerprint = animationResourceSourceFingerprint(course, 'page');
    course.content.designWorkspaceRevision = { schemaVersion: 1, revision: 2, updatedAt: '2026-11-04', sections: {}, pendingUpdates: [],
      candidateUpdates: [{ id: 'candidate', target: 'classroom', classroomId: 'candidate-room', baseClassroomId: 'classroom-1',
        baseRevision: 2, baseClassroomRevision: 3, baseSourceFingerprint: fingerprint,
        affectedOutlineIds: ['page'], affectedSectionIds: [], generatedAt: '2026-11-04' }] };
    vi.mocked(readClassroom).mockResolvedValue({ id: 'classroom-1', revision: changed === 'classroom' ? 4 : 3, scenes: [] } as never);
    if (changed === 'source') course.content._openmaicSceneOutlines[0].title = '已修订的讲授范围';
    const response = await PATCH(new Request('http://localhost/api/courses/course-1/design-workspace', { method: 'PATCH',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'adopt-classroom-candidate', candidateId: 'candidate', expectedVersion: 10 }) }),
    { params: Promise.resolve({ courseId: course.id }) });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: 'CANDIDATE_STALE' });
    expect(mocks.updateCourse).not.toHaveBeenCalled(); expect(updatePersistedClassroomForEditing).not.toHaveBeenCalled();
    expect(course.aiLearningClassroomId).toBe('classroom-1');
  });

  it("rejects a stale browser version before applying the edit", async () => {
    const response = await PATCH(new Request("http://localhost/api/courses/course-1/design-workspace", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "confirm-current", target: "classroom", expectedVersion: 9 }),
    }), { params: Promise.resolve({ courseId: "course-1" }) });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "VERSION_CONFLICT" });
  });

  it("requires every write to carry the course version", async () => {
    const response = await PATCH(new Request("http://localhost/api/courses/course-1/design-workspace", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "confirm-current", target: "classroom" }),
    }), { params: Promise.resolve({ courseId: "course-1" }) });
    expect(response.status).toBe(400);
    expect(mocks.updateCourse).not.toHaveBeenCalled();
  });
});
