import { describe, expect, it, vi } from 'vitest';
import type { SceneOutline, GeneratedSlideContent } from '../types/generation';
import type { TeachingCasePresentation } from '../types/teaching-case';
import type { NarrationModuleOutput } from './action-binding-types';
import type { TeachingAnimationResource } from '../teaching-animation/types';
import { animationManuscriptFingerprint } from '../teaching-animation/resource';
import { compileManuscriptVisualActions, generateManuscriptVisualActions } from './manuscript-visual-actions';

const presentation: TeachingCasePresentation = { title: '两次观察', origin: 'source',
  parts: [{ text: '学生第一次记录了三片叶子。第二次只观察到两片，没有说明第三片的去向。', segmentIds: ['facts'] }], analysisSegmentId: 'analysis' };
const outline = (value = presentation): SceneOutline => ({ id: 'page', type: 'slide', title: '观察依据', description: '', keyPoints: [], order: 0,
  teachingBrief: { teachingPlan: { teachingSurface: 'ppt', casePresentation: value } } as SceneOutline['teachingBrief'] });
const narration: NarrationModuleOutput = { pageId: 'page', segments: [
  { id: 'facts', pageId: 'page', text: presentation.parts[0].text, semanticIds: [] },
  { id: 'analysis', pageId: 'page', text: '看不见第三片不代表它已经消失。需要继续寻找证据，再作判断。', semanticIds: [] },
] };
const content: GeneratedSlideContent = { elements: [{ id: 'claim', type: 'text', left: 40, top: 100, width: 900, height: 200, rotate: 0,
  content: '<p>没有观察到不等于不存在</p>', defaultFontName: 'Noto Sans SC', defaultColor: '#222' }] };
const at = (speechId: string, quote: string) => ({ speechId, speechAnchor: { quote, occurrence: 0 } });
const cues = [
  { type: 'spotlight', target: { elementId: 'claim' }, ...at('facts', '第一次') },
  { type: 'spotlight', target: { elementId: 'claim' }, ...at('analysis', '看') },
];
const compile = (extra: Partial<Parameters<typeof compileManuscriptVisualActions>[0]> = {}) =>
  compileManuscriptVisualActions({ outline: outline(), content, narration, output: { pageId: 'page', cues }, ...extra });

function animation(speechId: string, start: string, end: string): TeachingAnimationResource {
  return { kind: 'teaching-animation', version: 1, id: 'model-id', title: '观察', question: '观察到了什么',
    rationale: '展示对象', sourceBasis: [presentation.parts[0].text], visualIdea: '保留对象',
    manuscriptFingerprint: animationManuscriptFingerprint(narration.segments), width: 1280, height: 720,
    layers: [{ id: 'label', kind: 'text', label: '对象', text: '叶片', width: 300, height: 60, fontSize: 32 }],
    beats: [{ id: 'observe', goal: '显示对象', explanation: '建立实际观察', durationMs: 500,
      ...at(speechId, start), poses: [{ layerId: 'label', x: 50, y: 100 }] }], exit: at(speechId, end) };
}

describe('retired case presentation compatibility', () => {
  it.each(['guided-case-v1', 'guided-case-v2'] as const)('retains PPT cues and source images for historical %s cases', policy => {
    const page = outline({ ...presentation, resourceIds: ['original-picture'] });
    page.teachingBrief!.guidedTeachingPolicy = policy;
    const slide: GeneratedSlideContent = { ...content, elements: [...content.elements,
      { id: 'original-picture', type: 'image', left: 50, top: 180, width: 400, height: 300,
        rotate: 0, fixedRatio: true, src: '/uploads/original.png' }] };
    const before = structuredClone({ page, slide, narration });
    const result = compile({ outline: page, content: slide });
    expect(result.actions.some(action => action.type.startsWith('wb_'))).toBe(false);
    expect(result.actions.filter(action => action.type === 'spotlight')).toHaveLength(2);
    expect(result.actions.filter(action => action.type === 'speech').map(action => action.text))
      .toEqual(narration.segments.map(segment => segment.text));
    expect(result.issues).toEqual([]);
    expect({ page, slide, narration }).toEqual(before);
  });

  it('keeps an ordinary authored whiteboard even when its anchors overlap old case metadata', () => {
    const result = compile({ output: { pageId: 'page', cues: [], whiteboards: [{
      title: '原有教学白板', steps: [{ content: '没有观察到不等于不存在', ...at('facts', '第一次') }],
      exit: at('analysis', '需要继续寻找证据'),
    }] } });
    expect(result.actions).toContainEqual(expect.objectContaining({ type: 'wb_open' }));
    expect(result.actions).toContainEqual(expect.objectContaining({ type: 'wb_draw_text',
      content: expect.stringContaining('没有观察到不等于不存在') }));
    expect(result.issues.some(issue => issue.id.includes('case-overlap'))).toBe(false);
  });

  it('reads historical pause metadata without extending the current narration contract or inserting a control', () => {
    const savedNarration = { ...narration,
      segments: narration.segments.map(segment => ({ ...segment, pauseAfter: 'thinking' as const })) };
    const result = compile({ narration: savedNarration });
    expect(result.actions.filter(action => action.type === 'speech')).toEqual(
      narration.segments.map(segment => ({ id: segment.id, type: 'speech', text: segment.text })),
    );
    expect(result.actions.some(action => 'timelinePauseSec' in action || 'activityPauseSec' in action)).toBe(false);
    expect(result.actions.filter(action => action.type === 'spotlight')).toHaveLength(2);
  });

  it('keeps an ordinary animation that overlaps the historical case interval', () => {
    const resource = animation('facts', '第一次', '第二次');
    const result = compile({ teachingAnimationPolicy: 'teaching-animation-v1',
      output: { pageId: 'page', cues, teachingAnimations: [resource] } });
    expect(result.teachingAnimations).toHaveLength(1);
    expect(result.actions.filter(action => action.type === 'spotlight')).toHaveLength(2);
    expect(result.actions.some(action => action.type.startsWith('wb_'))).toBe(false);
    expect(result.issues.some(issue => issue.id.includes('case-overlap'))).toBe(false);
  });

  it('sends the real PPT and case speech without a reserved case-surface instruction', async () => {
    const aiCall = vi.fn(async (_system, prompt) => {
      const request = JSON.parse(prompt);
      expect(request.caseSurfaceContract).toBeUndefined();
      expect(request.casePresentation).toBeUndefined();
      expect(request.actualSlide.elements).toHaveLength(content.elements.length);
      expect(request.segments.map((segment: { text: string }) => segment.text)).toEqual(narration.segments.map(segment => segment.text));
      return JSON.stringify({ pageId: 'page', cues });
    });
    const result = await generateManuscriptVisualActions({ outline: outline(), content, narration, aiCall });
    expect(aiCall).toHaveBeenCalledOnce();
    expect(result.actions.filter(action => action.type === 'spotlight')).toHaveLength(2);
  });
});
