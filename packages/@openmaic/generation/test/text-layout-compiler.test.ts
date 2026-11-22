import { describe, expect, it } from 'vitest';
import type { PPTElement, PPTLineElement, PPTShapeElement, PPTTableElement, PPTTextElement } from '@openmaic/dsl';
import {
  compileTextComponents,
  compileNativeTextLayout,
  measureNativeTableColumnLayout,
  isOrphanTextLine,
  TextLayoutError,
  type TextMeasure,
  type TextMeasureInput,
} from '../src/text-layout-compiler.js';

function glyphWidth(character: string, fontSize: number): number {
  if (/\s/.test(character)) return fontSize * 0.3;
  if (/[\x00-\x7f]/.test(character)) return fontSize * 0.55;
  return fontSize;
}

/** A deterministic stand-in for the host's browser measurement contract. */
const measure: TextMeasure = async (input: TextMeasureInput) => {
  const contentWidth = input.width - input.padding * 2;
  const paragraphs = input.text.split('\n\n');
  const explicitLines = paragraphs.map((paragraph) => paragraph.split('\n'));
  const naturalWidth = Math.max(
    ...explicitLines.flat().map((line) =>
      Array.from(line).reduce((sum, character) => sum + glyphWidth(character, input.fontSize), 0),
    ),
  );
  const lines: string[] = [];
  for (const paragraph of explicitLines) {
    for (const explicitLine of paragraph) {
      let current = '';
      let currentWidth = 0;
      for (const character of Array.from(explicitLine)) {
        const width = glyphWidth(character, input.fontSize);
        if (current && currentWidth + width > contentWidth + 0.01) {
          lines.push(current);
          current = '';
          currentWidth = 0;
        }
        current += character;
        currentWidth += width;
      }
      lines.push(current);
    }
  }
  return {
    naturalWidth,
    height:
      input.padding * 2 +
      lines.length * input.fontSize * input.lineHeight +
      (paragraphs.length - 1) * input.paragraphSpace,
    lines,
  };
};

function texts(elements: Awaited<ReturnType<typeof compileTextComponents>>): PPTTextElement[] {
  return elements.filter((element): element is PPTTextElement => element.type === 'text');
}

function shapes(elements: Awaited<ReturnType<typeof compileTextComponents>>): PPTShapeElement[] {
  return elements.filter((element): element is PPTShapeElement => element.type === 'shape');
}

describe('first-authoring native connectors with exact bound-text ports', () => {
  const node = (id: string, left: number, top: number): PPTShapeElement => ({ id, type: 'shape', left, top,
    width: 100, height: 50, rotate: 0, viewBox: [100, 50], fixedRatio: false, path: 'M0 0H100V50H0Z',
    fill: '#123456', outline: { color: '#123456', width: 2, style: 'solid' },
    text: { content: '<p style="font-size:16px">标签</p>', defaultFontName: 'Noto Sans SC', defaultColor: '#fff',
      align: 'middle', padding: 0 } });
  const line = (start: [number, number], end: [number, number], points: PPTLineElement['points'] = ['', 'arrow']): PPTLineElement => ({
    id: 'existing-arrow', type: 'line', left: 0, top: 0, width: 2, color: '#123456', style: 'solid', start, end, points });
  const options = { nativeConnectorTextIds: ['first', 'second'], preserveNativeComposition: true };
  const fixture = () => [node('first', 100, 120), node('second', 100, 240), line([150, 170], [150, 240])];

  it.each(['down', 'up', 'right', 'left'] as const)('retreats both painted node ports and start/end markers for a %s connector', async (direction) => {
    for (const points of [['', 'arrow'], ['arrow', ''], ['arrow', 'arrow']] as PPTLineElement['points'][]) {
      const vertical = direction === 'down' || direction === 'up', reverse = direction === 'up' || direction === 'left';
      const nodes = [node('first', 100, 120), node('second', vertical ? 100 : 280, vertical ? 240 : 120)];
      const ends: [[number, number], [number, number]] = vertical ? [[150, 170], [150, 240]] : [[200, 145], [280, 145]];
      if (reverse) ends.reverse();
      const original = [...nodes, line(ends[0], ends[1], points)], snapshot = JSON.stringify(original);
      const compiled = await compileNativeTextLayout(original, measure, options);
      const arrow = compiled[2] as PPTLineElement;
      const length = Math.hypot(ends[1][0] - ends[0][0], ends[1][1] - ends[0][1]);
      const unit = [(ends[1][0] - ends[0][0]) / length, (ends[1][1] - ends[0][1]) / length];
      expect(arrow.start).toEqual(ends[0].map((v, axis) => v + unit[axis]! * (7 + (points[0] ? 3 : 0))));
      expect(arrow.end).toEqual(ends[1].map((v, axis) => v - unit[axis]! * (7 + (points[1] ? 3 : 0))));
      expect(compiled.slice(0, 2)).toEqual(nodes);
      expect(JSON.stringify(original)).toBe(snapshot);
      expect(await compileNativeTextLayout(compiled, measure, options)).toEqual(compiled);
    }
  });

  it('recognizes a unique separately bound text wholly owned by a filled rectangular panel', async () => {
    const original = fixture();
    const panels = original.slice(0, 2).map((element) => ({ ...element, text: undefined })) as PPTShapeElement[];
    const labels: PPTTextElement[] = panels.map((panel, index) => ({ id: `bound-${index}`, type: 'text', rotate: 0,
      left: panel.left, top: panel.top, width: panel.width, height: panel.height,
      content: '<p style="font-size:16px">标签</p>', defaultFontName: 'Noto Sans SC', defaultColor: '#fff' }));
    const compiled = await compileNativeTextLayout([...panels, ...labels, original[2]!], measure,
      { nativeConnectorTextIds: labels.map(({ id }) => id) });
    expect(compiled[4]).toMatchObject({ start: [150, 177], end: [150, 230] });
    expect(compiled.slice(0, 4)).toEqual([...panels, ...labels]);
  });

  it.each(['unbound', 'multiple-labels', 'duplicate-owner', 'rotated', 'nonrectangular', 'complex-path', 'obstruction', 'short'] as const)(
    'retains the complete original geometry with an honest diagnostic when %s', async (reason) => {
      const original: PPTElement[] = fixture();
      if (reason === 'multiple-labels') original.push({ id: 'extra-label', type: 'text', left: 110, top: 125, width: 80,
        height: 40, rotate: 0, content: '<p style="font-size:12px">另一标签</p>', defaultFontName: 'Noto Sans SC', defaultColor: '#fff' });
      if (reason === 'duplicate-owner') original.push({ ...original[0] as PPTShapeElement, id: 'duplicate' });
      if (reason === 'rotated') original[0] = { ...original[0] as PPTShapeElement, rotate: 15 };
      if (reason === 'nonrectangular') original[0] = { ...original[0] as PPTShapeElement, path: 'M0 0L100 25L0 50Z' };
      if (reason === 'complex-path') original[2] = { ...original[2] as PPTLineElement, curve: [170, 200] };
      if (reason === 'obstruction') original.push(node('blocking-card', 100, 180));
      if (reason === 'short') {
        original[1] = node('second', 100, 192);
        original[2] = line([150, 170], [150, 192]);
      }
      const diagnostics: string[] = [];
      const output = await compileNativeTextLayout(original, measure, { ...options,
        nativeConnectorTextIds: reason === 'unbound' ? [] : options.nativeConnectorTextIds,
        onDiagnostic: (detail) => diagnostics.push(detail) });
      expect(output[2]).toEqual(original[2]);
      expect(diagnostics).toContainEqual(expect.stringMatching(/native connector existing-arrow .*retaining its authored geometry/u));
    });

  it('does not infer connections from axes, rays, vectors, decoration or the interior of a text background', async () => {
    const first = node('first', 100, 120), second = node('second', 100, 240);
    const lines = [line([50, 400], [900, 400]), line([150, 170], [300, 170]), line([150, 145], [150, 265]),
      line([150, 170], [150, 240], ['', '']), line([120, 130], [180, 130])].map((element, index) => ({ ...element, id: `untouched-${index}` }));
    const diagnostics: string[] = [];
    const output = await compileNativeTextLayout([first, second, ...lines], measure, { ...options, onDiagnostic: detail => diagnostics.push(detail) });
    expect(output.slice(2)).toEqual(lines);
    expect(diagnostics).toEqual([]);
  });

  it('preserves historical native lines and fixed relationship regions without a second retreat', async () => {
    const original = fixture();
    expect(await compileNativeTextLayout(original, measure)).toEqual(original);
    expect(await compileNativeTextLayout(original, measure, { ...options,
      fixedRegions: [{ left: 90, top: 110, width: 120, height: 190 }] })).toEqual(original);
  });

  it('requires a valid painted rectangular frame instead of a transparent or malformed background', async () => {
    for (const attributes of [{ fill: 'rgba(0,0,0,0)' }, { fill: '#12345600' }, { fill: '#1230' }, { path: 'H100V50H0V0Z' }]) {
      const original = fixture(); original[0] = { ...original[0] as PPTShapeElement, ...attributes };
      expect((await compileNativeTextLayout(original, measure, { ...options, onDiagnostic: () => {} }))[2]).toEqual(original[2]);
    }
    const original = fixture(); original[0] = { ...original[0] as PPTShapeElement, fill: 'rgb(0,0,0)' };
    expect((await compileNativeTextLayout(original, measure, options))[2]).toMatchObject({ start: [150, 177], end: [150, 230] });
  });

  const accent = (): PPTShapeElement => ({ ...node('owned-accent', 100, 120), width: 5, viewBox: [5, 50],
    path: 'M0 0H5V50H0Z', text: undefined, outline: undefined });
  it.each([false, true])('includes a full-height side accent in the owning text panel paint (separate text: %s)', async (separate) => {
    const original: PPTElement[] = [...fixture(), accent()];
    let ids = options.nativeConnectorTextIds;
    if (separate) {
      ids = ['label-first', 'label-second'];
      for (let index = 0; index < 2; index += 1) {
        const panel = original[index] as PPTShapeElement;
        original.push({ id: ids[index]!, type: 'text', left: panel.left + 10, top: panel.top,
          width: panel.width - 20, height: panel.height, rotate: 0, content: '<p style="font-size:16px">标签</p>',
          defaultColor: '#123456', defaultFontName: 'Noto Sans SC' });
        original[index] = { ...panel, text: undefined };
      }
    }
    const output = await compileNativeTextLayout(original, measure, { ...options, nativeConnectorTextIds: ids });
    expect(output[2]).toMatchObject({ start: [150, 177], end: [150, 230] });
    expect(output.filter((_, index) => index !== 2)).toEqual(original.filter((_, index) => index !== 2));
  });

  it.each(['not-side', 'not-full-height', 'too-wide', 'with-text', 'transparent', 'complex-shape', 'media'] as const)(
    'does not treat an arbitrary overlapping %s object as owned accent paint', async (kind) => {
      let paint: PPTElement = accent();
      if (kind === 'not-side') paint = { ...paint, left: 120 };
      if (kind === 'not-full-height') paint = { ...paint, height: 40 };
      if (kind === 'too-wide') paint = { ...paint, width: 13 };
      if (kind === 'with-text') paint = { ...paint, text: { ...node('caption', 0, 0).text! } };
      if (kind === 'transparent') paint = { ...paint, fill: 'transparent' };
      if (kind === 'complex-shape') paint = { ...paint, path: 'M0 0L5 25L0 50Z' };
      if (kind === 'media') paint = { id: paint.id, type: 'image', left: 100, top: 120, width: 5, height: 50, rotate: 0,
        src: 'data:image/png;base64,AA==', fixedRatio: false };
      const original = [...fixture(), paint], diagnostics: string[] = [];
      const output = await compileNativeTextLayout(original, measure, { ...options, onDiagnostic: detail => diagnostics.push(detail) });
      expect(output[2]).toEqual(original[2]);
      expect(diagnostics).toContainEqual(expect.stringContaining('no unique catalog-bound rectangular text owner'));
    });

  it('preserves an authored readable stroke before trying the standard 2px connector candidate', async () => {
    const original = fixture(); original[2] = { ...original[2] as PPTLineElement, width: 3 };
    const output = await compileNativeTextLayout(original, measure, options);
    expect(output[2]).toMatchObject({ width: 3, start: [150, 177], end: [150, 228.5] });
  });

  it('uses 2px only when the original connector stroke cannot retain both marker clearance and the visible shaft', async () => {
    const original = [node('first', 100, 120), node('second', 100, 196), line([150, 170], [150, 196])];
    original[0] = { ...original[0] as PPTShapeElement, outline: undefined };
    original[1] = { ...original[1] as PPTShapeElement, outline: undefined };
    original[2] = { ...original[2] as PPTLineElement, width: 3 };
    const diagnostics: string[] = [];
    const output = await compileNativeTextLayout(original, measure, { ...options, onDiagnostic: detail => diagnostics.push(detail) });
    expect(output[2]).toMatchObject({ width: 2, start: [150, 176], end: [150, 187], color: '#123456', style: 'solid', points: ['', 'arrow'] });
    expect(output.slice(0, 2)).toEqual(original.slice(0, 2));
    expect(diagnostics).toContainEqual(expect.stringContaining('uses measured 2px stroke (authored 3px)'));
    expect(await compileNativeTextLayout(output, measure, options)).toEqual(output);
    const short = [original[0]!, { ...original[1] as PPTShapeElement, top: 194 },
      { ...original[2] as PPTLineElement, end: [150, 194] as [number, number] }];
    expect((await compileNativeTextLayout(short, measure, { ...options, onDiagnostic: () => {} }))[2]).toEqual(short[2]);
  });
});

describe('generation-time text layout', () => {
  it('uses renderer metrics and preserves mixed text, explicit breaks, HTML-sensitive characters, and paragraphs', async () => {
    const inputs: TextMeasureInput[] = [];
    const capture: TextMeasure = async (input) => {
      inputs.push(input);
      return measure(input);
    };
    const elements = await compileTextComponents(
      [
        {
          kind: 'textBox',
          id: 'intro',
          x: 50,
          y: 65,
          width: 440,
          height: 190,
          role: 'body',
          fontSize: 24,
          bold: true,
          color: '#123456',
          text: 'AI观察：牛与鱼\n对比 <真实> & 想象',
        },
        {
          kind: 'textBox',
          id: 'definition',
          left: 500,
          top: 65,
          width: 450,
          height: 220,
          paragraphs: ['同化：把新信息纳入已有图式。', '顺应：调整图式，以解释新的证据。'],
        },
      ],
      capture,
    );

    expect(elements).toHaveLength(2);
    const [intro, definition] = texts(elements);
    expect(intro.id).toBe('intro');
    expect(intro.defaultFontName).toBe('Noto Sans SC');
    expect(intro.content).toContain('font-size:24px;font-weight:700');
    expect(intro.content).toContain('AI观察：牛与鱼<br>对比 &lt;真实&gt; &amp; 想象');
    expect(definition.content.match(/<p /g)).toHaveLength(2);
    expect(definition.content).toContain('同化：把新信息纳入已有图式。');
    expect(definition.content).toContain('顺应：调整图式，以解释新的证据。');
    expect(inputs.every((input) => input.fontFamily === 'Noto Sans SC')).toBe(true);
    expect(inputs.every((input) => input.padding === 10 && input.lineHeight === 1.5 && input.paragraphSpace === 5)).toBe(true);
    expect(inputs.some((input) => input.fontWeight === 700)).toBe(true);
  });

  it('balances an eight-character short label instead of leaving one Chinese character on the last line', async () => {
    const [label] = texts(await compileTextComponents([
      {
        kind: 'textBox',
        left: 50,
        top: 50,
        width: 137,
        height: 85,
        role: 'label',
        text: '识别图中显性线索',
      },
    ], measure));

    expect(label.content).toContain('识别图中<br>显性线索');
    expect(label.content).toContain('font-size:20px');
    expect(label.width).toBe(137);
    expect(label.height).toBe(80);
  });

  it('allocates grid columns from measured needs and keeps editable backgrounds and labels inside bounds', async () => {
    const elements = await compileTextComponents([
      {
        kind: 'labelGrid',
        id: 'clues',
        left: 60,
        top: 100,
        width: 600,
        height: 205,
        gapX: 14,
        gapY: 10,
        rows: [
          { header: '显性线索', cells: ['观察', '对比想象中的牛和真实的牛'] },
          { header: '隐性线索', cells: ['解释', '把已有知识与新的证据相联系'] },
        ],
      },
    ], measure);

    expect(elements).toHaveLength(12);
    expect(shapes(elements)).toHaveLength(6);
    expect(texts(elements)).toHaveLength(6);
    expect(texts(elements)[0].content).toContain('font-weight:700');
    const boxes = shapes(elements);
    expect(boxes[2].width).toBeGreaterThan(boxes[1].width);
    for (let index = 0; index < elements.length; index += 2) {
      const shape = elements[index] as PPTShapeElement;
      const label = elements[index + 1] as PPTTextElement;
      expect(shape.groupId).toBe(label.groupId);
      expect(shape.left).toBe(label.left);
      expect(shape.top).toBe(label.top);
      expect(shape.left).toBeGreaterThanOrEqual(60);
      expect(shape.top).toBeGreaterThanOrEqual(100);
      expect(shape.left + shape.width).toBeLessThanOrEqual(660.01);
      expect(shape.top + shape.height).toBeLessThanOrEqual(305.01);
    }
  });

  it('lays out four narrow eight-character labels with two complete lines each', async () => {
    const elements = await compileTextComponents([
      {
        kind: 'labelGrid', left: 50, top: 50, width: 286, height: 180,
        rows: [
          { cells: ['识别图中显性线索', '说明事物关键特征'] },
          { cells: ['分析图中隐性线索', '联系已有知识经验'] },
        ],
      },
    ], measure);
    const labels = texts(elements);
    expect(labels).toHaveLength(4);
    for (const label of labels) {
      const visible = label.content.replace(/<[^>]+>/g, '');
      const segments = label.content.match(/>([^<>]*)<br>([^<>]*)<\/p>/);
      expect(segments).not.toBeNull();
      expect(Array.from(segments![1])).toHaveLength(4);
      expect(Array.from(segments![2])).toHaveLength(4);
      expect(visible).toHaveLength(8);
    }
  });

  it('preserves an explicit short-label line break and keeps punctuation off a new line', async () => {
    const elements = await compileTextComponents([
      {
        kind: 'textBox', left: 50, top: 50, width: 130, height: 90,
        role: 'label', text: '观察AI图像\n比较差异',
      },
      {
        kind: 'textBox', left: 190, top: 50, width: 120, height: 90,
        role: 'label', text: '观察变化，解释原因',
      },
    ], measure);
    const [explicit, balanced] = texts(elements);
    expect(explicit.content).toContain('观察AI图像<br>比较差异');
    expect(balanced.content).toContain('<br>');
    expect(balanced.content).not.toMatch(/<br>[，。！？；：]/);
  });

  it('uses measured height despite a small model hint, while honoring an explicit maximum', async () => {
    const [sized] = texts(await compileTextComponents([
      { kind: 'textBox', left: 50, top: 50, width: 125, height: 39,
        role: 'label', text: '识别图中显性线索' },
    ], measure));
    expect(sized.height).toBeGreaterThan(39);

    await expect(compileTextComponents([
      {
        kind: 'textBox', left: 50, top: 50, width: 125, maxHeight: 39,
        role: 'label', text: '识别图中显性线索',
      },
    ], measure)).rejects.toThrow(/needs .* but its maximum allocation is 39px high/);

    await expect(compileTextComponents([
      {
        kind: 'labelGrid', left: 50, top: 50, width: 100, height: 180,
        rows: [{ cells: ['识别图中显性线索', '比较已有图式与新证据'] }],
      },
    ], measure)).rejects.toThrow(TextLayoutError);

    await expect(compileTextComponents([
      { kind: 'textBox', left: 50, top: 50, width: 200, height: 90, text: 'A', paragraphs: ['B'] },
    ], measure)).rejects.toThrow(/text or paragraphs/);
  });

  it('rejects containers outside the slide safe area while allowing ordinary body wrapping', async () => {
    await expect(compileTextComponents([
      { kind: 'textBox', left: 49, top: 50, width: 160, height: 90, text: '越界' },
    ], measure)).rejects.toThrow(/safe area/);
    await expect(compileTextComponents([
      { kind: 'textBox', left: 800, top: 50, width: 151, height: 90, text: '越界' },
    ], measure)).rejects.toThrow(/safe area/);
    await expect(compileTextComponents([
      { kind: 'textBox', left: 50, top: 500, width: 150, height: 13, text: '越界' },
    ], measure)).rejects.toThrow(/maximum allocation/);

    const body = texts(await compileTextComponents([
      { kind: 'textBox', left: 50, top: 50, width: 80, height: 180, role: 'body', text: '几个字符' },
    ], measure));
    expect(body[0].content).toContain('几个字符');
  });
});

describe('measured native text columns', () => {
  const text = (id: string, label: string, left: number, top: number, width: number, height: number): PPTTextElement => ({
    id, type: 'text', left, top, width, height, rotate: 0,
    content: `<p style="font-size:16px;color:#334155">${label}</p>`, defaultFontName: 'Noto Sans SC', defaultColor: '#334155',
  });
  const background = (id: string, left: number, top: number, width: number, height: number): PPTShapeElement => ({
    id, type: 'shape', left, top, width, height, rotate: 0, viewBox: [1, 1],
    path: 'M0 0H1V1H0Z', fixedRatio: false, fill: '#FFF7ED',
  });
  const measured: TextMeasure = (input) => {
    const height = input.text.includes('案例完整说明') ? 107 : input.text.includes('边界完整说明') ? 70
      : input.text.includes('扩高正文') ? 64 : 30;
    return { height, inkBottom: height, naturalWidth: 100, inkRight: 110, lines: [input.text.trim()],
      inkRects: [{ left: 10, top: 10, width: 100, height: height - 20 }] };
  };
  const twoBlocks = (top = 300): PPTElement[] => [
    background('boundary-panel', 540, top + 105, 410, 76),
    background('boundary-accent', 540, top + 105, 4, 76),
    text('cases', '案例完整说明', 540, top, 410, 97),
    text('boundary', '边界完整说明', 552, top + 108, 386, 70),
  ];

  it('allocates 97→107px before emission and moves the next panel, accent and text together', async () => {
    const source = twoBlocks();
    const unchanged = structuredClone(source);
    const diagram = { id: 'fixed-relationship', type: 'line' as const, left: 540, top: 220, width: 3,
      start: [0, 0], end: [410, 0], points: ['', 'arrow'], color: '#1E40AF', style: 'solid' } as PPTElement;
    source.push(diagram);
    const diagnostics: string[] = [];
    const output = await compileNativeTextLayout(source, measured, {
      preserveNativeComposition: true, onDiagnostic: (detail) => diagnostics.push(detail),
    });
    expect(output.find((element) => element.id === 'cases')).toMatchObject({ top: 300, height: 107, width: 410 });
    expect(output.find((element) => element.id === 'boundary-panel')).toMatchObject({ top: 415, height: 76 });
    expect(output.find((element) => element.id === 'boundary-accent')).toMatchObject({ top: 415, height: 76 });
    expect(output.find((element) => element.id === 'boundary')).toMatchObject({ top: 418, height: 70 });
    expect(output.find((element) => element.id === diagram.id)).toBe(diagram);
    for (const original of unchanged.filter((element) => element.type === 'text')) {
      expect(output.find((element) => element.id === original.id)).toMatchObject({ content: (original as PPTTextElement).content });
    }
    expect(source.slice(0, 4)).toEqual(unchanged);
    expect(diagnostics).toEqual([]);
    expect(await compileNativeTextLayout(output, measured, { preserveNativeComposition: true })).toEqual(output);
  });

  it('measures a text-only owning background above y=140 and its side accent in the same allocation', async () => {
    const source: PPTElement[] = [background('panel', 60, 108, 400, 56), background('accent', 60, 108, 4, 56),
      text('body', '扩高正文', 72, 114, 376, 44), text('next', '后续条目', 60, 180, 400, 40)];
    const diagnostics: string[] = [];
    const output = await compileNativeTextLayout(source, measured, { preserveNativeComposition: true,
      onDiagnostic: (detail) => diagnostics.push(detail) });
    expect(output[0]).toMatchObject({ top: 108, height: 76 });
    expect(output[1]).toMatchObject({ top: 108, height: 76 });
    expect(output[2]).toMatchObject({ top: 114, height: 64, width: 376 });
    expect(output[3]).toMatchObject({ top: 200 });
    expect(diagnostics).toEqual([]);
  });

  it('uses existing excess gaps to keep the first anchor and the 50px safe margin', async () => {
    const source = [text('cases', '案例完整说明', 540, 200, 410, 97), text('next', '后续条目', 540, 480, 410, 30)];
    const output = await compileNativeTextLayout(source, measured, { preserveNativeComposition: true });
    expect(output[0]).toMatchObject({ top: 200, height: 107 });
    expect(output[1]).toMatchObject({ top: 482.5, height: 30 });
    expect(output[1].top - output[0].top - (output[0] as PPTTextElement).height).toBeGreaterThanOrEqual(8);
  });

  it('retains truthful diagnostics when the measured complete column cannot fit its safe area', async () => {
    const source = twoBlocks(328), diagnostics: string[] = [];
    const output = await compileNativeTextLayout(source, measured, { preserveNativeComposition: true,
      onDiagnostic: (detail) => diagnostics.push(detail) });
    expect(output[0]).toEqual(source[0]);
    expect(output[1]).toEqual(source[1]);
    expect(output[3]).toEqual(source[3]);
    expect(output[2]).toMatchObject({ height: 107, content: (source[2] as PPTTextElement).content });
    expect(diagnostics.some((detail) => detail.includes('native text column') && detail.includes('original safe allocation'))).toBe(true);
    expect(output.map((element) => element.id)).toEqual(source.map((element) => element.id));
  });

  it.each(['media', 'connector', 'shared-column-group', 'planned-diagram', 'complex-panel'] as const)(
    'does not adopt a column move through fixed or ambiguous content: %s', async (condition) => {
      const source = twoBlocks(), diagnostics: string[] = [];
      if (condition === 'media') source.push({ id: 'image', type: 'image', left: 540, top: 488, width: 410, height: 20,
        rotate: 0, src: 'kept-image', fixedRatio: true } as PPTElement);
      if (condition === 'connector') source.push({ id: 'line', type: 'line', left: 950, top: 440, width: 3,
        start: [0, 0], end: [0, 25], points: ['', 'arrow'], color: '#1E40AF', style: 'solid' } as PPTElement);
      if (condition === 'shared-column-group') {
        source[2] = { ...source[2], groupId: 'paired-row' };
        source.push({ ...text('left-peer', '对应条目', 60, 300, 400, 97), groupId: 'paired-row' });
      }
      if (condition === 'complex-panel') source.push(background('nested-shape', 540, 408, 20, 20));
      const output = await compileNativeTextLayout(source, measured, { preserveNativeComposition: true,
        fixedRegions: condition === 'planned-diagram' ? [{ left: 540, top: 488, width: 410, height: 24.5 }] : [],
        onDiagnostic: (detail) => diagnostics.push(detail) });
      expect(output[0]).toEqual(source[0]);
      expect(output[1]).toEqual(source[1]);
      expect(output[3]).toEqual(source[3]);
      for (const fixed of source.slice(4)) expect(output.find((element) => element.id === fixed.id)).toEqual(fixed);
      expect(diagnostics.length).toBeGreaterThan(0);
    });
});


describe('native slide typography preservation', () => {
  const native = (content: string, width = 90, height = 100): PPTTextElement => ({
    id: 'stable-label', type: 'text', left: 80, top: 140, width, height, rotate: 0,
    content, defaultFontName: 'Noto Sans SC', defaultColor: '#334155', lineHeight: 1.5,
  });

  it('rebalances a rich label with punctuation without changing its styles or allocation', async () => {
    const element = native('<p style="font-size:16px;color:#223388"><strong>显性线索栏。</strong></p>');
    const [compiled] = await compileNativeTextLayout([element], measure);
    expect(compiled).toMatchObject({ ...element, content: expect.stringContaining('<br>') });
    if (compiled.type !== 'text') throw new Error('Expected native text');
    expect(compiled.content.replace('<br>', '')).toBe(element.content);
  });

  it('repairs a model-authored one-character break while retaining inline emphasis', async () => {
    const element = native('<p style="font-size:16px">显性<strong>线<br>索。</strong></p>', 130);
    const [compiled] = await compileNativeTextLayout([element], measure);
    if (compiled.type !== 'text') throw new Error('Expected native text');
    expect(compiled.content).not.toContain('线<br>索。');
    expect(compiled.content.replace(/<br>/g, '')).toBe(element.content.replace(/<br>/g, ''));
  });

  it('widens a short orphaned label only when measured free space is available', async () => {
    const element = native('<p style="font-size:16px">建构主义的原理</p>', 70, 75);
    const [repaired] = await compileNativeTextLayout([element], measure);
    expect(repaired).toMatchObject({ id: element.id, content: element.content });
    expect(repaired.width).toBeGreaterThan(element.width);

    const neighbor = { ...native('<p style="font-size:16px">旁边</p>', 100, 75),
      id: 'neighbor', left: 152 };
    await expect(compileNativeTextLayout([element, neighbor], measure))
      .rejects.toThrow(/single-character wrapped line/);
  });

  it('measures every native text but preserves fitting paragraphs and intentional preformatted breaks', async () => {
    const inputs: TextMeasureInput[] = [];
    const element = native('<p style="font-size:16px">先观察可见证据。</p><p style="font-size:16px">再解释推理依据。</p>', 400);
    const preformatted = native('<p style="white-space:pre">山<br>水</p>', 100);
    const results = await compileNativeTextLayout([element, preformatted], (input) => { inputs.push(input); return measure(input); });
    expect(results).toEqual([element, preformatted]);
    expect(inputs).toHaveLength(2);
    expect(inputs.every((input) => input.preserveRichText)).toBe(true);
  });

  it('reports an allocation failure without shrinking fonts, deleting words or adding pages', async () => {
    const element = native('<p style="font-size:16px">显性线索。</p>', 70, 30);
    await expect(compileNativeTextLayout([element], measure)).rejects.toThrow(/native text stable-label/);
    expect(element.width).toBe(70);
    expect(element.content).toContain('显性线索。');
  });

  it('uses the same default and authored shape insets as the renderer when deciding if node text fits', async () => {
    const shape: PPTShapeElement = { id: 'flow-card', type: 'shape', left: 60, top: 140, width: 80, height: 45,
      rotate: 0, viewBox: [100, 100], path: 'M0 0 H100 V100 H0 Z', fill: '#EFF6FF', fixedRatio: false,
      text: { content: '<p style="font-size:16px">条件变化</p>', defaultFontName: 'Noto Sans SC', defaultColor: '#1E293B', align: 'middle' } };
    await expect(compileNativeTextLayout([shape], measure)).rejects.toThrow(/native text flow-card/);
    const compact = { ...shape, text: { ...shape.text!, padding: 3 } };
    const inputs: TextMeasureInput[] = [];
    await expect(compileNativeTextLayout([compact], (input) => { inputs.push(input); return measure(input); }))
      .resolves.toEqual([compact]);
    expect(inputs.every((input) => input.padding === 3)).toBe(true);
    await expect(compileNativeTextLayout([{ ...shape, text: { ...shape.text!, padding: -1 } }], measure))
      .rejects.toThrow(/native text flow-card/);
  });

  it('uses measured free space for a small native text overflow without overlapping neighboring content', async () => {
    const body = { ...native('<p style="font-size:16px">四个步骤的完整说明</p>', 540, 142),
      id: 'text_steps', left: 80, top: 180 };
    const card = { id: 'card', type: 'shape', left: 70, top: 170, width: 560, height: 200,
      rotate: 0 } as unknown as PPTShapeElement;
    const neighbor = { ...native('<p style="font-size:16px">下一项</p>', 200, 30),
      id: 'next_item', left: 80, top: 340 };
    const browserBounds: TextMeasure = async (input) => input.text.includes('四个步骤')
      ? { height: 146, inkBottom: 146, inkRight: 382, naturalWidth: 382, lines: ['四个步骤的完整说明'] }
      : { height: 30, inkBottom: 30, inkRight: 80, naturalWidth: 80, lines: ['下一项'] };

    const compiled = await compileNativeTextLayout([card, body, neighbor], browserBounds);
    expect(compiled[1]).toMatchObject({ id: 'text_steps', height: 146, content: body.content });
    expect(compiled[0]).toBe(card);
    await expect(compileNativeTextLayout([card, body, { ...neighbor, top: 323 }], browserBounds))
      .rejects.toThrow(/text_steps needs 146px but would overlap next_item/);
  });

  it('uses actual measured glyph ink for growth collisions while retaining genuine text overlap and unknown-area checks', async () => {
    const body = { ...native('<p style="font-size:18px">完整说明</p>', 400, 40), id: 'body', left: 60, top: 180 };
    const neighbor = { ...native('<p style="font-size:18px">后续说明</p>', 400, 30), id: 'next', left: 60, top: 222 };
    const inkMeasure = (neighborInkTop: number, unknown = false): TextMeasure => ({ text }) => text === '完整说明'
      ? { height: 48, inkBottom: 48, naturalWidth: 100, inkRight: 110, lines: [text],
        inkRects: [{ left: 10, top: 10, width: 100, height: 38 }] }
      : { height: 30, inkBottom: 30, naturalWidth: 100, inkRight: 110, lines: [text],
        ...(unknown ? {} : { inkRects: [{ left: 10, top: neighborInkTop, width: 100, height: 14 }] }) };
    const clear = await compileNativeTextLayout([body, neighbor], inkMeasure(14));
    expect(clear[0]).toMatchObject({ id: 'body', height: 48, content: body.content });
    await expect(compileNativeTextLayout([body, neighbor], inkMeasure(3)))
      .rejects.toThrow(/body needs 48px but would overlap next/);
    await expect(compileNativeTextLayout([body, neighbor], inkMeasure(14, true)))
      .rejects.toThrow(/body needs 48px but would overlap next/);
  });

  it('does not mistake background paint behind a neighboring source caption for a foreground collision', async () => {
    const panel = { id: 'diagram-background', type: 'shape', left: 54, top: 124, width: 252, height: 332,
      rotate: 0, fill: '#EFF6FF' } as unknown as PPTShapeElement;
    const caption = { ...native('<p style="font-size:16px">完整来源图注</p>', 880, 24), id: 'source', left: 60, top: 96 };
    const measured: TextMeasure = ({ text }) => ({ height: 29, inkBottom: 29, inkRight: 200,
      naturalWidth: 180, lines: [text], inkRects: [{ left: 10, top: 10, width: 180, height: 19 }] });
    expect(await compileNativeTextLayout([panel, caption], measured)).toMatchObject([panel, { ...caption, height: 29 }]);
    await expect(compileNativeTextLayout([caption, panel], measured)).rejects.toThrow(/would overlap diagram-background/);
    const peer = { ...caption, id: 'other-words', left: 60, top: 120, height: 30 };
    const colliding: TextMeasure = (input) => input.text === '完整来源图注' && input.width === 880
      ? measured(input) : { height: 20, inkBottom: 20, inkRight: 150, naturalWidth: 130, lines: [input.text],
        inkRects: [{ left: 10, top: 0, width: 130, height: 20 }] };
    peer.content = '<p style="font-size:16px">真实邻近正文</p>';
    await expect(compileNativeTextLayout([panel, caption, peer], colliding)).rejects.toThrow(/would overlap other-words/);
  });

  it('recognizes a preceding background by its original glyph ownership without ignoring ink that spills out', async () => {
    const card = { id: 'header-background', type: 'shape', left: 50, top: 170, width: 420, height: 52,
      rotate: 0, fill: '#1E3A8A' } as unknown as PPTShapeElement;
    const body = { ...native('<p style="font-size:18px">蓝色表头</p>', 400, 40), id: 'header', left: 60, top: 180 };
    const withinBackground: TextMeasure = ({ text }) => ({ height: 48, inkBottom: 48, inkRight: 120,
      naturalWidth: 100, lines: [text], inkRects: [{ left: 10, top: 10, width: 100, height: 27 }] });
    expect(await compileNativeTextLayout([card, body], withinBackground))
      .toMatchObject([card, { ...body, height: 48 }]);
    const outsideBackground: TextMeasure = ({ text }) => ({ height: 48, inkBottom: 48, inkRight: 120,
      naturalWidth: 100, lines: [text], inkRects: [{ left: 10, top: 10, width: 100, height: 38 }] });
    await expect(compileNativeTextLayout([card, body], outsideBackground))
      .rejects.toThrow(/header needs 48px but would overlap header-background/);
  });

  const panelColumn = (id: string, left: number, text: string): PPTElement[] => [
    { id: `${id}-panel`, type: 'shape', left, top: 224, width: 204, height: 142,
      rotate: 0, fill: '#FFFFFF' } as PPTShapeElement,
    { ...native('<p style="font-size:18px;color:#1E3A8A;font-weight:700;line-height:1.5">材料特点</p>', 180, 46),
      id: `${id}-head`, left: left + 12, top: 228 },
    { ...native(`<p style="font-size:16px;color:#334155;line-height:1.5">${text}</p>`, 180, 82),
      id: `${id}-body`, left: left + 12, top: 274 },
  ];
  const panelInkMeasure: TextMeasure = (input) => {
    const count = input.fontSize === 18 ? 1 : input.text.includes('较长') ? input.width < 204 ? 4 : 3 : 2;
    const inkRects = Array.from({ length: count }, (_, index) => ({ left: 10, top: 17 + index * 24,
      width: Math.min(140, input.width - 20), height: input.fontSize === 18 ? 16 : 14 }));
    return { naturalWidth: 400, height: 20 + count * 24, inkBottom: 17 + (count - 1) * 24 + inkRects[0]!.height,
      inkRight: 150, inkRects, lines: Array.from({ length: count }, () => '实际内容') };
  };

  it('uses the existing text-only owning panel width before overflow, aligning safe same-row peers without changing fonts or facts', async () => {
    const first = panelColumn('one', 100, '较长材料说明保留全部事实。');
    const second = panelColumn('two', 316, '另一材料的完整说明。');
    const outer = { id: 'group', type: 'shape', left: 80, top: 174, width: 660, height: 204,
      rotate: 0, fill: '#EFF6FF' } as PPTShapeElement;
    const source = [outer, first[0]!, second[0]!, ...first.slice(1), ...second.slice(1)];
    const unchanged = structuredClone(source);
    const diagnostics: string[] = [];
    const compiled = await compileNativeTextLayout(source, panelInkMeasure, {
      preserveNativeComposition: true, onDiagnostic: (detail) => diagnostics.push(detail),
    });
    expect(diagnostics).toEqual([]);
    expect(compiled.slice(0, 3)).toEqual(source.slice(0, 3));
    for (const element of compiled.filter((element): element is PPTTextElement => element.type === 'text')) {
      const original = source.find((item) => item.id === element.id)!;
      expect(element).toEqual({ ...original, left: element.id.startsWith('one') ? 100 : 316, width: 204 });
    }
    expect(source).toEqual(unchanged);
  });

  it('honors a measured 1px horizontal glyph bearing inside unchanged 10px CSS padding', async () => {
    const source = panelColumn('font-bearing', 100, '较长材料说明保留全部事实。'), diagnostics: string[] = [];
    source[0] = { ...source[0] as PPTShapeElement, height: 152 };
    source[2] = { ...source[2] as PPTTextElement, height: 92 };
    const output = await compileNativeTextLayout(source, async (input) => {
      const result = await panelInkMeasure(input);
      return { ...result, inkRects: result.inkRects!.map((rect) => ({ ...rect, left: 9 })) };
    }, { preserveNativeComposition: true, onDiagnostic: (detail) => diagnostics.push(detail) });
    expect(output[0]).toEqual(source[0]);
    for (const element of output.filter((item): item is PPTTextElement => item.type === 'text')) {
      const original = source.find((item) => item.id === element.id)!;
      expect(element).toEqual({ ...original, left: 100, width: 204 });
    }
    expect(diagnostics).toEqual([]);
    const unsafe = await compileNativeTextLayout(source, async (input) => {
      const result = await panelInkMeasure(input);
      return { ...result, inkRects: result.inkRects!.map((rect) => ({ ...rect, left: 8 })) };
    }, { preserveNativeComposition: true, onDiagnostic: () => {} });
    expect(unsafe.find((item) => item.id === 'font-bearing-body')).toMatchObject({ left: 112, width: 180 });
  });

  it('leaves fitting panels and legacy native compilation unchanged', async () => {
    const fitting = panelColumn('fitting', 100, '完整简短说明。');
    expect(await compileNativeTextLayout(fitting, panelInkMeasure, { preserveNativeComposition: true })).toEqual(fitting);
    const overflowing = panelColumn('legacy', 100, '较长说明。');
    const diagnostics: string[] = [];
    const compiled = await compileNativeTextLayout(overflowing, panelInkMeasure, { onDiagnostic: (detail) => diagnostics.push(detail) });
    expect(compiled.find((element) => element.id === 'legacy-body')).toMatchObject({ left: 112, width: 180 });
    expect(diagnostics.some((detail) => detail.includes('exceeds its authored'))).toBe(true);
  });

  it('uses measured text-only panel height when its full width cannot remove the extra line', async () => {
    const source = panelColumn('taller', 100, '较长完整说明。'), diagnostics: string[] = [];
    const output = await compileNativeTextLayout(source, (input) => panelInkMeasure({ ...input, width: 180 }), {
      preserveNativeComposition: true, onDiagnostic: (detail) => diagnostics.push(detail),
    });
    expect(output[0]).toMatchObject({ left: 100, top: 224, width: 204, height: 176 });
    expect(output[1]).toEqual(source[1]);
    expect(output[2]).toMatchObject({ left: 112, top: 274, width: 180, height: 116,
      content: (source[2] as PPTTextElement).content });
    expect(diagnostics).toEqual([]);
  });

  it.each(['unknown-ink', 'mixed-column', 'media', 'connector', 'hidden-panel', 'hidden-text', 'outside-safe-area'] as const)(
    'keeps genuine diagnostics and the original geometry when the panel-width candidate is unsafe: %s', async (condition) => {
      const source = panelColumn('conservative', condition === 'outside-safe-area' ? 40 : 100, '较长完整说明。');
      let measured = panelInkMeasure;
      if (condition === 'mixed-column') source[1] = { ...source[1]!, left: source[1]!.left + 4 };
      if (condition === 'media') source.splice(1, 0, { id: 'retained-media', type: 'image', left: 270, top: 250,
        width: 20, height: 20, rotate: 0, src: 'source-image' } as PPTElement);
      if (condition === 'connector') source.splice(1, 0, { id: 'real-connector', type: 'line', left: 100, top: 295, width: 1,
        start: [0, 0], end: [200, 0], style: 'solid', color: '#334155', points: ['', 'arrow'] });
      if (condition === 'hidden-panel') source[0] = { ...source[0] as PPTShapeElement, opacity: 0 };
      if (condition === 'hidden-text') source[2] = { ...source[2] as PPTTextElement, opacity: 0 };
      if (condition === 'unknown-ink') measured = async (input) => {
        const { inkRects: _unknown, ...result } = await panelInkMeasure(input);
        return result;
      };
      const diagnostics: string[] = [];
      const compiled = await compileNativeTextLayout(source, measured, {
        preserveNativeComposition: true, onDiagnostic: (detail) => diagnostics.push(detail),
      });
      const originalBody = source.find((element) => element.id === 'conservative-body')!;
      expect(compiled.find((element) => element.id === 'conservative-body')).toMatchObject({
        left: originalBody.left, width: originalBody.width, content: (originalBody as PPTTextElement).content,
      });
      expect(diagnostics.length).toBeGreaterThan(0);
      expect(compiled.filter((element) => element.type !== 'text')).toEqual(source.filter((element) => element.type !== 'text'));
    },
  );

  it('rejects widened glyphs that would overlap another foreground even when their original frame did not own that foreground', async () => {
    const source = panelColumn('collision', 100, '较长完整说明。');
    const neighbor = { ...native('<p style="font-size:16px">旁注</p>', 30, 30), id: 'side-note', left: 90, top: 290 };
    source.push(neighbor);
    const measured: TextMeasure = (input) => input.text === '旁注'
      ? { naturalWidth: 10, height: 20, inkBottom: 15, inkRight: 25, lines: ['旁注'],
        inkRects: [{ left: 15, top: 0, width: 10, height: 15 }] }
      : panelInkMeasure(input);
    const diagnostics: string[] = [];
    const compiled = await compileNativeTextLayout(source, measured, {
      preserveNativeComposition: true, onDiagnostic: (detail) => diagnostics.push(detail),
    });
    expect(compiled.find((element) => element.id === 'collision-body')).toMatchObject({ left: 112, width: 180 });
    expect(compiled.find((element) => element.id === 'side-note')).toEqual(neighbor);
    expect(diagnostics.some((detail) => detail.includes('panel-width candidate was not safe'))).toBe(true);
  });

  it('measures native table cells with authored widths, cell padding and font sizes', async () => {
    const inputs: TextMeasureInput[] = [];
    const table = { id: 'comparison', type: 'table' as const, left: 60, top: 120, width: 800, height: 120, rotate: 0,
      colWidths: [0.25, 0.75], cellMinHeight: 60, rowHeights: [60], outline: { width: 1, color: '#999999' },
      data: [[{ id: 'dimension', text: '<strong>显性线索</strong>', colspan: 1, rowspan: 1, style: { fontsize: '16', bold: true }, padding: '4px 8px' },
        { id: 'meaning', text: '学习者可观察到的任务推进', colspan: 1, rowspan: 1, style: { fontsize: '18' } }]] } as import('@openmaic/dsl').PPTTableElement;
    const [compiled] = await compileNativeTextLayout([table], (input) => { inputs.push(input); return measure(input); });
    expect(compiled).toEqual(table);
    expect(inputs.map((input) => input.width)).toEqual([198, 598]);
    expect(inputs.map((input) => input.fontSize)).toEqual([16, 18]);
    expect(inputs[0]).toMatchObject({ tableCell: true, padding: 0, paddingCss: '4px 8px', fontWeight: 700, preserveRichText: true });
    expect(inputs[0]!.tableLayoutVersion).toBeUndefined();
  });

  const nativeCellMeasure: TextMeasure = async (input) => {
    if (!input.tableCell) return { ...await measure(input), inkRects: [{ left: 10, top: 10, width: Math.min(100, input.width - 20), height: 16 }] };
    const contentWidth = input.width - 10, columns = Math.max(1, Math.floor(contentWidth / input.fontSize));
    const paragraphs = input.text.split('\n').map((line) => line.replace(/\s+/gu, ''));
    const lines = paragraphs.flatMap((line) => line.match(new RegExp(`.{1,${columns}}`, 'gu')) ?? ['']);
    return { naturalWidth: Math.max(...paragraphs.map((line) => [...line].length * input.fontSize)), height: Math.ceil(lines.length * input.fontSize * input.lineHeight + 2),
      lines, inkRects: lines.map((line, index) => ({ left: 5, top: 1 + index * input.fontSize * input.lineHeight,
        width: [...line].length * input.fontSize, height: input.fontSize })) };
  };

  const compactComparison = (): PPTTableElement => ({ id: 'compact-comparison', type: 'table', left: 50, top: 126,
    width: 900, height: 100, rotate: 0, colWidths: [1 / 3, 1 / 3, 1 / 3], cellMinHeight: 0,
    outline: { width: 1, color: '#CBD5E1' }, data: [
      ['比较维度', '单步决策', '序贯决策'],
      ['时序依赖', '无', '存在时序依赖'],
      ['目标与评价', '甲'.repeat(50), '乙'.repeat(70)],
      ['适用边界', '丙'.repeat(50), '丁'.repeat(94)],
    ].map((row, r) => row.map((text, c) => ({ id: `${r}-${c}`, text, rowspan: 1, colspan: 1,
      style: { fontsize: '16px', fontname: 'Noto Sans SC' } }))) });

  it('shares complete readable column measurements with first-pass compilation while retaining saved and legacy ratios', async () => {
    const table = compactComparison(), original = structuredClone(table);
    const shared = await measureNativeTableColumnLayout(table, nativeCellMeasure);
    expect(shared.colWidths[0]! * table.width).toBe(91);
    expect(shared.colWidths.slice(1).map((fraction) => fraction * table.width)).toEqual([404.5, 404.5]);
    const baseline = (await compileNativeTextLayout([table], nativeCellMeasure, { preserveNativeComposition: true }))[0] as PPTTableElement;
    expect(baseline.colWidths).toEqual(table.colWidths);
    const [compiled] = await compileNativeTextLayout([table], nativeCellMeasure, {
      preserveNativeComposition: true, optimizeNativeTableColumns: true,
    }) as PPTTableElement[];
    expect(compiled!.colWidths).toEqual(shared.colWidths);
    expect(compiled!.rowHeights).toEqual(shared.rows);
    expect(compiled!.height).toBe(shared.height);
    expect(compiled!.height).toBeLessThan(baseline.height);
    expect(compiled!.width).toBe(table.width); expect(compiled!.data).toEqual(table.data);
    expect(compiled!.layoutVersion).toBe('measured-native-table-v1'); expect(table).toEqual(original);
    const saved = await compileNativeTextLayout([compiled!], nativeCellMeasure);
    expect(saved).toEqual([compiled]);
  });

  it('does not adopt a narrower ratio that creates a single-glyph tail or changes a merged grid', async () => {
    const table = compactComparison();
    const orphanMeasure: TextMeasure = async (input) => {
      const result = await nativeCellMeasure(input);
      return input.width > 350 && input.text.length > 12 ? { ...result, lines: ['完整内容', '分'] } : result;
    };
    expect((await measureNativeTableColumnLayout(table, orphanMeasure)).colWidths).toEqual(table.colWidths);
    const merged = { ...table, data: table.data.map((row) => row.map((cell) => ({ ...cell }))) };
    merged.data[1]![0]!.rowspan = 2;
    merged.data[2]![0]!.text = '';
    const original = structuredClone(merged);
    expect((await measureNativeTableColumnLayout(merged, nativeCellMeasure)).colWidths).toEqual(merged.colWidths);
    expect(merged).toEqual(original);
  });

  it('uses a bounded peer-width transfer when a natural label ratio gives a long value an N+1 glyph tail', async () => {
    const table = compactComparison();
    // These 25/47-glyph cells isolate the N+1 geometry. The host's real-font
    // regression also covers the original punctuated comparison text.
    table.data[2]![2]!.text = '乙'.repeat(25);
    table.data[3]![1]!.text = '丙'.repeat(47);
    const original = structuredClone(table), layout = await measureNativeTableColumnLayout(table, nativeCellMeasure);
    expect(layout.colWidths[0]! * table.width).toBe(91);
    expect(layout.colWidths[1]).not.toBe(layout.colWidths[2]);
    expect(layout.colWidths.reduce((sum, fraction) => sum + fraction * table.width, 0)).toBeCloseTo(table.width, 8);
    expect(layout.measured.every((result) => result.lines.length < 2 || result.lines.every((line) => !isOrphanTextLine(line)))).toBe(true);
    const [compiled] = await compileNativeTextLayout([table], nativeCellMeasure, {
      preserveNativeComposition: true, optimizeNativeTableColumns: true,
    }) as PPTTableElement[];
    expect(compiled!.colWidths).toEqual(layout.colWidths); expect(compiled!.data).toEqual(table.data);
    expect(table).toEqual(original);
  });
  const comparisonTable = (): PPTTableElement => ({ id: 'comparison', type: 'table', left: 50, top: 156, width: 450,
    height: 280, rotate: 0, colWidths: [0.16, 0.28, 0.28, 0.28], cellMinHeight: 24,
    outline: { width: 1, color: '#CBD5E1' }, theme: { color: '#1E3A8A', colHeader: true, rowHeader: true, rowFooter: false, colFooter: false },
    data: [['维度', '单步决策', '序贯决策', '对抗性决策'], ['时序依赖', '无', '强', '强'],
      ['决策主体', '单个', '单个', '多个'], ['目标形态', '单次判断最优', '长期累计<br>收益最大', '相对收益或均衡最优'],
      ['核心难点', '判断准确性、误判代价', '长程规划、信用分配', '对手建模、策略稳健性'],
      ['典型案例', '垃圾邮件过滤、门禁开锁、客观题判分', '路径规划、多步任务执行、学习路径推荐', '棋类竞技、攻防对抗、多方竞价']]
      .map((row, r) => row.map((text, c) => ({ id: `${r}-${c}`, text, colspan: 1, rowspan: 1,
        style: { fontsize: '16px', bold: r === 0 || c === 0, align: 'center' } }))) });

  it('measures native table padding and real line height before allocating short row headings inside the same table width', async () => {
    const table = comparisonTable(), original = structuredClone(table), inputs: TextMeasureInput[] = [];
    const fixed = { id: 'fixed-diagram', type: 'shape', left: 526, top: 126, width: 410, height: 280,
      rotate: 0, text: { content: '<p>真实关系图</p>', defaultFontName: 'Noto Sans SC', defaultColor: '#111' } } as PPTShapeElement;
    const note = { ...native('<p style="font-size:16px">完整评价链说明</p>', 450, 68), id: 'note', left: 50, top: 442 };
    const [compiled, afterNote, diagram] = await compileNativeTextLayout([table, note, fixed], (input) => {
      inputs.push(input); return nativeCellMeasure(input);
    }, { preserveNativeComposition: true, fixedRegions: [fixed] });
    expect(compiled).toMatchObject({ type: 'table', layoutVersion: 'measured-native-table-v1', width: 450, height: 280 });
    const adopted = compiled as PPTTableElement;
    expect(adopted.colWidths[0]! * adopted.width).toBeGreaterThanOrEqual(75);
    expect(adopted.colWidths.reduce((sum, value) => sum + value, 0)).toBeCloseTo(1, 8);
    expect(adopted.rowHeights!.reduce((sum, value) => sum + value, 0)).toBeLessThanOrEqual(adopted.height);
    expect(adopted.data).toEqual(table.data);
    expect(afterNote).toEqual(note); expect(diagram).toEqual(fixed); expect(table).toEqual(original);
    expect(inputs.filter((input) => input.tableCell).every((input) => input.lineHeight === 1.55
      && input.paddingCss === '1px 5px' && input.fontFamily === 'Noto Sans SC'
      && input.tableLayoutVersion === 'measured-native-table-v1')).toBe(true);
    expect(await compileNativeTextLayout([compiled!, afterNote!, diagram!], nativeCellMeasure, {
      preserveNativeComposition: true, fixedRegions: [fixed] })).toEqual([compiled, afterNote, diagram]);
  });

  it('uses the collapsed cell border width when detecting and balancing a real single-glyph tail', async () => {
    const table: PPTTableElement = { id: 'collapsed-comparison', type: 'table', left: 60, top: 140, width: 880,
      height: 116, rotate: 0, colWidths: [0.1136, 0.0955, 0.0955, 0.1864, 0.2045, 0.3045], cellMinHeight: 0,
      outline: { width: 1, color: '#CBD5E1' }, data: [['比较维度', '主体', '时序', '目标', '难点', '案例'],
        ['单步决策', '单个', '无', '单次判断最优', '判断准确性', '垃圾邮件过滤、门禁开锁、客观题判分']]
        .map((row, r) => row.map((text, c) => ({ id: `${r}-${c}`, text, colspan: 1, rowspan: 1,
          style: { fontsize: '16px', fontname: 'Noto Sans SC' } }))) };
    const original = structuredClone(table), inputs: TextMeasureInput[] = [];
    const compiled = (await compileNativeTextLayout([table], (input) => { inputs.push(input); return nativeCellMeasure(input); },
      { preserveNativeComposition: true }))[0] as PPTTableElement;
    // 267.96px cell minus two HALF 1px borders = 266.96px, not 265.96px.
    const cellInputs = inputs.filter((input) => input.text.replace(/\n/gu, '') === table.data[1]![5]!.text);
    expect(cellInputs[0]!.width).toBeCloseTo(266.96, 8);
    const cell = compiled.data[1]![5]!;
    expect(cell.text).toContain('<br>');
    expect(cell.text.replace(/<br>/gu, '')).toBe(table.data[1]![5]!.text);
    expect(cell.style).toEqual(table.data[1]![5]!.style);
    const layout = await nativeCellMeasure({ ...cellInputs[0]!, html: cell.text, text: cell.text.replace(/<br>/gu, '\n') });
    expect(layout.lines.every((line) => [...line].length > 1)).toBe(true);
    expect(compiled.colWidths).toEqual(table.colWidths); expect(compiled.width).toBe(table.width);
    expect(compiled.height).toBeGreaterThanOrEqual(compiled.rowHeights!.reduce((sum, value) => sum + value, 0) + 1);
    expect(table).toEqual(original);
  });

  it('allocates peer owner panels, measured table slack and following notes in one safe first-pass column', async () => {
    const panels = [60, 510].map((left, index) => ({ id: `owner-${index}`, type: 'shape', left, top: 152, width: 430,
      height: 74, rotate: 0, fill: '#F1F5F9' } as PPTShapeElement));
    const body = [60, 510].map((left, index) => ({ ...native(`<p>维度${index}完整正文</p>`, 410, 68),
      id: `body-${index}`, left: left + 10, top: 155 }));
    const table: PPTTableElement = { ...comparisonTable(), left: 60, top: 234, width: 880, height: 172,
      cellMinHeight: 0, theme: undefined, colWidths: [0.25, 0.25, 0.25, 0.25], data: comparisonTable().data.slice(0, 4) };
    const notePanel = { id: 'note-owner', type: 'shape', left: 60, top: 416, width: 880, height: 92,
      rotate: 0, fill: '#EFF6FF' } as PPTShapeElement;
    const note = { ...native('<p>完整课堂结论</p>', 850, 88), id: 'conclusion', left: 76, top: 419 };
    const source = [...panels, ...body, table, notePanel, note], original = structuredClone(source), diagnostics: string[] = [];
    const measured: TextMeasure = (input) => input.tableCell ? nativeCellMeasure(input) : {
      naturalWidth: 100, height: input.text.includes('维度1') || input.text.includes('结论') ? 88 : 68,
      lines: ['全部事实', '仍然保留'], inkRects: [{ left: 10, top: 10, width: 100,
        height: input.text.includes('维度1') || input.text.includes('结论') ? 64 : 44 }] };
    const compiled = await compileNativeTextLayout(source, measured, { preserveNativeComposition: true,
      onDiagnostic: (detail) => diagnostics.push(detail) });
    const byId = new Map(compiled.map((element) => [element.id, element]));
    expect(byId.get('owner-0')).toMatchObject({ left: 60, top: 152, height: 94 });
    expect(byId.get('owner-1')).toMatchObject({ left: 510, top: 152, height: 94 });
    const adoptedTable = byId.get('comparison') as PPTTableElement;
    expect(adoptedTable.top).toBeGreaterThanOrEqual(152 + 94 + 8);
    expect(adoptedTable.height).toBeLessThan(172);
    expect(adoptedTable.height).toBeGreaterThanOrEqual(adoptedTable.rowHeights!.reduce((sum, height) => sum + height, 0));
    const finalPanel = byId.get('note-owner') as PPTShapeElement;
    expect(finalPanel.top).toBeGreaterThanOrEqual(adoptedTable.top + adoptedTable.height + 8);
    expect(finalPanel.top + finalPanel.height).toBeLessThanOrEqual(512.5);
    expect(compiled.filter((element) => element.type === 'text').map((element) => element.content))
      .toEqual(source.filter((element) => element.type === 'text').map((element) => element.content));
    expect(adoptedTable.data).toEqual(table.data); expect(source).toEqual(original); expect(diagnostics).toEqual([]);
    expect(await compileNativeTextLayout(compiled, measured, { preserveNativeComposition: true })).toEqual(compiled);
  });

  it('retains complete table cells and real diagnostics when fixed geometry prevents measured row growth', async () => {
    const table = { ...comparisonTable(), theme: undefined }, diagnostics: string[] = [];
    const note = { ...native('<p>不能被表格盖住的后续内容</p>', 450, 68), id: 'fixed-note', left: 50, top: 442 };
    const output = await compileNativeTextLayout([table, note], nativeCellMeasure, { preserveNativeComposition: true,
      fixedRegions: [{ left: 50, top: 442, width: 450, height: 68 }], onDiagnostic: (detail) => diagnostics.push(detail) });
    const draft = output[0] as PPTTableElement;
    const withoutLayoutBreaks = (data: PPTTableElement['data']) => data.map((row) => row.map((cell) => ({
      ...cell, text: cell.text.replace(/<br\s*\/?\s*>/giu, ''),
    })));
    expect(withoutLayoutBreaks(draft.data)).toEqual(withoutLayoutBreaks(table.data));
    expect(draft.colWidths).toEqual(table.colWidths);
    expect(draft.height).toBeGreaterThan(table.height); expect(output[1]).toEqual(note);
    expect(diagnostics.some((detail) => detail.includes('no safe measured allocation') || detail.includes('safe allocation'))).toBe(true);
  });

  const crossColumnTableNote = () => {
    const table = { ...comparisonTable(), left: 620, top: 182, width: 320, height: 275,
      cellMinHeight: 52, theme: undefined };
    const image = { id: 'chart', type: 'image', left: 60, top: 196, width: 550, height: 242.65,
      src: 'source-image', rotate: 0 } as PPTElement;
    const note = { ...native('<p style="font-size:18px">同学段说明第三节和第六节各自的学习任务</p>', 880, 47),
      id: 'cross-column-note', left: 60, top: 465 };
    return { table, image, note };
  };

  const crossColumnMeasure: TextMeasure = (input) => input.tableCell ? nativeCellMeasure(input) : {
    height: input.width < 880 ? 74 : 63, inkBottom: 61, naturalWidth: 660,
    lines: ['同学段说明', '各自的学习任务'],
    inkRects: [{ left: 10, top: 13, width: Math.min(660, input.width - 20), height: 48 }],
  };

  it('remeasures a shared note inside the free column when table rows grow into its text', async () => {
    const { table, image, note } = crossColumnTableNote();
    const original = structuredClone([table, image, note]);
    const [measuredTable, retainedImage, moved] = await compileNativeTextLayout([table, image, note], crossColumnMeasure,
      { preserveNativeComposition: true, onDiagnostic: () => {} });
    expect(measuredTable?.type === 'table' && measuredTable.height > table.height).toBe(true);
    expect(retainedImage).toEqual(image);
    expect(moved).toEqual({ ...note, top: 451.5, width: 552, height: 61 });
    expect([table, image, note]).toEqual(original);
    expect(await compileNativeTextLayout([measuredTable!, retainedImage!, moved!], crossColumnMeasure,
      { preserveNativeComposition: true, onDiagnostic: () => {} })).toEqual([measuredTable, retainedImage, moved]);
  });

  it('reports an existing table and text collision even when the table no longer grows', async () => {
    const { table, image, note } = crossColumnTableNote();
    const [measuredTable] = await compileNativeTextLayout([table], crossColumnMeasure,
      { preserveNativeComposition: true, onDiagnostic: () => {} });
    const locked = { ...note, height: 61, lock: true };
    const diagnostics: string[] = [];
    const output = await compileNativeTextLayout([measuredTable!, image, locked], crossColumnMeasure,
      { preserveNativeComposition: true, onDiagnostic: (detail) => diagnostics.push(detail) });
    expect(output[2]).toEqual(locked);
    expect(diagnostics).toContain('Text layout: native layout collision: text cross-column-note overlaps measured table comparison');
  });
});
