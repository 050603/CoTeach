import { describe, expect, it } from 'vitest';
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

describe('explicit interaction opt-in', () => {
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

  it.each(['course-first-pass-v59-ppt-case-context-planning', 'course-first-pass-v58-teacher-explanation-and-guidance', 'course-first-pass-v57-continuous-lecture-and-whole-page-authoring', 'course-first-pass-v55-relation-led-visual-teaching',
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
