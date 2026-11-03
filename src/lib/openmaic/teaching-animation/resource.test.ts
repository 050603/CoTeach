import { describe, expect, it } from 'vitest';
import { animationManuscriptFingerprint, auditTeachingAnimationResource, parseTeachingAnimationResource, safeAnimationVector } from './resource';
import { sampleTeachingAnimationFrame, teachingAnimationViewport } from './frame';
import type { TeachingAnimationResource } from './types';

const narration = [{ id: 's1', text: '先观察叶脉。再比较方向。现在返回。' }];
const resource = (): TeachingAnimationResource => ({ kind: 'teaching-animation', version: 1, id: 'asset',
  title: '观察特征', question: '如何比较？', rationale: '呈现真实特征变化', sourceBasis: ['观察叶脉'], visualIdea: '放大叶脉，比较方向',
  manuscriptFingerprint: animationManuscriptFingerprint(narration), width: 1280, height: 720,
  layers: [{ id: 'leaf', kind: 'vector', label: '实际叶脉', width: 300, height: 300,
    svg: '<path d="M20 200Q80 20 240 20Q280 180 20 200Z" fill="#abcabc" stroke="#345678"/>' },
  { id: 'caption', kind: 'text', label: '比较依据', width: 500, height: 80, text: '观察叶脉的方向', fontSize: 32 }],
  beats: [{ id: 'observe', speechId: 's1', speechAnchor: { quote: '先观察叶脉', occurrence: 0 }, goal: '观察', explanation: '先看叶脉', durationMs: 1800,
    poses: [{ layerId: 'leaf', x: 60, y: 100 }, { layerId: 'caption', x: 500, y: 300 }] },
  { id: 'compare', speechId: 's1', speechAnchor: { quote: '再比较方向', occurrence: 0 }, goal: '比较', explanation: '比较相同部位的方向', durationMs: 2200,
    poses: [{ layerId: 'leaf', x: 500, y: 100 }, { layerId: 'caption', x: 500, y: 500 }],
    keyframes: [{ at: 0.5, poses: [{ layerId: 'leaf', x: 280, y: 60 }, { layerId: 'caption', x: 500, y: 400 }] }] }],
  exit: { speechId: 's1', speechAnchor: { quote: '现在返回', occurrence: 0 } } });

describe('independent teaching animation resource', () => {
  it('preserves original artwork and free compositions without whiteboard elements', () => {
    const parsed = parseTeachingAnimationResource(resource(), narration)!;
    expect(parsed).toEqual(resource()); expect(auditTeachingAnimationResource(parsed)).toEqual([]);
    expect(sampleTeachingAnimationFrame(parsed, 1, 0.5).find((f) => f.layer.id === 'leaf')?.pose).toMatchObject({ x: 280, y: 60 });
    expect(sampleTeachingAnimationFrame(parsed, 1, 0.25).find((f) => f.layer.id === 'leaf')?.pose.x).toBe(170);
    expect(sampleTeachingAnimationFrame(parsed, 1, 0).find((f) => f.layer.id === 'leaf')?.pose.x).toBe(60);
  });
  it('normalizes only exact numeric CSS font weights without relaxing vector or dimension safety', () => {
    const r = resource(); const raw = JSON.parse(JSON.stringify(r)); raw.layers[1].weight = '700';
    expect(parseTeachingAnimationResource(raw)?.layers[1]).toMatchObject({ weight: 700 });
    raw.layers[1].weight = '700; color:red'; expect(parseTeachingAnimationResource(raw)).toBeUndefined();
  });
  it('recovers an omitted kind from one exact payload while preserving all authored facts', () => {
    const raw = JSON.parse(JSON.stringify(resource()));
    delete raw.layers[0].kind; delete raw.layers[1].kind;
    expect(parseTeachingAnimationResource(raw)).toEqual(resource());
    raw.layers[1].svg = '<rect width="10" height="10"/>';
    expect(parseTeachingAnimationResource(raw)).toBeUndefined();
    delete raw.layers[1].svg; raw.layers[1].kind = 'unknown';
    expect(parseTeachingAnimationResource(raw)).toBeUndefined();
    delete raw.layers[1].kind; delete raw.layers[1].fontSize;
    expect(parseTeachingAnimationResource(raw)).toBeUndefined();
    raw.layers[1].fontSize = 32; raw.layers[0].svg = '<script>unsafe</script>';
    expect(parseTeachingAnimationResource(raw)).toBeUndefined();
  });
  it('does not show a future layer and evaluates reverse seeks deterministically', () => {
    const r = resource();
    r.layers.push({ id: 'answer', kind: 'text', label: '结论', text: '方向不同', fontSize: 32, width: 300, height: 60 });
    r.beats[1].poses.push({ layerId: 'answer', x: 100, y: 500 });
    expect(sampleTeachingAnimationFrame(r, 0, 1).map((x) => x.layer.id)).not.toContain('answer');
    const early = sampleTeachingAnimationFrame(r, 1, 0.15);
    sampleTeachingAnimationFrame(r, 1, 1);
    expect(sampleTeachingAnimationFrame(r, 1, 0.15)).toEqual(early);
  });
  it('ignores generated silent timing pauses while preserving exact spoken text', () => {
    expect(animationManuscriptFingerprint([...narration, { id: 'random-timing-id', text: '' }])).toBe(animationManuscriptFingerprint(narration));
    expect(animationManuscriptFingerprint([{ id: narration[0].id, text: `${narration[0].text} ` }])).not.toBe(animationManuscriptFingerprint(narration));
  });
  it('rejects stale manuscripts rather than silently playing mismatched teaching', () => {
    expect(parseTeachingAnimationResource(resource(), [{ id: 's1', text: '已编辑' }])).toBeUndefined();
    expect(animationManuscriptFingerprint(narration)).not.toBe(animationManuscriptFingerprint([{ id: 'new', text: narration[0].text }]));
  });
  it.each(['<script>alert(1)</script>', '<path d="M0 0" onload="alert(1)"/>',
    '<image href="https://example.com/pixel"/>', '<foreignObject/>', '<animate/>', '<path style="fill:url(https://example.com)"/>',
    '<path d="M0 0" fill="url(https://example.com)"/>', '<use href="#a"/>', '<text>提前答案</text>',
    '<path d="M0 0"/><g>', '<g><path d="M0 0"/></path>'])('rejects executable or hidden vector content: %s', (svg) => {
    expect(safeAnimationVector(svg)).toBeUndefined();
  });
  it('accepts bounded original paths, gradients and local clipping only', () => {
    expect(safeAnimationVector('<defs><linearGradient id="leaf"><stop offset="0%" stop-color="#abcabc"/><stop offset="100%" stop-color="#234567"/></linearGradient></defs><path d="M0 0Q20 40 60 0Z" fill="url(#leaf)"/>')).toBeTruthy();
  });
  it('finishes an authored caption exit before physical motion, preserving intermediate keyframes', () => {
    const r = resource();
    r.beats[1].poses = [{ layerId: 'leaf', x: 60, y: 100, rotate: 180 }];
    r.beats[1].keyframes = [{ at: 0.5, poses: [{ layerId: 'leaf', x: 60, y: 100, rotate: 90 }] }];
    for (let step = 0; step <= 100; step++) {
      const frame = sampleTeachingAnimationFrame(r, 1, step / 100);
      const art = frame.find((item) => item.layer.id === 'leaf');
      if (art && art.pose.rotate > 0.01) expect(frame.some((item) => item.layer.id === 'caption')).toBe(false);
    }
    expect(sampleTeachingAnimationFrame(r, 1, 0.5).find((item) => item.layer.id === 'leaf')?.pose.rotate).toBe(90);
    expect(sampleTeachingAnimationFrame(r, 1, 1).find((item) => item.layer.id === 'leaf')?.pose.rotate).toBe(180);
  });
  it('lets a retained equation symbol clear the result before revealing the new result', () => {
    const r = resource();
    r.layers = [
      { id: 'equals', kind: 'text', label: '等号', text: '=', width: 70, height: 112, fontSize: 76 },
      { id: 'seven', kind: 'text', label: '原右边', text: '7', width: 60, height: 112, fontSize: 76 },
      { id: 'four', kind: 'text', label: '化简结果', text: '4', width: 60, height: 112, fontSize: 76 },
    ];
    r.beats[0].poses = [{ layerId: 'equals', x: 660, y: 240 }, { layerId: 'seven', x: 780, y: 240 }];
    r.beats[1].poses = [{ layerId: 'equals', x: 570, y: 240 }, { layerId: 'four', x: 680, y: 240 }];
    delete r.beats[1].keyframes;
    for (let step = 0; step <= 100; step++) {
      const frame = sampleTeachingAnimationFrame(r, 1, step / 100);
      const equals = frame.find(({ layer }) => layer.id === 'equals');
      const four = frame.find(({ layer }) => layer.id === 'four');
      if (equals && four) expect(equals.pose.x + equals.layer.width).toBeLessThanOrEqual(four.pose.x);
    }
    expect(sampleTeachingAnimationFrame(r, 1, 1).map(({ pose }) => pose)).toEqual([
      { layerId: 'equals', x: 570, y: 240, opacity: 1, scale: 1, rotate: 0, draw: 1 },
      { layerId: 'four', x: 680, y: 240, opacity: 1, scale: 1, rotate: 0, draw: 1 },
    ]);
    expect(auditTeachingAnimationResource(r)).toEqual([]);
    r.beats[1].poses[0].x = 610;
    for (let step = 0; step < 100; step++)
      expect(sampleTeachingAnimationFrame(r, 1, step / 100).some(({ layer }) => layer.id === 'four')).toBe(false);
    expect(sampleTeachingAnimationFrame(r, 1, 1).some(({ layer }) => layer.id === 'four')).toBe(true);
    r.beats[1].poses[0].x = 570;
    r.beats[1].poses[1].x = 600;
    expect(sampleTeachingAnimationFrame(r, 1, 1).some(({ layer }) => layer.id === 'four')).toBe(true);
    expect(auditTeachingAnimationResource(r).join('\n')).toContain('重叠');
  });
  it('stages vertical label entrances within the authored keyframe interval', () => {
    const r = resource();
    r.layers = [
      { id: 'relation', kind: 'text', label: '逆向关系', text: 'Q ⇏ P', width: 180, height: 54, fontSize: 34 },
      { id: 'condition', kind: 'text', label: '补充条件', text: '矩形 + 四边相等 ⇒ 正方形', width: 520, height: 50, fontSize: 30 },
    ];
    r.beats[0].poses = [{ layerId: 'relation', x: 650, y: 600 }];
    r.beats[1].keyframes = [{ at: 0.5, poses: [{ layerId: 'relation', x: 650, y: 560 }, { layerId: 'condition', x: 650, y: 600, opacity: 0 }] }];
    r.beats[1].poses = [{ layerId: 'relation', x: 650, y: 540 }, { layerId: 'condition', x: 650, y: 600 }];
    expect(sampleTeachingAnimationFrame(r, 1, 0.5).map(({ layer }) => layer.id)).toEqual(['relation']);
    for (let step = 0; step <= 100; step++) {
      const frame = sampleTeachingAnimationFrame(r, 1, step / 100);
      const relation = frame.find(({ layer }) => layer.id === 'relation');
      const condition = frame.find(({ layer }) => layer.id === 'condition');
      if (relation && condition) expect(relation.pose.y + relation.layer.height).toBeLessThanOrEqual(condition.pose.y);
    }
    expect(sampleTeachingAnimationFrame(r, 1, 1).find(({ layer }) => layer.id === 'condition')?.pose.opacity).toBe(1);
  });
  it('frames every taught state with one stable viewport and never clips a motion path', () => {
    const r = resource(); const viewport = teachingAnimationViewport(r);
    expect(viewport.width).toBeLessThan(1280); expect(viewport.height).toBeLessThan(720);
    for (let beat = 0; beat < r.beats.length; beat++) for (let sample = 0; sample <= 24; sample++) {
      for (const { layer, pose } of sampleTeachingAnimationFrame(r, beat, sample / 24)) {
        expect(pose.x).toBeGreaterThanOrEqual(viewport.x); expect(pose.y).toBeGreaterThanOrEqual(viewport.y);
        expect(pose.x + layer.width).toBeLessThanOrEqual(viewport.x + viewport.width);
        expect(pose.y + layer.height).toBeLessThanOrEqual(viewport.y + viewport.height);
      }
    }
    r.beats[1].poses[0].x = 1400;
    expect(teachingAnimationViewport(r)).toEqual({ x: 0, y: 0, width: 1280, height: 720 });
  });
  it('checks the rotated artwork extents throughout a transition', () => {
    const r = resource(); r.layers[0].width = 500; r.layers[0].height = 80;
    r.beats[0].poses[0] = { layerId: 'leaf', x: 10, y: 10, rotate: 90 };
    expect(auditTeachingAnimationResource(r).join('\n')).toContain('超出动画画面');
  });
  it('retains narrow authored motion detours in the audit and stable camera bounds', () => {
    const r = resource();
    r.beats[1].poses = r.beats[0].poses;
    r.beats[1].keyframes = [
      { at: 0.01, poses: [{ layerId: 'leaf', x: 1400, y: 100 }, r.beats[0].poses[1]] },
      { at: 0.02, poses: r.beats[0].poses },
    ];
    expect(auditTeachingAnimationResource(r).join('\n')).toContain('第2幕“实际叶脉”超出动画画面');
    expect(teachingAnimationViewport(r)).toEqual({ x: 0, y: 0, width: 1280, height: 720 });
  });
  it('checks text collisions inside short authored keyframe intervals', () => {
    const r = resource();
    r.layers.push({ id: 'condition', kind: 'text', label: '条件', text: '保持方向', fontSize: 32, width: 220, height: 60 });
    r.beats[0].poses.push({ layerId: 'condition', x: 1020, y: 300 });
    r.beats[1].poses = r.beats[0].poses;
    r.beats[1].keyframes = [
      { at: 0.01, poses: [...r.beats[0].poses.slice(0, 2), { layerId: 'condition', x: 500, y: 300 }] },
      { at: 0.02, poses: r.beats[0].poses },
    ];
    expect(auditTeachingAnimationResource(r).join('\n')).toContain('第2幕文字“比较依据”与“条件”重叠');
  });
  it('records cramped text, overlap during motion and out-of-frame art without erasing the resource', () => {
    const r = resource();
    r.layers.push({ id: 'condition', kind: 'text', label: '必要条件', text: '条件', fontSize: 24, width: 400, height: 20 });
    r.beats[0].poses.push({ layerId: 'condition', x: 500, y: 300 });
    r.beats[1].poses[0].x = 1200;
    expect(parseTeachingAnimationResource(r)).toBeTruthy();
    expect(auditTeachingAnimationResource(r).join('\n')).toMatch(/小于26px/);
    expect(auditTeachingAnimationResource(r).join('\n')).toMatch(/重叠/);
    expect(auditTeachingAnimationResource(r).join('\n')).toMatch(/超出动画画面/);
  });
});
