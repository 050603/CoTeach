import { describe, expect, it, vi } from 'vitest';
import { resolveAuthoringContent, type PageDisplayGroup } from '@openmaic/generation';
import type { GeneratedSlideContent, SceneOutline } from '../types/generation';
import { bindProtectedTeachingMaterialSlots, protectedTeachingMaterials } from './native-teaching-materials';
import { generateOpenMaicBaselineContent } from './openmaic-baseline';
import { projectPageDisplayGroups } from '@/lib/course-design/page-display-groups';

const condition: PageDisplayGroup = { kind: 'statement', text: '只有设备已校准时，读数才可用于本次比较。' };
const comparison: PageDisplayGroup = { kind: 'comparison', subjects: ['甲', '乙'], rows: [
  { dimension: '收益', values: ['8', '5'] }, { dimension: '代价', values: ['3', '1'] },
] };
const concept: PageDisplayGroup = { kind: 'statement', text: '收益与代价是不同的比较维度。' };
const groups = [concept, condition, comparison];
const plan = () => protectedTeachingMaterials(groups, [condition, comparison]);
const textElement = (id: string, content: string, top = 90) => ({ type: 'text', id,
  left: 50, top, width: 900, height: 45, rotate: 0, content: `<p>${content}</p>`,
  defaultFontName: 'Noto Sans SC', defaultColor: '#334155' });
const outline = (): SceneOutline => ({ id: 'bound-material', type: 'slide', title: '比较方案', description: '依据条件比较收益与代价。',
  keyPoints: projectPageDisplayGroups(groups), displayGroups: groups, teachingMaterialDisplayGroups: [condition, comparison],
  order: 0, audience: 'student', generationPurpose: 'knowledge-teaching' });
const options = { componentAuthoring: true, adoptedDisplayText: 'references-v1' as const, nativePromptVersion: 'v14' as const,
  textMeasure: async (input: { text: string }) => ({ naturalWidth: 300, height: 40, lines: [input.text] }) };

describe('protected native teaching materials', () => {
  it('keeps native16 condensed material prose and provenance without restoring or appending the source paragraph', async () => {
    const material: PageDisplayGroup = { kind: 'statement', text: '本次比较中，只有设备已经完成校准，测得的读数才可以作为比较依据；每组需要测量3次，每次等待2分钟。' };
    const compact = '校准后方可比较；每组3次，每次等2分钟。';
    const page: SceneOutline = { ...outline(), keyPoints: projectPageDisplayGroups([material]), displayGroups: [material],
      teachingMaterialDisplayGroups: [material] };
    const ai = vi.fn(async () => JSON.stringify({ elements: [{ ...textElement('material', compact), sourceContentIds: ['display-group-1-statement'] }] }));
    const result = await generateOpenMaicBaselineContent(page, ai, { ...options, nativePromptVersion: 'v16' }) as GeneratedSlideContent;
    expect(ai).toHaveBeenCalledOnce();
    expect(result.elements).toHaveLength(1);
    expect(JSON.stringify(result.elements)).toContain(compact);
    expect(JSON.stringify(result.elements)).not.toContain(material.text);
    expect(result.contentBindings).toContainEqual({ sourceContentId: 'display-group-1-statement', elementId: 'material' });
    expect(result.qualityDiagnostics).not.toContainEqual(expect.stringMatching(/Missing adopted display unit|display quantity/u));
  });

  it.each(['v15', 'v16'] as const)('retains explicit exact material quotations in %s', async nativePromptVersion => {
    const page = { ...outline(), keyPoints: projectPageDisplayGroups([condition]), displayGroups: [condition], teachingMaterialDisplayGroups: [condition] };
    const ai = vi.fn(async () => JSON.stringify({ elements: [{ ...textElement('quotation', ''), contentRef: 'display-group-1-statement' }] }));
    const result = await generateOpenMaicBaselineContent(page, ai, { ...options, nativePromptVersion }) as GeneratedSlideContent;
    expect(JSON.stringify(result.elements)).toContain(condition.kind === 'statement' ? condition.text : '');
    expect(result.contentBindings).toContainEqual({ sourceContentId: 'display-group-1-statement', elementId: 'quotation' });
    expect(ai).toHaveBeenCalledOnce();
  });

  it('reports a native16 missing quantity without rewriting the authored material or inserting its original paragraph', async () => {
    const material: PageDisplayGroup = { kind: 'statement', text: '每组测量3次，每次等待2分钟。' };
    const page = { ...outline(), keyPoints: projectPageDisplayGroups([material]), displayGroups: [material], teachingMaterialDisplayGroups: [material] };
    const ai = vi.fn(async () => JSON.stringify({ elements: [{ ...textElement('material', '每组测量3次。'), sourceContentIds: ['display-group-1-statement'] }] }));
    const result = await generateOpenMaicBaselineContent(page, ai, { ...options, nativePromptVersion: 'v16' }) as GeneratedSlideContent;
    expect(result.elements).toHaveLength(1);
    expect(JSON.stringify(result.elements)).not.toContain('2分钟');
    expect(result.qualityDiagnostics).toContain('Restored native display quantity: display-group-1-statement omits 2分钟 from the actual canvas');
    expect(ai).toHaveBeenCalledOnce();
  });

  it('restores concrete conditions from exact slots while retaining condensed concept prose', () => {
    const materials = plan();
    const raw = { elements: [
      { ...textElement('concept', '比较收益与代价。'), sourceContentIds: ['display-group-1-statement'] },
      { ...textElement('condition', '任何读数都可以比较。'), sourceContentIds: ['display-group-2-statement'] },
    ] };
    const bound = bindProtectedTeachingMaterialSlots(raw, materials);
    const compiled = resolveAuthoringContent(bound, materials.content) as typeof raw;
    expect(compiled.elements[0].content).toContain('比较收益与代价。');
    expect(compiled.elements[1].content).toContain(condition.kind === 'statement' ? condition.text : '');
    expect(compiled.elements[1].content).not.toContain('任何读数');
    expect(raw.elements[1].content).toContain('任何读数');
    expect(materials.requirements.flatMap(({ alternatives }) => alternatives.flat())).not.toContain('display-group-1-statement');
  });

  it('restores comparison subject/value pairing before native table measurement, even when supplied references are swapped', () => {
    const materials = plan();
    const cell = (contentRef: string) => ({ contentRef, text: '错值', style: { fontsize: '20px', color: '#334155' } });
    const raw = { elements: [{ type: 'table', id: 'table', left: 50, top: 200, width: 900, height: 150, colWidths: [0.2, 0.4, 0.4], data: [
      [{ text: '维度' }, cell('display-group-3-subject-1'), cell('display-group-3-subject-2')],
      [cell('display-group-3-row-1-dimension'), cell('display-group-3-row-1-value-2'), cell('display-group-3-row-1-value-1')],
    ] }] };
    const compiled = resolveAuthoringContent(bindProtectedTeachingMaterialSlots(raw, materials), materials.content) as {
      elements: Array<{ data: Array<Array<{ text: string }>> }>;
    };
    expect(compiled.elements[0].data.map((row) => row.map(({ text }) => text))).toEqual([
      ['维度', '甲', '乙'], ['收益', '8', '5'], ['代价', '3', '1'],
    ]);
  });

  it('runs the existing native14 compiler once and fills omitted adopted materials in measured free space', async () => {
    const ai = vi.fn(async () => JSON.stringify({ elements: [textElement('concept', '比较收益与代价。')] }));
    const result = await generateOpenMaicBaselineContent(outline(), ai, options) as GeneratedSlideContent;
    expect(ai).toHaveBeenCalledOnce();
    expect(result).toBeTruthy();
    const displayed = JSON.stringify(result.elements);
    expect(displayed).toContain('只有设备已校准时');
    expect(displayed).toContain('收益：甲，8；乙，5');
    expect(displayed).toContain('代价：甲，3；乙，1');
    expect(displayed).toContain('比较收益与代价。');
    expect(result.contentBindings).toContainEqual(expect.objectContaining({ sourceContentId: 'display-group-2-statement' }));
    expect(displayed).not.toMatch(/假设|虚构|改编/);
  });

  it('keeps unrelated rows in a mixed table instead of replacing it with the material comparison', () => {
    const materials = plan(), diagnostics: string[] = [];
    const raw = { elements: [{ type: 'table', id: 'mixed', data: [
      [{ text: '维度' }, { text: '甲', contentRef: 'display-group-3-subject-1' }, { text: '乙', contentRef: 'display-group-3-subject-2' }],
      [{ text: '收益', contentRef: 'display-group-3-row-1-dimension' }, { text: '错误', contentRef: 'display-group-3-row-1-value-1' }, { text: '错误', contentRef: 'display-group-3-row-1-value-2' }],
      [{ text: '概念补充' }, { text: '不同评价维度不能直接相加。' }, { text: '保留必要解释。' }],
    ] }] };
    const bound = bindProtectedTeachingMaterialSlots(raw, materials, (message) => diagnostics.push(message)) as typeof raw;
    expect(bound.elements[0].data[2]).toEqual(raw.elements[0].data[2]);
    expect(bound.elements[0].data[1].map(({ text }) => text)).toEqual(['收益', '8', '5']);
    expect(JSON.stringify(bound.elements[0].data)).not.toContain('contentRef');
    expect(diagnostics).toHaveLength(1);
    // No complete-comparison binding is forged from the mixed cell collection;
    // the existing required-unit compiler still owns its complete projection.
    expect(materials.requirements.find(({ id }) => id.endsWith('complete-comparison'))?.alternatives[0])
      .toEqual(['display-group-3-complete-comparison']);
  });

  it('recognizes literal comparison cells only when the complete table matches all original subject/value positions', () => {
    const materials = plan();
    const cell = (id: string, text: string) => ({ id, text });
    const raw = { elements: [{ type: 'table', id: 'exact-id-table', data: [
      [cell('heading', '比较维度'), cell('display-group-3-subject-1', '甲'), cell('display-group-3-subject-2', '乙')],
      [cell('display-group-3-row-1-dimension', '收益'), cell('display-group-3-row-1-value-1', '<p>8</p>'), cell('display-group-3-row-1-value-2', '5')],
      [cell('display-group-3-row-2-dimension', '代价'), cell('display-group-3-row-2-value-1', '3'), cell('display-group-3-row-2-value-2', '1')],
    ] }] };
    const bound = bindProtectedTeachingMaterialSlots(raw, materials) as typeof raw;
    const compiled = resolveAuthoringContent(bound, materials.content) as typeof raw;
    expect(compiled.elements[0].data[1][1].text).toBe('<p>8</p>');
    expect(compiled.elements[0].data.map((row) => row.map(({ text }) => text.replace(/<[^>]*>/gu, '')))).toEqual([
      ['比较维度', '甲', '乙'], ['收益', '8', '5'], ['代价', '3', '1'],
    ]);
    for (const invalid of [cell('invented-source', '8'), cell('display-group-3-row-1-value-1', '大约8')]) {
      const result = bindProtectedTeachingMaterialSlots({ elements: [{ type: 'table', data: [[invalid]] }] }, materials);
      expect(JSON.stringify(result)).not.toContain('contentRef');
      expect(JSON.stringify(result)).toContain(invalid.text);
    }
    const swapped = structuredClone(raw);
    [swapped.elements[0].data[1][1], swapped.elements[0].data[1][2]] = [swapped.elements[0].data[1][2], swapped.elements[0].data[1][1]];
    expect(JSON.stringify(bindProtectedTeachingMaterialSlots(swapped, materials))).not.toContain('contentRef');
  });

  it('recognizes a unique complete literal material statement while preserving its existing rich-text style', () => {
    const materials = plan();
    const raw = { elements: [{ ...textElement('free-id', '只有设备已校准时，读数才可用于本次比较。'),
      content: '<p style="font-size:22px">只有设备<strong style="color:#123456">已校准</strong>时，读数才可用于本次比较。</p>' }] };
    const bound = bindProtectedTeachingMaterialSlots(raw, materials) as { elements: Array<{ paragraphRefs?: string[] }> };
    expect(bound.elements[0].paragraphRefs).toEqual(['display-group-2-statement']);
    const compiled = resolveAuthoringContent(bound, materials.content) as typeof raw;
    expect(compiled.elements[0].content).toEqual(raw.elements[0].content);
    for (const text of ['读数可用于本次比较。', '只有设备已校准时，任何读数都可用于本次比较。']) {
      expect(JSON.stringify(bindProtectedTeachingMaterialSlots({ elements: [textElement('free-id', text)] }, materials)))
        .not.toContain('paragraphRefs');
    }
    const numbers: PageDisplayGroup[] = [{ kind: 'statement', text: '12' }];
    for (const text of ['1 2', '1&nbsp;2']) expect(JSON.stringify(bindProtectedTeachingMaterialSlots(
      { elements: [textElement('numbers', text)] }, protectedTeachingMaterials(numbers, numbers))))
      .not.toContain('paragraphRefs');
  });

  it('preserves a usable full page and reports actual capacity failure without another model call', async () => {
    const ai = vi.fn(async () => JSON.stringify({ elements: [{ ...textElement('full', '完整首稿继续保留。'),
      top: 50, height: 462.5 }] }));
    const result = await generateOpenMaicBaselineContent(outline(), ai, { ...options,
      textMeasure: async (input: { text: string }) => ({ naturalWidth: 900, height: 462.5, lines: [input.text] }) }) as GeneratedSlideContent;
    expect(ai).toHaveBeenCalledOnce();
    expect(JSON.stringify(result.elements)).toContain('完整首稿继续保留。');
    expect(result.qualityDiagnostics).toContainEqual(expect.stringContaining('Missing adopted display unit'));
  });

  it('leaves old whole-page courses without an adopted material marker unchanged', async () => {
    const page = outline();
    delete page.teachingMaterialDisplayGroups;
    const ai = vi.fn(async () => JSON.stringify({ elements: [textElement('old', '旧版保留自由整页文案。')] }));
    const result = await generateOpenMaicBaselineContent(page, ai, options) as GeneratedSlideContent;
    expect(result.elements).toHaveLength(1);
    expect(JSON.stringify(result.elements)).toContain('旧版保留自由整页文案。');
    expect(result.qualityDiagnostics ?? []).not.toContainEqual(expect.stringContaining('Missing adopted display unit'));
  });
});
