import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { LanguageModel } from 'ai';
import type { Course } from '@/lib/session/types';
import type { Scene } from '@/lib/openmaic/types/stage';
import type { SpeechAction } from '@/lib/openmaic/types/action';
import { createCourseGenerationAiCall, type CourseGenerationAiCallContext } from '@/lib/openmaic/server/course-generation-ai-call';
import { runWithCourseGenerationLlmContext, withCourseGenerationLlmSlot } from '@/lib/course-generation/llm-concurrency';
import { generateCourseMindMap, validateCourseMindMap, type CourseMindMapCheckpoint } from './generation';
import { resolveCourseMindMapBindings } from './bindings';
import { computeCourseMindMapBindingFingerprint, computeCourseMindMapSourceFingerprint,
  computeLegacyCourseMindMapSourceFingerprint, courseMindMapSource } from './source';
import type { CourseMindMap } from './types';

const course = { id: 'course', name: '抛锚式教学法', learningObjectives: ['解释特征与流程'], content: {
  knowledgePoints: [{ id: 'kp', name: '抛锚式教学法的特征与实施流程', description: '讲清特征及流程', evidenceItemIds: ['ev'] }],
  courseEvidence: { items: [{ id: 'ev', title: '抛锚式教学', content: '先创设情境，再确定问题。',
    source: { textbookId: 'book', revisionId: 'r1' }, sourceSequences: [{ kind: 'ordered-steps', anchorSourceBlockId: 'b',
      steps: [{ label: '创设情境', sourceBlockId: 'b' }, { label: '确定问题', sourceBlockId: 'b' }] }] }], mappings: [] },
} } as unknown as Course;
const speechText = '先创设情境，再确定问题。';
const speech = (): SpeechAction => ({ id: 'speech', type: 'speech', text: speechText, audioUrl: '/audio/one.mp3',
  speechAlignment: { status: 'aligned', version: 'v1', textHash: createHash('sha256').update(speechText).digest('hex'),
    audioHash: 'a'.repeat(64), spans: Array.from(speechText, (text, index) => ({ text, startChar: index, endChar: index + 1,
      startMs: index * 100, endMs: (index + 1) * 100 })) } });
const scenes = (): Scene[] => [{ id: 'page', type: 'slide', title: '实施流程', order: 0, knowledgePointIds: ['kp'],
  content: { type: 'slide', canvas: { elements: [{ id: 'text', type: 'text', content: '<p>创设情境 → 确定问题</p>', left: 10 }] } },
  actions: [speech()] }] as unknown as Scene[];
const candidate = (): CourseMindMap => ({ schemaVersion: 1, rootId: 'root', sourceFingerprint: '', bindingFingerprint: '',
  nodes: [
    { id: 'root', label: '抛锚式教学法', knowledgePointIds: [] },
    { id: 'flow', label: '实施流程', parentId: 'root', knowledgePointIds: ['kp'] },
    { id: 'first', label: '创设情境', parentId: 'flow', knowledgePointIds: ['kp'], evidenceItemIds: ['ev'], order: 0 },
    { id: 'second', label: '确定问题', parentId: 'flow', knowledgePointIds: ['kp'], evidenceItemIds: ['ev'], order: 1 },
  ], relations: [], bindings: [{ sceneId: 'page', defaultNodeId: 'flow', cues: [
    { speechId: 'speech', nodeId: 'first', anchor: { quote: '创设情境' } },
    { speechId: 'speech', nodeId: 'second', anchor: { quote: '确定问题' } },
  ] }], diagnostics: [] });

describe('course mind map source identity', () => {
  it('limits trial teaching to actual scenes and honors explicit adoption before valid source mappings', () => {
    const current = structuredClone(course);
    current.content.knowledgePoints = [
      { id: 'kp', name: '实际讲授', description: '', evidenceItemIds: [] },
      { id: 'mapped', name: '旧身份映射', description: '', sourceId: 'source-mapped' },
      { id: 'other', name: '未试讲内容', description: '', evidenceItemIds: ['other-evidence'] },
    ];
    current.content.courseEvidence!.items = ['ev', 'mapped-evidence', 'none-evidence', 'other-evidence']
      .map((id) => ({ ...structuredClone(course.content.courseEvidence!.items[0]!), id }));
    current.content.courseEvidence!.mappings = [
      { sourceKnowledgePointId: 'kp', sourceKnowledgePointName: '', status: 'direct', evidenceItemIds: ['ev'], rationale: '' },
      { sourceKnowledgePointId: 'source-mapped', sourceKnowledgePointName: '', status: 'partial', evidenceItemIds: ['mapped-evidence'], rationale: '' },
      { sourceKnowledgePointId: 'mapped', sourceKnowledgePointName: '', status: 'none', evidenceItemIds: ['none-evidence'], rationale: '' },
      { sourceKnowledgePointId: 'other', sourceKnowledgePointName: '', status: 'direct', evidenceItemIds: ['other-evidence'], rationale: '' },
    ];
    const trial = scenes();
    trial[0]!.knowledgePointIds = ['kp', 'mapped'];
    const source = courseMindMapSource(current, trial);
    expect(source.knowledgePoints.map((point) => point.id)).toEqual(['kp', 'mapped']);
    expect(source.evidence.map((item) => item.id)).toEqual(['mapped-evidence']);
    current.content.knowledgePoints[0]!.evidenceItemIds = ['none-evidence'];
    expect(courseMindMapSource(current, trial).evidence.map((item) => item.id)).toEqual(['mapped-evidence', 'none-evidence']);
    current.content.knowledgePoints[0]!.evidenceItemIds = [];
    const fingerprint = computeCourseMindMapSourceFingerprint(current, trial);
    current.content.courseEvidence!.items.find((item) => item.id === 'other-evidence')!.content = '未讲授来源变更';
    expect(computeCourseMindMapSourceFingerprint(current, trial)).toBe(fingerprint);
    current.content.courseEvidence!.items.find((item) => item.id === 'mapped-evidence')!.content += '实际来源变更';
    expect(computeCourseMindMapSourceFingerprint(current, trial)).not.toBe(fingerprint);
  });
  it('excludes audio, layout and visual actions but includes actual speech and adopted evidence', () => {
    const original = scenes();
    const edited = scenes();
    const action = edited[0]!.actions![0] as SpeechAction;
    action.audioUrl = '/audio/two.mp3';
    action.speechAlignment!.spans[0]!.startMs = 5;
    edited[0]!.actions!.push({ id: 'spot', type: 'spotlight', elementId: 'text' });
    if (edited[0]!.content.type === 'slide') edited[0]!.content.canvas.elements[0]!.left = 500;
    expect(computeCourseMindMapSourceFingerprint(course, edited)).toBe(computeCourseMindMapSourceFingerprint(course, original));
    expect(computeCourseMindMapBindingFingerprint(edited)).not.toBe(computeCourseMindMapBindingFingerprint(original));
    action.text += '补充说明。';
    expect(computeCourseMindMapSourceFingerprint(course, edited)).not.toBe(computeCourseMindMapSourceFingerprint(course, original));
    const changed = structuredClone(course);
    changed.content.courseEvidence!.items[0]!.content += '独立学习是特征。';
    expect(computeCourseMindMapSourceFingerprint(changed, original)).not.toBe(computeCourseMindMapSourceFingerprint(course, original));
  });
  it('retains the teaching source when final images replace their reserved addresses', () => {
    const prepared = scenes();
    const page = prepared[0]!;
    if (page.content.type !== 'slide') throw new Error('Expected a slide');
    const image = { type: 'image' as const, id: 'illustration', src: 'img_diagram',
      left: 40, top: 20, width: 300, height: 240, rotate: 0, fixedRatio: true };
    page.content.canvas.elements.push(image);
    const expected = computeCourseMindMapSourceFingerprint(course, prepared);
    image.src = '/api/classrooms/map-room/media/diagram.png';
    expect(computeCourseMindMapSourceFingerprint(course, prepared)).toBe(expected);
  });
});

describe('authentic mind map speech anchors', () => {
  it('resolves multiple concepts within one speech without modifying the saved map', () => {
    const map = candidate();
    const result = resolveCourseMindMapBindings(map, scenes());
    expect(result.bindings[0]!.cues.map((cue) => cue.startMs)).toEqual([100, 700]);
    expect(map.bindings[0]!.cues.every((cue) => cue.startMs === undefined)).toBe(true);
  });
  it.each(['missing', 'stale-text', 'invalidated', 'gap', 'bad-span'])(
    'withholds timings when alignment is %s', (kind) => {
      const current = scenes();
      const action = current[0]!.actions![0] as SpeechAction;
      if (kind === 'missing') delete action.speechAlignment;
      if (kind === 'stale-text') action.text += '改变';
      if (kind === 'invalidated') action.audioInvalidated = true;
      if (kind === 'gap') action.speechAlignment!.spans.splice(2, 1);
      if (kind === 'bad-span') action.speechAlignment!.spans[2]!.text = '错';
      const map = candidate();
      map.bindings[0]!.cues[0]!.startMs = 999;
      expect(resolveCourseMindMapBindings(map, current).bindings[0]!.cues[0]!.startMs).toBeUndefined();
    });
  it('never focuses answer leaves during a quiz', () => {
    const map = candidate();
    const quiz = { ...scenes()[0], type: 'quiz' } as Scene;
    map.bindings[0]!.defaultNodeId = 'second';
    const result = resolveCourseMindMapBindings(map, [quiz]);
    expect(result.bindings[0]).toEqual({ sceneId: 'page', defaultNodeId: 'flow', cues: [] });
  });
});

describe('mind map validation and local recovery', () => {
  it('keeps the initial provider contract and complete source payload byte-for-byte', async () => {
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(candidate()));
    await generateCourseMindMap({ course, scenes: scenes(), aiCall });
    expect(createHash('sha256').update(aiCall.mock.calls[0]![0]).digest('hex'))
      .toBe('169d8a092db21d8fc8e703e3aef0e0bbeb035c253ddbf11cdb092f1441db6790');
    expect(aiCall.mock.calls[0]![1]).toBe(JSON.stringify({ source: courseMindMapSource(course, scenes()) }));
    expect(aiCall).toHaveBeenCalledOnce();
  });
  it('does not require unplayed targets and rejects evidence that the actual teaching did not adopt', () => {
    const trial = structuredClone(course);
    trial.content.knowledgePoints.push({ id: 'later', name: '未试讲知识点', description: '', evidenceItemIds: [] });
    expect(validateCourseMindMap(candidate(), trial, scenes()).issues).toEqual([]);
    trial.content.knowledgePoints[0]!.evidenceItemIds = [];
    expect(() => validateCourseMindMap(candidate(), trial, scenes())).toThrow('教材证据');
  });
  it('diagnoses a generic root label without treating it as a technical failure', () => {
    const map = candidate();
    map.nodes[0]!.label = '课程概念图';
    expect(validateCourseMindMap(map, course, scenes()).issues).toContain('根节点缺少实际课程主题，不能使用通用导图名称');
    map.nodes[0]!.label = course.name;
    expect(validateCourseMindMap(map, course, scenes()).issues).toEqual([]);
  });
  it('keeps concept detail separate from stable teaching target IDs and rejects invalid references', () => {
    expect(validateCourseMindMap(candidate(), course, scenes()).issues).toEqual([]);
    const invalid = candidate();
    invalid.nodes[2]!.parentId = 'unknown';
    expect(() => validateCourseMindMap(invalid, course, scenes())).toThrow('未连接');
    const badEvidence = candidate();
    badEvidence.nodes[2]!.evidenceItemIds = ['fabricated'];
    expect(() => validateCourseMindMap(badEvidence, course, scenes())).toThrow('教材证据');
  });
  it('authors a map from speech when no textbook evidence is adopted without treating speech IDs as evidence', async () => {
    const noTextbook = structuredClone(course);
    delete noTextbook.content.courseEvidence;
    const response = candidate();
    response.nodes[2]!.evidenceItemIds = ['speech-1'];
    const aiCall = vi.fn<(system: string) => Promise<string>>(async () => JSON.stringify(response));
    const result = await generateCourseMindMap({ course: noTextbook, scenes: scenes(), aiCall, omitEmptyTextbookEvidence: true });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(aiCall.mock.calls[0]![0]).not.toContain('"evidenceItemIds"');
    expect(result.nodes.map(node => node.id)).toEqual(response.nodes.map(node => node.id));
    expect(result.nodes.every(node => node.evidenceItemIds === undefined)).toBe(true);
    expect(result.bindings[0]?.cues).toHaveLength(2);
    await expect(generateCourseMindMap({ course, scenes: scenes(), aiCall, omitEmptyTextbookEvidence: true }))
      .rejects.toThrow('教材证据');
  });
  it('diagnoses flat structures, compound sentences, missing coverage and reversed real steps', () => {
    const map = candidate();
    map.nodes[2]!.order = 2;
    map.nodes[3]!.order = 1;
    expect(validateCourseMindMap(map, course, scenes()).issues.join()).toContain('顺序');
    map.nodes[2]!.parentId = 'root';
    map.nodes[3]!.parentId = 'root';
    map.nodes[1]!.label = '教师完整解释抛锚式教学法的全部特征以及实施流程。';
    map.bindings = [];
    expect(validateCourseMindMap(map, course, scenes()).issues.join()).toContain('一层并列');
    expect(validateCourseMindMap(map, course, scenes()).issues.join()).toContain('名称过长');
    expect(validateCourseMindMap(map, course, scenes()).issues.join()).toContain('缺少概念分支绑定');
  });
  it('retains a usable first draft with diagnostics and reuses it after audio changes without buying repairs', async () => {
    const flawed = candidate();
    flawed.nodes[1]!.label = '这里是一个过长的完整教学目标句子需要解释所有流程。';
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(flawed)).mockResolvedValueOnce(JSON.stringify(candidate()));
    const saved: CourseMindMapCheckpoint[] = [];
    const result = await generateCourseMindMap({ course, scenes: scenes(), aiCall, saveCheckpoint: (value) => { saved.push(structuredClone(value)); } });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(result.nodes).toEqual(flawed.nodes);
    expect(result.diagnostics.join()).toContain('名称过长');
    expect(saved.some((item) => item.phase === 'response-complete' && item.rawResponse && !item.bestCandidate)).toBe(true);
    const changedAudio = scenes();
    (changedAudio[0]!.actions![0] as SpeechAction).speechAlignment!.spans.forEach((span) => { span.startMs += 50; span.endMs += 50; });
    const reuse = vi.fn();
    const restored = await generateCourseMindMap({ course, scenes: changedAudio, aiCall: reuse, checkpoint: saved.at(-1) });
    expect(reuse).not.toHaveBeenCalled();
    expect(restored.nodes).toEqual(result.nodes);
    expect(restored.bindings[0]!.cues[0]!.startMs).toBe(150);
  });
  it('restores a saved response without another model call', async () => {
    const current = scenes();
    const resolveAiCall = vi.fn().mockRejectedValue(new Error('provider offline'));
    const result = await generateCourseMindMap({ course, scenes: current, resolveAiCall, checkpoint: {
      schemaVersion: 1, sourceFingerprint: computeCourseMindMapSourceFingerprint(course, current), attempts: 1,
      rawResponse: JSON.stringify(candidate()), phase: 'response-complete',
    } });
    expect(resolveAiCall).not.toHaveBeenCalled();
    expect(result.nodes).toEqual(candidate().nodes);
  });
  it('persists a parseable partial stream but never adopts it or pays again during recovery', async () => {
    const saved: CourseMindMapCheckpoint[] = [];
    const provider = vi.fn();
    const aiCall = Object.assign(provider, { withExecutionContext: (context: CourseGenerationAiCallContext) =>
      async (system: string, prompt: string) => {
        provider();
        await context.onResponse?.({ source: 'test', system, prompt, text: JSON.stringify(candidate()), complete: false });
        throw new Error('stream interrupted');
      } });
    await expect(generateCourseMindMap({ course, scenes: scenes(), aiCall,
      saveCheckpoint: (value) => { saved.push(structuredClone(value)); } })).rejects.toThrow('stream interrupted');
    expect(saved.at(-1)).toMatchObject({ attempts: 1, responseComplete: false, phase: 'response-partial' });
    const resume = vi.fn();
    await expect(generateCourseMindMap({ course, scenes: scenes(), aiCall: resume, checkpoint: saved.at(-1) }))
      .rejects.toMatchObject({ code: 'LLM_STREAM_INCOMPLETE' });
    expect(resume).not.toHaveBeenCalled();
    expect(provider).toHaveBeenCalledOnce();
  });
  it.each(['requesting', undefined] as const)('does not repay an interrupted request with historical phase %s', async (phase) => {
    const current = scenes();
    const aiCall = vi.fn();
    await expect(generateCourseMindMap({ course, scenes: current, aiCall, checkpoint: {
      schemaVersion: 1, sourceFingerprint: computeCourseMindMapSourceFingerprint(course, current), attempts: 1, phase,
    } })).rejects.toMatchObject({ code: 'LLM_STREAM_INCOMPLETE' });
    expect(aiCall).not.toHaveBeenCalled();
  });
  it('can resume after cancellation in the real provider queue without consuming an authoring attempt', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const controller = new AbortController();
    let checkpoint: CourseMindMapCheckpoint | undefined;
    const transport = vi.fn();
    const aiCall = createCourseGenerationAiCall({ model: { specificationVersion: 'v3', provider: 'test', modelId: 'test',
      supportedUrls: {}, doGenerate: transport, doStream: transport } as LanguageModel,
    vision: false, source: 'course-mind-map', signal: controller.signal });
    await runWithCourseGenerationLlmContext(async () => {
      const blockers = Array.from({ length: globalThis.__openPblCourseGenerationLlmLimiter!.snapshot().limit },
        () => withCourseGenerationLlmSlot(() => held));
      try {
        const pending = generateCourseMindMap({ course, scenes: scenes(), aiCall,
          saveCheckpoint: (value) => { checkpoint = value; } });
        const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        await vi.waitFor(() => expect(globalThis.__openPblCourseGenerationLlmLimiter!.snapshot().queued).toBe(1));
        controller.abort();
        await rejected;
        expect(checkpoint).toMatchObject({ attempts: 0, phase: 'queued' });
        expect(transport).not.toHaveBeenCalled();
      } finally { release(); await Promise.all(blockers); }
    });
    const resume = vi.fn().mockResolvedValue(JSON.stringify(candidate()));
    expect((await generateCourseMindMap({ course, scenes: scenes(), aiCall: resume, checkpoint })).nodes).toEqual(candidate().nodes);
    expect(resume).toHaveBeenCalledOnce();
  });
  it('keeps a saved candidate after restart without starting an unissued quality repair', async () => {
    const first = candidate();
    first.bindings = [];
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify(candidate()));
    const result = await generateCourseMindMap({ course, scenes: scenes(), aiCall, checkpoint: {
      schemaVersion: 1, sourceFingerprint: computeCourseMindMapSourceFingerprint(course, scenes()),
      attempts: 1, phase: 'queued', bestCandidate: first, rawResponse: JSON.stringify(first), complete: false,
    } });
    expect(aiCall).not.toHaveBeenCalled();
    expect(result.nodes).toEqual(first.nodes);
    expect(result.diagnostics.join()).toContain('缺少概念分支绑定');
  });
  it('keeps legacy completed work and protects legacy unknown requests after source scoping changes', async () => {
    const historical = structuredClone(course);
    historical.content.knowledgePoints.push({ id: 'unseen', name: '未试讲', description: '', evidenceItemIds: [] });
    const sourceFingerprint = computeLegacyCourseMindMapSourceFingerprint(historical, scenes());
    expect(sourceFingerprint).not.toBe(computeCourseMindMapSourceFingerprint(historical, scenes()));
    const aiCall = vi.fn();
    const existing = { ...candidate(), sourceFingerprint };
    const base = { schemaVersion: 1 as const, sourceFingerprint, attempts: 1 };
    const reused = await generateCourseMindMap({ course: historical, scenes: scenes(), aiCall,
      checkpoint: { ...base, bestCandidate: existing, complete: true } });
    expect(reused.nodes).toEqual(existing.nodes);
    expect(reused.sourceFingerprint).toBe(sourceFingerprint);
    await expect(generateCourseMindMap({ course: historical, scenes: scenes(), aiCall,
      checkpoint: { ...base, phase: 'requesting' } })).rejects.toMatchObject({ code: 'LLM_STREAM_INCOMPLETE' });
    expect(aiCall).not.toHaveBeenCalled();
  });
  it('preserves malformed raw output and never purchases a replacement automatically', async () => {
    const aiCall = vi.fn().mockResolvedValueOnce('broken JSON').mockResolvedValueOnce(JSON.stringify(candidate()));
    const saved: CourseMindMapCheckpoint[] = [];
    await expect(generateCourseMindMap({ course, scenes: scenes(), aiCall,
      saveCheckpoint: value => { saved.push(value); } })).rejects.toThrow('不可执行');
    expect(aiCall).toHaveBeenCalledOnce();
    expect(saved.at(-1)).toMatchObject({ attempts: 1, rawResponse: 'broken JSON', phase: 'evaluated' });
    const resume = vi.fn();
    await expect(generateCourseMindMap({ course, scenes: scenes(), aiCall: resume, checkpoint: saved.at(-1) }))
      .rejects.toThrow('不可执行');
    expect(resume).not.toHaveBeenCalled();
  });
  it('keeps one authoring attempt across transport callbacks without commissioning a quality repair', async () => {
    const first = candidate();
    first.bindings = [];
    const contexts: CourseGenerationAiCallContext[] = [];
    const saved: CourseMindMapCheckpoint[] = [];
    const responses = [JSON.stringify(first), JSON.stringify(candidate())];
    const aiCall = Object.assign(vi.fn(), { withExecutionContext: (context: CourseGenerationAiCallContext) => {
      contexts.push(context);
      return async () => {
        const event = { attempt: 1, totalAttempt: 1, queuedAt: 0, slotAcquiredAt: 0, queueMs: 0 };
        await context.onAttemptStarting?.(event);
        await context.onAttemptStarting?.({ ...event, attempt: 2, totalAttempt: 2 });
        return responses.shift()!;
      };
    } });
    await generateCourseMindMap({ course, scenes: scenes(), aiCall, saveCheckpoint: (state) => { saved.push(state); } });
    expect(contexts.map((context) => context.purpose)).toEqual(['initial']);
    expect(contexts[0]!.requestFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(saved.at(-1)!.attempts).toBe(1);
  });
  it('does not request worse alternatives or replace stable IDs in a usable first draft', async () => {
    const first = candidate();
    first.nodes[1]!.label = '完整讲授抛锚式教学法的全部特征与实施流程及其应用。';
    const worse = candidate();
    worse.bindings = [];
    const changedIds = candidate();
    changedIds.nodes[2]!.id = 'replacement';
    changedIds.bindings[0]!.cues[0]!.nodeId = 'replacement';
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(first)).mockResolvedValueOnce(JSON.stringify(worse))
      .mockResolvedValueOnce(JSON.stringify(changedIds));
    const result = await generateCourseMindMap({ course, scenes: scenes(), aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(result.nodes).toEqual(first.nodes);
    expect(result.diagnostics.join()).toContain('名称过长');
  });
  it('evaluates an already paid historical response without issuing another request', async () => {
    const first = candidate();
    first.bindings = [];
    const aiCall = vi.fn();
    const result = await generateCourseMindMap({ course, scenes: scenes(), aiCall, checkpoint: {
      schemaVersion: 1, sourceFingerprint: computeCourseMindMapSourceFingerprint(course, scenes()),
      attempts: 2, bestCandidate: first, rawResponse: JSON.stringify(candidate()),
      responseComplete: true, phase: 'response-complete', complete: false,
    } });
    expect(aiCall).not.toHaveBeenCalled();
    expect(result.nodes).toEqual(candidate().nodes);
    expect(result.diagnostics).toEqual([]);
  });
  it('retains executable content without a quality repair, but rejects wholly unparseable output', async () => {
    const first = candidate();
    first.bindings = [];
    let checkpoint: CourseMindMapCheckpoint | undefined;
    const aiCall = vi.fn().mockResolvedValueOnce(JSON.stringify(first)).mockRejectedValueOnce(new Error('provider unavailable'));
    const result = await generateCourseMindMap({ course, scenes: scenes(),
      saveCheckpoint: (value) => { checkpoint = value; },
      aiCall });
    expect(result.nodes).toEqual(first.nodes);
    expect(result.diagnostics.length).toBeGreaterThan(0);
    expect(aiCall).toHaveBeenCalledOnce();
    expect(result.diagnostics.join()).not.toContain('provider unavailable');
    const restored = await generateCourseMindMap({ course, scenes: scenes(), checkpoint, aiCall: vi.fn() });
    expect(restored.diagnostics).toEqual(result.diagnostics);
    await expect(generateCourseMindMap({ course, scenes: scenes(), aiCall: vi.fn().mockResolvedValue('broken JSON') }))
      .rejects.toThrow('不可执行');
  });
  it('includes every page and final speech in the model source without sending quiz answers', async () => {
    const full = Array.from({ length: 32 }, (_, index) => ({ ...scenes()[0]!, id: `page-${index}` }));
    full.push({ ...scenes()[0]!, id: 'quiz', type: 'quiz', content: { type: 'quiz', questions: [{ answer: 'SECRET_ANSWER' }] } } as unknown as Scene);
    const aiCall = vi.fn().mockResolvedValue(JSON.stringify({ ...candidate(), bindings: [] }));
    await generateCourseMindMap({ course, scenes: full, aiCall });
    const prompt = aiCall.mock.calls[0]![1] as string;
    expect(prompt).toContain('page-31');
    const input = JSON.parse(prompt) as { source: { scenes: Array<{ speech?: unknown[] }> } };
    expect(input.source.scenes.filter((scene) => scene.speech?.length)).toHaveLength(32);
    expect(prompt).not.toContain('SECRET_ANSWER');
  });
});
