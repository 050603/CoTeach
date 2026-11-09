import { describe, expect, it } from 'vitest';
import type { ThinkingConfig } from '@openmaic/lib/types/provider';
import { buildPrompt as buildPackagedPrompt } from '../../../../packages/@openmaic/generation/src/prompts/loader';
import { buildPrompt as buildAppPrompt } from '../prompts/loader';
import { assertCourseContextCapacity, calculateCourseExecutionDurationMs, createCourseOutputBudget, resolveCourseExecutionBudgetOptions } from './course-output-budget';
import { COHERENT_SOURCE_SLIDE_PROMPT_VERSION, OBSERVATION_LED_SLIDE_PROMPT_VERSION, ARCHIVED_COMPLETE_DISPLAY_SLIDE_PROMPT_VERSION, ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION, ARCHIVED_INTERNED_SOURCE_SLIDE_PROMPT_VERSION, ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION, RESTORED_SLIDE_PROMPT_VERSION } from './restored-slide-prompt';

describe('course total context capacity preflight', () => {
  it('reserves unchanged output as well as input and message framing', () => {
    const input = { system: 'system', prompt: '中文条件', estimatedTextTokens: 100,
      maxOutputTokens: 1000, modelContextWindow: 1356 };
    expect(assertCourseContextCapacity(input)).toMatchObject({ estimatedInputTokens: 356,
      reservedOutputTokens: 1000, estimation: 'estimated', capacitySource: 'model-config' });
    expect(() => assertCourseContextCapacity({ ...input, modelContextWindow: 1355 }))
      .toThrow(expect.objectContaining({ code: 'LLM_CONTEXT_CAPACITY_EXCEEDED', isRetryable: false,
        contextBudget: expect.objectContaining({ reservedOutputTokens: 1000 }) }));
  });
  it('includes visual input separately and allows calibrated image costs', () => {
    const input = { system: '', prompt: '', estimatedTextTokens: 0, imageCount: 2,
      maxOutputTokens: 1000, modelContextWindow: 10000 };
    expect(() => assertCourseContextCapacity(input)).toThrow('上下文容量');
    expect(assertCourseContextCapacity({ ...input, imageTokensPerImage: 1000 }))
      .toMatchObject({ estimatedInputTokens: 2256, imageCount: 2 });
  });
  it('does not invent a limit for models without capacity metadata', () => {
    expect(assertCourseContextCapacity({ system: '', prompt: '资料'.repeat(1000), maxOutputTokens: 128000 }))
      .toMatchObject({ reservedOutputTokens: 128000, capacitySource: 'unknown' });
    expect(() => assertCourseContextCapacity({ system: '', prompt: '', estimatedTextTokens: NaN }))
      .toThrow(expect.objectContaining({ code: 'LLM_CONTEXT_BUDGET_INVALID' }));
  });
});

describe('course request output budgets', () => {
  it.each([undefined, { mode: 'disabled' as const }, { mode: 'enabled' as const, budgetTokens: 40_000 }])(
    'keeps native10 output/reasoning headroom after native11 source interning (%j)', thinking => {
      const budget = createCourseOutputBudget({ resource: 'slide', thinking });
      for (const length of [0, 1, 100, 992, 1024, 1025, 5000]) {
        const prompt = '原始资料'.repeat(length);
        const system = `native schema\n## PPT_RESTORED_NATIVE_4615\n## ${ARCHIVED_COMPLETE_DISPLAY_SLIDE_PROMPT_VERSION}`;
        for (const version of [ARCHIVED_INTERNED_SOURCE_SLIDE_PROMPT_VERSION, ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION, RESTORED_SLIDE_PROMPT_VERSION]) {
          const current = system.replace(ARCHIVED_COMPLETE_DISPLAY_SLIDE_PROMPT_VERSION, version);
          expect(budget(current, prompt)).toBe(budget(system, prompt));
        }
      }
    },
  );

  it.each([undefined, { mode: 'disabled' as const }, { mode: 'enabled' as const, budgetTokens: 40_000 }])(
    'keeps native13 and native14 output and reasoning at least at the complete native12 allowance (%j)', thinking => {
      for (const policyVersion of ['course-output-budget-v2', 'course-output-budget-v3'] as const) {
        for (const modelOutputWindow of [undefined, 131072]) {
          const budget = createCourseOutputBudget({ resource: 'slide', policyVersion, thinking, modelOutputWindow });
          for (const length of [0, 1, 992, 1024, 5000]) {
            const originalSystem = `complete native schema\n## PPT_RESTORED_NATIVE_4615\n## ${ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION}`;
            for (const version of [ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION, RESTORED_SLIDE_PROMPT_VERSION, COHERENT_SOURCE_SLIDE_PROMPT_VERSION, OBSERVATION_LED_SLIDE_PROMPT_VERSION]) {
              const currentSystem = originalSystem.replace(ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION, version);
              const prompt = '完整采用正文与可见图式条件。'.repeat(length);
              expect(budget(currentSystem, prompt)).toBeGreaterThanOrEqual(budget(originalSystem, prompt));
            }
          }
        }
      }
    },
  );

  it.each([undefined, { mode: 'disabled' as const }, { mode: 'enabled' as const, budgetTokens: 40_000 }])(
    'preserves the same-task output and reasoning allocation when instructions shrink (%j)', thinking => {
      const original = { system: '完整的既有生成要求'.repeat(1000), prompt: '全部实际采用的原始资料'.repeat(1000) };
      const settings = { resource: 'narration' as const, modelOutputWindow: 393_216, thinking };
      const previous = createCourseOutputBudget(settings);
      const current = createCourseOutputBudget({ ...settings, minimumInput: original });
      expect(current('清晰的职责要求', '全部资料')).toBe(previous(original.system, original.prompt));
      expect(current(original.system.repeat(2), original.prompt)).toBe(previous(original.system.repeat(2), original.prompt));
      expect(current.policyVersion).toBe(previous.policyVersion);
      expect(createCourseOutputBudget({ ...settings, modelOutputWindow: 12_000, minimumInput: original })('', '')).toBe(12_000);
    },
  );

  it('allocates a single slide independently of a very large model capacity', () => {
    const budget = createCourseOutputBudget({ resource: 'slide', modelOutputWindow: 393_216 });
    expect(budget('Return slide DSL.', 'Explain a concept.')).toBeGreaterThan(32_768);
    expect(budget('Return slide DSL.', 'Explain a concept.')).toBeLessThan(65_536);
  });

  it('grows with actual multilingual input and executable resource size', () => {
    const slide = createCourseOutputBudget({ resource: 'slide', thinking: { mode: 'disabled' } });
    const widget = createCourseOutputBudget({ resource: 'interactive', thinking: { mode: 'disabled' } });
    expect(slide('schema', '中文课程材料'.repeat(2000))).toBeGreaterThan(slide('schema', '概念'));
    expect(widget('schema', '概念')).toBeGreaterThan(slide('schema', '概念'));
    expect(slide('schema'.repeat(4000), '概念')).toBeGreaterThan(slide('schema', '概念'));
  });

  it('reserves original animation artwork and complete stages without reducing legacy action or reasoning budgets', () => {
    const thinking = { mode: 'enabled' as const, budgetTokens: 36_000 };
    const actions = createCourseOutputBudget({ resource: 'actions', thinking });
    const animation = createCourseOutputBudget({ resource: 'teaching-animation', thinking });
    expect(animation('scene schema', '完整循环与两个分支')).toBeGreaterThanOrEqual(actions('scene schema', '完整循环与两个分支') + 16_384);
    expect(createCourseOutputBudget({ resource: 'actions', thinking: { mode: 'disabled' } })('', '')).toBe(17_408);
    expect(createCourseOutputBudget({ resource: 'teaching-animation', modelOutputWindow: 64_000, thinking })('', '')).toBe(64_000);
    expect(thinking).toEqual({ mode: 'enabled', budgetTokens: 36_000 });
  });

  it('reserves reasoning space for unknown provider defaults, but not explicit off', () => {
    const defaults = createCourseOutputBudget({ resource: 'narration' });
    const off = createCourseOutputBudget({ resource: 'narration', thinking: { mode: 'disabled' } });
    const legacyOff = createCourseOutputBudget({ resource: 'narration', thinking: { enabled: false } });
    // Unknown provider defaults reserve one visible-output allowance for
    // reasoning. Narration currently has a 32K visible allowance, so the
    // default budget is exactly one such allowance above explicit-off.
    expect(defaults('', '') - off('', '')).toBe(32_768);
    expect(legacyOff('', '')).toBe(off('', ''));
  });

  it('preserves an explicit reasoning allowance without modifying its configuration', () => {
    const thinking = { mode: 'enabled' as const, budgetTokens: 40_000 };
    const budget = createCourseOutputBudget({ resource: 'slide', thinking });
    const off = createCourseOutputBudget({ resource: 'slide', thinking: { mode: 'disabled' } });
    expect(budget('', '') - off('', '')).toBeGreaterThanOrEqual(39_000);
    expect(thinking).toEqual({ mode: 'enabled', budgetTokens: 40_000 });
  });

  it('respects finite model capacity and handles unknown capacity and dynamic thinking', () => {
    expect(createCourseOutputBudget({ resource: 'slide', modelOutputWindow: 12_000 })('', '')).toBe(12_000);
    for (const modelOutputWindow of [undefined, NaN, Infinity, 0, -1]) {
      const budget = createCourseOutputBudget({
        resource: 'slide', modelOutputWindow, thinking: { mode: 'enabled', budgetTokens: -1 },
      })('', '');
      expect(Number.isFinite(budget)).toBe(true);
      expect(budget).toBeGreaterThan(32_768);
    }
  });
});

describe('interactive prompt budget compatibility', () => {
  // UTF-8 sizes of the actual pre-rewrite rendered instructions, with task
  // fields empty (game includes its legacy default scoring JSON). Keep only this
  // budget projection, never the conflicting old instructions themselves.
  const templateSources = [
    { source: 'package', build: buildPackagedPrompt, gameBytes: 17_368, simulationBytes: 13_146,
      codeBytes: 8_228, diagramBytes: 6_348, visualization3dBytes: 19_977 },
    { source: 'app', build: buildAppPrompt, gameBytes: 17_002, simulationBytes: 15_492,
      codeBytes: 13_568, diagramBytes: 8_427, visualization3dBytes: 24_409 },
  ] as const;
  const teacherThinking: (ThinkingConfig | undefined)[] = [
    undefined,
    { mode: 'disabled' },
    { effort: 'high' },
    { mode: 'enabled', budgetTokens: 40_000 },
  ];

  for (const template of templateSources) {
    it.each(['code', 'diagram', 'visualization3d'] as const)(
      `${template.source} %s keeps the complete HEAD budget after task-contract integration`, (kind) => {
        for (const repetitions of [1, 2_000]) {
          const title = '原学习任务';
          const description = '保留已采用的操作与完成条件';
          const keyPoints = '完整保留教材事实、必要条件与讲稿。'.repeat(repetitions);
          const languageDirective = '使用中文';
          const pblContext = template.source === 'app' ? '已确认项目范围' : '';
          const objects = ['原物体'];
          const interactions = ['原操作'];
          const adoptedTask = { language: 'python', diagramType: 'flowchart', visualizationType: 'geometry',
            task: description, objects, interactions, feedback: '显示本次证据', completion: '满足原条件' };
          const prompt = template.build(`${kind}-content`, { title, description, keyPoints, languageDirective, pblContext,
            programmingLanguage: 'python', diagramType: 'flowchart', visualizationType: 'geometry',
            objects, interactions, starterCode: '', testCases: '', hints: '', adoptedTask,
            interactionPlan: { initialVisibleTargetIds: ['adopted-target'] } })!;
          const dynamicFields = [title, description, keyPoints, languageDirective, pblContext,
            ...(kind === 'code' ? ['python', 'python'] : kind === 'diagram' ? ['flowchart']
              : ['geometry', 'geometry', JSON.stringify(objects, null, 2), JSON.stringify(interactions, null, 2)])];
          const staticBytes = template[`${kind}Bytes`];
          const wrapper = '\n原始资料与原讲稿：' + '保留全文。'.repeat(repetitions);
          for (const thinking of teacherThinking) for (const modelOutputWindow of [undefined, 12_000, 128_000]) {
            const budget = createCourseOutputBudget({ resource: 'interactive', thinking, modelOutputWindow });
            expect(budget(prompt.system, prompt.user + wrapper)).toBeGreaterThanOrEqual(
              budget('L'.repeat(staticBytes - 1), dynamicFields.join('') + wrapper),
            );
          }
        }
      },
    );

    it.each(['quiz', 'game', 'simulation'] as const)(
      `${template.source} %s preserves the old same-task budget for short and long input`,
      (kind) => {
        let previousBudget = 0;
        for (const repetitions of [1, 2_000]) {
          const title = '比较决策依据';
          const description = '按已采用的任务观察并解释结果。';
          const keyPoints = '保留条件、事实和实际反馈。'.repeat(repetitions);
          const languageDirective = '使用中文。';
          const pblContext = template.source === 'app' ? '本页只实现已采用任务。' : '';
          const variables = '入射角、介质';
          const gameType = kind === 'quiz' ? 'quiz' : 'matching';
          const prompt = template.build(kind === 'simulation' ? 'simulation-content' : 'game-content', {
            title, description, keyPoints, languageDirective, pblContext,
            conceptName: title, conceptOverview: description, variables, designIdea: '',
            gameType, isQuiz: kind === 'quiz', isGame: kind === 'game', scoring: null,
            adoptedTask: { gameType, task: description }, interactionPlan: null,
          })!;
          // The old template included every one of these task fields once.
          // Wrappers retain their entire source/manuscript payload on both
          // sides; they must not be replaced by a constant total-input floor.
          const wrapper = '\n原始资料与讲稿：' + '保持同一份完整来源。'.repeat(repetitions);
          const dynamicFields = kind === 'simulation'
            ? [title, description, keyPoints, variables, languageDirective, pblContext]
            : [title, gameType, description, keyPoints, languageDirective, pblContext];
          const staticBytes = kind === 'simulation' ? template.simulationBytes : template.gameBytes;
          // Subtract the one message separator, which the allocator adds back.
          const legacySystemProjection = 'L'.repeat(staticBytes - 1);
          const legacyUserProjection = dynamicFields.join('') + wrapper;
          const system = 'Production lifecycle wrapper\n' + prompt.system;
          const legacySystem = 'Production lifecycle wrapper\n' + legacySystemProjection;
          for (const thinking of teacherThinking) {
            const originalThinking = thinking && { ...thinking };
            for (const modelOutputWindow of [undefined, 12_000, 128_000]) {
              const budget = createCourseOutputBudget({ resource: 'interactive', thinking, modelOutputWindow });
              expect(budget(system, prompt.user + wrapper)).toBeGreaterThanOrEqual(
                budget(legacySystem, legacyUserProjection),
              );
              if (modelOutputWindow !== undefined) {
                expect(budget(system, prompt.user + wrapper)).toBeLessThanOrEqual(modelOutputWindow);
              }
            }
            expect(thinking).toEqual(originalThinking);
          }
          const currentBudget = createCourseOutputBudget({ resource: 'interactive', thinking: { mode: 'disabled' } })(
            system, prompt.user + wrapper,
          );
          expect(currentBudget).toBeGreaterThan(previousBudget);
          previousBudget = currentBudget;
        }
      },
    );
  }

  it('applies the preserved complexity only to rewritten activity content', () => {
    const system = '# Educational activity HTML generator';
    const interactive = createCourseOutputBudget({ resource: 'interactive', thinking: { mode: 'disabled' } });
    const slide = createCourseOutputBudget({ resource: 'slide', thinking: { mode: 'disabled' } });
    const sameBytes = 'x'.repeat(new TextEncoder().encode(system).byteLength);
    expect(interactive(system, '') - interactive(sameBytes, '')).toBe(4_096);
    expect(slide(system, '')).toBe(slide(sameBytes, ''));
  });

  it('records the selected budget contract and preserves the v2 allocation on resumed activity prompts', () => {
    const thinking = { effort: 'high' as const };
    const legacy = createCourseOutputBudget({ resource: 'interactive', thinking, policyVersion: 'course-output-budget-v2' });
    const latest = createCourseOutputBudget({ resource: 'interactive', thinking });
    expect(legacy.policyVersion).toBe('course-output-budget-v2');
    expect(latest.policyVersion).toBe('course-output-budget-v3');
    for (const repetitions of [1, 2_000]) {
      const task = '完整原任务和讲稿。'.repeat(repetitions);
      const prompt = buildPackagedPrompt('game-content', { title: '', gameType: '', description: '',
        keyPoints: task, languageDirective: '', isQuiz: false, scoring: null, adoptedTask: null, interactionPlan: null })!;
      const original = legacy('L'.repeat(17_367), task);
      expect(legacy(prompt.system, prompt.user)).toBeGreaterThanOrEqual(original);
      expect(latest(prompt.system, prompt.user)).toBeGreaterThanOrEqual(original);
    }
    expect(thinking).toEqual({ effort: 'high' });
  });
});

describe('course execution work estimates', () => {
  it('preserves teacher-selected depth and reserves more work for higher effort', () => {
    const low = createCourseOutputBudget({ resource: 'slide', thinking: { effort: 'low' } })('', '');
    const high = createCourseOutputBudget({ resource: 'slide', thinking: { effort: 'high' } })('', '');
    const max = createCourseOutputBudget({ resource: 'slide', thinking: { effort: 'max' } })('', '');
    expect(high).toBeGreaterThan(low);
    expect(max).toBeGreaterThan(high);
    expect(createCourseOutputBudget({ resource: 'slide', thinking: { level: 'high' } })('', '')).toBe(high);
    expect(createCourseOutputBudget({ resource: 'slide', thinking: { effort: 'high', budgetTokens: 8000 } })('', ''))
      .toBe(createCourseOutputBudget({ resource: 'slide', thinking: { effort: 'low', budgetTokens: 8000 } })('', ''));
    const policy = resolveCourseExecutionBudgetOptions({});
    expect(calculateCourseExecutionDurationMs(high, 180000, policy))
      .toBeGreaterThan(calculateCourseExecutionDurationMs(low, 180000, policy));
  });

  it('calculates per-request deadlines and independently honors the operator ceiling', () => {
    const policy = { minTokensPerSecond: 20, startupAllowanceMs: 120000, maxDurationMs: 7200000 };
    expect(calculateCourseExecutionDurationMs(10000, 180000, policy)).toBe(620000);
    expect(calculateCourseExecutionDurationMs(100000, 180000, policy)).toBe(5120000);
    expect(calculateCourseExecutionDurationMs(200000, 180000, policy)).toBe(7200000);
    expect(calculateCourseExecutionDurationMs(200000, 180000, { ...policy, maxDurationMs: 100000 })).toBe(100000);
    expect(calculateCourseExecutionDurationMs(undefined, 180000, policy)).toBe(180000);
  });

  it('supports calibrated throughput and preserves existing explicit stream ceiling configuration', () => {
    const policy = resolveCourseExecutionBudgetOptions({
      OPENPBL_COURSE_MIN_TOKENS_PER_SECOND: '12',
      OPENPBL_COURSE_STARTUP_ALLOWANCE_MS: '60000',
      OPENPBL_LLM_STREAM_MAX_DURATION_MS: '900000',
    });
    expect(policy).toEqual({ minTokensPerSecond: 12, startupAllowanceMs: 60000, maxDurationMs: 900000 });
    expect(resolveCourseExecutionBudgetOptions({ OPENPBL_COURSE_MIN_TOKENS_PER_SECOND: '-1' }).minTokensPerSecond).toBe(20);
    expect(() => calculateCourseExecutionDurationMs(1000, 1000, { ...policy, minTokensPerSecond: 0 })).toThrow('Invalid');
  });
});
