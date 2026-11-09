import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPblTemplateCourse } from '@/lib/platform/pbl-template';
import type { TeachingBlueprint } from '@/lib/session/types';
import type { CourseDesignGenerationJob } from '@/lib/course-generation/job-storage';
import type { PersistedCourseGenerationRequest } from '@/lib/course-generation/job-runner';
import { fingerprintGenerationValue } from '@/lib/course-generation/page-checkpoints';
import * as checkpoints from '@/lib/course-generation/checkpoint-storage';
import { contentGenerationJobs, designGenerationJobs, resourcePackageJobs } from '@/lib/course-generation/job-storage';
import * as courseStore from '@/lib/session/server-store';
import { promoteTestLessonToFullCourse, type QuickDesignRequest } from './job-runner';
import { teachingBlueprintInputFingerprint, type TeachingBlueprintInput } from './teaching-blueprint';
import { assertRetainedTeachingPrefix, TEST_LESSON_PLAN_STEP, testLessonPlanningSourceFingerprint,
  type TestLessonPlanCheckpoint } from './test-lesson-planning';

const { modelCall } = vi.hoisted(() => ({ modelCall: vi.fn() }));
vi.mock('@/lib/llm/client', () => ({ callLLM: modelCall, parseLLMJson: JSON.parse }));
vi.mock('@/lib/teaching-ai/support-engine', () => ({ generateProjectSkeleton: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  modelCall.mockClear();
});

function completedFirstSection() {
  const course = createPblTemplateCourse('first-section-course');
  const section: TeachingBlueprint['sections'][number] = {
    id: 's1', contentMode: 'spoken', title: '第一节：训练样本', order: 0,
    knowledgePointIds: ['kp-1'], learningObjective: '解释训练样本的作用', assessmentFocus: ['训练样本'],
    sharedContext: { learningPurpose: '解释训练样本的作用', caseId: '', caseFacts: [], stableTerms: [],
      fixedWording: [], conceptBoundaries: [] },
    understandingCriteria: { goals: ['解释训练样本的作用'], answerEssentials: ['说明样本与训练的关系'],
      misconceptions: [], supportingUnitIds: ['unit-1'] },
    teachingDurationSec: 120, learnerActivityDurationSec: 0, assessmentDurationSec: 60,
    units: [{ id: 'unit-1', title: '训练样本', knowledgePointIds: ['kp-1'], learningOutcome: '解释训练样本的作用',
      explanation: '已验收的完整解释', mechanism: '已验收的推理', workedExample: '已验收的校园案例',
      conditions: [], misconceptions: [], sourceKind: 'course-source', evidenceQuotes: [],
      explanationNodes: [{ id: 'node-1', kind: 'concept', content: '保留这一段已经验收的讲稿。',
        knowledgePointIds: ['kp-1'], prerequisiteNodeIds: [], provenance: 'course-source', sourceBindings: [] }] }],
    pages: [{ id: 's1-page', title: '已验收的首节页面', type: 'slide', unitIds: ['unit-1'],
      knowledgePointIds: ['kp-1'], description: '已验收的页面内容', keyPoints: ['训练样本的作用'],
      teachingObjective: '解释训练样本的作用', introducesNodeIds: ['node-1'],
      presentationItems: [{ text: '训练样本的作用', nodeIds: ['node-1'], role: 'key-point' }] }],
  };
  const outlines = [
    { id: 's1-page', title: '已验收的首节页面', type: 'slide' as const, lectureSectionId: 's1', targetDurationSec: 120 },
    { id: 's1-quiz', title: '首节检测', type: 'quiz' as const, lectureSectionId: 's1', targetDurationSec: 60 },
  ];
  const testLesson = { sectionId: 's1', sectionTitle: section.title,
    sceneOutlineIds: outlines.map((outline) => outline.id), durationSeconds: 180 };
  const input: TeachingBlueprintInput = {
    courseTitle: course.name, subject: course.subject, grade: course.grade,
    learningObjectives: course.learningObjectives ?? [], projectContext: '', knowledgePoints: [],
    totalDurationSec: 360, assessmentMode: 'adaptive', generationMode: 'standard',
    generationModelFingerprint: 'original-model-config', sectionPlans: [
      { title: section.title, knowledgePointIds: ['kp-1'], teachingBudgetSec: 120 },
      { title: '第二节：测试样本', knowledgePointIds: ['kp-2'], teachingBudgetSec: 120 },
    ],
  };
  Object.assign(course.content, {
    teachingBlueprint: { schemaVersion: 3, inputFingerprint: teachingBlueprintInputFingerprint(input),
      assessmentMode: 'adaptive', createdAt: '2026-11-08', sections: [section],
      budget: { totalDurationSec: 180, teachingDurationSec: 120, learnerActivityDurationSec: 0,
        assessmentDurationSec: 60, teachingRatio: 2 / 3, assessmentRatio: 1 / 3 } } satisfies TeachingBlueprint,
    _openmaicSceneOutlines: outlines,
    classroomGenerationRun: { scope: 'test-lesson', status: 'completed', fullOutlineCount: 2,
      generatedOutlineIds: outlines.map((outline) => outline.id), testLesson },
  });
  const designRequest: QuickDesignRequest = { courseId: course.id, teacherBrief: '用校园案例讲解',
    generationScope: 'test-lesson', testLessonPlanning: 'first-section-v1', generationModelString: 'original:model',
    generationContractVersion: 3, generationMode: 'standard', assessmentMode: 'adaptive' };
  const contentRequest: PersistedCourseGenerationRequest = { courseId: course.id,
    testLessonPlanning: 'first-section-v1',
    requirement: '只生成已确认首小节', languageDirective: '中文', generationScope: 'test-lesson',
    sceneOutlines: outlines.map((outline, order) => ({ ...outline, description: outline.title, keyPoints: [], order })),
    fullSceneCount: outlines.length, testLesson };
  const designJob = { id: 'first-section-design', courseId: course.id, status: 'completed', version: 7,
    request: designRequest } as unknown as CourseDesignGenerationJob;
  const contentJob = { id: 'first-section-content', courseId: course.id, status: 'completed', version: 12,
    request: contentRequest, result: { id: 'accepted-classroom' } } as unknown as CourseDesignGenerationJob;
  const frozen: TestLessonPlanCheckpoint = { schemaVersion: 1,
    sourceFingerprint: testLessonPlanningSourceFingerprint(course, course.content, designRequest),
    inputFingerprint: teachingBlueprintInputFingerprint(input), modelFingerprint: 'original-model-config',
    input, textbookFigureResources: [] };
  return { course, section, input, designRequest, contentRequest, designJob, contentJob, frozen };
}

function stubPromotion(fixture: ReturnType<typeof completedFirstSection>) {
  let currentDesign = fixture.designJob;
  vi.spyOn(courseStore, 'getCourse').mockResolvedValue(fixture.course);
  vi.spyOn(designGenerationJobs, 'findUnique').mockImplementation(async () => currentDesign);
  vi.spyOn(contentGenerationJobs, 'findUnique').mockResolvedValue(fixture.contentJob);
  vi.spyOn(resourcePackageJobs, 'findUnique').mockResolvedValue(null);
  const load = vi.spyOn(checkpoints, 'loadGenerationCheckpoint').mockResolvedValue(fixture.frozen as never);
  const queue = vi.spyOn(designGenerationJobs, 'updateMany').mockImplementation(async ({ where, data }) => {
    if (where.version !== currentDesign.version || where.status !== currentDesign.status) return { count: 0 };
    currentDesign = { ...currentDesign, ...data, version: currentDesign.version + 1 } as CourseDesignGenerationJob;
    return { count: 1 };
  });
  const saveCourse = vi.spyOn(courseStore, 'updateCourse').mockResolvedValue(undefined as never);
  const replaceContent = vi.spyOn(contentGenerationJobs, 'replace').mockResolvedValue(fixture.contentJob);
  const saveCheckpoint = vi.spyOn(checkpoints, 'saveGenerationCheckpoint').mockResolvedValue(undefined);
  const resetCheckpoints = vi.spyOn(checkpoints, 'resetGenerationCheckpoints').mockResolvedValue(undefined);
  const resetPrepared = vi.spyOn(checkpoints, 'resetPreparedOutlinesCheckpoint').mockResolvedValue(undefined);
  return { load, queue, saveCourse, replaceContent, saveCheckpoint, resetCheckpoints, resetPrepared,
    setDesign(job: CourseDesignGenerationJob) { currentDesign = job; } };
}

describe('bounded first-section promotion', () => {
  it('queues the remaining design from the frozen plan while preserving accepted content and checkpoints', async () => {
    const fixture = completedFirstSection();
    const before = structuredClone(fixture);
    const mocks = stubPromotion(fixture);
    const result = await promoteTestLessonToFullCourse(fixture.course.id);

    expect(result.designJob).toMatchObject({ status: 'queued', step: 'lessonOutline', stepIndex: 2, version: 8,
      reviewStatus: 'unavailable', request: { generationScope: 'full-course', testLessonPlanning: 'first-section-v1',
        testLessonExpansion: { contentJobId: fixture.contentJob.id, contentJobVersion: 12,
          contentRequestFingerprint: fingerprintGenerationValue(fixture.contentRequest) } } });
    expect(mocks.queue).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      where: { id: fixture.designJob.id, status: 'completed', version: 7 },
      data: expect.objectContaining({ executionId: null, executionOwner: null, leaseExpiresAt: null,
        completedAt: null, lastHeartbeatAt: null, retryAt: null, error: null }),
    }));
    expect(mocks.load).toHaveBeenCalledExactlyOnceWith(fixture.designJob.id, TEST_LESSON_PLAN_STEP);
    expect(result.contentJob).toBe(fixture.contentJob);
    expect(fixture).toEqual(before);
    for (const mutation of [mocks.saveCourse, mocks.replaceContent, mocks.saveCheckpoint,
      mocks.resetCheckpoints, mocks.resetPrepared, modelCall]) expect(mutation).not.toHaveBeenCalled();
  });

  it('returns the same queued expansion after a repeated click without another planning read or queue mutation', async () => {
    const fixture = completedFirstSection();
    const mocks = stubPromotion(fixture);
    const first = await promoteTestLessonToFullCourse(fixture.course.id);
    const second = await promoteTestLessonToFullCourse(fixture.course.id);
    expect(second).toEqual(first);
    expect(mocks.queue).toHaveBeenCalledOnce();
    expect(mocks.load).toHaveBeenCalledOnce();
    expect(mocks.replaceContent).not.toHaveBeenCalled();
    expect(modelCall).not.toHaveBeenCalled();
  });

  it('accepts the winner of concurrent promotion clicks and increments the design version once', async () => {
    const fixture = completedFirstSection();
    const mocks = stubPromotion(fixture);
    const [first, second] = await Promise.all([
      promoteTestLessonToFullCourse(fixture.course.id), promoteTestLessonToFullCourse(fixture.course.id),
    ]);
    expect(first).toEqual(second);
    expect(first.designJob.version).toBe(8);
    expect(mocks.queue.mock.results).toHaveLength(2);
    expect(await Promise.all(mocks.queue.mock.results.map((result) => result.value))).toEqual([{ count: 1 }, { count: 0 }]);
    expect(mocks.replaceContent).not.toHaveBeenCalled();
  });

  it('refuses a concurrent design replacement that did not enqueue this expansion', async () => {
    const fixture = completedFirstSection();
    const mocks = stubPromotion(fixture);
    mocks.queue.mockImplementation(async () => {
      mocks.setDesign({ ...fixture.designJob, version: 8, status: 'queued',
        request: { ...fixture.designRequest, generationModelString: 'replacement:model' } as never });
      return { count: 0 };
    });
    await expect(promoteTestLessonToFullCourse(fixture.course.id)).rejects.toMatchObject({
      code: 'TEST_LESSON_CHANGED', status: 409,
    });
    expect(mocks.saveCourse).not.toHaveBeenCalled();
    expect(mocks.replaceContent).not.toHaveBeenCalled();
  });

  it.each(['source', 'model', 'request-version', 'input', 'missing-checkpoint'] as const)
    ('retains the completed trial when %s no longer matches the frozen plan', async (changed) => {
      const fixture = completedFirstSection();
      const mocks = stubPromotion(fixture);
      if (changed === 'source') fixture.course.name = '另一门课程';
      if (changed === 'model') fixture.designRequest.generationModelString = 'replacement:model';
      if (changed === 'request-version') fixture.designRequest.generationContractVersion = 2;
      if (changed === 'input') fixture.frozen.input.sectionPlans = [{ title: '已更改的规划', knowledgePointIds: ['kp-1'] }];
      if (changed === 'missing-checkpoint') mocks.load.mockResolvedValue(null);

      await expect(promoteTestLessonToFullCourse(fixture.course.id)).rejects.toMatchObject({
        code: 'TEST_LESSON_PLAN_CHANGED', status: 409,
      });
      expect(mocks.queue).not.toHaveBeenCalled();
      expect(mocks.saveCourse).not.toHaveBeenCalled();
      expect(mocks.replaceContent).not.toHaveBeenCalled();
      expect(mocks.saveCheckpoint).not.toHaveBeenCalled();
      expect(modelCall).not.toHaveBeenCalled();
    });

  it('rejects a changed accepted section instead of silently fitting it into a different plan', async () => {
    const fixture = completedFirstSection();
    const mocks = stubPromotion(fixture);
    fixture.section.title = '验收后另行修改的小节';
    await expect(promoteTestLessonToFullCourse(fixture.course.id)).rejects.toThrow('已验收首小节与原课程规划不一致');
    expect(mocks.queue).not.toHaveBeenCalled();
    expect(mocks.replaceContent).not.toHaveBeenCalled();
  });
});

describe('immutable first-section planning identity', () => {
  it('keeps the frozen source identity through trial output and expansion queue transitions', () => {
    const { course, designRequest, frozen } = completedFirstSection();
    const expandedRequest = { ...designRequest, generationScope: 'full-course', testSectionId: 's1',
      testLessonExpansion: { contentJobId: 'content-1', contentJobVersion: 12, contentRequestFingerprint: 'accepted' },
      resumeFromOutlineReview: true, resumeReviewKind: 'outline', reviewActorId: 'teacher-1',
      generationRecovery: { attempts: 1 }, transientRecoveryCount: 1 };
    course.content.teachingBlueprint!.sections[0]!.pages[0]!.title = '已验收的更新页面';
    course.content.classroomGenerationRun!.status = 'pending';
    expect(testLessonPlanningSourceFingerprint(course, course.content, expandedRequest)).toBe(frozen.sourceFingerprint);
  });

  it.each(['empty', 'reordered', 'knowledge', 'not-spoken', 'too-many'] as const)
    ('requires an intact teaching prefix for %s sections', (changed) => {
      const { input, section } = completedFirstSection();
      const sections = [structuredClone(section)];
      if (changed === 'empty') sections.length = 0;
      if (changed === 'reordered') sections[0]!.title = input.sectionPlans![1]!.title;
      if (changed === 'knowledge') sections[0]!.knowledgePointIds = ['kp-2'];
      if (changed === 'not-spoken') delete sections[0]!.contentMode;
      if (changed === 'too-many') sections.push(structuredClone(section), structuredClone(section));
      expect(() => assertRetainedTeachingPrefix(input, sections)).toThrow('已验收首小节与原课程规划不一致');
    });

  it('accepts the complete first section without rewriting its explanations, examples or page content', () => {
    const { input, section } = completedFirstSection();
    const before = structuredClone(section);
    expect(() => assertRetainedTeachingPrefix(input, [section])).not.toThrow();
    expect(section).toEqual(before);
  });
});
