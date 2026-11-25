import { SHORT_LECTURE_ASSESSMENT_POLICY } from './lecture-assessment';
import { afterEach, expect, it, vi } from 'vitest';
import { createPblTemplateCourse } from '@/lib/platform/pbl-template';
import { buildNewSystemAiTimingPlan } from '@/lib/classroom/new-system-course';
import type { CourseDesignGenerationJob, CourseGenerationJob } from '@/lib/course-generation/job-storage';
import { contentGenerationJobs, designGenerationJobs, resourcePackageJobs } from '@/lib/course-generation/job-storage';
import * as courseStore from '@/lib/session/server-store';
import * as checkpoints from '@/lib/course-generation/checkpoint-storage';
import { promoteTestLessonToFullCourse, runCourseDesignJob, type QuickDesignRequest } from './job-runner';
import { TEST_LESSON_PLAN_STEP } from './test-lesson-planning';

const calls = vi.hoisted(() => ({ author: vi.fn() }));
vi.mock('@/lib/teaching-ai/support-engine', () => ({ generateProjectSkeleton: vi.fn() }));
vi.mock('@/lib/course-generation/usage-ledger', () => ({ createCourseGenerationUsageRecorder: () => ({
  onCallUsage: vi.fn(), flush: async () => {},
}) }));
vi.mock('@/lib/course-generation/failure-metadata', () => ({ saveGenerationFailureMetadata: vi.fn() }));
vi.mock('@/lib/db/client', () => ({
  isDatabaseConfigured: () => false,
  prisma: { classroomTemplate: { findUnique: async () => ({ status: 'DRAFT' }) } },
}));
vi.mock('@/lib/openmaic/server/resolve-model', () => ({ resolveModel: async () => ({ model: {},
  modelString: 'fixture:course-model', modelInfo: { outputWindow: 32000, contextWindow: 128000 } }) }));
vi.mock('@/lib/openmaic/generation/teaching-page-preflight', async (original) => ({
  ...await original<typeof import('@/lib/openmaic/generation/teaching-page-preflight')>(),
  prepareTeachingPageCapacity: async (outlines: unknown[]) => ({ outlines, changed: false, assessments: [] }),
}));
vi.mock('@/lib/openmaic/server/course-generation-ai-call', async (original) => ({
  ...await original<typeof import('@/lib/openmaic/server/course-generation-ai-call')>(),
  createCourseGenerationAiCall: (options: { onResponse: (response: object) => Promise<void> }) =>
    async (system: string, prompt: string) => {
      const response = await calls.author(system, prompt);
      await options.onResponse({ text: response, source: 'fixture', system, prompt, complete: true });
      return response;
    },
  withCourseGenerationAiCallContext: (author: (...args: unknown[]) => Promise<string>,
    context: { onAttemptStarting: (event: object) => Promise<void> }) => async (...args: unknown[]) => {
    await context.onAttemptStarting({ totalAttempt: 1 });
    return author(...args);
  },
}));

afterEach(() => { vi.restoreAllMocks(); calls.author.mockReset(); });

it.each([
  { durationMin: 19, concurrentUpdate: false },
  { durationMin: 20, concurrentUpdate: false },
  { durationMin: 21, concurrentUpdate: true },
])('preserves the accepted first section through expansion ($durationMin min, concurrent update: $concurrentUpdate)', async ({ durationMin, concurrentUpdate }) => {
  let course = createPblTemplateCourse('trial-pipeline', { hours: 1 });
  course.content.knowledgePoints = [1, 2].map((index) => ({ id: `k${index}`, name: `知识${index}`,
    description: '', groupId: `g${index}`, groupName: `小节${index}`, level: 'core' }));
  course.content.moduleTimingPlan = buildNewSystemAiTimingPlan({ durationMin, rationale: '整课共享预算',
    confidence: 'high', evidence: [], assumptions: [], teachingClusterBudgets: [1, 2].map((index) => ({
      clusterId: `g${index}`, title: `小节${index}`, knowledgePointIds: [`k${index}`], durationMin: index === 1 ? 10 : durationMin - 10, rationale: '解释与检测',
    })) }, course.content.knowledgePoints);
  const request: QuickDesignRequest = { courseId: course.id, authoringRequestId: 'original-authoring', teacherBrief: '',
    systemMode: 'new', lectureAssessmentPolicy: SHORT_LECTURE_ASSESSMENT_POLICY,
    generationModelString: 'fixture:course-model', generationScope: 'test-lesson', testLessonPlanning: 'first-section-v1',
    generationContractVersion: 3, generationMode: 'standard', assessmentMode: 'adaptive',
    resumeFromOutlineReview: true, resumeReviewKind: 'knowledge',
    options: { enableImageGeneration: false, enableTTS: false, enableVideoGeneration: false } };
  let design = { id: 'design-trial', courseId: course.id, requestedBy: 'fixture-teacher', request, status: 'running', version: 1,
    executionId: 'trial-execution', trace: [], progress: 0, createdAt: new Date(), startedAt: new Date(),
  } as unknown as CourseDesignGenerationJob;
  let content: CourseGenerationJob | null = null;
  const saved = new Map<string, unknown>();
  const apply = (target: object, data: object) => {
    for (const [key, value] of Object.entries(data)) {
      const increment = value && typeof value === 'object' && 'increment' in value ? value.increment : undefined;
      (target as Record<string, unknown>)[key] = typeof increment === 'number'
        ? Number((target as Record<string, unknown>)[key] ?? 0) + increment : structuredClone(value);
    }
  };
  vi.spyOn(designGenerationJobs, 'findUnique').mockImplementation(async () => design);
  vi.spyOn(designGenerationJobs, 'update').mockImplementation(async ({ data }) => { apply(design, data); return design; });
  vi.spyOn(designGenerationJobs, 'updateMany').mockImplementation(async ({ data }) => { apply(design, data); return { count: 1 }; });
  vi.spyOn(resourcePackageJobs, 'findUnique').mockResolvedValue(null);
  vi.spyOn(courseStore, 'getCourse').mockImplementation(async () => structuredClone(course));
  vi.spyOn(courseStore, 'updateCourse').mockImplementation(async (_id, update) => {
    course = update(structuredClone(course));
    return { courses: [structuredClone(course)], user: { role: 'teacher', name: '测试教师' }, hydrated: true };
  });
  vi.spyOn(checkpoints, 'saveGenerationCheckpoint').mockImplementation(async (_id, step, state) => {
    saved.set(step, structuredClone(state));
  });
  vi.spyOn(checkpoints, 'loadGenerationCheckpoint').mockImplementation(async (_id, step) => saved.get(step) as never ?? null);
  vi.spyOn(checkpoints, 'loadGenerationCheckpoints').mockImplementation(async () => ({
    teachingBlueprint: saved.get('teaching-blueprint') ?? null,
    spokenSections: [...saved].filter(([step]) => /spoken-section:\d+$/.test(step)).map(([step, state]) => ({ step, state })),
  }) as never);
  vi.spyOn(contentGenerationJobs, 'findUnique').mockImplementation(async () => content);
  vi.spyOn(contentGenerationJobs, 'create').mockImplementation(async ({ data }) => {
    content = { id: 'content-trial', version: 1, ...structuredClone(data), status: 'queued' } as CourseGenerationJob;
    return content;
  });
  const replace = vi.spyOn(contentGenerationJobs, 'replace').mockImplementation(async ({ data }) => {
    apply(content!, data); return content!;
  });
  calls.author.mockImplementation(async (_system: string, prompt: string) => {
    const sent = JSON.parse(prompt), index = Number(sent.sectionId.replace('teaching-section-', '')) - 1;
    if (index === 1 && concurrentUpdate) { content!.version++; content!.status = 'queued'; }
    return JSON.stringify({ learningObjective: `解释知识${index + 1}`, assessmentPlan: { questionTypes: ['single', 'multiple'] },
      interactionDecision: { selected: false, reason: '讲授后检测' },
      segments: [{ id: 'concept', kind: 'concept', text: `小节${index + 1}的完整解释和条件。`, knowledgePointIds: [`k${index + 1}`], sourceRefs: [] }],
      pages: [{ title: `知识${index + 1}`, type: 'slide', segmentIds: ['concept'], description: '保留完整事实与推理。',
        keyPoints: ['显示重点'], teachingObjective: '解释真实关系', resourceNeeds: [] }] });
  });

  await runCourseDesignJob(design);
  expect(design.status, String(design.error)).toBe('completed');
  expect(calls.author).toHaveBeenCalledTimes(1);
  expect(course.content.teachingBlueprint!.sections).toHaveLength(1);
  expect(content!.requestedBy).toBe(design.requestedBy);
  expect(content!.request).toMatchObject({ generationScope: 'test-lesson', testLessonPlanning: 'first-section-v1' });
  const firstBlueprint = structuredClone(course.content.teachingBlueprint!.sections[0]);
  const firstOutlines = structuredClone(course.content._openmaicSceneOutlines!);
  expect(firstOutlines.filter(page => page.type === 'quiz')).toHaveLength(durationMin <= 20 ? 0 : 1);
  const frozenPlan = structuredClone(saved.get(TEST_LESSON_PLAN_STEP));
  const firstResponse = structuredClone(saved.get('design-authoring:spoken-section:1'));
  // Complete the classroom boundary without purchasing page resources in this design regression.
  content!.status = 'completed';
  course.aiLearningClassroomId = 'accepted-first-classroom';
  const trialRequest = content!.request as unknown as { testLesson: NonNullable<typeof course.content.classroomGenerationRun>['testLesson'] };
  course.content.classroomGenerationRun = { scope: 'test-lesson', status: 'completed',
    fullOutlineCount: firstOutlines.length, generatedOutlineIds: firstOutlines.map((page) => page.id), testLesson: trialRequest.testLesson };
  await promoteTestLessonToFullCourse(course.id);
  expect(design.status).toBe('queued');
  expect(calls.author).toHaveBeenCalledTimes(1);
  expect(course.aiLearningClassroomId).toBe('accepted-first-classroom');
  design = { ...design, status: 'running', executionId: 'expansion-execution' };
  await runCourseDesignJob(design);
  expect(calls.author).toHaveBeenCalledTimes(2);
  expect(JSON.parse(calls.author.mock.calls[1]![1]).sectionId).toBe('teaching-section-2');
  expect(course.content.teachingBlueprint!.sections).toHaveLength(2);
  const quizzes = course.content._openmaicSceneOutlines!.filter(page => page.type === 'quiz');
  expect(quizzes).toHaveLength(durationMin <= 20 ? 1 : 2);
  if (durationMin <= 20) expect(quizzes[0]?.knowledgePointIds).toEqual(['k1', 'k2']);
  expect(course.content.teachingBlueprint!.sections[0]).toEqual(firstBlueprint);
  expect(course.content._openmaicSceneOutlines!.slice(0, firstOutlines.length)).toEqual(firstOutlines);
  expect(course.aiLearningClassroomId).toBe('accepted-first-classroom');
  expect(course.content.classroomGenerationRun!.scope).toBe('test-lesson');
  if (concurrentUpdate) {
    expect(design.status).toBe('failed');
    expect(design.error).toContain('首小节任务在扩展期间已更新');
    expect(content!.request).toMatchObject({ generationScope: 'test-lesson' });
    expect(replace).not.toHaveBeenCalled();
  } else {
    expect(design.status, String(design.error)).toBe('completed');
    expect(content!.request).toMatchObject({ generationScope: 'full-course', testLessonPlanning: 'first-section-v1' });
    expect(replace).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      checkpointPolicy: 'prepared-outlines', data: expect.objectContaining({ requestedBy: design.requestedBy }),
    }));
  }
  expect(saved.get(TEST_LESSON_PLAN_STEP)).toEqual(frozenPlan);
  expect(saved.get('design-authoring:spoken-section:1')).toEqual(firstResponse);
}, 20_000);
