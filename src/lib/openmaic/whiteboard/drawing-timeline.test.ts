import { describe, expect, it } from 'vitest';
import type { Action, SpeechAction, WhiteboardAction, WbDrawTextAction, WbDrawShapeAction } from '../types/action';
import { planWhiteboardDrawing, whiteboardDrawingDuration, whiteboardDrawingFrame } from './drawing-timeline';

const speech: SpeechAction = { id: 'speech', type: 'speech', text: '先写条件，再作变换，最后回到课件。', audioDurationSec: 4,
  speechAlignment: { status: 'aligned', version: 'test', textHash: '', audioHash: '', spans: [
    { text: '先写条件，', startChar: 0, endChar: 5, startMs: 0, endMs: 1000 },
    { text: '再作变换，', startChar: 5, endChar: 10, startMs: 1000, endMs: 2000 },
    { text: '最后回到课件。', startChar: 10, endChar: 17, startMs: 2000, endMs: 4000 },
  ] } };
const note = (id: string, quote = '先写条件'): WbDrawTextAction => ({ id, elementId: id, type: 'wb_draw_text',
  content: '保留必要条件与中间结果', x: 40, y: 80, speechId: speech.id, speechAnchor: { quote } });
const plan = (actions: Action[], byCharacter = false) => planWhiteboardDrawing({ actions: [...actions, speech], speech,
  duration: byCharacter ? speech.text.length : 4000, byCharacter });

describe('whiteboard drawing inside immutable narration', () => {
  it('allocates one bounded shared beat to a complete scene snapshot, independent of path count', () => {
    const scene = '<svg xmlns="http://www.w3.org/2000/svg" data-teaching-scene="1" viewBox="0 0 1000 562">'
      + '<g data-scene-key="scene"><path d="M0 0L10 10"/></g>'.repeat(120) + '</svg>';
    const image: WhiteboardAction = { id: 'scene-1', elementId: 'scene', type: 'wb_draw_image', x: 0, y: 0, width: 1000, height: 562,
      src: 'data:image/svg+xml,' + encodeURIComponent(scene), speechId: speech.id, speechAnchor: { quote: '先写条件' } };
    expect(whiteboardDrawingDuration(image)).toBe(1150);
    expect(whiteboardDrawingDuration({ ...image, src: 'data:image/svg+xml;base64,' + btoa(scene) })).toBe(1150);
    const cues = plan([image, { ...image, id: 'scene-2', src: 'data:image/svg+xml,' + encodeURIComponent(scene.replace('M0 0L10 10', 'M0 0L20 20')), speechAnchor: { quote: '再作变换' } }]);
    expect(cues).toHaveLength(2);
    expect(cues[0].end).toBeLessThanOrEqual(1000);
    expect(whiteboardDrawingDuration({ ...image, src: 'data:image/svg+xml,%invalid' })).toBe(850);
  });

  it('writes simultaneous semantic objects sequentially and finishes before the next cue', () => {
    const actions: Action[] = [note('condition'), note('reason'), note('result', '再作变换'),
      { id: 'return', type: 'wb_close', speechId: speech.id, speechAnchor: { quote: '最后回到课件' } }];
    const original = structuredClone(actions);
    const cues = plan(actions);
    expect(cues.map((cue) => cue.elementId)).toEqual(['condition', 'reason', 'result']);
    expect(cues[0].start).toBe(0);
    expect(cues[0].end).toBe(cues[1].start);
    expect(cues[1].end).toBeLessThan(1000);
    expect(cues[2].end).toBeLessThan(2000);
    expect(whiteboardDrawingFrame(cues, 100).condition.progress).toBeGreaterThan(0);
    expect(whiteboardDrawingFrame(cues, 100).condition.progress).toBeLessThan(1);
    expect(whiteboardDrawingFrame(cues, 100).reason.progress).toBe(0);
    expect(whiteboardDrawingFrame(cues, 100).result).toBeUndefined();
    expect(actions).toEqual(original);
  });

  it('keeps emphasis redraws and already taught continuation context readable', () => {
    const first = note('fact');
    const cues = plan([first, { ...first, id: 'focus', color: '#123456', speechAnchor: { quote: '再作变换' } },
      { id: 'clear', type: 'wb_clear', speechId: speech.id, speechAnchor: { quote: '再作变换' } },
      { ...first, id: 'fact:context-1', speechAnchor: { quote: '再作变换' } }]);
    expect(cues.map((cue) => cue.elementId)).toEqual(['fact']);
    const shape: WbDrawShapeAction = { id: 'box', elementId: 'box', type: 'wb_draw_shape', shape: 'rectangle',
      x: 40, y: 40, width: 100, height: 70, speechId: speech.id, speechAnchor: { quote: '先写条件' }, fillColor: '#fff' };
    expect(plan([shape, { ...shape, id: 'color', fillColor: '#f00', speechAnchor: { quote: '再作变换' } }])).toHaveLength(1);
  });

  it('does not let an invalid earlier declaration suppress a later valid drawing', () => {
    const valid = note('fact');
    expect(plan([{ ...valid, id: 'bad', speechAnchor: { quote: '不存在' } }, valid])).toHaveLength(1);
  });

  it('retains code versions and native line IDs through multiple edits', () => {
    const code: WhiteboardAction = { id: 'code', elementId: 'code', type: 'wb_draw_code', language: 'python',
      code: 'total = 0\nprint(total)', x: 40, y: 40, speechId: speech.id, speechAnchor: { quote: '先写条件' } };
    const cues = plan([code,
      { id: 'insert', type: 'wb_edit_code', elementId: 'code', operation: 'insert_after', lineId: 'L1', content: 'total += 2',
        speechId: speech.id, speechAnchor: { quote: '再作变换' } },
      { id: 'replace', type: 'wb_edit_code', elementId: 'code', operation: 'replace_lines', lineIds: ['L_insert_1'], content: 'total += 3',
        speechId: speech.id, speechAnchor: { quote: '最后回到课件' } }]);
    expect(cues).toHaveLength(3);
    expect(cues[1].previousCode).toBe('total = 0\nprint(total)');
    expect(cues[2].previousCode).toBe('total = 0\ntotal += 2\nprint(total)');
    expect(whiteboardDrawingFrame(cues, 1200).code.previousCode).toBe(cues[1].previousCode);
    expect(whiteboardDrawingFrame(cues, 200).code.previousCode).toBeUndefined();
  });

  it('uses real character boundaries for browser speech without inventing audio anchors', () => {
    const noAudio = { ...speech, speechAlignment: undefined, audioDurationSec: undefined };
    const actions = [note('first'), note('second', '再作变换'), noAudio];
    expect(planWhiteboardDrawing({ actions, speech: noAudio, duration: 4000 })).toEqual([]);
    const cues = planWhiteboardDrawing({ actions, speech: noAudio, duration: noAudio.text.length, byCharacter: true });
    expect(whiteboardDrawingFrame(cues, 2).first.progress).toBeGreaterThan(0);
    expect(whiteboardDrawingFrame(cues, 2).second).toBeUndefined();
    expect(whiteboardDrawingFrame(cues, 7).first.progress).toBe(1);
  });
});
