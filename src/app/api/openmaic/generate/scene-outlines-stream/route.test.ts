import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ stream: vi.fn(), prompt: vi.fn(), baseline: false }));
vi.mock('@/lib/llm/classroom-capacity', () => ({ withClassroomAiStream: (call: (signal?: AbortSignal) => unknown, signal?: AbortSignal) => call(signal) }));
vi.mock('@openmaic/lib/ai/llm', () => ({ streamLLM: mocks.stream }));
vi.mock('@openmaic/lib/server/resolve-model', () => ({ resolveModelFromRequest: async () => ({ model: {}, modelInfo: {}, modelString: 'test:model' }) }));
vi.mock('@openmaic/lib/config/feature-flags', () => ({ resolveVocationalActive: () => false }));
vi.mock('@openmaic/lib/generation/generation-pipeline', () => ({
  formatImageDescription: () => '', formatImagePlaceholder: () => '', buildVisionUserContent: () => [],
  uniquifyMediaElementIds: (outlines: unknown) => outlines, formatTeacherPersonaForPrompt: () => '',
}));
vi.mock('@openmaic/lib/generation/outline-generator', () => ({ DEFAULT_LANGUAGE_DIRECTIVE: '中文',
  enforcePblOutlineContract: (outlines: unknown) => outlines, normalizeSceneOutlinesForDuration: (outlines: unknown) => outlines,
}));
vi.mock('@openmaic/lib/generation/student-slide-duration-policy', () => ({ splitLongStudentSlides: (outlines: unknown) => outlines }));
vi.mock('@openmaic/lib/generation/openmaic-baseline', async (original) => ({
  ...await original<typeof import('@/lib/openmaic/generation/openmaic-baseline')>(),
  shouldUseOpenMaicBaselineOutlines: () => mocks.baseline,
  buildOpenMaicBaselineOutlinePrompt: () => ({ system: 'baseline', user: 'request' }),
}));
vi.mock('@openmaic/lib/prompts', () => ({ PROMPT_IDS: { REQUIREMENTS_TO_OUTLINES: 'requirements-to-outlines' },
  buildPrompt: mocks.prompt,
}));

import { POST } from './route';
import { COURSE_GENERATION_POLICY_VERSION } from '@/lib/openmaic/generation/course-generation-policy';
import { interactionModePrompt } from '@/lib/openmaic/generation/interaction-mode-policy';

describe('streamed interaction opt-in', () => {
  beforeEach(() => {
    mocks.baseline = false;
    mocks.stream.mockReset();
    mocks.prompt.mockReset();
    mocks.prompt.mockReturnValue({ system: 'outline system', user: 'request' });
    mocks.stream.mockImplementation(() => ({ textStream: (async function* () {
      yield JSON.stringify({ languageDirective: '中文', outlines: [{ id: 'case', type: 'interactive', title: '原案例',
        description: '先建立完整案例。', keyPoints: ['原事实'], order: 0,
        widgetType: 'simulation', widgetOutline: { concept: '原案例' },
        interactionPlan: { version: 'guided-operation-v1', stages: [] },
      }] });
    })() }));
  });

  it.each(['pbl', 'task'] as const)('removes retired %s question/wait wording only in current streamed requests', async (planner) => {
    const original = planner === 'pbl' ? {
      system: 'Teach full facts with a concrete thinking question followed by reasons, then assessment.',
      user: 'reserve brief thinking and observation time for concrete questions and demonstrations; Ask a useful prediction or comparison question, leave a short thinking pause, then explain the answer.',
    } : {
      system: 'A useful prediction or comparison question and a short thinking pause belong within the lecture; follow with the full reasoning. Keep natural-speed narration, brief thinking/observation, transitions and assessments.',
      user: 'Teach the complete adopted case.',
    };
    mocks.prompt.mockImplementation(() => ({ ...original }));
    const request = async (generationPolicyVersion: string) => {
      const response = await POST(new NextRequest('http://localhost/api/openmaic/generate/scene-outlines-stream', {
        method: 'POST', body: JSON.stringify({ requirements: { requirement: '讲清原理与案例', generationMode: 'standard', generationPolicyVersion } }),
      }));
      await response.text();
      expect(response.status).toBe(200);
      return mocks.stream.mock.calls.at(-1)![0] as { system: string; prompt: string };
    };
    const current = await request(COURSE_GENERATION_POLICY_VERSION);
    expect(current.system.endsWith(interactionModePrompt({ generationMode: 'standard' }))).toBe(true);
    expect(current.system + current.prompt).not.toMatch(/concrete thinking question followed by reasons|short thinking pause belong|brief thinking\/observation|reserve brief thinking and observation time|leave a short thinking pause/);
    for (const generationPolicyVersion of [
      'course-first-pass-v53-upfront-capabilities-and-illustrated-cases', 'course-first-pass-v54-case-image-state-consistency',
      'course-first-pass-v55-relation-led-visual-teaching', 'course-first-pass-v56-background-case-provenance-and-inline-labels',
    ]) {
      const saved = await request(generationPolicyVersion);
      expect(saved.system).toBe(original.system);
      expect(saved.prompt).toBe(original.user);
    }
  });

  it('returns one failure event for an empty native draft and never asks the model a second time', async () => {
    mocks.baseline = true;
    mocks.stream.mockImplementation(() => ({ textStream: (async function* () {
      yield JSON.stringify({ languageDirective: '中文', outlines: [] });
    })() }));
    const response = await POST(new NextRequest('http://localhost/api/openmaic/generate/scene-outlines-stream', {
      method: 'POST', body: JSON.stringify({ requirements: { requirement: '讨论机械运动', generationMode: 'deep-interaction' } }),
    }));
    const events = (await response.text()).split('\n\n').filter(part => part.startsWith('data: '))
      .map(part => JSON.parse(part.slice(6)));
    expect(events.filter(event => event.type === 'error')).toHaveLength(1);
    expect(events.some(event => event.type === 'retry')).toBe(false);
    expect(mocks.stream).toHaveBeenCalledOnce();
    expect(mocks.stream.mock.calls[0]![0]).toMatchObject({ maxRetries: 0 });
  });

  it.each([false, true])('never emits an unselected interactive page, including incremental events (baseline=%s)', async (baseline) => {
    mocks.baseline = baseline;
    const response = await POST(new NextRequest('http://localhost/api/openmaic/generate/scene-outlines-stream', {
      method: 'POST', body: JSON.stringify({ requirements: { requirement: '讲解案例', generationMode: 'standard' } }),
    }));
    const events = (await response.text()).split('\n\n').filter((part) => part.startsWith('data: '))
      .map((part) => JSON.parse(part.slice(6)));
    expect(response.status).toBe(200);
    expect(events.find((event) => event.type === 'outline')?.data).toMatchObject({ type: 'slide', description: '先建立完整案例。' });
    expect(events.find((event) => event.type === 'done')?.outlines).toMatchObject([{ type: 'slide' }]);
    expect(JSON.stringify(events)).not.toContain('"widgetOutline"');
    expect(mocks.stream).toHaveBeenCalledOnce();
    if (!baseline) expect(mocks.prompt.mock.calls[0]?.[1]).toMatchObject({ lecturePlanning: true, operationPlanning: false, standardMode: false });
  });

  it.each([
    { generationMode: 'deep-interaction' },
    { generationMode: 'standard', generationPolicyVersion: 'course-first-pass-v35-measured-section-pagination' },
  ])('preserves a requested or historical interaction: %j', async (mode) => {
    const response = await POST(new NextRequest('http://localhost/api/openmaic/generate/scene-outlines-stream', {
      method: 'POST', body: JSON.stringify({ requirements: { requirement: '讲解案例', ...mode } }),
    }));
    const events = (await response.text()).split('\n\n').filter((part) => part.startsWith('data: ')).map((part) => JSON.parse(part.slice(6)));
    expect(events.find((event) => event.type === 'outline')?.data.type).toBe('interactive');
    expect(events.find((event) => event.type === 'done')?.outlines[0].type).toBe('interactive');
  });
});
