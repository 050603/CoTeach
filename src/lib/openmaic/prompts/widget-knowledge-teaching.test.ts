import { describe, expect, it } from 'vitest';
import { buildPrompt, PROMPT_IDS } from './index';

const widgetPromptIds = [
  PROMPT_IDS.CODE_CONTENT,
  PROMPT_IDS.DIAGRAM_CONTENT,
  PROMPT_IDS.GAME_CONTENT,
  PROMPT_IDS.SIMULATION_CONTENT,
  PROMPT_IDS.VISUALIZATION3D_CONTENT,
] as const;

describe('widget knowledge-teaching contract', () => {
  it.each(widgetPromptIds)('%s keeps event handlers in the executable DOM scope', (promptId) => {
    const prompt = buildPrompt(promptId, { title: '操作', description: '观察', keyPoints: '依据' });
    expect(prompt?.system).not.toMatch(/\bonclick\s*=/i);
  });
  it('keeps code execution on supported same-origin runtimes with recoverable failures', () => {
    const prompt = buildPrompt(PROMPT_IDS.CODE_CONTENT, {
      title: 'Python loop explorer',
      programmingLanguage: 'python',
      description: 'Observe how loop state changes.',
      keyPoints: '1. Loop state\n2. Iteration order',
    });
    const system = prompt?.system ?? '';

    expect(system).toContain('/api/openmaic/interactive-runtime/pyodide/pyodide.js');
    expect(system).toContain('document.baseURI');
    expect(system).toContain('Do not load `numpy`');
    expect(system).toContain('provide a retry button');
    expect(system).toContain('never render an endless loader');
    expect(system).not.toContain('TypeScript (via Babel CDN transpilation)');
  });

  it.each(widgetPromptIds)('%s requires a complete, non-decorative exploration loop', (promptId) => {
    const prompt = buildPrompt(promptId, {
      title: '测试主题',
      description: '测试描述',
      keyPoints: '1. 知识点 A\n2. 知识点 B',
    });
    const user = prompt?.user ?? '';

    expect(user).toContain('Objective Alignment');
    expect(user).toContain('No Decorative Interaction');
    expect(user).toContain('Explanatory Feedback');
    expect(user).toContain('Exploration Evidence');
    expect(user).toContain('predict');
    expect(user).toContain('observe');
    if (promptId === PROMPT_IDS.SIMULATION_CONTENT) {
      expect(user).toContain('not a quiz');
    }
    expect(user).toMatch(/no score|without points/);
    expect(user).not.toContain('correct/incorrect');
  });

  it('keeps the adopted practice and ready lifecycle in the actual game prompt', () => {
    const prompt = buildPrompt(PROMPT_IDS.GAME_CONTENT, {
      title: '三类决策', gameType: 'quiz', isQuiz: true,
      description: '按已采用任务完成分类并解释理由。', keyPoints: '分类依据',
      adoptedTask: { questions: ['分类决策场景'], responseMode: 'single-choice' },
      interactionPlan: { initialVisibleTargetIds: ['decision-table'] }, scoring: '',
    })!;
    expect(prompt.user).toContain('This is the adopted practice');
    expect(prompt.user).toContain('分类决策场景');
    expect(prompt.user).toContain('decision-table');
    expect(prompt.user).toContain('window.__maicActivity.ready()');
    expect(prompt.system).toContain("addEventListener('DOMContentLoaded'");
    expect(prompt.system).not.toContain('ALWAYS use inline onclick');
    expect(prompt.user).not.toContain('NOT A QUIZ');
    expect(prompt.system).not.toContain('Achievement popups');
  });

  it('keeps the adopted diagram visible without inventing a reveal sequence', () => {
    const prompt = buildPrompt(PROMPT_IDS.DIAGRAM_CONTENT, { title: '关系', description: '比较已有关系', keyPoints: '完整关系' })!;
    expect(prompt.system).toContain('Complete adopted graph visible');
    expect(prompt.user).toContain('Complete adopted structure visible');
    expect(prompt.system + prompt.user).not.toContain('First node visible');
    expect(prompt.system + prompt.user).not.toContain('**Step-by-step reveal**');
  });

  it.each(['五个场景均提交并查看反馈', '五个场景均正确判断并查看反馈'])(
    'keeps task completion distinct from answer feedback for adopted condition %s', (completion) => {
      const adoptedTask = { gameType: 'quiz', questions: [{ id: 'q1', correctOptionId: 'a' }], completion };
      const interactionPlan = { stages: [{ id: 'practice', completion }] };
      const prompt = buildPrompt(PROMPT_IDS.GAME_CONTENT, {
        title: '原题分类', gameType: 'quiz', isQuiz: true, adoptedTask, interactionPlan,
      })!;
      expect(prompt.user).toContain(JSON.stringify(adoptedTask, null, 2));
      expect(prompt.user).toContain(JSON.stringify(interactionPlan, null, 2));
      expect(prompt.system).toContain('An answer key specifies feedback; it does not imply a completion gate.');
      expect(prompt.system).toContain('record incorrect attempts as submitted too');
      expect(prompt.system).toContain('Only an explicitly adopted correctness or mastery condition');
      expect(prompt.user).toContain('Evaluate the\n  operation plan\'s required evidence');
    },
  );

  it.each(widgetPromptIds)('%s reports meaningful activity completion to playback', (promptId) => {
    const prompt = buildPrompt(promptId, {
      title: 'Activity completion contract',
      description: 'Learners must complete a meaningful task.',
      keyPoints: '1. Explain the target concept\n2. Apply it in a new case',
    });
    const user = prompt?.user ?? '';

    expect(user).toContain('Activity Completion Protocol');
    expect(user).toContain('window.__maicActivity.complete()');
    expect(user).toContain('window.__maicActivity.reset()');
    expect(user).toContain('data-activity-complete');
    expect(user).toMatch(/meaningful exploration/i);
    expect(user).toContain('Do not signal completion');
  });

  it.each([PROMPT_IDS.CODE_CONTENT, PROMPT_IDS.DIAGRAM_CONTENT, PROMPT_IDS.VISUALIZATION3D_CONTENT])(
    '%s implements supplied answers and completion without inventing an exploration quota', (promptId) => {
      const adoptedTask = { task: '按原题完成一次操作', questions: ['保留原题'], allowedAnswers: ['解释'],
        feedback: '显示实际操作结果', completion: '提交原题要求的证据' };
      const interactionPlan = { initialVisibleTargetIds: ['adopted-target'], stages: [{ segmentIds: ['saved-speech'] }] };
      const prompt = buildPrompt(promptId, { title: '操作', description: '原范围', keyPoints: '原事实', adoptedTask, interactionPlan })!;
      expect(prompt.user).toContain(JSON.stringify(adoptedTask, null, 2));
      expect(prompt.user).toContain(JSON.stringify(interactionPlan, null, 2));
      expect(prompt.user).toContain('The adopted task decides these requirements');
      expect(prompt.user).toContain('An open exploration stays open');
      expect(prompt.user).toContain("document.addEventListener('DOMContentLoaded'");
      expect(prompt.user).toContain('window.__maicActivity.ready()');
      expect(prompt.user).not.toMatch(/at least two|preserve two runs|not a quiz|must stop only|comparison summary is visible/i);
      expect(prompt.user).not.toMatch(/no score, answer key|no.*matching, sorting|do not require a correct selection/i);
    },
  );

  it.each(widgetPromptIds)('%s preserves the baseline classroom-to-widget action contract', (promptId) => {
    const prompt = buildPrompt(promptId, {
      title: 'Widget action contract',
      description: 'A meaningful learner activity.',
      keyPoints: '1. Observe a relationship',
    });
    const system = prompt?.system ?? '';

    expect(system).toContain('SET_WIDGET_STATE');
    expect(system).toContain('HIGHLIGHT_ELEMENT');
    expect(system).toContain('ANNOTATE_ELEMENT');
    expect(system).toContain('REVEAL_ELEMENT');
    expect(system).toContain("window.addEventListener('message'");
  });
});
