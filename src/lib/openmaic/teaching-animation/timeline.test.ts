import { describe, expect, it } from 'vitest';
import type { SpeechAction } from '../types/action';
import { animationManuscriptFingerprint } from './resource';
import type { TeachingAnimationResource } from './types';
import { initialTeachingAnimationFrame, planTeachingAnimations, teachingAnimationAt, teachingAnimationExitAtPhraseEnd } from './timeline';
import { sampleTeachingAnimationNodeStates } from './html-scene';

const speech: SpeechAction = { id: 's', type: 'speech', text: '先看条件再作变换最后返回', audioDurationSec: 6,
  speechAlignment: { status: 'aligned', version: 'test', textHash: '', audioHash: '', spans: [
    { text: '先看条件', startChar: 0, endChar: 4, startMs: 0, endMs: 2000 },
    { text: '再作变换', startChar: 4, endChar: 8, startMs: 2000, endMs: 4000 },
    { text: '最后返回', startChar: 8, endChar: 12, startMs: 4000, endMs: 6000 },
  ] } };
const bind = (quote: string) => ({ speechId: 's', speechAnchor: { quote } });
const resource: TeachingAnimationResource = { kind: 'teaching-animation', version: 1, id: 'animation', title: '变化过程', question: '如何变化', rationale: '需要看清变化', sourceBasis: ['教材'], visualIdea: '让实体变化',
  manuscriptFingerprint: animationManuscriptFingerprint([speech]), width: 1280, height: 720,
  layers: [{ id: 'actor', kind: 'text', text: '条件', fontSize: 30, width: 180, height: 60, label: '条件' }],
  beats: [{ id: 'one', ...bind('先看条件'), goal: '条件', explanation: '依据', durationMs: 1000, poses: [{ layerId: 'actor', x: 40, y: 100 }] },
    { id: 'two', ...bind('再作变换'), goal: '变换', explanation: '依据', durationMs: 1200, poses: [{ layerId: 'actor', x: 500, y: 100 }] }], exit: bind('最后返回') };
const plan = () => planTeachingAnimations({ actions: [speech], teachingAnimations: [resource] });
const htmlResource = (): TeachingAnimationResource => ({ ...resource, version: 2,
  scene: { html: '<section><p data-node="condition">已知条件</p><p data-node="result">变换结果</p></section>', css: 'section{display:flex;flex-direction:column;gap:24px}p{font-size:30px}' },
  layers: [], beats: resource.beats.map((beat, index) => ({ ...beat, poses: [],
    states: [{ nodeId: 'condition' }, ...(index ? [{ nodeId: 'result' }] : [])] })) });

describe('independent resource media timeline', () => {
  it('holds the initial frame and the last reached resource only for full-animation pages', () => {
    const first = { ...structuredClone(resource), beats: structuredClone(resource.beats.slice(0, 1)), exit: bind('再作') };
    first.beats[0].speechAnchor = { quote: '条件' };
    const second = { ...structuredClone(resource), id: 'second', beats: structuredClone(resource.beats.slice(1)), exit: bind('最后返回') };
    second.beats[0].speechAnchor = { quote: '变换' };
    const timeline = planTeachingAnimations({ actions: [speech], teachingAnimations: [first, second], teachingSurface: 'animation' });
    expect(initialTeachingAnimationFrame(timeline)).toMatchObject({ resource: { id: first.id }, beatIndex: 0, progress: 0 });
    const before = teachingAnimationAt(timeline, { speechId: speech.id, position: 0, unit: 'character' });
    expect(before.cursor).toMatchObject({ resource: { id: first.id }, beatIndex: 0, progress: 0 });
    expect(before.history).toEqual([]);
    const gap = teachingAnimationAt(timeline, { speechId: speech.id, position: 5, unit: 'character' });
    expect(gap.cursor).toMatchObject({ resource: { id: first.id }, beatIndex: 0, progress: 1 });
    expect(gap.history.map(({ resource }) => resource.id)).toEqual([first.id]);
    const later = teachingAnimationAt(timeline, { speechId: speech.id, position: 7, unit: 'character' });
    expect(later.cursor?.resource.id).toBe(second.id);
    const backwards = teachingAnimationAt(timeline, { speechId: speech.id, position: 0, unit: 'character' });
    expect(backwards.cursor).toEqual(before.cursor);
    expect(backwards.history).toEqual([]);
    const ordinary = planTeachingAnimations({ actions: [speech], teachingAnimations: [first, second] });
    expect(teachingAnimationAt(ordinary, { speechId: speech.id, position: 0, unit: 'character' }).cursor).toBeNull();
    expect(teachingAnimationAt(ordinary, { speechId: speech.id, position: 5, unit: 'character' }).cursor).toBeNull();
  });
  it('carries the real event length so a selected 300ms action settles during a long spoken event', () => {
    const html = htmlResource(); html.actionPolicy = 'authored-v1';
    html.beats[0].actions = [{ nodeId: 'condition', effect: 'pop', reason: '识别当前条件', at: 0, durationMs: 300 }];
    const timeline = planTeachingAnimations({ actions: [speech], teachingAnimations: [html] });
    const at = (position: number) => teachingAnimationAt(timeline, { speechId: 's', position, unit: 'media' }).cursor!;
    const midpoint = at(150);
    expect(midpoint).toMatchObject({ progress: 0.075, eventDurationMs: 2000 });
    expect(sampleTeachingAnimationNodeStates(html, midpoint.beatIndex, midpoint.progress, midpoint.eventDurationMs).get('condition')?.offsetY).toBeCloseTo(-6);
    const settled = at(400);
    expect(settled.progress).toBe(0.2);
    expect(sampleTeachingAnimationNodeStates(html, settled.beatIndex, settled.progress, settled.eventDurationMs).get('condition')?.offsetY).toBeCloseTo(0);
    expect(at(150)).toEqual(midpoint); // paused/reverse media cursor, never wall time
    expect(teachingAnimationAt(timeline, { speechId: 's', position: 4000, unit: 'media' }).history[0]).toMatchObject({ progress: 1, eventDurationMs: 2000 });
    expect(teachingAnimationAt(plan(), { speechId: 's', position: 150, unit: 'media' }).cursor?.eventDurationMs).toBeUndefined();
  });
  it('evaluates only already reached beats, including backwards seeks and the exact return to PPT', () => {
    const timeline = plan();
    expect(timeline.diagnostics).toEqual([]);
    expect(teachingAnimationAt(timeline, { speechId: 's', position: 400, unit: 'media' }).cursor).toMatchObject({ beatIndex: 0, progress: 0.4 });
    expect(teachingAnimationAt(timeline, { speechId: 's', position: 2600, unit: 'media' }).cursor).toMatchObject({ beatIndex: 1, progress: 0.5 });
    expect(teachingAnimationAt(timeline, { speechId: 's', position: 400, unit: 'media' }).cursor?.beatIndex).toBe(0);
    const exit = teachingAnimationAt(timeline, { speechId: 's', position: 4000, unit: 'media' });
    expect(exit.cursor).toBeNull(); expect(exit.history[0]).toMatchObject({ beatIndex: 1, progress: 1 });
  });
  it('rejects stale manuscripts and invalid anchors without rewriting speech or failing the course', () => {
    const edited = { ...speech, text: speech.text + '修改' };
    expect(planTeachingAnimations({ actions: [edited], teachingAnimations: [resource] }).diagnostics.join()).toContain('指纹已过期');
    expect(planTeachingAnimations({ actions: [speech], teachingAnimations: [{ ...resource, exit: bind('不存在') }] }).resources).toEqual([]);
    expect(speech.text).toBe('先看条件再作变换最后返回');
  });
  it('uses actual character boundaries without turning pending alignment into guessed media milliseconds', () => {
    const unaligned = { ...speech, speechAlignment: undefined };
    const timeline = planTeachingAnimations({ actions: [unaligned], teachingAnimations: [resource] });
    expect(teachingAnimationAt(timeline, { speechId: 's', position: 1000, unit: 'media' }).cursor).toBeNull();
    expect(teachingAnimationAt(timeline, { speechId: 's', position: 2, unit: 'character' }).cursor).toMatchObject({ beatIndex: 0, progress: 0.5 });
    expect(teachingAnimationAt(timeline, { speechId: 's', position: 8, unit: 'character' }).cursor).toBeNull();
  });

  it('does not reveal later steps or completed history when distinct anchors share one coarse audio span', () => {
    const coarse = { ...speech, speechAlignment: { ...speech.speechAlignment!, spans: [
      { text: speech.text, startChar: 0, endChar: speech.text.length, startMs: 0, endMs: 6000 },
    ] } };
    const timeline = planTeachingAnimations({ actions: [coarse], teachingAnimations: [htmlResource()] });
    expect(timeline.resources).toHaveLength(1);
    for (const position of [0, 1000, 5000]) {
      const frame = teachingAnimationAt(timeline, { speechId: 's', position, unit: 'media' });
      expect(frame.cursor).toBeNull(); expect(frame.history).toEqual([]);
      expect(frame.diagnostics.join()).toContain('对齐');
    }
    expect(teachingAnimationAt(timeline, { speechId: 's', position: 2, unit: 'character' }).cursor).toMatchObject({ beatIndex: 0 });
  });

  it.each([null, [null], [{ startChar: 0, endChar: 12, startMs: NaN, endMs: 6000 }], [
    { startChar: 0, endChar: 4, startMs: 2000, endMs: 3000 },
    { startChar: 4, endChar: 8, startMs: 0, endMs: 1000 },
  ]])('keeps original character playback and PPT recovery when persisted audio alignment is malformed: %j', (spans) => {
    const malformed = { ...speech, speechAlignment: { ...speech.speechAlignment!, spans } } as unknown as SpeechAction;
    const timeline = planTeachingAnimations({ actions: [malformed], teachingAnimations: [resource] });
    expect(timeline.resources).toHaveLength(1);
    const frame = teachingAnimationAt(timeline, { speechId: 's', position: 500, unit: 'media' });
    expect(frame.cursor).toBeNull(); expect(frame.history).toEqual([]); expect(frame.diagnostics.join()).toContain('对齐');
    expect(teachingAnimationAt(timeline, { speechId: 's', position: 2, unit: 'character' }).cursor?.beatIndex).toBe(0);
  });

  it('lets HTML scenes occupy the real narrated interval rather than finishing at a short authored duration', () => {
    const timeline = planTeachingAnimations({ actions: [speech], teachingAnimations: [htmlResource()] });
    expect(timeline.diagnostics).toEqual([]);
    expect(teachingAnimationAt(timeline, { speechId: 's', position: 1200, unit: 'media' }).cursor)
      .toMatchObject({ beatIndex: 0, progress: 0.6 });
    expect(teachingAnimationAt(plan(), { speechId: 's', position: 1200, unit: 'media' }).cursor?.progress).toBe(1);
    expect(teachingAnimationAt(timeline, { speechId: 's', position: 3000, unit: 'media' }).cursor)
      .toMatchObject({ beatIndex: 1, progress: 0.5 });
    expect(teachingAnimationAt(timeline, { speechId: 's', position: 600, unit: 'media' }).cursor)
      .toMatchObject({ beatIndex: 0, progress: 0.3 });
  });

  it('uses the exact spoken end of an HTML event in media and character playback', () => {
    const html = htmlResource();
    html.beats[0] = { ...html.beats[0], endSpeechAnchor: { quote: '先看' } };
    const timeline = planTeachingAnimations({ actions: [speech], teachingAnimations: [html] });
    expect(timeline.diagnostics).toEqual([]);
    expect(teachingAnimationAt(timeline, { speechId: 's', position: 1000, unit: 'media' }).cursor?.progress).toBe(0.5);
    expect(teachingAnimationAt(timeline, { speechId: 's', position: 1, unit: 'character' }).cursor?.progress).toBe(0.5);
    const exit = teachingAnimationAt(timeline, { speechId: 's', position: 4000, unit: 'media' });
    expect(exit.cursor).toBeNull();
    expect(exit.history[0]).toMatchObject({ beatIndex: 1, progress: 1 });
  });

  it.each(['不存在', '再作变换'])('retains PPT and the manuscript for invalid/overlapping end anchor %s', (quote) => {
    const html = htmlResource();
    html.beats[0] = { ...html.beats[0], endSpeechAnchor: { quote } };
    const timeline = planTeachingAnimations({ actions: [speech], teachingAnimations: [html] });
    expect(timeline.resources).toEqual([]);
    expect(timeline.diagnostics.join()).toContain('讲解结束锚点');
    expect(speech.text).toBe('先看条件再作变换最后返回');
  });

  it('does not invent a media completion time when only an HTML end phrase lacks speech alignment', () => {
    const html = htmlResource();
    html.beats = [{ ...html.beats[0], endSpeechAnchor: { quote: '再作变换' } }];
    const partial = { ...speech, speechAlignment: { ...speech.speechAlignment!,
      spans: speech.speechAlignment!.spans.filter((span) => span.startChar !== 4) } };
    const timeline = planTeachingAnimations({ actions: [partial], teachingAnimations: [html] });
    expect(timeline.resources).toHaveLength(1);
    expect(teachingAnimationAt(timeline, { speechId: 's', position: 1200, unit: 'media' }).cursor).toBeNull();
    expect(teachingAnimationAt(timeline, { speechId: 's', position: 4, unit: 'character' }).cursor?.progress).toBe(0.5);
  });

  const conclusion = () => {
    const text = '先看条件。合并后得到x=3。返回课件。';
    const actual: SpeechAction = { ...speech, text, audioDurationSec: text.length / 10,
      speechAlignment: { ...speech.speechAlignment!, spans: Array.from(text, (character, index) => ({
        text: character, startChar: index, endChar: index + 1, startMs: index * 100, endMs: (index + 1) * 100,
      })) } };
    const html = htmlResource(); html.actionPolicy = 'authored-v1'; html.manuscriptFingerprint = animationManuscriptFingerprint([actual]);
    html.beats[0].speechAnchor = { quote: '先看条件' }; html.beats[1].speechAnchor = { quote: '合并后' };
    html.beats[1].endSpeechAnchor = { quote: '得到x=3' }; html.exit = bind('得到x=3。');
    html.visualDesign = { version: 'visual-evidence-v1', objective: '先保留条件，再完成结论',
      subjects: [{ id: 'given', label: '条件', kind: 'text', nodeIds: ['condition'], sourceQuote: '教材' },
        { id: 'answer', label: '结果', kind: 'text', nodeIds: ['result'], sourceQuote: '教材' }],
      moments: [{ beatId: 'one', subjectIds: ['given'], observe: '已知条件', infer: '可以合并' },
        { beatId: 'two', subjectIds: ['given', 'answer'], observe: '合并结果', infer: '得到结论' }], pptComplements: [] };
    return { actual, html };
  };

  it('finishes the exact final conclusion before returning when v4 names that same phrase as its exit cue', () => {
    const { actual, html } = conclusion(); const saved = JSON.stringify({ actual, html });
    const end = actual.text.indexOf(html.exit.speechAnchor.quote) + html.exit.speechAnchor.quote.length;
    const timeline = planTeachingAnimations({ actions: [actual], teachingAnimations: [html] });
    expect(teachingAnimationExitAtPhraseEnd(html, [actual])).toBe(true);
    expect(timeline.diagnostics).toEqual([]); expect(timeline.resources[0].exit).toMatchObject({ char: end, ms: end * 100 });
    const during = teachingAnimationAt(timeline, { speechId: 's', position: (end - 2) * 100, unit: 'media' });
    expect(during.cursor).toMatchObject({ beatIndex: 1 }); expect(during.cursor!.progress).toBeLessThan(1);
    expect(teachingAnimationAt(timeline, { speechId: 's', position: end - 1, unit: 'character' }).cursor).not.toBeNull();
    const finished = teachingAnimationAt(timeline, { speechId: 's', position: end * 100, unit: 'media' });
    expect(finished.cursor).toBeNull(); expect(finished.history[0]).toMatchObject({ beatIndex: 1, progress: 1 });
    expect(teachingAnimationAt(timeline, { speechId: 's', position: end, unit: 'character' }).cursor).toBeNull();
    expect(teachingAnimationAt(timeline, { speechId: 's', position: (end - 2) * 100, unit: 'media' })).toEqual(during);
    expect(JSON.stringify({ actual, html })).toBe(saved);
  });

  it('preserves ordinary return cues and the previous pinned resource boundary behavior', () => {
    const { actual, html } = conclusion();
    const legacy = { ...html, visualDesign: undefined };
    expect(teachingAnimationExitAtPhraseEnd(legacy, [actual])).toBe(false);
    expect(planTeachingAnimations({ actions: [actual], teachingAnimations: [legacy] }).resources).toEqual([]);
    html.exit = bind('返回课件');
    const timeline = planTeachingAnimations({ actions: [actual], teachingAnimations: [html] });
    expect(teachingAnimationExitAtPhraseEnd(html, [actual])).toBe(false);
    expect(timeline.resources[0].exit.char).toBe(actual.text.indexOf('返回课件'));
    expect(teachingAnimationAt(timeline, { speechId: 's', position: actual.text.indexOf('返回课件') * 100, unit: 'media' }).cursor).toBeNull();
  });

  it.each(['x=3', '先看条件', '不存在'])('does not excuse a partial, reversed or missing conclusion/exit relationship: %s', (quote) => {
    const { actual, html } = conclusion(); html.exit = bind(quote);
    expect(teachingAnimationExitAtPhraseEnd(html, [actual])).toBe(false);
    expect(planTeachingAnimations({ actions: [actual], teachingAnimations: [html] }).resources).toEqual([]);
  });

  it('does not use the final return rule to move an earlier teaching end past its next operation', () => {
    const { actual, html } = conclusion(); html.beats[0].endSpeechAnchor = { quote: '合并后' };
    expect(planTeachingAnimations({ actions: [actual], teachingAnimations: [html] }).resources).toEqual([]);
  });

  it.each(['不存在', '返回课件', '合并后得到x=3。返回课件'])('does not normalize a final event with a missing or later start: %s', (quote) => {
    const { actual, html } = conclusion(); html.beats[1].speechAnchor = { quote };
    expect(teachingAnimationExitAtPhraseEnd(html, [actual])).toBe(false);
    expect(planTeachingAnimations({ actions: [actual], teachingAnimations: [html] }).resources).toEqual([]);
  });

  it('requires the real aligned conclusion end instead of guessing a media return time from its aligned beginning', () => {
    const { actual, html } = conclusion(); const end = actual.text.indexOf(html.exit.speechAnchor.quote) + html.exit.speechAnchor.quote.length;
    const partial = { ...actual, speechAlignment: { ...actual.speechAlignment!, spans: actual.speechAlignment!.spans.filter((span) => span.endChar < end - 1) } };
    const timeline = planTeachingAnimations({ actions: [partial], teachingAnimations: [html] });
    expect(timeline.resources).toHaveLength(1); expect(timeline.resources[0].exit.ms).toBeUndefined();
    expect(teachingAnimationAt(timeline, { speechId: 's', position: 1000, unit: 'media' }).cursor).toBeNull();
    expect(teachingAnimationAt(timeline, { speechId: 's', position: end - 1, unit: 'character' }).cursor).not.toBeNull();
  });
});
