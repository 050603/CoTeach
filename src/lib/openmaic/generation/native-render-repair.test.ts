import { describe, expect, it, vi } from 'vitest';
import type { GeneratedSlideContent, SceneOutline } from '../types/generation';
import type { SlideLayoutAudit, SlideLayoutFinding } from './slide-layout-audit';
import { repairNativeRenderOnce } from './native-render-repair';

const outline: SceneOutline = { id: 'page', title: '真实观察', type: 'slide', order: 0,
  description: '保留原稿事实', keyPoints: ['至少20人，且来自同一总体。'], teachingBrief: {
    schemaVersion: 1, pptPlanningVersion: 'joint-native-pages-4615-v1',
    explanation: '', examples: [], conditions: [], evidence: [], assessmentFocus: '',
  } };
const content = (): GeneratedSlideContent => ({ elements: [{ id: 'text', type: 'text', left: 30, top: 520,
  width: 800, height: 40, rotate: 0, content: '<p style="font-size:24px">至少20人，且来自同一总体。</p>',
  defaultFontName: 'Noto Sans SC', defaultColor: '#111111' }],
  contentBindings: [{ sourceContentId: 'fact', elementId: 'text' }],
  background: { type: 'solid', color: '#FFFFFF' }, teachingText: ['来源原文'] });
const finding = (kind: string, elementId = 'text'): SlideLayoutFinding => ({
  id: `render:page:${kind}:${elementId}`, title: kind, evidence: `${kind} evidence`, elementId,
});
const auditResult = (...findings: SlideLayoutFinding[]): SlideLayoutAudit => ({ status: 'checked',
  method: 'openmaic-renderer-chromium-v1', findings,
  issues: findings.map((item) => `${item.title}：${item.evidence}（${item.elementId}）`),
  measurements: [{ id: 'text', type: 'text', box: { left: 30, top: 520, width: 800, height: 40 },
    textRects: [{ left: 30, top: 520, width: 500, height: 60 }], text: '至少20人，且来自同一总体。', fontSize: 24 }],
});
function fixture(edits: unknown[] = [{ elementId: 'text', top: 400, height: 70 }]) {
  const source = content();
  const aiCall = vi.fn(async (_system: string, user: string) => JSON.stringify({
    baseFingerprint: JSON.parse(user).baseFingerprint, edits,
  }));
  const audit = vi.fn().mockResolvedValueOnce(auditResult(finding('overflow'))).mockResolvedValue(auditResult());
  const claimAttempt = vi.fn(async () => true);
  return { outline: structuredClone(outline), content: source, aiCall, audit, claimAttempt };
}

describe('bounded native render geometry repair', () => {
  it.each(['small-type', 'invisible-text'])('skips uneditable %s without claiming a request', async (kind) => {
    const input = fixture();
    input.audit.mockReset().mockResolvedValue(auditResult(finding(kind)));
    expect(await repairNativeRenderOnce(input)).toMatchObject({ attempted: false, adopted: 'original',
      diagnostics: [expect.stringContaining('不占用')] });
    expect(input.claimAttempt).not.toHaveBeenCalled();
    expect(input.aiCall).not.toHaveBeenCalled();
  });
  it.each(['box-overflow', 'overlap-text', 'collision-text', 'occluded-text'])
    ('skips rigid internal %s which uniform translation cannot improve', async (kind) => {
      const input = fixture();
      input.content.elements[0]!.groupId = 'group';
      input.audit.mockReset().mockResolvedValue(auditResult(finding(kind)));
      expect((await repairNativeRenderOnce(input)).attempted).toBe(false);
      expect(input.claimAttempt).not.toHaveBeenCalled();
      expect(input.aiCall).not.toHaveBeenCalled();
    });
  it.each(['locked', 'too-wide'])('skips an immovable rigid page: %s', async (kind) => {
    const input = fixture();
    input.content.elements[0]!.groupId = 'group';
    if (kind === 'locked') input.content.elements[0]!.lock = true;
    else input.content.elements[0]!.width = 1100;
    expect((await repairNativeRenderOnce(input)).attempted).toBe(false);
    expect(input.claimAttempt).not.toHaveBeenCalled();
  });
  it('sends only repairable findings and retains all unresolved diagnostics in the final audit', async () => {
    const input = fixture();
    input.audit.mockReset().mockResolvedValueOnce(auditResult(finding('overflow'), finding('small-type')))
      .mockResolvedValueOnce(auditResult(finding('small-type')));
    const result = await repairNativeRenderOnce(input);
    expect(result.adopted).toBe('patch');
    expect(JSON.parse(input.aiCall.mock.calls[0]![1]).findings).toEqual([finding('overflow')]);
    expect(result.finalAudit!.findings).toEqual([finding('small-type')]);
  });
  it('uses measured evidence for one patch and preserves all non-geometry fields exactly', async () => {
    const input = fixture(), saved = structuredClone(input.content);
    const result = await repairNativeRenderOnce(input);
    expect(result).toMatchObject({ attempted: true, adopted: 'patch', diagnostics: [] });
    expect(result.content).toEqual({ ...saved, elements: [{ ...saved.elements[0], top: 400, height: 70 }] });
    expect(input.content).toEqual(saved);
    expect(input.aiCall).toHaveBeenCalledOnce();
    expect(input.claimAttempt).toHaveBeenCalledOnce();
    expect(input.audit).toHaveBeenCalledTimes(2);
    expect(JSON.parse(input.aiCall.mock.calls[0]![1])).toMatchObject({
      findings: [finding('overflow')], measurements: [{ fontSize: 24, text: '至少20人，且来自同一总体。' }],
    });
  });
  it('does not audit or reserve repair for a historical contract', async () => {
    const input = fixture();
    delete input.outline.teachingBrief!.pptPlanningVersion;
    expect(await repairNativeRenderOnce(input)).toMatchObject({ content: input.content, attempted: false });
    expect(input.audit).not.toHaveBeenCalled();
    expect(input.claimAttempt).not.toHaveBeenCalled();
    expect(input.aiCall).not.toHaveBeenCalled();
  });
  it('does not reserve a request for an already readable page', async () => {
    const input = fixture();
    input.audit.mockReset().mockResolvedValue(auditResult());
    expect(await repairNativeRenderOnce(input)).toMatchObject({ attempted: false, adopted: 'original' });
    expect(input.claimAttempt).not.toHaveBeenCalled();
  });
  it('respects the durable section repair budget before asking the model', async () => {
    const input = fixture();
    input.claimAttempt.mockResolvedValue(false);
    const result = await repairNativeRenderOnce(input);
    expect(result.content).toBe(input.content);
    expect(result.diagnostics).toEqual([expect.stringContaining('一次排版修复机会已使用')]);
    expect(input.aiCall).not.toHaveBeenCalled();
  });
  it.each([
    [{ elementId: 'text', content: '<p>任何人都适用。</p>', top: 400 }],
    [{ elementId: 'text', top: 400, opacity: 0 }],
    [{ elementId: 'missing', top: 400 }],
    [{ elementId: 'text', top: 400 }, { elementId: 'text', top: 300 }],
    [{ elementId: 'text', top: -20 }],
    [{ elementId: 'text', width: 0 }],
    [{ elementId: 'text', top: 800 }],
    [],
  ])('retains the original after an unsafe or unusable patch: %j', async (...entries) => {
    // Vitest spreads each outer row; gather that row's element edits.
    const input = fixture(entries);
    const result = await repairNativeRenderOnce(input);
    expect(result.content).toBe(input.content);
    expect(result.adopted).toBe('original');
    expect(result.diagnostics.length).toBeGreaterThan(0);
    expect(input.audit).toHaveBeenCalledOnce();
  });
  it('rejects shrinking or distorting a required observation image', async () => {
    for (const geometry of [{ width: 100 }, { width: 400 }]) {
      const input = fixture([{ elementId: 'image', ...geometry }]);
      input.content.elements.push({ id: 'image', type: 'image', src: '/same-source.png', left: 0, top: 0,
        width: 200, height: 200, rotate: 0, fixedRatio: true });
      const saved = structuredClone(input.content);
      expect((await repairNativeRenderOnce(input)).adopted).toBe('original');
      expect(input.content).toEqual(saved);
    }
  });
  it.each([auditResult(finding('overflow')), auditResult(finding('small-type')),
    auditResult(finding('overlap-new', 'text'))])('rejects unchanged severity or any newly introduced finding', async (after) => {
    const input = fixture();
    input.audit.mockReset().mockResolvedValueOnce(auditResult(finding('overflow'))).mockResolvedValueOnce(after);
    const result = await repairNativeRenderOnce(input);
    expect(result.adopted).toBe('original');
    expect(result.content).toBe(input.content);
    expect(input.aiCall).toHaveBeenCalledOnce();
  });
  it('requires no new findings even when the severe finding count falls', async () => {
    const input = fixture();
    input.audit.mockReset().mockResolvedValueOnce(auditResult(finding('overflow'), finding('box-overflow')))
      .mockResolvedValueOnce(auditResult(finding('small-type')));
    expect((await repairNativeRenderOnce(input)).adopted).toBe('original');
  });
  it('does not mistake a collision with a different colon-qualified target for an old finding', async () => {
    const input = fixture();
    input.audit.mockReset().mockResolvedValueOnce(auditResult(finding('overflow'), finding('collision-group:first')))
      .mockResolvedValueOnce(auditResult(finding('collision-group:second')));
    expect((await repairNativeRenderOnce(input)).adopted).toBe('original');
  });
  it('does not adopt a patch with a new structural error even when rendered overflow disappears', async () => {
    const input = fixture();
    input.audit.mockReset().mockResolvedValueOnce(auditResult(finding('overflow')))
      .mockResolvedValueOnce({ ...auditResult(), issues: ['table cells malformed'] });
    expect((await repairNativeRenderOnce(input)).adopted).toBe('original');
  });
  it('adopts a strictly improved patch with unresolved original problems recorded', async () => {
    const input = fixture();
    input.audit.mockReset().mockResolvedValueOnce(auditResult(finding('overflow'), finding('box-overflow')))
      .mockResolvedValueOnce(auditResult(finding('box-overflow')));
    expect(await repairNativeRenderOnce(input)).toMatchObject({ adopted: 'patch',
      diagnostics: [expect.stringContaining('仍有 1 项')] });
  });
  it('refuses to detach labels or nodes in an existing diagram', async () => {
    const input = fixture();
    input.outline.visualIntent = { representation: 'native-diagram', observationGoal: '真实顺序',
      diagram: { topology: 'sequence', nodes: [{ id: 'a', label: '观察' }, { id: 'b', label: '判断' }] } };
    input.content.elements.push({ ...input.content.elements[0]!, id: 'second', top: 200 });
    expect((await repairNativeRenderOnce(input)).adopted).toBe('original');
  });
  it('keeps a connected diagram intact during uniform translation', async () => {
    const input = fixture([{ elementId: 'text', top: 400 }, { elementId: 'edge', top: 180 }]);
    input.content.elements.push({ id: 'edge', type: 'line', left: 40, top: 300, width: 100,
      start: [0, 0], end: [100, 0], style: 'solid', color: '#111111', points: ['', 'arrow'] });
    const savedEdge = structuredClone(input.content.elements[1]);
    const result = await repairNativeRenderOnce(input);
    expect(result.adopted).toBe('patch');
    expect(result.content.elements[1]).toEqual({ ...savedEdge, top: 180 });
  });
  it.each(['initial', 'candidate'])('keeps the draft if %s measurements are unavailable', async (phase) => {
    const input = fixture();
    const unavailable: SlideLayoutAudit = { status: 'unavailable', method: 'openmaic-renderer-chromium-v1', issues: [], reason: 'no browser' };
    input.audit.mockReset();
    if (phase === 'candidate') input.audit.mockResolvedValueOnce(auditResult(finding('overflow')));
    input.audit.mockResolvedValue(unavailable);
    expect((await repairNativeRenderOnce(input)).content).toBe(input.content);
    expect(input.aiCall).toHaveBeenCalledTimes(phase === 'initial' ? 0 : 1);
  });
  it.each(['provider', 'persistence', 'audit', 'abort'])('propagates %s errors without consuming another model attempt', async (stage) => {
    const input = fixture(), error = new Error(stage);
    if (stage === 'provider') input.aiCall.mockRejectedValue(error);
    if (stage === 'persistence') input.claimAttempt.mockRejectedValue(error);
    if (stage === 'audit') input.audit.mockRejectedValue(error);
    if (stage === 'abort') {
      error.name = 'AbortError';
      input.aiCall.mockRejectedValue(error);
    }
    await expect(repairNativeRenderOnce(input)).rejects.toBe(error);
    expect(input.aiCall.mock.calls.length).toBeLessThanOrEqual(1);
  });
  it.each([null, [], {}, { edits: [] }, { baseFingerprint: 'old-draft', edits: [{ elementId: 'text', top: 400 }] }])
    ('retains the saved original when the optional patch reports an invalid identity: %j', async (patch) => {
    const input = fixture(), saved = structuredClone(input.content);
    input.aiCall.mockResolvedValue(JSON.stringify(patch));
    const result = await repairNativeRenderOnce(input);
    expect(result).toMatchObject({ attempted: true, adopted: 'original', content: saved,
      diagnostics: [expect.stringContaining('未引用正确的原稿')] });
    expect(result.content).toBe(input.content);
    expect(input.content).toEqual(saved);
    expect(input.audit).toHaveBeenCalledOnce();
    expect(input.aiCall).toHaveBeenCalledOnce();
  });
  it.each(['valid', 'unparseable'])('rejects an actual original changing during the request even if the patch is %s', async (response) => {
    const input = fixture();
    input.aiCall.mockImplementation(async (_system, prompt) => {
      input.content.elements[0]!.top = 100;
      return response === 'unparseable' ? 'not JSON' : JSON.stringify({
        baseFingerprint: JSON.parse(prompt).baseFingerprint, edits: [{ elementId: 'text', top: 400 }],
      });
    });
    await expect(repairNativeRenderOnce(input)).rejects.toMatchObject({ code: 'NATIVE_RENDER_REPAIR_IDENTITY_MISMATCH' });
    expect(input.audit).toHaveBeenCalledOnce();
  });
  it.each(['', 'not JSON'])('retains the executable original and its audit after an unusable optional response', async (response) => {
    const input = fixture();
    const saved = structuredClone(input.content);
    input.aiCall.mockResolvedValue(response);
    const result = await repairNativeRenderOnce(input);
    expect(result).toMatchObject({ attempted: true, adopted: 'original', content: saved,
      diagnostics: [expect.stringContaining('未返回可解析的 JSON')] });
    expect(result.content).toBe(input.content);
    expect(result.initialAudit).toEqual(auditResult(finding('overflow')));
    expect(result.finalAudit).toBe(result.initialAudit);
    expect(input.content).toEqual(saved);
    expect(input.claimAttempt).toHaveBeenCalledOnce();
    expect(input.aiCall).toHaveBeenCalledOnce();
    expect(input.audit).toHaveBeenCalledOnce();
  });
});

describe('local text fitting before the section model budget', () => {
  function caption() {
    const input = fixture();
    Object.assign(input.content.elements[0]!, { left: 60, top: 110, width: 350, height: 40 });
    input.content.elements.unshift({ id: 'panel', type: 'shape', left: 50, top: 140, width: 400, height: 120,
      path: 'M 0 0 L 1 0 L 1 1 L 0 1 Z', viewBox: [1, 1], fill: '#EDF2FA', fixedRatio: false, rotate: 0 });
    const initial = auditResult(finding('collision-panel'));
    const text = initial.measurements![0]!;
    text.box = { left: 60, top: 110, width: 350, height: 40 };
    text.textRects = [{ left: 70, top: 122, width: 320, height: 20 }];
    initial.measurements!.push({ id: 'panel', type: 'shape', opaque: true, text: '', textRects: [],
      box: { left: 50, top: 140, width: 400, height: 120 } });
    const after = structuredClone(initial);
    after.issues = [];
    after.findings = [];
    after.measurements![0]!.box.top -= 3;
    after.measurements![0]!.textRects[0]!.top -= 3;
    input.audit.mockReset().mockResolvedValueOnce(initial).mockResolvedValueOnce(after);
    return { input, initial, after };
  }

  it('uses measured glyph penetration to clear a painted panel without spending a model attempt', async () => {
    const { input } = caption();
    const source = structuredClone(input.content);
    const result = await repairNativeRenderOnce(input);
    expect(result).toMatchObject({ attempted: false, adopted: 'patch', patch: { edits: [{ elementId: 'text', top: 107 }] } });
    expect(input.content).toEqual(source);
    source.elements[1]!.top = 107;
    expect(result.content).toEqual(source);
    expect(input.audit).toHaveBeenCalledTimes(2);
    expect(input.claimAttempt).not.toHaveBeenCalled();
    expect(input.aiCall).not.toHaveBeenCalled();
  });

  it('discards a candidate with new structural damage before offering the original to the normal path', async () => {
    const { input, after } = caption();
    after.issues.push('new structural damage');
    input.claimAttempt.mockResolvedValue(false);
    const result = await repairNativeRenderOnce(input);
    expect(result.content).toBe(input.content);
    expect(result.adopted).toBe('original');
    expect(input.claimAttempt).toHaveBeenCalledOnce();
    expect(input.aiCall).not.toHaveBeenCalled();
  });

  it('keeps the original if browser verification is unavailable', async () => {
    const { input, after } = caption();
    after.status = 'unavailable';
    expect((await repairNativeRenderOnce(input)).content).toBe(input.content);
    expect(input.claimAttempt).not.toHaveBeenCalled();
  });

  it.each([true, false])('only clears the orphan diagnostic when the last row actually joins, joined=%s', async (joined) => {
    const input = fixture();
    Object.assign(input.content.elements[0]!, { left: 140, top: 150, width: 280, height: 80 });
    input.content.qualityDiagnostics = ['Text layout: native text text has a single-character wrapped line that cannot fit', 'other'];
    const initial = auditResult();
    const text = initial.measurements![0]!;
    text.box = { left: 140, top: 150, width: 280, height: 80 };
    text.textRects = [{ left: 150, top: 160, width: 260, height: 24 }, { left: 150, top: 186, width: 48, height: 24 }];
    const after = structuredClone(initial);
    after.measurements![0]!.box = { left: 116, top: 150, width: 328, height: 80 };
    if (joined) after.measurements![0]!.textRects = [{ left: 126, top: 160, width: 308, height: 24 }];
    input.audit.mockReset().mockResolvedValueOnce(initial).mockResolvedValueOnce(after);
    const result = await repairNativeRenderOnce(input);
    if (joined) {
      expect(result.patch?.edits).toEqual([{ elementId: 'text', left: 116, width: 328 }]);
      expect(result.content.qualityDiagnostics).toEqual(['other']);
    } else expect(result.content).toBe(input.content);
    expect(input.content.qualityDiagnostics).toHaveLength(2);
    expect(input.claimAttempt).not.toHaveBeenCalled();
    expect(input.aiCall).not.toHaveBeenCalled();
  });
});
