import { describe, expect, it, vi } from 'vitest';
import { OPENMAIC_COHERENCE_INTERACTIVE_POLICY, OPENMAIC_INTERACTIVE_GENERATION_POLICY } from '@openmaic/generation';
import type { SceneOutline } from '../types/generation';
import { activeInteractiveGenerationPolicy, newInteractiveGenerationPins, withInteractiveGenerationPolicy } from './interactive-generation-policy';
import { adaptOutlineToOpenMaicBaseline } from './openmaic-baseline';
import { generateSceneContent } from './scene-generator';

const deep = { generationMode: 'deep-interaction' as const, ...newInteractiveGenerationPins({ generationMode: 'deep-interaction' }) };
const html = '<html><body><input type="range" id="length"><output>4</output><script>document.querySelector("input").oninput = e => document.querySelector("output").value = e.target.value;</script></body></html>';
const page: SceneOutline = { id: 'native', order: 1, type: 'interactive', title: '观察长度', description: '改变长度，观察结果',
  keyPoints: ['初始为四个单位'], widgetOutline: { concept: '长度', designIdea: '调节可测量的跨度' },
  widgetType: 'simulation', design: '浅色背景和深蓝文字', interactiveGenerationPolicy: deep.interactiveGenerationPolicy };

describe('native OpenMAIC authoring boundary', () => {
  it('opts in on new deep requests only and respects saved policies', () => {
    expect(activeInteractiveGenerationPolicy(deep)).toBe(OPENMAIC_COHERENCE_INTERACTIVE_POLICY);
    expect(activeInteractiveGenerationPolicy({ generationMode: 'deep-interaction' })).toBeUndefined();
    expect(activeInteractiveGenerationPolicy({ ...deep, generationMode: 'standard' })).toBeUndefined();
    expect(activeInteractiveGenerationPolicy({ ...deep, interactiveGenerationPolicy: 'baseline-interactive-v2' })).toBe('baseline-interactive-v2');
    expect(withInteractiveGenerationPolicy(page).interactiveGenerationPolicy).toBeUndefined();
  });

  it('grounds the widget in shared facts without exposing internal context', async () => {
    const outline: SceneOutline = { ...page, teachingBrief: {
      schemaVersion: 1, explanation: 'private explanation', examples: [], conditions: [], evidence: [], assessmentFocus: 'private rubric',
      sharedContext: { caseId: 'private case id', learningPurpose: 'private purpose', caseFacts: ['初始为四个单位', '总量是十二升'],
        fixedWording: ['总量是十二升', '三个容器'], stableTerms: ['体积单位为升'], conceptBoundaries: ['private boundary'] },
    } };
    const frozen = structuredClone(outline);
    const writer = vi.fn(async (_system: string, _user: string) => html);
    await generateSceneContent(outline, writer);
    expect(writer).toHaveBeenCalledOnce();
    const user = writer.mock.calls[0]![1];
    expect(user.split('总量是十二升')).toHaveLength(2);
    expect(user).toContain('三个容器');
    expect(user).toContain('体积单位为升');
    expect(user).not.toContain('private');
    expect(outline).toEqual(frozen);
    for (const old of [OPENMAIC_INTERACTIVE_GENERATION_POLICY, 'baseline-interactive-v2', undefined] as const) {
      expect(adaptOutlineToOpenMaicBaseline({ ...outline, interactiveGenerationPolicy: old }).keyPoints).toEqual(page.keyPoints);
    }
    expect(adaptOutlineToOpenMaicBaseline({ ...outline, type: 'slide' }).keyPoints).toEqual(page.keyPoints);
  });

  it('uses only adopted page data and the actual speech around the learner turn in one native call', async () => {
    const identity = { textbookId: 'book', revisionId: 'rev' };
    const first = '初始位置为−2.5，向左为负方向。';
    const second = 'private sibling passage';
    const source = { ...identity, textbookTitle: 'private title', sectionPath: [], revisionVersion: 1 };
    const outline: SceneOutline = { ...page, knowledgePointIds: ['k'], teachingObjective: '比较位移',
      teachingBrief: { schemaVersion: 1, explanation: 'private notes', examples: [], conditions: [],
        evidence: [], assessmentFocus: 'private rubric', referenceSourceIds: [],
        sourceBindings: [{ ...identity, evidenceItemId: 'ev', sourceBlockIds: ['a'] }],
        sharedContext: { caseId: 'private', learningPurpose: 'private', caseFacts: ['private retelling'],
          fixedWording: [], stableTerms: [], conceptBoundaries: [] } } };
    const sourceEvidence = { selections: [], mappings: [], items: [{ id: 'ev', kind: 'source-block',
      source, content: first + second, completeSourceBlocks: [first, second].map((content, i) =>
        ({ sourceBlockId: i ? 'b' : 'a', content, source })) }] } as unknown as import('./openmaic-baseline').BaselineContentOptions['sourceEvidence'];
    const options = { sourceEvidence, sourceKnowledgePoints: [{ id: 'k', evidenceItemIds: ['ev'] }],
      canonicalNarration: { pageId: page.id, diagnostics: ['private diagnostics'],
        segments: ['试着向左移动。', '回到原点，位移为零。'].map((text, i) =>
          ({ text, id: String(i), pageId: page.id, semanticIds: [] })) } };
    const writer = vi.fn(async (_system: string, _user: string) => html);
    await generateSceneContent(outline, writer, options);
    expect(writer).toHaveBeenCalledOnce();
    const request = writer.mock.calls[0]![1];
    expect(request.split(first)).toHaveLength(2);
    expect(request).toContain('比较位移');
    const [intro, debrief] = options.canonicalNarration.segments;
    expect(request).toContain(intro!.text);
    expect(request.indexOf(debrief!.text)).toBeGreaterThan(request.indexOf(intro!.text));
    expect(request).not.toContain('private');
    await generateSceneContent(outline, writer, { ...options, sourceKnowledgePoints: [{ id: 'k', evidenceItemIds: [] }] });
    expect(writer.mock.calls[1]![1]).not.toContain(first);
  });

  it('preserves zero-valued code examples and starter indentation', async () => {
    const writer = vi.fn(async (_system: string, _user: string) => html);
    const starterCode = 'def turn(x):\n    return -x';
    await generateSceneContent({ ...page, widgetType: 'code', widgetOutline: {
      language: 'python', starterCode, testCases: [{ input: 0, expected: 0 }],
    } }, writer);
    const user = writer.mock.calls[0]![1];
    expect(user).toContain(starterCode);
    expect(user).toMatch(/"input"\s*:\s*0\s*,\s*"expected"\s*:\s*0/);
  });

  it('does not re-author or fall back to local repairs for broken inline scripts', async () => {
    const call = vi.fn(async () => '<html><body><script>const x = ;</script></body></html>');
    const onFailure = vi.fn();
    expect(await generateSceneContent(page, call, { onFailure })).toBeNull();
    expect(call).toHaveBeenCalledOnce();
    expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({ code: 'invalid-model-output' }));
  });
});
