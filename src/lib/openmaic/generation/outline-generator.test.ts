import { OPENMAIC_COHERENCE_INTERACTIVE_POLICY } from '@openmaic/generation';
import { describe, expect, it } from "vitest";
import {
  applyOutlineFallbacks,
  generateSceneOutlinesFromRequirements,
  normalizeSceneOutlinesForDuration,
  inferQuizOutlineDurationSec,
} from "./outline-generator";
import { buildOpenMaicBaselineOutlinePrompt } from "./openmaic-baseline";
import { DEFAULT_PBL_COURSE_CONFIG } from '@/lib/pbl-course-config';
import { COURSE_GENERATION_POLICY_VERSION } from './course-generation-policy';
import { interactionModePrompt } from './interaction-mode-policy';
import type { SceneOutline, UserRequirements } from "@openmaic/lib/types/generation";

const legacyPblOutline: SceneOutline = {
  id: "legacy-pbl",
  type: "pbl",
  title: "个人项目展示",
  description: "旧版 PBL 场景",
  keyPoints: [],
  order: 1,
  pblConfig: {
    projectTopic: "个人项目",
    projectDescription: "旧版个人项目场景",
    targetSkills: ["方案设计"],
  },
};

describe("PBL outline fallbacks", () => {
  it.each(['pbl', 'task'] as const)('keeps continuous explanation at the actual %s host entry while saved requests retain their wording', async (planner) => {
    const base: UserRequirements = { requirement: '完整讲清能源转换的原理与案例', generationMode: 'standard',
      ...(planner === 'pbl' ? { pblProfile: { ...DEFAULT_PBL_COURSE_CONFIG, generationTemplate: 'pbl-six-stage' } } : { taskEngineMode: true }) };
    const capture = async (generationPolicyVersion: UserRequirements['generationPolicyVersion']) => {
      let captured = { system: '', user: '' };
      const result = await generateSceneOutlinesFromRequirements({ ...base, generationPolicyVersion }, undefined, undefined, async (system, user) => {
        captured = { system, user };
        return JSON.stringify({ languageDirective: '中文', outlines: [{ id: 'case', type: 'slide', title: '能源转换',
          description: '完整说明原理与可见示范', keyPoints: ['原理与案例'], order: 0 }] });
      });
      expect(result.success).toBe(true);
      return captured;
    };
    const current = await capture(COURSE_GENERATION_POLICY_VERSION);
    expect(current.system.endsWith(interactionModePrompt(base))).toBe(true);
    expect(current.system).toContain('Do not add independent question segments, thinking or observation waits');
    expect(current.system + current.user).not.toMatch(/concrete thinking question followed by reasons|short thinking pause belong|brief thinking\/observation|reserve brief thinking and observation time|leave a short thinking pause/);
    const saved = await capture('course-first-pass-v53-upfront-capabilities-and-illustrated-cases');
    for (const generationPolicyVersion of [
      'course-first-pass-v54-case-image-state-consistency', 'course-first-pass-v55-relation-led-visual-teaching',
      'course-first-pass-v56-background-case-provenance-and-inline-labels',
    ] as const) expect(await capture(generationPolicyVersion)).toEqual(saved);
    expect(saved.system).not.toContain('Do not add independent question segments');
    expect(saved.system).toContain(planner === 'pbl' ? 'a concrete thinking question followed by reasons' : 'a short thinking pause belong within the lecture');
  });

  it.each([undefined, 'course-first-pass-v35-measured-section-pagination' as const])(
    'applies the same interaction opt-in to the specialized batch planner (saved policy=%s)', async (generationPolicyVersion) => {
      let calls = 0;
      let system = '';
      const result = await generateSceneOutlinesFromRequirements({ requirement: '案例分析', taskEngineMode: true,
        generationMode: 'standard', generationPolicyVersion }, undefined, undefined, async (prompt) => {
        calls += 1;
        system = prompt;
        return JSON.stringify({ languageDirective: '中文', outlines: [{ id: 'case', type: 'interactive', title: '案例分析',
          description: '已给案例的背景、行动与观察结果。', keyPoints: ['原案例事实'], order: 0,
          widgetType: 'simulation', widgetOutline: { concept: '比较' } }] });
      });
      expect(calls).toBe(1);
      expect(result.success).toBe(true);
      expect(result.data?.outlines[0]).toMatchObject({ type: generationPolicyVersion ? 'interactive' : 'slide',
        description: '已给案例的背景、行动与观察结果。' });
      expect(system.includes('teacher selected lecture mode before planning')).toBe(!generationPolicyVersion);
    },
  );
  it('keeps PPT guidance but removes model-authored boards when the teacher disables them', async () => {
    let capturedSystem = '';
    const result = await generateSceneOutlinesFromRequirements({ requirement: '讲解变量关系',
      enableInteractiveWhiteboard: false, teachingAnimationPolicy: 'teaching-animation-v5',
      whiteboardTeachingPolicy: 'reasoning-board-v1' }, undefined, undefined, async (system) => {
      capturedSystem = system;
      return JSON.stringify({ languageDirective: '中文', outlines: [{ id: 'page', type: 'slide', title: '变量关系',
        description: '解释变量之间的关系', keyPoints: ['变量'], order: 0, teachingToolPlan: [
          { id: 'board', tool: 'whiteboard', trigger: '推导时', purpose: '演示推导', content: ['条件'] },
          { id: 'focus', tool: 'spotlight', trigger: '说明时', purpose: '关注依据', content: ['变量'] },
        ] }] });
    });
    expect(result.success).toBe(true);
    expect(capturedSystem).toContain('Interactive whiteboard generation is disabled');
    expect(capturedSystem).not.toContain('视觉证据教学编排v4');
    expect(capturedSystem).not.toContain('Reasoning whiteboard policy (reasoning-board-v1)');
    expect(result.data?.outlines[0]?.teachingToolPlan?.map((plan) => plan.tool)).toEqual(['spotlight']);
  });
  it("adds difficulty-based board planning only to a pinned new outline request", async () => {
    let capturedSystem = "";
    let capturedUser = "";
    const requirements = { requirement: "推导变量之间的关系", whiteboardTeachingPolicy: 'reasoning-board-v1' as const };
    const result = await generateSceneOutlinesFromRequirements(requirements, "实际原文", undefined, async (system, user) => {
      capturedSystem = system;
      capturedUser = user;
      return JSON.stringify({ languageDirective: "中文", outlines: [{
        id: "reasoning", type: "slide", title: "变量推导", description: "从已知条件推到结论", keyPoints: ["条件", "结论"], order: 0,
      }] });
    });
    const baseline = buildOpenMaicBaselineOutlinePrompt(requirements, { pdfText: "实际原文" });
    expect(capturedSystem.startsWith(baseline.system)).toBe(true);
    expect(capturedUser).toBe(baseline.user);
    expect(capturedSystem).toContain('Reasoning whiteboard policy (reasoning-board-v1)');
    expect(capturedSystem).toContain('Speech length and missing PPT detail alone never justify opening it');
    expect(result.success).toBe(true);
    expect(result.data?.outlines[0]?.title).toBe("变量推导");
  });

  it("uses question workload only when quiz duration is unspecified", () => {
    const quiz: SceneOutline = { id: "quiz", type: "quiz", title: "核验", description: "一道选择题", keyPoints: [], order: 0,
      quizConfig: { questionCount: 1, questionTypes: ['single'], difficulty: 'easy' },
    };
    const inferred = applyOutlineFallbacks(quiz, true);
    expect(inferred.estimatedDuration).toBe(inferQuizOutlineDurationSec(quiz));
    expect(inferred.estimatedDuration).toBeLessThan(120);
    expect(applyOutlineFallbacks({ ...quiz, estimatedDuration: 300 }, true).estimatedDuration).toBe(300);
    expect(inferQuizOutlineDurationSec({ ...quiz, targetDurationSec: 180 })).toBe(180);
    expect(inferQuizOutlineDurationSec({ ...quiz, plannedTiming: { narrationSec: 20, learnerActivitySec: 80, transitionSec: 5, role: 'assessment' } })).toBe(105);
  });
  it("routes a standard production outline through the exact upstream one-click prompt", async () => {
    let capturedSystem = "";
    let capturedUser = "";
    const requirements = { requirement: "为初中生讲解变量之间的关系" };
    const result = await generateSceneOutlinesFromRequirements(
      requirements,
      "变量资料原文",
      undefined,
      async (system, user) => {
        capturedSystem = system;
        capturedUser = user;
        return JSON.stringify({
          languageDirective: "使用中文",
          outlines: [{
            id: "official-slide",
            type: "slide",
            title: "变量关系",
            description: "比较变量变化与结果。",
            keyPoints: ["自变量", "因变量"],
            order: 0,
          }],
        });
      },
    );
    const official = buildOpenMaicBaselineOutlinePrompt(requirements, {
      pdfText: "变量资料原文",
    });
    expect({ system: capturedSystem, user: capturedUser }).toEqual(official);
    expect(result.data?.outlines.map((outline) => outline.type)).toEqual(["slide"]);
  });

  it("preserves an AI semantic page plan instead of splitting by fixed seconds", () => {
    const result = normalizeSceneOutlinesForDuration([
      {
        id: "detail-1",
        type: "slide",
        title: "核心方法",
        description: "讲清方法、案例和练习。",
        keyPoints: ["概念", "方法", "案例", "练习"],
        order: 0,
        stageKey: "ai-learning",
        audience: "student",
        parentActivityId: "module-ai",
        targetDurationSec: 300,
        ttsPolicy: "target-duration",
      },
    ]);

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: "detail-1",
      targetDurationSec: 300,
      parentActivityId: "module-ai",
      ttsPolicy: "target-duration",
    });
    expect(result[0]?.segmentCount).toBeUndefined();
  });

  it.each([1500, 3000])("does not turn %s seconds of teacher facilitation time into extra PPT pages", (targetDurationSec) => {
    const result = normalizeSceneOutlinesForDuration([
      {
        id: "teacher-detail",
        type: "slide",
        title: "项目实践教师支架",
        description: "教师用这张 PPT 组织项目实践、巡视和反馈。",
        keyPoints: ["任务说明", "巡视反馈", "成果要求"],
        order: 0,
        stageKey: "practice",
        audience: "teacher",
        generationPurpose: "teacher-resource",
        targetDurationSec,
        ttsPolicy: "none",
      },
    ]);

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: "teacher-detail",
      targetDurationSec,
      ttsPolicy: "none",
    });
    expect(result[0]?.segmentCount).toBeUndefined();
  });

  it("keeps teacher scaffolds intact when audience metadata is incomplete", () => {
    const result = normalizeSceneOutlinesForDuration([
      {
        id: "practice-scaffold",
        type: "slide",
        title: "实践阶段主持提示",
        description: "教师主持项目实践。",
        keyPoints: ["时间提醒", "证据检查"],
        order: 0,
        stageKey: "practice",
        generationPurpose: "facilitation-scaffold",
        targetDurationSec: 1500,
      },
    ]);

    expect(result).toHaveLength(1);
    expect(result[0]?.id).toBe("practice-scaffold");
  });

  it("does not clone interactive activities or short slides", () => {
    const result = normalizeSceneOutlinesForDuration([
      {
        id: "interactive-1",
        type: "interactive",
        title: "练习",
        description: "完成练习。",
        keyPoints: ["练习"],
        order: 0,
        targetDurationSec: 300,
      },
      {
        id: "slide-1",
        type: "slide",
        title: "短讲解",
        description: "短讲解。",
        keyPoints: ["概念"],
        order: 1,
        targetDurationSec: 120,
      },
    ]);

    expect(result.map((outline) => outline.id)).toEqual(["interactive-1", "slide-1"]);
  });

  it("keeps multiple AI-planned semantic details and their target allocation in order", () => {
    const result = normalizeSceneOutlinesForDuration([
      {
        id: "concept",
        type: "slide",
        title: "核心概念",
        description: "先建立概念模型。",
        keyPoints: ["概念"],
        order: 2,
        stageKey: "ai-learning",
        audience: "student",
        parentActivityId: "module-ai",
        targetDurationSec: 80,
        ttsPolicy: "target-duration",
      },
      {
        id: "practice",
        type: "interactive",
        title: "迁移练习",
        description: "用概念分析新情境。",
        keyPoints: ["应用"],
        order: 1,
        stageKey: "ai-learning",
        audience: "student",
        parentActivityId: "module-ai",
        targetDurationSec: 220,
        ttsPolicy: "target-duration",
      },
    ]);

    expect(result.map((outline) => outline.id)).toEqual(["concept", "practice"]);
    expect(result.map((outline) => outline.targetDurationSec)).toEqual([80, 220]);
  });

  it("converts legacy group PBL scenes to ordinary scenes in personal mode", () => {
    const result = applyOutlineFallbacks(legacyPblOutline, true, { personalProject: true });

    expect(result.type).toBe("slide");
    expect(result.pblConfig).toBeUndefined();
  });

  it("keeps legacy PBL scenes available when personal mode is not enabled", () => {
    const result = applyOutlineFallbacks(legacyPblOutline, true);

    expect(result.type).toBe("pbl");
  });
});

describe('OpenMAIC native outline planning', () => {
  it.each([false, true])('preserves native widget data through outline fallbacks (PBL %s)', async (pbl) => {
    const requirements: UserRequirements = { requirement: '比较 Python 包的依赖层级', generationMode: 'deep-interaction',
      interactiveGenerationPolicy: OPENMAIC_COHERENCE_INTERACTIVE_POLICY,
      ...(pbl ? { pblProfile: { ...DEFAULT_PBL_COURSE_CONFIG, generationTemplate: 'pbl-six-stage' } } : {}) };
    const planned = { id: 'inspect', type: 'interactive', title: '沿 Python 包向下查找依赖', stageKey: 'ai-learning',
      description: '展开依赖树', keyPoints: ['直接与间接依赖'], audience: 'student', widgetType: 'diagram',
      widgetOutline: { concept: '包依赖', nodes: [{ id: 'root', label: '包' }] } };
    let calls = 0;
    const result = await generateSceneOutlinesFromRequirements(requirements, undefined, undefined, async () => {
      calls++;
      return JSON.stringify({ languageDirective: '中文', outlines: [planned] });
    });
    expect(result.error).toBeUndefined();
    expect(calls).toBe(1);
    const page = result.data!.outlines[0]!;
    expect(page).toMatchObject({ type: 'interactive', widgetType: 'diagram', interactiveGenerationPolicy: OPENMAIC_COHERENCE_INTERACTIVE_POLICY });
    expect(applyOutlineFallbacks(page, true).widgetOutline).toEqual(planned.widgetOutline);
  });
});
