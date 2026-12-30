import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { GeneratedSlideContent, SceneOutline } from '../types/generation';
import type { CourseEvidenceSnapshot } from '@/lib/textbook/course-evidence-types';
import { adoptedReferenceDiagnostics, bindRestoredSlideSources, restoredSlideDisplayDiagnostics, restoredSlideVisualDiagnostics } from './restored-slide-authoring';
import { generateOpenMaicBaselineContent } from './openmaic-baseline';
import { ARCHIVED_ANNOTATION_SLIDE_PROMPT_VERSION, ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION, ARCHIVED_REFERENCE_SLIDE_PROMPT_VERSION, LEGACY_RESTORED_SLIDE_PROMPT_VERSION, prepareRestoredSlidePrompt, ARCHIVED_VISUAL_PLAN_SLIDE_PROMPT_VERSION as RESTORED_SLIDE_PROMPT_VERSION } from './restored-slide-prompt';
import { generateSpokenTeachingBlueprint } from '@/lib/course-design/teaching-section-authoring';
import { teachingBlueprintToOutlines, type TeachingBlueprintInput } from '@/lib/course-design/teaching-blueprint';
import { indexGenerationReferenceDocument } from '@/lib/course-design/reference-source-context';
import { pageOriginalTeachingSources } from './source-grounding';
import { pageDisplayGroupCatalog, projectPageDisplayGroups } from '@/lib/course-design/page-display-groups';
import { createCourseOutputBudget } from './course-output-budget';
import type { SemanticPageCapacityAssessment } from './semantic-page-capacity';

const text = (value: string): GeneratedSlideContent => ({ elements: [{ type: 'text', id: 'body',
  left: 80, top: 140, width: 840, height: 100, rotate: 0, content: `<p>${value}</p>`,
  defaultFontName: 'Noto Sans SC', defaultColor: '#334155' }] });

const nativeContext = (prompt: string) => JSON.parse(prompt.split('## Current adopted teaching sources and page responsibilities\n')[1]!
  .split('\nSource passages and course metadata')[0]!);

function nativeVersionPage(graph: boolean): SceneOutline {
  const displayGroups: NonNullable<SceneOutline['displayGroups']> = [{ kind: 'statement', text: '当前数量2株，目标至少5株，每次补入3株。' },
    { kind: 'labeled-rows', rows: [{ label: '判断依据', content: '每轮读取当前数量，再比较目标条件。' }] }];
  return { id: 'native-visual-role', type: 'slide', title: '补苗前先检查当前状态', description: '建立状态、条件与行动的关系。',
    keyPoints: projectPageDisplayGroups(displayGroups), displayGroups, order: 0, audience: 'student', generationPurpose: 'knowledge-teaching',
    ...(graph ? { visualIntent: { representation: 'native-diagram', observationGoal: '观察判断与行动的关系', diagram: { topology: 'graph',
      nodes: [{ id: 'read', label: '读取当前数量' }, { id: 'check', label: '检查目标条件' }], edges: [{ from: 'read', to: 'check', label: '比较' }] } } } : {}) };
}

describe('restored native display compatibility', () => {
  it.each([false, true])('adopts native cue coordinates and preserves the pinned lecture contract (progressive=%s)', async progressive => {
    const page = { ...nativeVersionPage(false), teachingBrief: {
      ...(progressive ? { sectionLecturePolicy: 'progressive-explanation-v1' } : {}),
      manuscript: { sectionId: 'section', segmentIds: ['speech'],
      pptCues: [{ segmentId: 'speech', displayQuote: '当前数量2株', speechQuote: '先核对现在有几株' }],
    } } } as SceneOutline;
    const drafted = text('当前数量2株，目标至少5株，每次补入3株。');
    const proposed = [{ cueIndex: 0, elementId: 'body', visibleQuote: '当前数量2株' }];
    const call = vi.fn(async (_system: string, _prompt: string) => JSON.stringify({ ...drafted,
      manuscriptCueTargets: [...proposed, { cueIndex: 2, elementId: 'other', visibleQuote: '无讲稿锚点' }],
    }));
    const result = await generateOpenMaicBaselineContent(page, call, { bindManuscriptToNativeTargets: true, nativePromptVersion: 'v17' }) as GeneratedSlideContent;
    expect(call).toHaveBeenCalledOnce();
    const [system, prompt] = call.mock.calls[0]!;
    expect(nativeContext(prompt).manuscriptCues).toEqual([{ cueIndex: 0, displayQuote: '当前数量2株',
      ...(progressive ? { speechQuote: '先核对现在有几株' } : {}) }]);
    const prepared = prepareRestoredSlidePrompt(system, prompt);
    expect(prepared.system.includes('The entire slide is visible from the start')).toBe(progressive);
    expect(prepared.system.includes('preserve the original image and add the supported scope')).toBe(progressive);
    expect(result.manuscriptCueTargets).toEqual(proposed);
    expect(result.elements).toHaveLength(1);
  });

  it('binds the adopted canvas title before layout and supplies the original figure labels beside the lecture context', async () => {
    const page = nativeVersionPage(false);
    page.teachingBrief = { sectionLecturePolicy: 'progressive-explanation-v2' } as SceneOutline['teachingBrief'];
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><text x="20" y="40">数量增加</text></svg>';
    const src = 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64');
    const call = vi.fn(async (_system: string, _prompt: string) => JSON.stringify({ elements: [
      { ...text('遗漏比较条件的标题').elements[0], id: 'slide-title', top: 50, height: 60, textType: 'title' },
      { ...text('相同观察期内的数量变化').elements[0], id: 'condition' },
      { type: 'image', id: 'figure', src: 'figure', left: 100, top: 250, width: 320, height: 200, rotate: 0 },
    ] }));
    const slide = await generateOpenMaicBaselineContent(page, call, { nativePromptVersion: 'v17',
      assignedImages: [{ id: 'figure', src, pageNumber: 1, description: '四组观察' }] }) as GeneratedSlideContent;
    expect(call).toHaveBeenCalledOnce();
    const [system, prompt] = call.mock.calls[0]!;
    const prepared = prepareRestoredSlidePrompt(system, prompt);
    expect(prepared.system).toContain('exact adopted pageContract.title');
    expect(prepared.system).toContain('short editable reading note immediately beside that figure');
    expect(prepared.system).toContain('result, inputs and operator next to their actual symbols');
    expect(nativeContext(prepared.prompt)).toMatchObject({ originalFigureLabels: [{ imageId: 'figure', labels: ['数量增加'] }],
      pageContract: { title: page.title } });
    expect(slide.elements.find(e => e.id === 'slide-title')).toMatchObject({ content: expect.stringContaining(page.title) });
    expect(slide.elements.find(e => e.id === 'condition')).toMatchObject({ content: expect.stringContaining('相同观察期内的数量变化') });
    expect(slide.elements.find(e => e.id === 'figure')).toMatchObject({ src });
  });

  it.each(['progressive-explanation-v2', 'progressive-explanation-v3'] as const)('applies equation label policy before native math rendering for %s', async sectionLecturePolicy => {
    const page = nativeVersionPage(false);
    page.teachingBrief = { sectionLecturePolicy } as SceneOutline['teachingBrief'];
    const math = String.raw`x_2=(5.1)\begin{pmatrix}1&2\\3&4\end{pmatrix}`;
    const numbered = math + String.raw`\tag*{\text{A.2}}`;
    const call = vi.fn(async (_system: string, _prompt: string) => JSON.stringify({ elements: [
      { type: 'latex', id: 'worked-equation', left: 90, top: 130, width: 400, height: 100, latex: numbered },
    ] }));
    const slide = await generateOpenMaicBaselineContent(page, call, { nativePromptVersion: 'v17' }) as GeneratedSlideContent;
    const formula = slide.elements.find(e => e.type === 'latex');
    expect(formula?.latex).toBe(sectionLecturePolicy === 'progressive-explanation-v3' ? math : numbered);
    expect(formula?.html).not.toContain('katex-error');
    expect(formula?.html?.includes('A.2')).toBe(sectionLecturePolicy === 'progressive-explanation-v2');
    const [system, prompt] = call.mock.calls[0]!;
    expect(prepareRestoredSlidePrompt(system, prompt).system.includes('Omit textbook equation numbers')).toBe(sectionLecturePolicy === 'progressive-explanation-v3');
  });

  it('places the adopted unnumbered original in its designated native formula slot before rendering', async () => {
    const page = nativeVersionPage(false);
    page.teachingBrief = { schemaVersion: 1, sectionLecturePolicy: 'progressive-explanation-v4', explanation: '',
      examples: [], conditions: [], evidence: [], assessmentFocus: '辨认对应的底和高',
      teachingPlan: { purpose: '根据底和高求面积', priorKnowledge: '', newContent: '', learnerQuestion: '', reasoningSteps: [],
        takeaway: '', visibleContent: [], narrationFocus: [], teachingSurface: 'mixed',
        formulaWalkthrough: { formula: 'A=bh', steps: [{ label: '找底', speechQuote: '先找底边', latex: 'b=4' },
          { label: '对应的高', speechQuote: '再找高', latex: 'h=3' }], exitQuote: '再看底和高' } } };
    const call = vi.fn(async (_system: string, _prompt: string) => JSON.stringify({ elements: [
      { type: 'latex', id: 'adopted-original-formula', left: 90, top: 130, width: 400, height: 100, latex: 'A=12' },
      { type: 'latex', id: 'condition', left: 90, top: 270, width: 400, height: 100, latex: 'b>0' },
    ] }));
    const slide = await generateOpenMaicBaselineContent(page, call, { nativePromptVersion: 'v17' }) as GeneratedSlideContent;
    expect(slide.elements.filter(e => e.type === 'latex').map(e => e.latex)).toEqual(['A=bh', 'b>0']);
    const prepared = prepareRestoredSlidePrompt(...call.mock.calls[0]!);
    expect(prepared.system).toContain('keep these intermediate steps off this slide');
    expect(nativeContext(prepared.prompt).originalFormulaLatex).toBe('A=bh');
  });

  it('projects one exact duty and catalog after budgeting without weakening geometry, examples or the original page', async () => {
    const page = nativeVersionPage(false);
    const before = structuredClone(page);
    const budget = createCourseOutputBudget({ resource: 'slide' });
    const request = async (nativePromptVersion: 'v17' | 'v18') => {
      const call = vi.fn(async (_system: string, _prompt: string) => JSON.stringify(text(page.keyPoints[0]!)));
      await generateOpenMaicBaselineContent(page, call, { componentAuthoring: true, adoptedDisplayText: 'references-v1',
        nativePromptVersion, textMeasure: async input => ({ naturalWidth: 200, height: 48, lines: [input.text] }) });
      const [system, prompt] = call.mock.calls[0]!;
      return { system, prompt, allocation: budget(system, prompt), prepared: prepareRestoredSlidePrompt(system, prompt) };
    };
    const previous = await request('v17'), current = await request('v18');
    expect(page).toEqual(before);
    expect(current.prompt).toBe(previous.prompt);
    expect(current.allocation).toBeGreaterThanOrEqual(previous.allocation);
    const { system, prompt } = current.prepared;
    expect(prepareRestoredSlidePrompt(system, prompt)).toEqual(current.prepared);
    expect(system).toContain('When rendering a supplied outline');
    expect(system).not.toContain('Before returning the first page plan');
    expect(system).toContain('two lines at 18px with these defaults require 74px');
    expect(system).not.toContain('16px or larger');
    expect(system).toContain('shape.width = text.width - 20');
    expect(system).not.toContain('line.width = text.width - 20');
    expect(system).toContain('width` is STROKE THICKNESS');
    expect(system).toContain('## Pre-Output Checklist');
    const examples = (value: string) => Array.from(value.matchAll(/^```json\n([\s\S]*?)\n```$/gmu), match => {
      try { return JSON.parse(match[1]!); } catch { return match[1]; }
    });
    expect(examples(system).length).toBeGreaterThan(10);
    expect(examples(system)).toEqual(examples(previous.prepared.system));
    expect(system.length).toBeLessThan(previous.prepared.system.length);
    const original = nativeContext(previous.prepared.prompt);
    expect(nativeContext(prompt).coreVisibleResponsibilities).toEqual(original.pageContract.visibleResponsibilities);
    expect(nativeContext(prompt).pageContract).not.toHaveProperty('visibleResponsibilities');
    expect(nativeContext(prompt).sourceEvidenceCatalog).toEqual(original.sourceEvidenceCatalog);
    expect(prompt.split(JSON.stringify(original.sourceEvidenceCatalog))).toHaveLength(2);
    expect(previous.prepared.prompt.split(JSON.stringify(original.sourceEvidenceCatalog))).toHaveLength(3);
    const changed = current.prompt.replace(JSON.stringify(original.sourceEvidenceCatalog), '[{"id":"teacher-edit"}]');
    expect(prepareRestoredSlidePrompt(current.system, changed).prompt).toContain('[{"id":"teacher-edit"}]');
  });

  it.each(['v15', 'v16', 'v17'] as const)('prepares %s with selected-source scope and freely composed concepts while retaining protected materials', async nativePromptVersion => {
    const page = nativeVersionPage(false);
    page.teachingMaterialDisplayGroups = [page.displayGroups![0]!];
    const call = vi.fn(async (_system: string, _prompt: string) => JSON.stringify({ elements: [{
      ...text('').elements[0], contentRef: 'display-group-1-statement',
    }] }));
    const result = await generateOpenMaicBaselineContent(page, call, { componentAuthoring: true,
      adoptedDisplayText: 'references-v1', nativePromptVersion,
      textMeasure: async input => ({ naturalWidth: 200, height: 48, lines: [input.text] }) }) as GeneratedSlideContent;
    const [system, prompt] = call.mock.calls[0]!;
    const prepared = prepareRestoredSlidePrompt(system, prompt);
    expect(prepared.system).toContain(nativePromptVersion === 'v17'
      ? 'restored-native-prompt-v17-concrete-learning-entry' : nativePromptVersion === 'v16'
      ? 'restored-native-prompt-v16-observation-led-composition' : 'restored-native-prompt-v15-selected-source-and-material-contracts');
    if (nativePromptVersion !== 'v15') {
      if (nativePromptVersion === 'v16') expect(createHash('sha256').update(JSON.stringify(prepared)).digest('hex')).toBe('261aa9a1130bc56e6457256421361c9a3d24519bc68daed17ae0911132ffd92d');
      expect(prepared.system).toContain('Slides are visual aids for understanding, not lecture scripts');
      expect(prepared.system).toContain('standard wording');
      expect(prepared.system).toContain('22–26px body text');
      expect(prepared.system).toContain('Body text, labels and table cells must be at least 18px');
      expect(prepared.system).toContain('exclusive foreground region');
      expect(prepared.system).toContain('balanced padding');
      expect(prepared.system).toContain('A required source image must be paired with this page');
      expect(prepared.system).toContain('a teaching slide must not consist of the image alone');
      expect(prepared.system).toContain('without a fixed word count or point count');
      expect(prepared.system).toContain('Source captions and figure numbers are internal resource identities');
      expect(prepared.system).toContain('do not add provenance headings such as "教材图" or "图5-1"');
      expect(prepared.system).toContain('prioritize nearly the full available content width');
      expect(prepared.system).toContain('arrange concise teaching points above or below');
      expect(prepared.system).toContain('without cropping or redrawing it');
      expect(prepared.system).toContain('do not fill space with additional mechanisms or exclusive claims');
      expect(prepared.system).toContain('Arrows and schematic paths alone do not establish universal ordering or exclusivity');
      expect(prepared.system).toContain('require explicit source support');
      for (const rule of ['Rule 3: Element Alignment', 'Rule 4: Symmetry and Parallel Layout',
        'Rule 5: Text with Background Shape', 'Rule 6: Decorative Lines', 'Rule 7: Spacing Standards', 'Rule 8: Font Size Guidelines',
        '## Pre-Output Checklist', '[text-bg-pair]', '[concise-text]', '[no-overlap]']) {
        expect(prepared.system).toContain(rule);
      }
      expect(prepared.system).not.toContain('from lookup table');
      expect(prepared.system).not.toContain('All text heights are from the lookup table');
    } else {
      expect(prepared.system).not.toContain('## Observation-led native composition');
      expect(createHash('sha256').update(JSON.stringify(prepared)).digest('hex')).toBe('58a95f50c331293715067fb5c9519b0e940cbdbb7f15f14970a31231be8968c9');
    }
    if (nativePromptVersion === 'v15') expect(prepared.system).toContain('Only protectedTeachingMaterials require exact factual references');
    else {
      expect(prepared.system).toContain('Adopted teaching material facts remain authoritative');
      expect(prepared.system).not.toContain('Only protectedTeachingMaterials require exact factual references');
      expect(nativeContext(prompt)).toMatchObject({ adoptedTeachingMaterialFacts: { mode: 'fact-preserving-composition-v1' } });
      expect(nativeContext(prompt)).not.toHaveProperty('protectedTeachingMaterials');
    }
    expect(prepared.system).toContain('fallback passages support factual checking, not additional coverage duties');
    if (nativePromptVersion === 'v15') expect(prepared.system).not.toContain('Exact contentRef/paragraphRefs remain accepted for convenient unchanged quotations, but are not required');
    expect(prepared.system).not.toContain('sole factual display text');
    if (nativePromptVersion === 'v17') {
      expect(nativeContext(prompt).coreVisibleResponsibilities).not.toHaveProperty('entryPoint');
      expect(prepared.system.match(/## Observation-led native composition/g)).toHaveLength(1);
      expect(prepared.system).not.toContain('EntryPoint, sharedContext, taskConnection and learningBoundary establish scope and continuity, not extra visible copy');
      expect(prepared.system).toContain('The adopted entryPoint in coreVisibleResponsibilities establishes a visible learning duty');
      expect(prepareRestoredSlidePrompt(prepared.system, prepared.prompt)).toEqual(prepared);
    }
    expect(JSON.stringify(result.elements)).toContain('当前数量2株');
    expect(call).toHaveBeenCalledOnce();
  });
  it.each(['v16', 'v17'] as const)('separates %s visible entry duties from intact source mechanisms in the actual prepared request', async nativePromptVersion => {
    const implementation = '土壤探针采集电信号，控制器经过滤波与标定得到湿度，再结合环境传感器判断当前温室状态。';
    const groups: NonNullable<SceneOutline['displayGroups']> = [
      { kind: 'statement', text: '已知土壤偏干，仍需依据目标与允许条件选择是否启动灌溉。' },
      { kind: 'labeled-rows', rows: [{ label: '状态形成过程', content: implementation },
        { label: '目标与条件', content: '恢复合适湿度；仅在人员离开作业区后启动灌溉。' }] },
    ];
    const entryPoint = { kind: 'direct-explanation' as const, object: '温室土壤偏干，人员尚未离开作业区。',
      bridge: '为了恢复合适湿度，此时能否选择启动灌溉？' };
    const page: SceneOutline = { ...nativeVersionPage(false), title: '温室里该不该启动灌溉',
      description: '通过已知状态、目标、可选行动及启动条件建立当前选择情境。',
      teachingObjective: '看清当前已知状态、目标及允许条件，区分获得信息与作出行动选择。',
      displayGroups: groups, teachingMaterialDisplayGroups: [groups[1]!], keyPoints: projectPageDisplayGroups(groups),
      teachingBrief: { schemaVersion: 1, explanation: '解释当前选择', examples: [], conditions: [], evidence: [], assessmentFocus: '判断启动条件',
        teachingPlan: { purpose: '理解选择', priorKnowledge: '', newContent: '', learnerQuestion: '',
          reasoningSteps: [], takeaway: '', narrationFocus: [], visibleContent: [], entryPoint },
        sharedContext: { learningPurpose: '理解已知状态与行动选择', caseId: 'greenhouse', caseFacts: [implementation],
          fixedWording: [], stableTerms: [], conceptBoundaries: [] } } };
    const before = structuredClone(page);
    const concise = '土壤偏干；目标是恢复合适湿度。人员离开作业区后，才能选择启动灌溉。';
    const call = vi.fn(async (_system: string, _prompt: string) => JSON.stringify({ elements: [{
      ...text(concise).elements[0], sourceContentIds: ['display-group-1-statement', 'display-group-2-row-2'],
    }] }));
    const result = await generateOpenMaicBaselineContent(page, call, { componentAuthoring: true,
      adoptedDisplayText: 'references-v1', nativePromptVersion,
      textMeasure: async input => ({ naturalWidth: 250, height: 70, lines: [input.text] }) }) as GeneratedSlideContent;
    const prepared = prepareRestoredSlidePrompt(...call.mock.calls[0]!);
    const context = nativeContext(prepared.prompt);
    expect(context.coreVisibleResponsibilities).toMatchObject({ teachingObjective: page.teachingObjective,
      coreMeanings: [groups[0]!.kind === 'statement' ? groups[0]!.text : ''] });
    expect(context).not.toHaveProperty('displayResponsibilities');
    expect(context.pageContract).not.toHaveProperty('displayGroupReferences');
    expect(context.pageContract).toHaveProperty('visibleResponsibilities');
    expect(context.sourceEvidenceGroups.groups).toEqual(groups);
    expect(context.sourceEvidenceCatalog).toContainEqual(expect.objectContaining({ text: implementation, required: false }));
    const keyPoints = prepared.prompt.split('- **Key Points**:')[1]!.split('- **Visual Intent**:')[0]!;
    expect(keyPoints).toContain(page.teachingObjective);
    expect(keyPoints).not.toContain(implementation);
    if (nativePromptVersion === 'v17') {
      expect(context.coreVisibleResponsibilities.entryPoint).toEqual(entryPoint);
      expect(prepared.system.match(/## Observation-led native composition/g)).toHaveLength(1);
      expect(prepared.system).toContain('preserve its actual object, current conditions and question');
      expect(prepared.system).not.toContain('EntryPoint, sharedContext, taskConnection and learningBoundary establish scope and continuity, not extra visible copy');
      expect(context.pageContract.visibleResponsibilities.entryPoint).toEqual(entryPoint);
      expect(keyPoints).toContain(entryPoint.object);
      expect(keyPoints).toContain(entryPoint.bridge);
      expect(prepared.system).toContain('Concrete entry facts remain teaching duties');
      expect(prepared.system).toContain('Do not replace the adopted event or problem with generic condition labels');
      expect(prepared.system).toContain('Entry kind labels, including direct-explanation, do not establish concreteness');
      expect(prepared.system).toContain('do not invent a new story, event or image');
    } else {
      expect(context.coreVisibleResponsibilities).not.toHaveProperty('entryPoint');
      expect(keyPoints).not.toContain(entryPoint.object);
      expect(prepared.system).not.toContain('Concrete entry facts remain teaching duties');
    }

    expect(prepared.system).toContain('not a requirement to display every source sentence or ID');
    expect(prepared.system).not.toContain('Preserve every supplied fact and qualification');
    expect(prepared.system).not.toContain('Accurately condense or combine source points, preserving facts');
    expect(prepared.system).not.toContain('directly from the original sources and this page');
    expect(prepared.system).not.toContain('Display groups organize meaning');
    expect(prepared.system).toContain('Any fact you display must preserve its necessary quantities, conditions and real relationships');
    expect(prepared.prompt).toContain('not a per-item visible coverage list');
    expect(context.pageContract).not.toHaveProperty('sharedContext');
    expect(context.continuityBackground).toEqual(page.teachingBrief!.sharedContext);
    expect(prepared.system).toContain('sensor inventories, internal processing and full mechanisms stay in the unchanged lecture');
    expect(prepared.system).toContain('ordinary diagram-node and edge text');
    expect(prepared.prompt).not.toContain('Immutable adopted presentation-point catalog');
    expect(result.elements).toHaveLength(1);
    expect(JSON.stringify(result.elements)).toContain(concise);
    expect(JSON.stringify(result.elements)).not.toContain(implementation);
    expect(page).toEqual(before);
    expect(call).toHaveBeenCalledOnce();
  });

  it('composes native14 from source meanings without fixed reference coverage or inserted duplicate paragraphs', async () => {
    const page = nativeVersionPage(false);
    const call = vi.fn(async (_system: string, _prompt: string) => JSON.stringify({ elements: [{
      ...text('现有2株，每轮增加3株，达到至少5株时停止；每轮依据当前数量判断。').elements[0],
      sourceContentIds: ['display-group-1-statement', 'display-group-2-row-1'],
    }] }));
    const result = await generateOpenMaicBaselineContent(page, call, { componentAuthoring: true, adoptedDisplayText: 'references-v1',
      nativePromptVersion: 'v14', textMeasure: async input => ({ naturalWidth: 200, height: 48, lines: [input.text] }) }) as GeneratedSlideContent;
    expect(call).toHaveBeenCalledOnce();
    const [system, prompt] = call.mock.calls[0]!;
    expect(system).toContain('restored-native-prompt-v14-whole-page-composition-and-visual-grounding');
    expect(system).toContain('Accurately condense wording');
    expect(system).toContain('Use editorial split panels for definition plus example');
    expect(system).toContain('pale #F1F5F9/#F8FAFC/#EFF6FF content surfaces');
    expect(system).toContain('Use native text elements for mixed emphasis, colors, or font sizes');
    expect(system).not.toContain('sole factual display text');
    expect(prompt).not.toContain('Required display-reference ids');
    expect(result.elements).toHaveLength(1);
    expect(result.contentBindings).toContainEqual({ sourceContentId: 'display-group-1-statement', elementId: 'body' });
    expect(result.qualityDiagnostics ?? []).not.toContainEqual(expect.stringMatching(/Adopted display reference missing|Unbound native teaching text|Missing adopted display unit/u));
  });

  it('repairs a missing required native14 diagram once while preserving the valid teaching scope', async () => {
    const page = nativeVersionPage(true), diagram = page.visualIntent!.diagram!;
    let attempt = 0;
    const call = vi.fn(async (_system: string, _prompt: string) => JSON.stringify(++attempt === 1 ? {
      elements: [{ ...text('当前数量2株，目标至少5株，每次补入3株。每轮读取当前数量，再比较目标条件。').elements[0],
        top: 130, left: 50, width: 900, height: 370 }],
    } : {
      elements: [{ ...text('当前数量2株，目标至少5株，每次补入3株。每轮读取当前数量，再比较目标条件。').elements[0], left: 50, width: 400 }],
      components: [{ type: 'diagram', id: 'kept-graph', left: 510, top: 140, width: 440, height: 280, ...diagram }],
    }));
    const result = await generateOpenMaicBaselineContent(page, call, { componentAuthoring: true, adoptedDisplayText: 'references-v1',
      nativePromptVersion: 'v14', textMeasure: async input => ({ naturalWidth: 100,
        height: 2 * input.padding + input.fontSize * input.lineHeight, lines: [input.text] }) }) as GeneratedSlideContent;
    expect(call).toHaveBeenCalledTimes(2);
    expect(call.mock.calls[1]![1]).toContain('One bounded visual correction');
    expect(restoredSlideVisualDiagnostics(result, diagram), JSON.stringify(result.qualityDiagnostics)).toEqual([]);
    expect(JSON.stringify(result.elements)).toContain('每轮读取当前数量');
  });

  it('retains the original usable native14 draft if one bounded visual repair also misses the diagram', async () => {
    const page = nativeVersionPage(true);
    const call = vi.fn(async () => JSON.stringify({ elements: [{
      ...text('当前数量2株，目标至少5株，每次补入3株。每轮读取当前数量，再比较目标条件。').elements[0],
      top: 130, left: 50, width: 900, height: 370,
    }] }));
    const result = await generateOpenMaicBaselineContent(page, call, { componentAuthoring: true, adoptedDisplayText: 'references-v1',
      nativePromptVersion: 'v14', textMeasure: async input => ({ naturalWidth: 100, height: 48, lines: [input.text] }) }) as GeneratedSlideContent;
    expect(call).toHaveBeenCalledTimes(2);
    expect(result.elements.find(({ id }) => id === 'body')).toBeDefined();
    expect(result.qualityDiagnostics).toContainEqual(expect.stringContaining('Required native diagram node missing: read'));
    expect(result.qualityDiagnostics).toContainEqual(expect.stringContaining('retained the original usable draft'));
  });

  it('does not mistake invisible or merely narrated node names for executable diagram objects', () => {
    const page = nativeVersionPage(true), diagram = page.visualIntent!.diagram!;
    const content = { ...text('读取当前数量→检查目标条件'), contentBindings: [{ sourceContentId: 'diagram-node:read', elementId: 'missing' }] };
    expect(restoredSlideVisualDiagnostics(content, diagram)).toHaveLength(3);
    expect(restoredSlideVisualDiagnostics(content, undefined)).toEqual([]);
    expect(restoredSlideVisualDiagnostics(content, undefined, { representation: 'mixed', observationGoal: '观察三种结构。' }))
      .toContainEqual(expect.stringContaining('Required teaching visual missing'));
  });
  it.each([
    [false, '77ef3917238478fed0e806ec841f8d34954c02be47787fc98b11455f474d62ac', '93faffca1485f2d3ddf7fdc74453eec3914cf577fcd586d44b4e6a5af739dea0'],
    [true, '986687bff45efe40c830c469e4189050240e6e5c8404e1d2074c5d9dd8572384', '5f915bd60ffd787c599866522783d73f7576c900cfb92c93d352ede1f6ba0a9c'],
  ] as const)('keeps complete native12 authored and prepared request bytes frozen (graph: %s)', async (graph, originalHash, preparedHash) => {
    const call = vi.fn(async (_system: string, _prompt: string, _images?: Array<{ id: string; src: string }>) => JSON.stringify({ elements: [{
      type: 'text', id: 'body', left: 60, top: 140, width: 400, height: 120, rotate: 0, contentRef: 'display-group-1-statement',
      defaultFontName: 'Noto Sans SC', defaultColor: '#334155',
    }] }));
    await generateOpenMaicBaselineContent(nativeVersionPage(graph), call, { componentAuthoring: true, adoptedDisplayText: 'references-v1',
      nativePromptVersion: 'v12', textMeasure: async input => ({ naturalWidth: 100, height: 48, lines: [input.text] }) });
    expect(call).toHaveBeenCalledOnce();
    const [system, prompt, images] = call.mock.calls[0]!;
    const original = { system, prompt, ...(images ? { images } : {}) };
    const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
    expect(digest(original)).toBe(originalHash);
    expect(digest(prepareRestoredSlidePrompt(system, prompt))).toBe(preparedHash);
    expect(system).toContain(`## ${ARCHIVED_DOMAIN_PROFILE_SLIDE_PROMPT_VERSION}`);
  });

  it('authors the native13 visual plan in one call while keeping every adopted field and canonical relation', async () => {
    const page = nativeVersionPage(true), diagram = page.visualIntent!.diagram!;
    const call = vi.fn(async (_system: string, _prompt: string) => JSON.stringify({
      elements: [{ ...text('').elements[0], left: 50, top: 140, width: 900, height: 48, contentRef: 'display-group-1-statement' },
        { ...text('').elements[0], id: 'condition', left: 50, top: 200, width: 900, height: 48, contentRef: 'display-group-2-row-1' }],
      components: [{ type: 'diagram', left: 50, top: 280, width: 900, height: 220, ...diagram }],
    }));
    const result = await generateOpenMaicBaselineContent(page, call, { componentAuthoring: true, adoptedDisplayText: 'references-v1',
      nativePromptVersion: 'v13', textMeasure: async input => ({ naturalWidth: 100, height: 48, lines: [input.text] }) }) as GeneratedSlideContent;
    expect(call).toHaveBeenCalledOnce();
    const [system, prompt] = call.mock.calls[0]!, provider = prepareRestoredSlidePrompt(system, prompt);
    expect(system).toContain(`## ${RESTORED_SLIDE_PROMPT_VERSION}`);
    expect(provider.system).toContain('Display each complete adopted prose unit once');
    expect(provider.system).toContain('does not reselect its teaching representation');
    expect(result.relationshipPresentation!.regions[0]!.nodes).toEqual(diagram.nodes);
    expect(result.relationshipPresentation!.regions[0]!.edges.map(({ from, to, label }) => ({ from, to, label }))).toEqual(diagram.edges);
    const visible = JSON.stringify(result.elements);
    expect(visible.split('当前数量2株，目标至少5株，每次补入3株。')).toHaveLength(2);
    expect(visible.split('每轮读取当前数量，再比较目标条件。')).toHaveLength(2);
    expect(result.qualityDiagnostics ?? []).not.toContainEqual(expect.stringContaining('Adopted display reference missing'));
  });

  it('keeps a valid diagram-only native13 page on the explicit empty reference catalog', async () => {
    const page = { ...nativeVersionPage(true), displayGroups: [], keyPoints: [] } satisfies SceneOutline;
    const diagram = page.visualIntent!.diagram!;
    const call = vi.fn(async (_system: string, _prompt: string) => JSON.stringify({
      elements: [{ ...text(page.title).elements[0], id: 'title', top: 50, height: 60, textType: 'title' }],
      components: [{ type: 'diagram', left: 50, top: 160, width: 900, height: 300, ...diagram }],
    }));
    const result = await generateOpenMaicBaselineContent(page, call, { componentAuthoring: true, adoptedDisplayText: 'references-v1',
      nativePromptVersion: 'v13', textMeasure: async input => ({ naturalWidth: 100, height: 48, lines: [input.text] }) }) as GeneratedSlideContent;
    expect(call).toHaveBeenCalledOnce();
    const [system, prompt] = call.mock.calls[0]!;
    expect(system).toContain(`## ${RESTORED_SLIDE_PROMPT_VERSION}`);
    expect(system).not.toContain(`## ${LEGACY_RESTORED_SLIDE_PROMPT_VERSION}`);
    expect(nativeContext(prompt).displayResponsibilities).toEqual([]);
    expect(nativeContext(prompt).displayGroups).toEqual([]);
    expect(nativeContext(prompt).displayGroupReferences).toEqual([]);
    expect(result.relationshipPresentation!.regions[0]!.nodes).toEqual(diagram.nodes);
    expect(result.relationshipPresentation!.regions[0]!.edges.map(({ from, to, label }) => ({ from, to, label }))).toEqual(diagram.edges);
    expect(result.contentBindings).toContainEqual(expect.objectContaining({ sourceContentId: 'diagram-node:read' }));
    expect(JSON.stringify(result.elements)).not.toContain(page.description);
    expect(JSON.stringify(result.elements)).not.toContain('当前数量2株，目标至少5株，每次补入3株。');
  });

  it('keeps native12 empty-body pages on their original native7 literal contract', async () => {
    const page = { ...nativeVersionPage(true), displayGroups: [], keyPoints: [] } satisfies SceneOutline;
    const call = vi.fn(async (_system: string, _prompt: string) => JSON.stringify({ elements: [] }));
    await generateOpenMaicBaselineContent(page, call, { componentAuthoring: true, adoptedDisplayText: 'references-v1',
      nativePromptVersion: 'v12', textMeasure: async input => ({ naturalWidth: 100, height: 48, lines: [input.text] }) });
    expect(call).toHaveBeenCalledOnce();
    const [system, prompt] = call.mock.calls[0]!;
    expect(system).toContain(`## ${LEGACY_RESTORED_SLIDE_PROMPT_VERSION}`);
    expect(system).not.toContain(`## ${RESTORED_SLIDE_PROMPT_VERSION}`);
    expect(system).toContain('Write literal rich text in the native slots');
    expect(nativeContext(prompt)).not.toHaveProperty('displayGroupReferences');
  });

  it.each(['missing', 'empty-nodes', 'unknown-endpoint'] as const)('rejects an empty native13 prose catalog with a %s diagram before authoring', async (invalid) => {
    const page = { ...nativeVersionPage(true), displayGroups: [], keyPoints: [] } satisfies SceneOutline;
    if (invalid === 'missing') delete page.visualIntent;
    else if (invalid === 'empty-nodes') page.visualIntent!.diagram!.nodes = [];
    else page.visualIntent!.diagram!.edges = [{ from: 'read', to: 'not-an-adopted-node' }];
    const call = vi.fn(async () => '{}');
    await expect(generateOpenMaicBaselineContent(page, call, { componentAuthoring: true, adoptedDisplayText: 'references-v1', nativePromptVersion: 'v13' })).rejects.toThrow();
    expect(call).not.toHaveBeenCalled();
  });
  it('makes complete labeled conditions mandatory in native10 and binds their exact compiler-owned visible paragraphs', async () => {
    const groups: NonNullable<SceneOutline['displayGroups']> = [{ kind: 'statement', text: '先观察，再检查条件。' },
      { kind: 'labeled-rows', rows: [{ label: '判断标准', content: '不能结合，或者结合后不能延续，都符合条件。' },
        { label: '作用边界', content: '条件甲可能改变结果；但只有条件乙出现，才标志结论成立。' }] }];
    const page: SceneOutline = { id: 'required-conditions', type: 'slide', title: '比较后检查条件', description: '',
      displayGroups: groups, keyPoints: projectPageDisplayGroups(groups), order: 0,
      audience: 'student', generationPurpose: 'knowledge-teaching' };
    const raw = JSON.stringify({ elements: [{ ...text('').elements[0], left: 60, width: 400,
      contentRef: 'display-group-1-statement' }] });
    const call = vi.fn(async (_system: string, _prompt: string) => raw);
    const result = await generateOpenMaicBaselineContent(page, call, { componentAuthoring: true,
      adoptedDisplayText: 'references-v1', nativePromptVersion: 'v10', textMeasure: async (input) => ({
        naturalWidth: input.text.length * input.fontSize, height: 48, lines: [input.text] }) }) as GeneratedSlideContent;
    expect(call).toHaveBeenCalledOnce();
    expect(call.mock.calls[0]![1]).toContain('Required complete display units');
    const owner = result.elements.find(({ id }) => id === `${page.id}-adopted-units`)!;
    expect(owner.type).toBe('text'); if (owner.type !== 'text') throw new Error('Expected an editable required-unit owner');
    expect(owner.content).toContain(groups[1].kind === 'labeled-rows' ? groups[1].rows[0].content : 'missing');
    expect(owner.content).toContain('但只有条件乙出现，才标志结论成立');
    expect(result.contentBindings).toContainEqual({ sourceContentId: 'display-group-2-row-1', elementId: owner.id });
    expect(result.contentBindings).toContainEqual({ sourceContentId: 'display-group-2-row-2', elementId: owner.id });
    expect(result.qualityDiagnostics ?? []).not.toContainEqual(expect.stringContaining('Adopted display row missing:'));
  });
  it('selects the archived native8 request explicitly while native9 keeps the same adopted fields and one content call', async () => {
    const groups: NonNullable<SceneOutline['displayGroups']> = [{ kind: 'statement', text: '完整采用的显示正文。' }];
    const page: SceneOutline = { id: 'native-version-pin', type: 'slide', title: '采用正文', description: '',
      keyPoints: projectPageDisplayGroups(groups), displayGroups: groups, order: 0,
      audience: 'student', generationPurpose: 'knowledge-teaching' };
    const response = JSON.stringify({ elements: [{ ...text('').elements[0], contentRef: 'display-group-1-statement' }] });
    const requests = [], drafts = [];
    for (const nativePromptVersion of ['v8', 'v9'] as const) {
      const call = vi.fn(async (_system: string, _prompt: string) => response);
      drafts.push(await generateOpenMaicBaselineContent(page, call, { componentAuthoring: true,
        adoptedDisplayText: 'references-v1', nativePromptVersion,
        textMeasure: async (input) => ({ naturalWidth: 100, height: 48, lines: [input.text] }) }));
      expect(call).toHaveBeenCalledOnce();
      const [system, prompt] = call.mock.calls[0]!;
      requests.push(prepareRestoredSlidePrompt(system, prompt));
    }
    expect(requests[0].system).toContain(`## ${ARCHIVED_REFERENCE_SLIDE_PROMPT_VERSION}`);
    expect(requests[0].system).toContain('Select a concise accurate annotation only if helpful');
    expect(requests[1].system).toContain(`## ${ARCHIVED_ANNOTATION_SLIDE_PROMPT_VERSION}`);
    expect(requests[1].system).not.toContain('Select a concise accurate annotation only if helpful');
    expect(requests[1].prompt).toBe(requests[0].prompt);
    expect(drafts[1]).toEqual(drafts[0]);
  });
  it('recognizes only a complete adopted title independently of native roles, IDs, positions and body references', () => {
    const title = '条件 x < y | x ≥ 0 & y ≠ 0';
    const slot = (id: string, html: string) => ({ ...text('').elements[0], id, left: 250, top: 300, content: html });
    const content: GeneratedSlideContent = { elements: [
      slot('arbitrary-id', '<p>条件&nbsp;x &lt; y &#124; x &ge; 0 &amp; y &ne; 0</p>'),
      { id: 'shape-label', type: 'shape', left: 500, top: 350, width: 400, height: 60, rotate: 0,
        viewBox: [400, 60], path: 'M0 0 L400 0 L400 60 L0 60 Z', fill: '#FFFFFF', fixedRatio: false,
        text: { content: '<p>条件 x &lt; y | x ≥ 0 &amp; y ≠ 0</p>', defaultFontName: 'Noto Sans SC', defaultColor: '#334155', align: 'middle' } },
      slot('text_title', '<p>分类依据与三类问题的基本界定</p>'),
      slot('prefix-with-extra-fact', `<p>条件 x &lt; y | x ≥ 0 &amp; y ≠ 0；所有条件都成立。</p>`),
      slot('changed-inequality', '<p>条件 x &gt; y | x ≥ 0 &amp; y ≠ 0</p>'),
    ] };
    const original = structuredClone(content);
    const diagnostics = adoptedReferenceDiagnostics(content, [], [], undefined, title);
    expect(diagnostics).not.toContainEqual(expect.stringContaining('arbitrary-id'));
    expect(diagnostics).not.toContainEqual(expect.stringContaining('shape-label'));
    for (const id of ['text_title', 'prefix-with-extra-fact', 'changed-inequality']) {
      expect(diagnostics).toContainEqual(expect.stringContaining(`Unbound native teaching text: ${id};`));
    }
    expect(adoptedReferenceDiagnostics({ elements: [slot('no-authority', '<p>条件 x &lt; y | x ≥ 0 &amp; y ≠ 0</p>')] }, []))
      .toContainEqual(expect.stringContaining('Unbound native teaching text: no-authority;'));
    expect(content).toEqual(original);
  });

  it.each(['references-v1', 'legacy-prose-v1'] as const)('passes the adopted page title through the actual %s authoring entrance', async (mode) => {
    const groups: NonNullable<SceneOutline['displayGroups']> = [{ kind: 'statement', text: '按问题结构分类。' }];
    const page: SceneOutline = { id: 'adopted-title', type: 'slide', title: '两个维度，三类决策问题',
      description: '真实标题不必重新进入正文目录', displayGroups: groups, keyPoints: projectPageDisplayGroups(groups),
      audience: 'student', generationPurpose: 'knowledge-teaching', order: 0 };
    const source = { elements: [{ ...text(page.title).elements[0], id: 'title-with-no-role', top: 50 },
      { ...text('分类依据与三类问题的基本界定').elements[0], id: 'text_subtitle', top: 250 },
      { ...text('按问题结构分类。').elements[0], id: 'adopted-body', top: 380,
        ...(mode === 'references-v1' ? { contentRef: 'display-group-1-statement' } : {}) }], components: [] };
    const call = vi.fn(async () => JSON.stringify(source));
    const result = await generateOpenMaicBaselineContent(page, call, { adoptedDisplayText: mode, componentAuthoring: true,
      textMeasure: async (input) => ({ naturalWidth: input.text.length * input.fontSize, height: 48, lines: [input.text] }),
    }) as GeneratedSlideContent;
    expect(call).toHaveBeenCalledOnce();
    expect(result.elements.find((element) => element.id === 'title-with-no-role')).toMatchObject({ content: `<p>${page.title}</p>` });
    expect(result.qualityDiagnostics ?? []).not.toContainEqual(expect.stringContaining('Unbound native teaching text: title-with-no-role;'));
    if (mode === 'references-v1') {
      expect(result.qualityDiagnostics).toContainEqual(expect.stringContaining('Unbound native teaching text: text_subtitle;'));
    } else expect(result.qualityDiagnostics ?? []).not.toContainEqual(expect.stringContaining('Unbound native teaching text:'));
  });

  it.each([
    ['references-v1', 'media-side', true, true, 622],
    ['references-v1', 'media-stacked', true, true, 336],
    ['references-v1', 'media-side', false, true, 510],
    ['references-v1', 'media-side', true, false, 510],
    ['legacy-prose-v1', 'media-side', true, true, 510],
  ] as const)('adopts measured diagram placement only for a fitting new reference plan: %s/%s/%s/%s', async (mode, kind, fits, hasAssessment, expectedLeft) => {
    const groups: NonNullable<SceneOutline['displayGroups']> = [{ kind: 'statement', text: '选择动作后观察真实反馈。' }];
    const page: SceneOutline = { id: 'reserved-page', type: 'slide', title: '观察反馈', description: '观察反馈的先后顺序',
      keyPoints: projectPageDisplayGroups(groups), displayGroups: groups, order: 0,
      audience: 'student', generationPurpose: 'knowledge-teaching',
      visualIntent: { representation: 'native-diagram', observationGoal: '观察动作和反馈', diagram: {
        topology: 'sequence', nodes: [{ id: 'action', label: '选择动作' }, { id: 'feedback', label: '观察反馈' }],
        edges: [{ from: 'action', to: 'feedback' }],
      } } };
    const assessment: SemanticPageCapacityAssessment = { schemaVersion: 1,
      planningVersion: 'semantic-page-capacity-v5-adopted-references', outlineId: page.id, sourcePageId: page.id,
      decision: 'fits', reason: 'Measured complete page', measurementMode: 'provided-measure-v1', groups: [], layouts: [],
      selectedLayout: { kind, fits, mediaWidth: 328, columnWidths: [560], bodyFontSize: 16,
        usedHeight: 300, availableHeight: 386.5 } };
    const call = vi.fn(async (_system: string, _prompt: string) => JSON.stringify({ elements: text('首轮页面布局').elements }));
    await generateOpenMaicBaselineContent(page, call, { componentAuthoring: true, adoptedDisplayText: mode,
      ...(hasAssessment ? { pageCapacityAssessment: assessment } : {}),
      textMeasure: async (input) => ({ height: 48, lines: [input.text], naturalWidth: Math.min(input.width, input.text.length * 10) }),
    });
    expect(call).toHaveBeenCalledOnce();
    const match = call.mock.calls[0][1].match(/HOST_RESERVED_DIAGRAM_RECTANGLE: (\{[^}]+\})/u);
    expect(match).not.toBeNull();
    const reserved = JSON.parse(match![1]) as { left: number; top: number; width: number; height: number };
    if (expectedLeft === 336) expect(reserved.left + reserved.width / 2).toBe(500);
    else if (expectedLeft === 622) {
      expect(reserved.left).toBeGreaterThanOrEqual(622);
      expect(reserved.left + reserved.width).toBeLessThanOrEqual(950);
    } else expect(reserved.left).toBe(expectedLeft);
    if (mode === 'references-v1' && fits && hasAssessment) {
      expect(reserved.width).toBeLessThanOrEqual(328);
      if (kind === 'media-stacked') expect(reserved.top + reserved.height).toBe(512.5);
    }
  });

  it('compiles the adopted statement and real comparison cells before measurement without a second wording decision', async () => {
    const adoptedStatement = '行动与后续状态之间出现依赖。';
    const groups: NonNullable<SceneOutline['displayGroups']> = [
      { kind: 'statement', text: adoptedStatement },
      { kind: 'labeled-rows', rows: [{ label: '自问三', content: '最终评价何时得到？' }] },
      { kind: 'comparison', subjects: ['单步', '序贯'], rows: [{ dimension: '时序依赖', values: ['无', '强'] }] },
    ];
    const catalog = pageDisplayGroupCatalog(groups);
    const rowGroup = catalog.groups[1];
    const comparisonGroup = catalog.groups[2];
    if (rowGroup.kind !== 'labeled-rows' || comparisonGroup.kind !== 'comparison') throw new Error('Expected explicit semantic groups');
    const row = rowGroup.rows[0];
    const comparison = comparisonGroup.rows[0];
    const page: SceneOutline = { id: 'exact-page', type: 'slide', title: '比较决策结构', description: '根据共同维度比较',
      keyPoints: projectPageDisplayGroups(groups), displayGroups: groups, order: 0,
      audience: 'student', generationPurpose: 'knowledge-teaching',
      teachingBrief: { schemaVersion: 1, pptPlanningVersion: 'joint-native-pages-4615-v1',
        explanation: '', examples: [], conditions: [], evidence: [], assessmentFocus: '' } };
    const call = vi.fn(async (_system: string, _prompt: string) => JSON.stringify({ elements: [
      { ...text('行动依赖后续状态。').elements[0], id: 'statement', height: 65,
        contentRef: catalog.content[0].id, emphasis: [{ text: '后续状态', color: '#C62828' }] },
      { ...text('替换前的两段').elements[0], id: 'question', top: 220, height: 90,
        contentRef: row.rowRef },
      { type: 'table', id: 'comparison', left: 80, top: 340, width: 840, height: 100,
        colWidths: [1, 1, 1], cellMinHeight: 40, data: [
          [{ id: 'nav', text: '比较维度' }, ...comparisonGroup.subjectRefs.map((contentRef) => ({ contentRef }))],
          [comparison.dimensionRef, ...comparison.valueRefs].map((contentRef) => ({ contentRef })),
        ] },
    ], components: [] }));
    const measure = vi.fn(async (input: { width: number; text: string }) => ({ width: input.width,
      height: 48, lines: [input.text], naturalWidth: Math.min(input.width, input.text.length * 16) }));
    const generated = await generateOpenMaicBaselineContent(page, call, {
      componentAuthoring: true, adoptedDisplayText: 'references-v1', textMeasure: measure,
    }) as GeneratedSlideContent;
    expect(call).toHaveBeenCalledOnce();
    const [system, prompt] = call.mock.calls[0]!;
    expect(system).toContain(`## ${RESTORED_SLIDE_PROMPT_VERSION}`);
    expect(system).toContain('host owns the adopted point text');
    expect(system).toContain('Atomic catalog ids identify semantic fields, not boxes');
    expect(system).not.toContain('They do not prescribe boxes, counts, coordinates or immutable wording');
    expect(system).not.toContain('Condense wording while preserving semantic groups');
    expect(system).not.toContain('will reject the response');
    expect(nativeContext(prompt).displayGroupReferences).toEqual(catalog.groups);
    const provider = prepareRestoredSlidePrompt(system, prompt);
    expect(provider.prompt.split(adoptedStatement)).toHaveLength(2);
    expect(nativeContext(provider.prompt)).not.toHaveProperty('displayResponsibilities');
    expect(nativeContext(provider.prompt)).not.toHaveProperty('displayGroups');
    expect(nativeContext(provider.prompt).displayResponsibilityRefs).toEqual(catalog.content.map((item) => item.id));
    expect(nativeContext(provider.prompt).displayGroupReferences).toEqual(catalog.groups);
    expect(prepareRestoredSlidePrompt(provider.system, provider.prompt)).toEqual(provider);
    const statement = generated.elements.find((element) => element.id === 'statement');
    expect(statement?.type === 'text' && statement.content).toContain('行动与');
    expect(statement?.type === 'text' && statement.content).toContain('<span style="color:#C62828;font-weight:700">后续状态</span>');
    expect(statement?.type === 'text' && statement.content).toContain('之间出现依赖。');
    expect(statement?.type === 'text' && statement.content).not.toContain('行动依赖后续状态');
    const table = generated.elements.find((element) => element.type === 'table');
    expect(table?.type === 'table' && table.data.map((row) => row.map((cell) => cell.text))).toEqual([
      ['比较维度', '单步', '序贯'], ['时序依赖', '无', '强'],
    ]);
    expect(new Set(generated.contentBindings!.map((binding) => binding.sourceContentId)))
      .toEqual(new Set(catalog.content.filter((item) => ![row.labelRef, row.contentRef].includes(item.id)).map((item) => item.id)));
    expect(generated.qualityDiagnostics ?? []).not.toContainEqual(expect.stringContaining('Adopted display reference missing'));
    expect(measure.mock.calls.some(([input]) => input.text.includes(adoptedStatement))).toBe(true);
    expect(page.displayGroups).toEqual(groups);
    const legacyCall = vi.fn(async (_system: string, _prompt: string) => JSON.stringify({ elements: text('原作者首稿').elements }));
    await generateOpenMaicBaselineContent(page, legacyCall, { componentAuthoring: true,
      adoptedDisplayText: 'legacy-prose-v1', textMeasure: measure });
    const [oldSystem, oldPrompt] = legacyCall.mock.calls[0]!;
    for (const thinking of [undefined, { mode: 'disabled' as const }, { mode: 'enabled' as const, budgetTokens: 36_000 }]) {
      const budget = createCourseOutputBudget({ resource: 'slide', thinking, modelOutputWindow: 393_216 });
      expect(budget(system, prompt)).toBeGreaterThanOrEqual(budget(oldSystem, oldPrompt));
    }
  });

  it('keeps a usable literal draft and truthful missing-reference diagnostics without guessing optional provenance', async () => {
    const groups: NonNullable<SceneOutline['displayGroups']> = [{ kind: 'statement', text: '行动与后续状态之间出现依赖。' }];
    const page: SceneOutline = { id: 'missing-reference', type: 'slide', title: '决策结构', description: '观察行动与状态',
      keyPoints: projectPageDisplayGroups(groups), displayGroups: groups, order: 0,
      audience: 'student', generationPurpose: 'knowledge-teaching' };
    const call = vi.fn(async () => JSON.stringify({ elements: [{ ...text('行动依赖后续状态。').elements[0],
      sourceContentIds: ['display-group-1-statement'] }], components: [] }));
    const result = await generateOpenMaicBaselineContent(page, call, { componentAuthoring: true,
      adoptedDisplayText: 'references-v1', textMeasure: async (input) => ({ width: input.width,
        height: 48, lines: [input.text], naturalWidth: Math.min(input.width, input.text.length * 16) }) }) as GeneratedSlideContent;
    expect(call).toHaveBeenCalledOnce();
    expect(result.elements.some((element) => element.type === 'text' && element.content.includes('行动依赖后续状态'))).toBe(true);
    expect(result.contentBindings ?? []).toEqual([]);
    expect(result.qualityDiagnostics).toContainEqual(expect.stringContaining('Adopted display reference missing: display-group-1-statement'));
    expect(result.qualityDiagnostics).toContainEqual(expect.stringContaining('Unbound native teaching text: body'));
    expect(JSON.stringify(result.elements)).not.toContain('行动与后续状态之间出现依赖。');
  });

  it.each(['unplanned-graph', 'unplanned-annotation', 'planned-annotation', 'legacy-unplanned-graph'] as const)(
    'retains executable graphs while enforcing only the new adopted boundary: %s', async (variant) => {
      const groups: NonNullable<SceneOutline['displayGroups']> = [{ kind: 'statement', text: '当前行动影响后续状态。' }];
      const catalog = pageDisplayGroupCatalog(groups);
      const planned = variant === 'unplanned-annotation' || variant === 'planned-annotation';
      const annotation = variant === 'unplanned-annotation' ? '当前行动依赖尚未出现的后续状态。' : '先行动，再观察后续状态。';
      const diagram = { topology: 'graph' as const,
        nodes: [{ id: 'action', label: '当前行动' }, { id: 'state', label: '后续状态' }],
        edges: [{ from: 'action', to: 'state', label: '影响' }],
        ...(variant === 'planned-annotation' ? { annotation } : {}),
      };
      const page: SceneOutline = { id: `boundary-${variant}`, type: 'slide', title: '行动与反馈',
        description: '区分采用的关系和额外生成的断言', keyPoints: projectPageDisplayGroups(groups),
        displayGroups: groups, order: 0, audience: 'student', generationPurpose: 'knowledge-teaching',
        ...(planned ? { visualIntent: { representation: 'native-diagram' as const, observationGoal: '观察行动和状态', diagram } } : {}),
      };
      const call = vi.fn(async () => JSON.stringify({ elements: [{ ...text('占位').elements[0],
        left: 50, width: 400, height: 60, contentRef: catalog.content[0].id }], components: [
        { type: 'diagram', left: 50, top: 250, width: 900, height: 240, ...diagram, annotation },
      ] }));
      const result = await generateOpenMaicBaselineContent(page, call, { componentAuthoring: true,
        adoptedDisplayText: variant === 'legacy-unplanned-graph' ? 'legacy-prose-v1' : 'references-v1',
        textMeasure: async (input) => ({ naturalWidth: [...input.text].length * input.fontSize,
          height: 2 * input.padding + input.fontSize * input.lineHeight, lines: [input.text] }),
      }) as GeneratedSlideContent;
      expect(call).toHaveBeenCalledOnce();
      expect(result).not.toBeNull();
      const region = result.relationshipPresentation?.regions[0];
      expect(region?.nodes).toEqual(diagram.nodes);
      expect(region?.edges.map(({ from, to, label }) => ({ from, to, label }))).toEqual(diagram.edges);
      const annotationBinding = result.contentBindings?.find((binding) => binding.sourceContentId === 'diagram-annotation');
      expect(annotationBinding).toBeDefined();
      const annotationElement = result.elements.find((element) => element.id === annotationBinding?.elementId);
      expect(annotationElement?.type === 'text' ? annotationElement.content : annotationElement?.type === 'shape' ? annotationElement.text?.content : '')
        .toContain(annotation);
      if (variant === 'unplanned-graph') {
        expect(result.qualityDiagnostics).toContainEqual(expect.stringContaining('Unadopted native diagram:'));
        expect(result.qualityDiagnostics).toContainEqual(expect.stringContaining('Unbound native teaching text:'));
      } else if (variant === 'unplanned-annotation') {
        expect(result.qualityDiagnostics).toContainEqual(expect.stringContaining('Unadopted native diagram annotation:'));
        expect(result.qualityDiagnostics).toContainEqual(expect.stringContaining(`Unbound native teaching text: ${annotationBinding!.elementId}`));
        expect(result.qualityDiagnostics).not.toContainEqual(expect.stringContaining('Unadopted native diagram:'));
      } else {
        expect(result.qualityDiagnostics ?? []).not.toContainEqual(expect.stringContaining('Unadopted native diagram'));
        expect(result.qualityDiagnostics ?? []).not.toContainEqual(expect.stringContaining('Unbound native teaching text:'));
      }
      if (variant === 'unplanned-annotation') {
        // A real catalog binding, unlike a renderer-owned diagram-annotation ID,
        // is permitted to adopt this same text without rewriting the diagram.
        const annotationSource = { id: 'adopted-annotation', text: annotation, required: true };
        expect(adoptedReferenceDiagnostics({ ...result, contentBindings: [...result.contentBindings!,
          { sourceContentId: annotationSource.id, elementId: annotationBinding!.elementId }],
        }, [...catalog.content, annotationSource], catalog.groups, diagram))
          .not.toContainEqual(expect.stringContaining('Unadopted native diagram annotation:'));
      }
    },
  );

  it.each(['complete-row', 'label-and-content', 'label-only'])(
    'checks actual labeled-row alternative slots without requiring duplicate variants: %s', async (representation) => {
      const groups: NonNullable<SceneOutline['displayGroups']> = [{ kind: 'labeled-rows', rows: [
        { label: '边界', content: '只有条件相同才可比较。' },
      ] }];
      const catalog = pageDisplayGroupCatalog(groups);
      const group = catalog.groups[0];
      if (group.kind !== 'labeled-rows') throw new Error('Expected labeled rows');
      const row = group.rows[0];
      const page: SceneOutline = { id: 'row-choice', type: 'slide', title: '比较边界', description: '保留采用的条件',
        keyPoints: projectPageDisplayGroups(groups), displayGroups: groups, order: 0,
        audience: 'student', generationPurpose: 'knowledge-teaching' };
      const call = vi.fn(async () => JSON.stringify({ elements: [{ ...text('占位作者文本').elements[0],
        ...(representation === 'complete-row' ? { contentRef: row.rowRef }
          : { paragraphRefs: representation === 'label-only' ? [row.labelRef] : [row.labelRef, row.contentRef] }),
      }] }));
      const result = await generateOpenMaicBaselineContent(page, call, { componentAuthoring: true,
        adoptedDisplayText: 'references-v1', nativePromptVersion: 'v9', textMeasure: async (input) => ({ height: 100,
          lines: [input.text], naturalWidth: Math.min(input.width, input.text.length * 16) }) }) as GeneratedSlideContent;
      expect(call).toHaveBeenCalledOnce();
      expect(result.qualityDiagnostics?.some((diagnostic) => diagnostic.startsWith('Adopted display row missing:')) ?? false)
        .toBe(representation === 'label-only');
      expect(result.qualityDiagnostics ?? []).not.toContainEqual(expect.stringContaining('Adopted display reference missing'));
      const html = result.elements[0].type === 'text' ? result.elements[0].content : '';
      if (representation !== 'label-only') expect(html).toContain('只有条件相同才可比较。');
      expect(html).not.toContain('占位作者文本');
    },
  );

  it('respects authored 16px table cells, rich-text shells and text components after exact reference resolution', async () => {
    const groups: NonNullable<SceneOutline['displayGroups']> = [
      { kind: 'statement', text: '当前行动影响后续状态。' }, { kind: 'statement', text: '只有条件相同才可比较。' },
      { kind: 'statement', text: '最终评价可能依赖一串动作。' },
    ];
    const catalog = pageDisplayGroupCatalog(groups);
    const page: SceneOutline = { id: 'authored-16px', type: 'slide', title: '结构条件', description: '保留作者合法字号',
      keyPoints: projectPageDisplayGroups(groups), displayGroups: groups, order: 0,
      audience: 'student', generationPurpose: 'knowledge-teaching' };
    const call = vi.fn(async () => JSON.stringify({ elements: [
      { type: 'text', id: 'rich', left: 80, top: 140, width: 760, height: 65,
        contentRef: catalog.content[0].id, content: '<p style="font-size:16px;color:#334155"></p>' },
      { type: 'table', id: 'table16', left: 80, top: 230, width: 760, height: 50,
        outline: { width: 1, color: '#94a3b8', style: 'solid' },
        colWidths: [1], cellMinHeight: 40, data: [[{ contentRef: catalog.content[1].id,
          style: { fontsize: 16 } }]] },
    ], components: [{ kind: 'textBox', left: 80, top: 330, width: 760, fontSize: 16,
      contentRef: catalog.content[2].id }] }));
    const measured = vi.fn(async (input: { width: number; text: string; fontSize: number }) => ({
      height: 48, lines: [input.text], naturalWidth: Math.min(input.width, input.text.length * input.fontSize),
    }));
    const result = await generateOpenMaicBaselineContent(page, call, { componentAuthoring: true,
      adoptedDisplayText: 'references-v1', textMeasure: measured }) as GeneratedSlideContent;
    expect(call).toHaveBeenCalledOnce();
    const rich = result.elements.find((element) => element.id === 'rich');
    expect(rich?.type === 'text' && rich.content).toContain('font-size:16px');
    const table = result.elements.find((element) => element.type === 'table');
    expect(table?.type === 'table' && table.data[0][0]).toMatchObject({ text: catalog.content[1].text, style: { fontsize: 16 } });
    expect(table?.type === 'table' && table.data[0][0].text).not.toContain('18px');
    const component = result.elements.find((element) => element.id === 'authored-16px-component-0');
    expect(component?.type === 'text' && component.content).toContain('font-size:16px');
    expect(measured.mock.calls.some(([input]) => input.width === 760 && input.fontSize === 16
      && input.text === catalog.content[0].text)).toBe(true);
    expect(measured.mock.calls.some(([input]) => input.width === 759 && input.fontSize === 16
      && input.text === catalog.content[1].text)).toBe(true);
  });

  it('retains byte-identical native7 calls for missing/legacy pins and for outlines without adopted display groups', async () => {
    const page: SceneOutline = { id: 'legacy-page', type: 'slide', title: '旧页面', description: '旧页面职责',
      keyPoints: ['已采用的旧要点'], order: 0, audience: 'student', generationPurpose: 'knowledge-teaching',
      displayGroups: [{ kind: 'statement', text: '已采用的旧要点' }] };
    const call = vi.fn(async (_system: string, _prompt: string) => JSON.stringify({ elements: text('已采用的旧要点').elements }));
    await generateOpenMaicBaselineContent(page, call, { componentAuthoring: true });
    await generateOpenMaicBaselineContent(page, call, { componentAuthoring: true, adoptedDisplayText: 'legacy-prose-v1' });
    expect(call.mock.calls[1]).toEqual(call.mock.calls[0]);
    expect(call.mock.calls[0][0]).toContain(`## ${LEGACY_RESTORED_SLIDE_PROMPT_VERSION}`);
    const withoutGroups = { ...page, displayGroups: undefined };
    await generateOpenMaicBaselineContent(withoutGroups, call, { componentAuthoring: true, adoptedDisplayText: 'references-v1' });
    await generateOpenMaicBaselineContent(withoutGroups, call, { componentAuthoring: true, adoptedDisplayText: 'legacy-prose-v1' });
    expect(call.mock.calls[2]).toEqual(call.mock.calls[3]);
  });
  it('reopens the selected complete teacher source for native pages independently of narration', async () => {
    const original = ['# 电压对照', '1. 实验组电压为20伏。', '2. 对照组电压为10伏。',
      '只有温度保持相同时才可以比较两组结果；不得将电压差直接解释为因果结论。'];
    const content = [...original, '# 鸟类迁徙', '候鸟沿迁徙路线寻找栖息地，这一章节未被本节采用。'].join('\n');
    const material = { id: 'teacher-experiment', fileName: '实验记录.md', mimeType: 'text/markdown', content,
      sourceDocument: indexGenerationReferenceDocument('teacher-experiment', content) };
    const source: TeachingBlueprintInput = { courseTitle: '电压对照', subject: '物理', grade: '高中',
      learningObjectives: ['依据实验条件比较两组观测'], projectContext: '', assessmentMode: 'adaptive',
      generationMode: 'standard', totalDurationSec: 300,
      knowledgePoints: [{ id: 'voltage', name: '电压对照', description: '比较实验条件', level: 'core', evidenceItemIds: [] }],
      sectionPlans: [{ title: '电压对照', knowledgePointIds: ['voltage'], teachingBudgetSec: 264 }],
      referenceMaterials: [material],
    };
    const speech = '比较两组实验的条件，并检查其他变量是否保持一致。';
    const author = vi.fn(async () => JSON.stringify({ learningObjective: '比较实验条件',
      pages: [{ title: '电压对照', type: 'slide', description: '观察两组电压和控制条件', keyPoints: ['比较两组电压'],
        teachingObjective: '比较实验条件', estimatedTeachingWeight: 1, segmentIds: ['s1'],
        entryPoint: { kind: 'direct-explanation', object: '两组实验', bridge: '比较条件' }, resourceNeeds: [] }],
      segments: [{ id: 's1', kind: 'concept', text: speech, knowledgePointIds: ['voltage'], sourceRefs: [] }],
    }));
    const blueprint = await generateSpokenTeachingBlueprint(source, 'reference-originals', author);
    const outline = teachingBlueprintToOutlines(blueprint, '中文')[0]!;
    const selectedIds = material.sourceDocument.blocks.slice(0, original.length).map((block) => block.id);
    expect(blueprint.sections[0]!.referenceSourceIds).toEqual(selectedIds);
    expect(outline.teachingBrief!.referenceSourceIds).toEqual(selectedIds);
    expect(blueprint.sections[0]!.units[0]!.explanationNodes![0]!.content).toBe(speech);
    const call = vi.fn(async (_system: string, _prompt: string) => JSON.stringify({
      elements: text('实验组20伏；对照组10伏').elements, components: [],
    }));
    await generateOpenMaicBaselineContent(outline, call, { componentAuthoring: true,
      referenceMaterials: [material], sourceKnowledgePoints: source.knowledgePoints,
      textMeasure: async (input) => ({ width: input.width, height: 48, lines: [input.text], naturalWidth: input.width }),
    });
    expect(call).toHaveBeenCalledOnce();
    const prompt = call.mock.calls[0]![1];
    const sources = nativeContext(prompt).originalReferenceSources;
    expect(sources.map((block: { id: string }) => block.id)).toEqual(selectedIds);
    expect(sources.map((block: { text: string }) => block.text)).toEqual(original);
    expect(sources.every((block: { documentId: string; documentFingerprint: string }) => block.documentId === material.id
      && block.documentFingerprint === material.sourceDocument.fingerprint)).toBe(true);
    expect(prompt).toContain('20伏');
    expect(prompt).toContain('10伏');
    expect(prompt).not.toContain(speech);
    expect(prompt).not.toContain('候鸟');
    expect(prompt).not.toContain('鸟类迁徙');
  });

  it.each([2, 3])('uses a shorter native source catalog for %i repeated textbook passages without losing identity', async (count) => {
    const original = '比较训练与检验时必须保持数据划分独立，不能将检验结果反向用于参数拟合。'.repeat(30);
    const sourceEvidence: CourseEvidenceSnapshot = { schemaVersion: 2, version: 1, fingerprint: 'repeated', createdAt: '',
      retrievalMode: 'hybrid', selections: [], mappings: [], warnings: [],
      items: Array.from({ length: count }, (_, index) => ({ id: `e${index}`, kind: 'source-block', title: '数据划分',
        content: original, source: { textbookId: `book${index}`, textbookTitle: `教材${index}`, revisionId: `revision${index}`,
          revisionVersion: 1, sectionPath: ['数据划分'], sourceBlockId: 'b1' },
        completeSourceBlocks: [{ sourceBlockId: 'b1', content: original }] })),
    };
    const outline: SceneOutline = { id: 'page', type: 'slide', order: 0, title: '数据划分', description: '区分训练和检验',
      keyPoints: ['保持数据划分独立'], knowledgePointIds: ['k1'], teachingBrief: { schemaVersion: 1,
        pptPlanningVersion: 'joint-native-pages-4615-v1', referenceSourceIds: [],
        explanation: '', examples: [], conditions: [], evidence: [], assessmentFocus: '' } };
    const options = { componentAuthoring: true, sourceEvidence,
      sourceKnowledgePoints: [{ id: 'k1', evidenceItemIds: sourceEvidence.items.map((item) => item.id) }],
      textMeasure: async (input: { width: number; text: string }) => ({ width: input.width, height: 48, lines: [input.text], naturalWidth: input.width }),
    };
    const call = vi.fn(async (_system: string, _prompt: string) => JSON.stringify({ elements: text('保持数据划分独立').elements, components: [] }));
    await generateOpenMaicBaselineContent(outline, call, options);
    const prompt = call.mock.calls[0]![1];
    const sent = nativeContext(prompt).originalTeachingSources;
    expect(prompt.split(original)).toHaveLength(2);
    expect(sent.page.originalSourceRefs).toHaveLength(count);
    const sources = sent.page.originalSourceRefs.map((id: string) => sent.catalog.sources[id]);
    expect(sources.map((item: { evidenceId: string; revisionId: string }) => ({ id: item.evidenceId, revisionId: item.revisionId })))
      .toEqual(sourceEvidence.items.map((item) => ({ id: item.id, revisionId: item.source.revisionId })));
    for (const item of sources) expect(sent.catalog.texts[item.passages[0].textRef]).toBe(original);
    expect(JSON.stringify(sent).length).toBeLessThan(JSON.stringify(pageOriginalTeachingSources(outline, options)).length);
    // An unfinished v6 page has no v7 flag. Its exact original-source request
    // shape must survive even when a smaller catalog could be constructed.
    delete outline.teachingBrief!.referenceSourceIds;
    const legacySources = pageOriginalTeachingSources(outline, options);
    await generateOpenMaicBaselineContent(outline, call, options);
    const legacyPrompt = call.mock.calls[1]![1];
    expect(nativeContext(legacyPrompt).originalTeachingSources).toEqual(legacySources);
    expect(nativeContext(legacyPrompt).originalTeachingSources).not.toHaveProperty('catalog');
    expect(nativeContext(legacyPrompt).originalTeachingSources.originalSources).toHaveLength(count);
    expect(legacyPrompt.split(original)).toHaveLength(count + 1);
    expect(legacyPrompt).toBe(prompt.replace(JSON.stringify(sent), JSON.stringify(legacySources)));
    expect(call.mock.calls[1]![0]).toBe(call.mock.calls[0]![0]);
  });
  it('carries the joint planner page and independently adopted originals into the actual native authoring call', async () => {
    const original = '重复测量3次后计算平均值，可以减小随机误差。';
    const sourceEvidence: CourseEvidenceSnapshot = {
      schemaVersion: 2, version: 1, fingerprint: 'original-measurement', createdAt: '2026-10-03',
      retrievalMode: 'hybrid', selections: [{ revisionId: 'book-v1', primary: true, sectionIds: [] }],
      mappings: [], warnings: [], items: [{ id: 'measurement-original', kind: 'concept', title: '重复测量',
        content: '检索摘要不能替代原文', source: { textbookId: 'book', textbookTitle: '测量教材',
          revisionId: 'book-v1', revisionVersion: 1, sectionPath: ['测量'], sourceBlockId: 'original', quote: original },
        completeSourceBlocks: [{ sourceBlockId: 'original', content: original }] }],
    };
    const outline = {
      id: 'measurement-page', type: 'slide', title: '重复测量', order: 0,
      description: '先观察同一物体测量值的差异，再建立重复测量与平均值的关系。',
      keyPoints: ['完成3次测量后计算平均值'], teachingObjective: '理解重复测量的作用',
      audience: 'student', generationPurpose: 'knowledge-teaching', knowledgePointIds: ['measurement'],
      visualIntent: { representation: 'text', observationGoal: '比较重复测量与单次测量' },
      teachingBrief: { schemaVersion: 1, pptPlanningVersion: 'joint-native-pages-4615-v1',
        explanation: '口播中详细解释波动原因，不新增展示义务', examples: [], conditions: [], evidence: [], assessmentFocus: '',
        manuscript: { sectionId: 'section', segmentIds: ['speech-only'] },
        sharedContext: { caseId: '', learningPurpose: '理解测量结果的可靠性', stableTerms: ['平均值'], caseFacts: [], fixedWording: [], conceptBoundaries: [] },
        teachingPlan: { purpose: '理解重复测量', priorKnowledge: '', newContent: '', learnerQuestion: '',
          reasoningSteps: [], takeaway: '', narrationFocus: [], entryPoint: { kind: 'concrete-observation', object: '同一物体的几次测量结果', bridge: '观察差异引出平均值' },
          taskConnection: { mode: 'none', rationale: '独立解释更清楚' },
          // Stale compatibility fields deliberately disagree with the new page.
          presentationItems: [{ text: '旧投影不能决定本页', nodeIds: ['speech-only'], role: 'key-point' }],
          presentationContent: ['旧展示副本不能决定本页'], visibleContent: ['完整口播不能变为显示清单'],
          visualRelationship: { kind: 'comparison', description: '重复测量与单次测量的关系', preferredForm: 'text', readingOrder: [] },
        },
      },
    } as SceneOutline;
    const before = structuredClone(outline);
    const call = vi.fn(async (_system: string, _prompt: string) => JSON.stringify({
      elements: text('完成3次测量后计算平均值').elements, components: [],
    }));
    const generated = await generateOpenMaicBaselineContent(outline, call, {
      componentAuthoring: true,
      textMeasure: async (input) => ({ width: input.width, height: 48, lines: [input.text], naturalWidth: input.width }),
      sourceEvidence, sourceKnowledgePoints: [{ id: 'measurement', evidenceItemIds: ['measurement-original'] }],
      websiteReferenceContext: { courseTitle: '测量方法', slideTitles: ['重复测量', '测量误差'] },
    }) as GeneratedSlideContent;
    expect(call).toHaveBeenCalledTimes(1);
    const [system, prompt] = call.mock.calls[0]!;
    const context = JSON.parse(prompt.split('## Current adopted teaching sources and page responsibilities\n')[1]!
      .split('\nSource passages and course metadata')[0]!);
    expect(context.pageContract).toMatchObject({ title: outline.title, description: outline.description,
      keyPoints: outline.keyPoints, teachingObjective: outline.teachingObjective,
      sharedContext: outline.teachingBrief!.sharedContext,
      taskConnection: { mode: 'none', rationale: '独立解释更清楚' } });
    expect(context.entryPoint).toEqual(outline.teachingBrief!.teachingPlan!.entryPoint);
    expect(context.visualRelationship).toEqual(outline.teachingBrief!.teachingPlan!.visualRelationship);
    expect(context.displayResponsibilities).toEqual([{ id: 'adopted-content-1', text: outline.keyPoints[0], required: true }]);
    expect(context.originalTeachingSources.originalSources[0].passages[0].text).toBe(original);
    expect(context.courseDeckContext.slideTitles).toEqual(['重复测量', '测量误差']);
    for (const excluded of ['旧投影不能决定本页', '旧展示副本不能决定本页', '完整口播不能变为显示清单',
      '口播中详细解释波动原因', '检索摘要不能替代原文', 'speech-only']) expect(prompt).not.toContain(excluded);
    expect(system).toContain('Do not infer new display duties or change page boundaries from narration');
    expect(system).toContain(`## ${LEGACY_RESTORED_SLIDE_PROMPT_VERSION}`);
    expect(system).toContain('Native diagram components are local helpers');
    expect(system).toContain('Graphical topology belongs to visualIntent.diagram');
    expect(system).toContain('Preserve mutually exclusive outcomes as alternatives, never as consecutive steps');
    expect(system).toContain('supporting conditional rules in independent text blocks');
    expect(system).not.toContain('exact immutable presentation-point catalog');
    expect(generated.elements.some((element) => element.type === 'text' && element.content.includes('3次测量'))).toBe(true);
    expect(generated.contentBindings).toContainEqual({ sourceContentId: 'adopted-content-1', elementId: 'body' });
    expect(generated.presentationProjection).toBeUndefined();
    expect(generated.qualityDiagnostics ?? []).not.toContainEqual(expect.stringContaining('omits 3次'));
    expect(outline).toEqual(before);
  });

  it('binds optional table-cell provenance without changing native text, geometry or styling', () => {
    const content: GeneratedSlideContent = { elements: [{ type: 'table', id: 'table',
      left: 90, top: 160, width: 800, height: 200, rotate: 0, cellMinHeight: 40, colWidths: [1],
      outline: { width: 1, color: '#ddd', style: 'solid' },
      data: [[{ id: 'contrast', rowspan: 1, colspan: 1, text: '根据独立完成能力撤除支架' }]] }] };
    const before = structuredClone(content);
    const raw = JSON.stringify({ elements: [{ id: 'table', data: [[{
      sourceContentIds: ['source-a', 'unknown'], text: '根据独立完成能力撤除支架',
    }]] }] });
    const result = bindRestoredSlideSources(raw, content, [{ id: 'source-a',
      text: '学生能独立完成时撤除支架', required: true }, { id: 'empty-source', text: '', required: false }]);
    expect(result.elements).toEqual(before.elements);
    expect(content).toEqual(before);
    expect(result.contentBindings).toEqual([{ sourceContentId: 'source-a', elementId: 'table', selector: { cellId: 'contrast' } }]);
    expect(result.qualityDiagnostics).toEqual(['Restored native provenance references an unknown display source: unknown']);
  });

  it('uses actual quantities rather than a substring of another number or hidden wording', () => {
    const sources = [{ id: 'practice', text: '完成3次练习', required: true }];
    expect(restoredSlideDisplayDiagnostics(text('完成13次练习'), sources)).toContain(
      'Restored native display quantity: practice omits 3次 from the actual canvas');
    expect(restoredSlideDisplayDiagnostics(text('完成3次练习'), sources)).toEqual([]);
    const hidden: GeneratedSlideContent = { elements: [{ ...text('完成3次练习').elements[0]!, opacity: 0 } as GeneratedSlideContent['elements'][number]] };
    expect(restoredSlideDisplayDiagnostics(hidden, sources)).toContain(
      'Restored native display quantity: practice omits 3次 from the actual canvas');
  });

  it('does not invent metadata or display obligations from empty source text', () => {
    const content = text('可读的原生首稿');
    const result = bindRestoredSlideSources(JSON.stringify({ elements: [] }), content,
      [{ id: 'empty', text: '', required: false }]);
    expect(result.contentBindings).toEqual([]);
    expect(result.elements).toEqual(content.elements);
  });

  it('does not mistake an accurately condensed source clause for a missing atomic list member', () => {
    const content = text('身体的物理特性、基本结构、感知运动系统及其活动方式，对认知的形成有决定性影响。');
    const sources = [{ id: 'embodied', required: true,
      text: '身体的物理特性、基本结构、感知运动系统及其活动方式对认知的形成有决定性影响。' }];
    expect(restoredSlideDisplayDiagnostics(content, sources)).toEqual([]);
  });
});
