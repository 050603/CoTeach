import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import type { SceneOutline } from '../types/generation';
import { applyInteractionModeToOutlines, interactionModePrompt, isLectureOnlyMode, projectInteractivePageToLecture, usesUpfrontInteractionPlanning, teachingInteractionCapabilities, outlineInteractionPlanningVariables, upfrontInteractionPlanningPrompt } from './interaction-mode-policy';

const interactive: SceneOutline = {
  id: 'case', type: 'interactive', title: '两种做法的比较', description: '原案例：甲先测量，乙只估算；比较给定记录。',
  keyPoints: ['采用的事实与原解释'], order: 0, widgetType: 'simulation', widgetOutline: { concept: '测量与估算' },
  detailKind: 'interactive-practice', resourceTypes: ['interactive-demo'],
  interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: [], estimatedOperationSec: 30, stages: [] },
  plannedTiming: { narrationSec: 60, learnerActivitySec: 30, transitionSec: 5, role: 'teaching', completionPolicy: 'explicit-completion' },
  teachingBrief: { schemaVersion: 1, explanation: '甲的测量条件已经给出。', examples: ['原案例'], conditions: ['条件一'],
    assessmentFocus: '比较依据', evidence: [{ sourceId: 'book-1', quote: '原文' }],
    interactivePolicy: 'evidence-exploration-v1', interactionPlan: { version: 'guided-operation-v1', initialVisibleTargetIds: [], estimatedOperationSec: 30, stages: [] } },
  teachingToolPlan: [{ tool: 'whiteboard', trigger: '建立案例', purpose: '展示情境', content: ['原案例'] },
    { tool: 'interactive-widget', trigger: '操作', purpose: '操作', content: ['选择'] }],
};

it('keeps at most the best actionable comparison in a demo and keeps ordinary quizzes', () => {
  const pages = [
    { id: 'simple', type: 'interactive', widgetOutline: { controls: ['条目'], readouts: ['名称'] } },
    { id: 'comparison', type: 'interactive', widgetOutline: { controls: ['焦距', '物距'], readouts: ['方向', '大小'] },
      interactionPlan: { stages: [{ operation: '改变物距', feedback: '对照成像' }] } },
    { id: 'quiz', type: 'quiz' },
  ] as unknown as SceneOutline[];
  const demo = { generationMode: 'deep-interaction' as const, demoInteractionPolicy: 'single-best-page-v1' as const };
  expect(applyInteractionModeToOutlines(pages, demo).map(p => p.type)).toEqual(['slide', 'interactive', 'quiz']);
  expect(applyInteractionModeToOutlines(pages, { generationMode: 'deep-interaction' })).toEqual(pages);
  expect(applyInteractionModeToOutlines(pages, { ...demo, generationMode: 'standard' }).map(p => p.type)).toEqual(['slide','slide','quiz']);
  expect(applyInteractionModeToOutlines([{ id: 'only', type: 'interactive' } as SceneOutline], demo)[0].type).toBe('slide');
});

describe('explicit interaction opt-in', () => {
  it.each((['standard', 'deep-interaction'] as const).flatMap(generationMode =>
    (['course-first-pass-v69-observation-led-ppt-composition', 'course-first-pass-v70-concrete-learning-entry', 'course-first-pass-v71-exploration-handoff', 'course-first-pass-v72-synchronized-exploration', 'course-first-pass-v73-classroom-instruments'] as const)
      .map(generationPolicyVersion => ({ generationMode, generationPolicyVersion }))))('retains saved v67 $generationMode execution and upfront planning in $generationPolicyVersion', ({ generationMode, generationPolicyVersion }) => {
    const saved = { generationMode, generationPolicyVersion: 'course-first-pass-v67-selected-materials-and-visible-grounding' as const };
    const current = { generationMode, generationPolicyVersion };
    expect(upfrontInteractionPlanningPrompt(current)).toBe(upfrontInteractionPlanningPrompt(saved));
    expect(teachingInteractionCapabilities(current)).toEqual(teachingInteractionCapabilities(saved));
    expect(teachingInteractionCapabilities(current).thinkingQuestionsInLecture).toBe(false);
    expect(outlineInteractionPlanningVariables(current)).toEqual(outlineInteractionPlanningVariables(saved));
    expect(interactionModePrompt(current)).toBe(interactionModePrompt(saved));
    expect(isLectureOnlyMode(current)).toBe(generationMode === 'standard');
  });

  it.each([
    ['standard', 'f9283ec3952edc31ab8ab539d7646a483d48b7a342de09d9f1264e280b53ac3f'],
    ['deep-interaction', '8df878ca85e2d9a65177bd027064334dd49adb0fffea98ce6470155ea33c6bff'],
  ] as const)('preserves saved v66 %s prompt bytes and v67 execution capabilities', (generationMode, hash) => {
    const saved = { generationMode, generationPolicyVersion: 'course-first-pass-v66-teacher-led-selection' as const };
    const fresh = { generationMode, generationPolicyVersion: 'course-first-pass-v67-selected-materials-and-visible-grounding' as const };
    expect(createHash('sha256').update(upfrontInteractionPlanningPrompt(saved)).digest('hex')).toBe(hash);
    expect(upfrontInteractionPlanningPrompt(fresh)).toBe(upfrontInteractionPlanningPrompt(saved));
    expect(teachingInteractionCapabilities(fresh)).toEqual(teachingInteractionCapabilities(saved));
    expect(teachingInteractionCapabilities(fresh).thinkingQuestionsInLecture).toBe(false);
    expect(outlineInteractionPlanningVariables(fresh)).toEqual(outlineInteractionPlanningVariables(saved));
    expect(interactionModePrompt(fresh)).toBe(interactionModePrompt(saved));
    expect(isLectureOnlyMode(fresh)).toBe(generationMode === 'standard');
  });

  it.each([
    ['standard', '07cc37140b09a356245929e0c188359b6a9409711f6629590ecc7d0d7bb9b5b6'],
    ['deep-interaction', '9d0d18365818a38183cbc41432a73458d7ea60c2a427a8177c716377bf0c367c'],
  ] as const)('preserves saved v64 %s planning bytes while v65 authors from a material library', (generationMode, hash) => {
    const saved = { generationMode, generationPolicyVersion: 'course-first-pass-v64-teacher-priority-textbook-progression' as const };
    const before = structuredClone(saved);
    expect(createHash('sha256').update(upfrontInteractionPlanningPrompt(saved)).digest('hex')).toBe(hash);
    const current = { ...saved, generationPolicyVersion: 'course-first-pass-v65-teacher-led-material-library' as const };
    const prompt = upfrontInteractionPlanningPrompt(current);
    expect(prompt).toContain('教材与参考资料是素材库');
    expect(prompt).toContain('自主编排讲授顺序、主次、深度与例子');
    expect(prompt).toContain('选定主情境后，用持续解释');
    expect(prompt).toContain('先说明切换目的并建立新对象、任务和条件');
    expect(prompt).not.toContain('默认沿实际采用教材');
    expect(teachingInteractionCapabilities(current)).toEqual(teachingInteractionCapabilities(saved));
    expect(outlineInteractionPlanningVariables(current)).toEqual(outlineInteractionPlanningVariables(saved));
    expect(interactionModePrompt(current)).toBe(interactionModePrompt(saved));
    expect(saved).toEqual(before);
  });

  it.each(['standard', 'deep-interaction'] as const)('keeps new63 %s capabilities while changing only the goal-led material planning contract', generationMode => {
    const saved = { generationMode, generationPolicyVersion: 'course-first-pass-v62-coherent-case-thread-and-explanation' as const };
    const before = structuredClone(saved);
    const fresh = { ...saved, generationPolicyVersion: 'course-first-pass-v63-goal-led-instructional-design' as const };
    expect(teachingInteractionCapabilities(fresh)).toEqual(teachingInteractionCapabilities(saved));
    expect(teachingInteractionCapabilities(fresh).thinkingQuestionsInLecture).toBe(false);
    expect(upfrontInteractionPlanningPrompt(fresh)).toContain('目录、段落和并列例子不自动成为逐项授课清单');
    expect(upfrontInteractionPlanningPrompt(fresh)).toContain('可重组解释顺序并选取或改编必要教学情境');
    expect(upfrontInteractionPlanningPrompt(fresh)).toContain('教师指定任务、关键定义、已采用案例的必要事实与真实关系完整保留');
    expect(upfrontInteractionPlanningPrompt(saved)).not.toContain('目录、段落和并列例子不自动成为逐项授课清单');
    expect(upfrontInteractionPlanningPrompt(fresh)).not.toBe(upfrontInteractionPlanningPrompt(saved));
    expect(interactionModePrompt(fresh)).toBe(interactionModePrompt(saved));
    expect(outlineInteractionPlanningVariables(fresh)).toEqual(outlineInteractionPlanningVariables(saved));
    expect(isLectureOnlyMode(fresh)).toBe(generationMode === 'standard');
    expect(saved).toEqual(before);
  });
  it.each(['standard', 'deep-interaction'] as const)('keeps new62 %s capabilities and planning identical to saved61', generationMode => {
    const saved = { generationMode, generationPolicyVersion: 'course-first-pass-v61-topic-titles-and-teaching-arc' as const };
    const before = structuredClone(saved);
    const fresh = { ...saved, generationPolicyVersion: 'course-first-pass-v62-coherent-case-thread-and-explanation' as const };
    expect(teachingInteractionCapabilities(fresh)).toEqual(teachingInteractionCapabilities(saved));
    expect(teachingInteractionCapabilities(fresh).thinkingQuestionsInLecture).toBe(false);
    expect(upfrontInteractionPlanningPrompt(fresh)).toBe(upfrontInteractionPlanningPrompt(saved));
    expect(upfrontInteractionPlanningPrompt(fresh)).toContain('课程情境的页面职责');
    expect(interactionModePrompt(fresh)).toBe(interactionModePrompt(saved));
    expect(outlineInteractionPlanningVariables(fresh)).toEqual(outlineInteractionPlanningVariables(saved));
    expect(isLectureOnlyMode(fresh)).toBe(generationMode === 'standard');
    expect(saved).toEqual(before);
  });
  it.each(['standard', 'deep-interaction'] as const)('keeps new61 %s resource and interaction planning on the continuous visible-case contract', generationMode => {
    const saved = { generationMode, generationPolicyVersion: 'course-first-pass-v60-concise-knowledge-topic-names' as const };
    const fresh = { ...saved, generationPolicyVersion: 'course-first-pass-v61-topic-titles-and-teaching-arc' as const };
    expect(teachingInteractionCapabilities(fresh)).toEqual(teachingInteractionCapabilities(saved));
    expect(teachingInteractionCapabilities(fresh).thinkingQuestionsInLecture).toBe(false);
    expect(upfrontInteractionPlanningPrompt(fresh)).toBe(upfrontInteractionPlanningPrompt(saved));
    expect(upfrontInteractionPlanningPrompt(fresh)).toContain('课程情境的页面职责');
    expect(interactionModePrompt(fresh)).toBe(interactionModePrompt(saved));
    expect(outlineInteractionPlanningVariables(fresh)).toEqual(outlineInteractionPlanningVariables(saved));
  });
  it.each(['standard', 'deep-interaction'] as const)('keeps saved59 and new60 %s planning and capabilities identical', generationMode => {
    const saved = { generationMode, generationPolicyVersion: 'course-first-pass-v59-ppt-case-context-planning' as const };
    const fresh = { ...saved, generationPolicyVersion: 'course-first-pass-v60-concise-knowledge-topic-names' as const };
    expect(teachingInteractionCapabilities(fresh)).toEqual(teachingInteractionCapabilities(saved));
    expect(upfrontInteractionPlanningPrompt(fresh)).toBe(upfrontInteractionPlanningPrompt(saved));
    expect(interactionModePrompt(fresh)).toBe(interactionModePrompt(saved));
  });
  it('uses continuous explanation for new requests while preserving saved guided prompt identity', () => {
    const fresh = { generationMode: 'standard' } as const;
    expect(teachingInteractionCapabilities(fresh).thinkingQuestionsInLecture).toBe(false);
    expect(upfrontInteractionPlanningPrompt(fresh)).not.toContain('思考停顿');
    expect(interactionModePrompt(fresh)).toContain('Teach the complete explanation continuously');
    const saved = { ...fresh, generationPolicyVersion: 'course-first-pass-v56-background-case-provenance-and-inline-labels' } as const;
    expect(teachingInteractionCapabilities(saved).thinkingQuestionsInLecture).toBe(true);
    expect(upfrontInteractionPlanningPrompt(saved)).toContain('思考停顿');
    expect(interactionModePrompt(saved)).toContain('brief thinking pauses');
  });

  it.each(['standard', 'deep-interaction'] as const)('plans visible recurring scenarios upstream in %s while keeping saved58 exact', generationMode => {
    const saved = upfrontInteractionPlanningPrompt({ generationMode,
      generationPolicyVersion: 'course-first-pass-v58-teacher-explanation-and-guidance' });
    const latest = upfrontInteractionPlanningPrompt({ generationMode,
      generationPolicyVersion: 'course-first-pass-v59-ppt-case-context-planning' });
    expect(latest).toContain('课程情境的页面职责');
    expect(latest).toContain('较大或贯穿情境');
    expect(latest).toContain('后续页面规划安排清楚的情境呈现页');
    expect(latest).toContain('原预算');
    expect(latest).toContain('启用图像生成');
    expect(latest).toContain('简短的辅助例子可与概念同页');
    expect(upfrontInteractionPlanningPrompt({ generationMode })).toBe(saved);
    expect(saved).not.toContain('课程情境的页面职责');
    expect(latest.startsWith(saved)).toBe(true);
    expect(teachingInteractionCapabilities({ generationMode,
      generationPolicyVersion: 'course-first-pass-v59-ppt-case-context-planning' }).thinkingQuestionsInLecture).toBe(false);
  });

  it('selects upfront capabilities only for new requests, keeping the saved v52 contract', () => {
    expect(usesUpfrontInteractionPlanning({})).toBe(true);
    expect(usesUpfrontInteractionPlanning({ generationPolicyVersion: 'course-first-pass-v53-upfront-capabilities-and-illustrated-cases' })).toBe(true);
    expect(usesUpfrontInteractionPlanning({ generationPolicyVersion: 'course-first-pass-v54-case-image-state-consistency' })).toBe(true);
    expect(usesUpfrontInteractionPlanning({ generationPolicyVersion: 'course-first-pass-v55-relation-led-visual-teaching' })).toBe(true);
    expect(isLectureOnlyMode({ generationMode: 'standard', generationPolicyVersion: 'course-first-pass-v55-relation-led-visual-teaching' })).toBe(true);
    expect(isLectureOnlyMode({ generationMode: 'deep-interaction', generationPolicyVersion: 'course-first-pass-v55-relation-led-visual-teaching' })).toBe(false);
    expect(isLectureOnlyMode({ generationMode: 'standard', generationPolicyVersion: 'course-first-pass-v54-case-image-state-consistency' })).toBe(true);
    expect(usesUpfrontInteractionPlanning({ generationPolicyVersion: 'course-first-pass-v52-guided-thinking-and-case-context' })).toBe(false);
    expect(outlineInteractionPlanningVariables({ generationMode: 'standard' })).toMatchObject({ lecturePlanning: true, operationPlanning: false });
    expect(teachingInteractionCapabilities({ generationMode: 'standard', interactiveMode: true })).toMatchObject({ teachingPageTypes: ['slide'], studentOperationEnabled: false });
    expect(teachingInteractionCapabilities({ generationMode: 'deep-interaction' })).toMatchObject({ teachingPageTypes: ['slide', 'interactive'], studentOperationEnabled: true });
  });

  it.each(['course-first-pass-v63-goal-led-instructional-design', 'course-first-pass-v62-coherent-case-thread-and-explanation', 'course-first-pass-v61-topic-titles-and-teaching-arc', 'course-first-pass-v60-concise-knowledge-topic-names', 'course-first-pass-v59-ppt-case-context-planning', 'course-first-pass-v58-teacher-explanation-and-guidance', 'course-first-pass-v57-continuous-lecture-and-whole-page-authoring', 'course-first-pass-v55-relation-led-visual-teaching',
    'course-first-pass-v56-background-case-provenance-and-inline-labels'] as const)(
    'retains upfront lecture and optional deep capabilities for %s', (generationPolicyVersion) => {
      expect(usesUpfrontInteractionPlanning({ generationPolicyVersion })).toBe(true);
      expect(isLectureOnlyMode({ generationPolicyVersion, generationMode: 'standard' })).toBe(true);
      expect(isLectureOnlyMode({ generationPolicyVersion, generationMode: 'deep-interaction' })).toBe(false);
      expect(outlineInteractionPlanningVariables({ generationPolicyVersion, generationMode: 'standard' }))
        .toEqual(outlineInteractionPlanningVariables({ generationMode: 'standard' }));
    },
  );

  it('preserves source teaching and removes operation gates without mutating its saved draft', () => {
    const original = structuredClone(interactive);
    const result = applyInteractionModeToOutlines([interactive], { generationMode: 'standard' })[0]!;
    expect(result).toMatchObject({ type: 'slide', id: interactive.id, description: interactive.description,
      keyPoints: interactive.keyPoints, teachingBrief: { explanation: '甲的测量条件已经给出。', evidence: interactive.teachingBrief!.evidence },
      plannedTiming: { narrationSec: 90, learnerActivitySec: 0, transitionSec: 5 }, resourceTypes: ['ppt'] });
    expect(result).not.toHaveProperty('widgetOutline');
    expect(result).not.toHaveProperty('interactionPlan');
    expect(result.plannedTiming).not.toHaveProperty('completionPolicy');
    expect(result.teachingBrief).not.toHaveProperty('interactivePolicy');
    expect(result.teachingBrief).not.toHaveProperty('interactionPlan');
    expect(result.teachingToolPlan?.map((plan) => plan.tool)).toEqual(['whiteboard']);
    expect(result.qualityDiagnostics).toEqual([expect.stringContaining('未补造操作结果')]);
    expect(interactive).toEqual(original);
    expect(applyInteractionModeToOutlines([result], { generationMode: 'standard' })[0]).toEqual(result);
  });

  it('preserves deep mode, saved policies, quizzes and lecture boards independently', () => {
    expect(applyInteractionModeToOutlines([interactive], { generationMode: 'deep-interaction' })[0]).toBe(interactive);
    expect(applyInteractionModeToOutlines([interactive], { generationMode: 'standard',
      generationPolicyVersion: 'course-first-pass-v35-measured-section-pagination' })[0]).toBe(interactive);
    const quiz: SceneOutline = { ...interactive, type: 'quiz' };
    expect(applyInteractionModeToOutlines([quiz], { generationMode: 'standard' })[0]).toBe(quiz);
    expect(isLectureOnlyMode({ interactiveMode: true, generationMode: 'standard' })).toBe(true);
    expect(isLectureOnlyMode({ interactiveMode: true })).toBe(false);
    expect(interactionModePrompt({ generationMode: 'standard' })).toContain('Keep section quizzes');
    expect(interactionModePrompt({ generationMode: 'deep-interaction' })).toBe('');
  });

  it('projects raw blueprint pages without changing paragraph or material references', () => {
    const raw = { type: 'interactive', title: '原情境', description: '已写完整案例。', keyPoints: ['原材料'],
      introducesNodeIds: ['spoken-1'], learningTask: { learnerAction: '点击提交' },
      responseInputs: [{ id: 'answer' }], widgetOutline: { task: '原操作' },
      timingPlan: { pageKind: 'interactive', operationSec: 20, studentActivitySec: 20, targetDurationSec: 100 } };
    const { page, diagnostic } = projectInteractivePageToLecture(raw);
    expect(page).toMatchObject({ type: 'slide', description: raw.description, introducesNodeIds: raw.introducesNodeIds,
      timingPlan: { pageKind: 'slide', operationSec: 0, studentActivitySec: 0, targetDurationSec: 120 } });
    expect(page).not.toHaveProperty('learningTask');
    expect(page).not.toHaveProperty('responseInputs');
    expect(diagnostic).toContain('未开启深度交互');
  });
});
