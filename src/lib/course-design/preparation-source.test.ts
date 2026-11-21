import { describe, expect, it, vi } from 'vitest';
import type { ConfirmedPreparation } from '@/lib/collaborative-preparation/types';
import { emptyResourcePackageDraft } from '@/lib/resource-package/types';
import { createPblTemplateCourse, decodePblTemplate, encodePblTemplate } from '@/lib/platform/pbl-template';
import { withoutPrivatePackageContent } from '@/lib/resource-package/privacy';
import { getCourseStageRequirements } from '@/lib/resource-package/course-requirements';
import { knowledgeLectureBudgetBounds } from '@/lib/classroom/knowledge-lecture-budget';
import { activeCourseResourcePackage, hasCurrentPreparationSource, preparationIdentity, preparationTeachingPoints } from './preparation-source';
import { buildCourseTeachingRequirements } from './teaching-requirements';
import { isSameCourseDesignRequest } from './resume-policy';
import { preparationScheduleFixture } from '@/lib/collaborative-preparation/fixtures.test-support';
import { createClassroomTimingState } from '@/lib/classroom/timing';
import { normalizeNewSystemAiDurationRecommendation } from '@/lib/classroom/new-system-ai-duration';
import { buildNewSystemAiTimingPlan, getNewSystemCourseReadiness } from '@/lib/classroom/new-system-course';
import { generateKnowledgeStructureOnce } from '@/lib/knowledge-structure-generation';
import { buildCourseGenerationInput } from '@/lib/teacher/course-generation-input';
import { generateSpokenTeachingBlueprint } from './teaching-section-authoring';
import { teachingBlueprintToOutlines, validateTeachingBlueprintBudget } from './teaching-blueprint';
import { bindTeachingManuscript, teachingManuscripts } from './teaching-manuscript';
import { readMarkdown } from '@/lib/resource-package/parser';
import { parseSkillResourcePackageDraft } from '@/lib/resource-package/skill-parser';
import { normalizePreparationResult, preparationPlanSchema } from '@/lib/collaborative-preparation/schema';
import { resourcePackageTeachingPoints } from './resource-package-knowledge';
import { generateSceneContent } from '@/lib/openmaic/generation/scene-generator';

const modelCall = vi.hoisted(() => vi.fn());
vi.mock('@/lib/llm/client', () => ({ callLLM: modelCall, parseLLMJson: JSON.parse }));
vi.mock('@/lib/teaching-ai/support-engine', () => ({ generateProjectSkeleton: vi.fn() }));

function confirmed(): ConfirmedPreparation {
  const draft = emptyResourcePackageDraft();
  return { sessionId: 'preparation-1', revision: 3, confirmedAt: '2026-10-23T01:00:00Z', confirmedBy: 'teacher-1',
    referenceIds: [], textbookSelections: [], plan: {
      courseName: '校园节能', subject: '科学', grade: '初中一年级', totalMinutes: 45, learnerContext: '知道常见电器',
      learningObjectives: ['能以证据比较电器能耗'], knowledgePoints: [{ id: 'energy', name: '能耗', depth: '理解功率与使用时间的关系', teachingApproach: '比较校园电器实例' }],
      teachingApproach: '从真实案例推理', teacherRequirements: ['保留单位换算过程'],
      stagePlan: { schemaVersion: 2, source: 'collaborative-preparation', drivingQuestion: '如何减少校园用电？', projectTask: '提出个人节能方案',
        totalMinutes: 45, lessonCount: 1, minutesPerLesson: 45,
        stages: draft.stages.map((stage, index) => ({ ...stage, durationMin: [5, 20, 10, 5, 5][index], requirements: '完成阶段任务', outputs: '有依据的方案' })),
        evaluationCriteria: '推理有证据', reflectionQuestions: ['哪个证据改变了你的判断？'] },
    } };
}

describe('confirmed collaborative preparation generation source', () => {
  it('projects exact confirmed minutes, goals and teaching depth without asking the seed model to infer them', async () => {
    const { applyConfirmedPreparationGenerationInput, inferCourseSeed, buildKnowledgePlanningCapacity } = await import('./job-runner');
    const preparation = confirmed();
    const course = applyConfirmedPreparationGenerationInput(createPblTemplateCourse('course-1'), preparation);
    const seed = await inferCourseSeed(course, { courseId: course.id, teacherBrief: '', confirmedPreparation: preparation }, new AbortController().signal);
    expect(seed).toMatchObject({ grade: '初中一年级', hours: 0.75, learningObjectives: preparation.plan.learningObjectives });
    expect(modelCall).not.toHaveBeenCalled();
    expect(course.content.resourcePackage).toBeUndefined();
    expect(course.content.stagePlan).toEqual(preparation.plan.stagePlan);
    expect(course.content.teacherRequiredKnowledgePoints).toEqual(['能耗']);
    expect(buildKnowledgePlanningCapacity({ courseHours: course.hours, stagePlan: course.content.stagePlan })).toMatchObject({
      durationSource: 'collaborative-preparation', planningDurationMin: 15, durationRangeMin: 15, durationRangeMax: 15,
    });
    expect(buildKnowledgePlanningCapacity({ courseHours: course.hours, stagePlan: course.content.stagePlan },
      { legacyStageTime: true })).toMatchObject({ planningDurationMin: 20, durationRangeMin: 20, durationRangeMax: 20 });
    expect(preparationTeachingPoints(preparation)[0].description).toContain('理解功率与使用时间的关系');
  }, 15_000);

  it('retains confirmed project requirements and a fixed knowledge budget for the new source', () => {
    const preparation = confirmed();
    const course = createPblTemplateCourse('course-1', { content: { ...createPblTemplateCourse('seed').content, stagePlan: preparation.plan.stagePlan } });
    expect(getCourseStageRequirements(course, 'make')).toMatchObject({ drivingQuestion: '如何减少校园用电？', projectTask: '提出个人节能方案', evaluationCriteria: '推理有证据' });
    expect(knowledgeLectureBudgetBounds(0.75, preparation.plan.stagePlan)).toMatchObject({ minMinutes: 20, maxMinutes: 20, source: 'collaborative-preparation' });
    const requirements = buildCourseTeachingRequirements({ confirmedPreparation: preparation });
    expect(requirements.items.find((item) => item.text.includes('能耗'))).toMatchObject({ source: 'teacher', sourceKnowledgePointIds: ['energy'], responsibility: 'instruction' });
    expect(requirements.items.some((item) => item.text === '保留单位换算过程')).toBe(true);
  });

  it.each(['resource-package', 'collaborative-preparation'] as const)('compiles the same timed lesson and assessment contract from %s', async (source) => {
    const { applyConfirmedPreparationGenerationInput, applyResourcePackageGenerationInput, buildTeachingBlueprintInput } = await import('./job-runner');
    const topics = [
      { title: '常温蒸发', fact: '水在常温下可以从液态变为气态，这个过程叫蒸发。',
        question: '湿手帕在常温下变干，水发生了什么变化？', correct: '液态变为气态', incorrect: '液态变为固态' },
      { title: '影响蒸发快慢的因素', fact: '水面上的空气流动加快时，相同条件下水蒸发得更快。',
        question: '其他条件相同时，两块湿手帕哪一块先变干？', correct: '放在通风处的', incorrect: '放在空气静止处的' },
    ];
    const prepared = preparationScheduleFixture();
    const plan = { ...prepared,
      knowledgePoints: [
        { ...prepared.knowledgePoints[0]!, name: '常温蒸发与水的状态变化' },
        { ...prepared.knowledgePoints[1]!, name: '影响蒸发快慢的因素与单变量比较' },
      ],
      teachingHighlights: ['常温蒸发中水从液态变为气态'],
      teachingDifficulties: ['判断影响蒸发快慢的因素时须保持其他条件相同'],
    };
    const teacherBrief = '小学四年级。前10分钟用湿手帕导入，之后讲授90分钟，分为常温蒸发60分钟和影响蒸发快慢的因素30分钟。';
    const references = [{ id: 'evaporation-facts', fileName: '蒸发的原始事实.md', mimeType: 'text/markdown',
      content: topics.map(({ title, fact }) => `${title}\n${fact}`).join('\n\n') }];
    const lesson = `# 水的蒸发

## 教学基本信息

| 项目 | 内容 |
| --- | --- |
| 课程名称 | 科学 |
| 授课主题 | 水的蒸发 |
| 授课对象 | 四年级 |
| 教学时长 | 100分钟 |

## 学情分析

${plan.learnerContext}

## 教学目标

- ${plan.learningObjectives[0]}

## 教学重点

- ${plan.teachingHighlights[0]}

## 教学难点

- ${plan.teachingDifficulties[0]}

## 教学过程设计

| 教学阶段 | 讲授主题 | 时段 | 教师活动 | 学生活动 | AI活动 |
| --- | --- | --- | --- | --- | --- |
| 项目启动 | 湿手帕导入 | 第0分钟至第10分钟 | 展示湿手帕 | 观察手帕变化 | 不参与 |
| 知识讲授 | 常温蒸发 | 第10分钟至第70分钟 | 引导观察 | 解释常温下变干 | 讲解蒸发 |
| 知识讲授 | 影响蒸发快慢的因素 | 第70分钟至第100分钟 | 比较示例 | 判断通风条件 | 讲解蒸发快慢 |`;
    const base = createPblTemplateCourse('timed-course');
    const sourceInput = source === 'resource-package' ? { resourcePackage: {
      schemaVersion: 2 as const, id: 'timed-package', revision: 2, confirmedAt: '2026-10-23T01:00:00Z',
      source: { id: 'zip', fileName: '蒸发.zip', url: '/private/zip' }, documents: {},
      draft: parseSkillResourcePackageDraft(
        readMarkdown(Buffer.from(`# 水的蒸发\n\n${topics.map(({ title, fact }) => `## ${title}\n\n${fact}`).join('\n\n')}`), 'references/知识点.md'),
        readMarkdown(Buffer.from(lesson), 'SKILL.md'),
      ).draft,
    } } : { confirmedPreparation: { ...confirmed(), plan: preparationPlanSchema.parse(normalizePreparationResult({
      message: teacherBrief, question: null, plan, readyToConfirm: true,
    }).plan) } };
    const course = sourceInput.resourcePackage
      ? applyResourcePackageGenerationInput(base, sourceInput.resourcePackage)
      : applyConfirmedPreparationGenerationInput(base, sourceInput.confirmedPreparation!);
    const teacherKnowledgePoints = sourceInput.resourcePackage
      ? resourcePackageTeachingPoints(sourceInput.resourcePackage) : preparationTeachingPoints(sourceInput.confirmedPreparation);
    const priorities = course.content.teachingRequirements!.items.filter(({ kind }) => kind === 'highlight' || kind === 'difficulty');
    expect(priorities.map(({ kind, sourceKnowledgePointIds }) => [kind, sourceKnowledgePointIds]))
      .toEqual([['highlight', [teacherKnowledgePoints[0]!.id]], ['difficulty', [teacherKnowledgePoints[1]!.id]]]);
    const stagePlan = course.content.stagePlan!;
    const classroomClock = createClassroomTimingState({ stages: course.stages, totalMinutes: 100, stagePlan });
    expect(classroomClock.stages.map((stage) => [stage.stageKey, stage.basePlannedSec])).toEqual([['launch', 600], ['ai-learning', 5400]]);
    const readiness = getNewSystemCourseReadiness(course);
    expect(readiness.find((check) => check.id === 'stages')?.ok).toBe(true);
    expect(readiness.some((check) => check.id === 'launch-resources')).toBe(source === 'resource-package');

    const planner = vi.fn<(system: string, prompt: string) => Promise<string>>().mockResolvedValue(JSON.stringify({ knowledgePoints: [
      { id: 'slow', name: '通风与湿手帕变干', groupId: 'model-group-1', sourceKnowledgePointIds: [teacherKnowledgePoints[1]!.id] },
      { id: 'evaporation', name: '常温下的蒸发', groupId: 'model-group-2', sourceKnowledgePointIds: [teacherKnowledgePoints[0]!.id] },
    ] }));
    const knowledge = await generateKnowledgeStructureOnce(buildCourseGenerationInput(course),
      { lectureSections: stagePlan.lectureSections, teacherKnowledgePoints, referenceMaterials: references }, { aiCall: planner });
    expect(planner.mock.calls[0]?.[1]).toContain('"durationMin":60');
    expect(knowledge.knowledgePoints.map((point) => [point.id, point.groupId]))
      .toEqual([['evaporation', 'teacher-lecture-section-1'], ['slow', 'teacher-lecture-section-2']]);
    const recommendation = normalizeNewSystemAiDurationRecommendation({ authoringContract: 'duration-v1', rationale: '参考教师教案',
      teachingClusterBudgets: [
        { clusterId: 'teacher-lecture-section-1', relativeWeight: 1, rationale: topics[0]!.fact, requirementIds: [priorities[0]!.id] },
        { clusterId: 'teacher-lecture-section-2', relativeWeight: 10, rationale: topics[1]!.fact, requirementIds: [priorities[1]!.id] },
      ] }, { course, ...knowledge, stagePlan, teachingRequirements: course.content.teachingRequirements,
      teacherBrief: '', generationMode: 'standard', studentTimeReservePercent: 15 });
    const timing = buildNewSystemAiTimingPlan(recommendation, knowledge.knowledgePoints, undefined, 15);
    expect(timing.allocations.map((allocation) => allocation.durationMin)).toEqual([60, 30]);
    expect(timing.knowledgeLectureContentBudget).toMatchObject({ totalDurationSec: 5400, studentReserveDurationSec: 810 });
    const input = buildTeachingBlueprintInput(course, { ...course.content, ...knowledge, moduleTimingPlan: timing }, {
      courseId: course.id, teacherBrief, ...sourceInput, referenceMaterials: references, studentTimeReservePercent: 15,
    }, 90);
    expect(input.sectionPlans?.map((section) => section.totalBudgetSec)).toEqual([3060, 1530]);
    const blueprint = await generateSpokenTeachingBlueprint(input, 'timed-course', async (_request, index) => {
      const point = knowledge.knowledgePoints[index]!;
      const wording = topics[index]!.fact;
      return JSON.stringify({ learningObjective: point.name, assessmentPlan: { questionTypes: ['single', 'true_false'] },
        segments: [{ id: 'concept', kind: 'concept', text: wording, knowledgePointIds: [point.id], sourceRefs: [], requirementIds: [priorities[index]!.id] }],
        pages: [{ type: 'slide', title: point.name, description: wording, keyPoints: [wording], segmentIds: ['concept'] }],
      });
    });
    const outlines = teachingBlueprintToOutlines(blueprint, '中文');
    expect(blueprint.sections.map((section) => section.title)).toEqual(stagePlan.lectureSections?.map((section) => section.title));
    expect(blueprint.sections.map((section) => outlines.filter((outline) => outline.lectureSectionId === section.id)
      .reduce((sum, outline) => sum + (outline.targetDurationSec ?? 0), 0))).toEqual([3060, 1530]);
    expect(validateTeachingBlueprintBudget(blueprint, outlines, { reviewContent: false })).toEqual([]);
    const manuscripts = teachingManuscripts(blueprint);
    for (const [index, section] of blueprint.sections.entries()) {
      const topic = topics[index]!;
      const slide = outlines.find((outline) => outline.type === 'slide' && outline.lectureSectionId === section.id)!;
      const quiz = outlines.find((outline) => outline.type === 'quiz' && outline.lectureSectionId === section.id)!;
      const speech = bindTeachingManuscript(slide, manuscripts).segments.map(({ text }) => text).join('');
      expect(JSON.stringify(slide)).toContain(topic.fact);
      expect(speech).toContain(topic.fact);
      expect(quiz.quizConfig).toMatchObject({ coveragePolicy: 'section-synthesis', qualityContract: 'grounded-v1' });
      const pointId = section.knowledgePointIds[0]!;
      const questions = [
        { id: 'q1', type: 'single', question: topic.question, options: [{ value: 'a', label: topic.correct }, { value: 'b', label: topic.incorrect }],
          answer: ['a'], knowledgePointIds: [pointId], analysis: topic.fact },
        { id: 'q2', type: 'true_false', question: topic.fact, answer: ['true'], knowledgePointIds: [pointId], analysis: topic.fact },
      ];
      const quizAuthor = vi.fn().mockResolvedValue(JSON.stringify(questions));
      expect(await generateSceneContent(quiz, quizAuthor, { quizNarrationContext: speech })).toMatchObject({
        questions: questions.map(({ id, analysis, answer }) => ({ id, analysis, answer, teachingUnitIds: quiz.assessmentUnitIds })),
      });
      expect(quizAuthor).toHaveBeenCalledOnce();
    }
  }, 15_000);

  it('invalidates old requests when the plan changes, confirmation is cleared, or the active source switches', () => {
    const preparation = confirmed();
    const course = createPblTemplateCourse('course-1');
    course.content.preparationSource = 'collaborative-preparation';
    course.content.confirmedPreparation = preparation;
    const identity = preparationIdentity(preparation);
    expect(hasCurrentPreparationSource(course, identity)).toBe(true);
    expect(hasCurrentPreparationSource(course)).toBe(false);
    course.content.confirmedPreparation = { ...preparation, plan: { ...preparation.plan, totalMinutes: 90 } };
    expect(hasCurrentPreparationSource(course, identity)).toBe(false);
    course.content.confirmedPreparation = undefined;
    expect(hasCurrentPreparationSource(course, identity)).toBe(false);
    course.content.confirmedPreparation = preparation;
    course.content.preparationSource = 'resource-package';
    expect(hasCurrentPreparationSource(course, identity)).toBe(false);
    expect(hasCurrentPreparationSource(course)).toBe(true);
    const request = { courseId: course.id, teacherBrief: '', confirmedPreparation: preparation };
    expect(isSameCourseDesignRequest(request, { ...request, confirmedPreparation: { ...preparation, revision: 4 } })).toBe(false);
  });

  it('persists the private confirmation in templates while excluding it from student snapshots', () => {
    const course = createPblTemplateCourse('course-1');
    course.content.preparationSource = 'collaborative-preparation';
    course.content.confirmedPreparation = confirmed();
    course.content.stagePlan = course.content.confirmedPreparation.plan.stagePlan;
    course.content.resourcePackage = { schemaVersion: 2, id: 'old-package', revision: 1,
      source: { id: 'zip', fileName: '保留旧包.zip', url: '/private/zip' }, documents: {}, draft: emptyResourcePackageDraft() };
    expect(activeCourseResourcePackage(course)).toBeUndefined();
    expect(decodePblTemplate(encodePblTemplate(course))?.content.confirmedPreparation).toEqual(course.content.confirmedPreparation);
    const publicContent = withoutPrivatePackageContent(course.content);
    expect(publicContent.confirmedPreparation).toBeUndefined();
    expect(publicContent.resourcePackage).toBeUndefined();
    expect(publicContent.stagePlan).toEqual(course.content.stagePlan);
    expect(course.content.resourcePackage.id).toBe('old-package');
  });
});
