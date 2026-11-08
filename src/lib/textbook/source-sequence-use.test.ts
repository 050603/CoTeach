import { describe, expect, it } from 'vitest';
import type { SceneOutline, GeneratedSlideContent } from '@/lib/openmaic/types/generation';
import { assertSourceSequencesInOutlines, type FigureSequenceContract } from './course-visual-binding';
import { findSourceContentIssues, findSectionSourceContentIssues } from '@/lib/course-generation/source-content-acceptance';
import { hasExplicitNativeSourceSequenceUse, mergeSourceSequenceUses, normalizeSourceSequenceUses, scopeSourceSequenceContracts, type SourceSequenceUse } from './source-sequence-use';
import { PPT_PAGE_PLANNING_VERSION } from '@/lib/course-design/ppt-page-planning-contract';
import { generateSpokenTeachingBlueprint, PREVIOUS_TEXTBOOK_PROGRESSION_SPOKEN_SECTION_POLICY } from '@/lib/course-design/teaching-section-authoring';
import { teachingBlueprintToOutlines, type TeachingBlueprintInput } from '@/lib/course-design/teaching-blueprint';
import { scopeCourseTextbookFigures } from './figure-use';
import type { CourseTextbookFigureResource } from './course-evidence-types';

const source = (id: string, labels: string[]): FigureSequenceContract => ({ resourceId: id,
  required: false, coveragePolicy: 'authored-scope', scope: 'knowledge-point',
  knowledgePointIds: ['topic'], sequenceSemantics: 'ordered-steps',
  orderedSteps: labels.map((label, index) => ({ label, sourceBlockId: `${id}-${index}` })) });
const first = source('book-a', ['观察', '猜想', '验证']);
const second = source('book-b', ['猜想', '观察', '验证']);
function outline(text: string, uses: SourceSequenceUse[]): SceneOutline {
  return { id: 'p1', order: 0, type: 'slide', title: '探究路径', description: text,
    keyPoints: [text], knowledgePointIds: ['topic'], generationPurpose: 'knowledge-teaching',
    teachingBrief: { schemaVersion: 1, explanation: text, examples: [], conditions: [], evidence: [],
      assessmentFocus: '根据证据检验猜想', teachingPlan: { purpose: '解释实际路径', priorKnowledge: '',
        newContent: text, learnerQuestion: '', reasoningSteps: [], takeaway: text,
        visibleContent: [text], narrationFocus: [text], sourceSequenceUses: uses } } };
}
function content(text: string): GeneratedSlideContent {
  return { elements: [{ id: 't', type: 'text', content: text, left: 60, top: 140, width: 800, height: 120 }] } as GeneratedSlideContent;
}

describe('goal-scoped textbook references', () => {
  it.each([false, true])('keeps unselected source material optional through current spoken compilation (selected image: %s)', async (selectImage) => {
    const original = '观察需要区分实际现象与解释。教材另列出完整的观察、猜想、验证流程。';
    const input: TeachingBlueprintInput = {
      courseTitle: '科学观察', subject: '科学', grade: '初中', projectContext: '',
      learningObjectives: ['区分观察事实与解释'], assessmentMode: 'adaptive', generationMode: 'standard', totalDurationSec: 300,
      knowledgePoints: [{ id: 'topic', name: '科学观察', description: '', level: 'core', evidenceItemIds: ['e1'] }],
      sectionPlans: [{ title: '观察与解释', knowledgePointIds: ['topic'], teachingBudgetSec: 240 }],
      sourceSequences: [{ ...first, knowledgePointIds: [...first.knowledgePointIds], orderedSteps: first.orderedSteps!.map(step => ({ ...step, sourceBlockId: step.sourceBlockId! })), sequenceSemantics: 'ordered-steps', scope: 'knowledge-point' }],
      sourceEvidence: { schemaVersion: 2, version: 1, fingerprint: 'scope-source', createdAt: '', retrievalMode: 'hybrid',
        selections: [], mappings: [], warnings: [], items: [{ id: 'e1', kind: 'source-block', title: '科学观察', content: original,
          source: { textbookId: 'book', textbookTitle: '参考教材', revisionId: 'revision', revisionVersion: 1,
            sectionPath: ['科学观察'], sourceBlockId: 'original' },
          completeSourceBlocks: [{ sourceBlockId: 'original', content: original }] }] },
      textbookFigures: ['selected', 'unused'].map((id) => ({ resourceId: `textbook_fig_${id}`,
        figureId: id, knowledgePointIds: ['topic'], relation: 'direct', required: true, sourceTitle: '参考教材' })),
    };
    const author = async () => JSON.stringify({ learningObjective: '区分观察事实与解释',
      assessmentPlan: { questionTypes: ['single', 'multiple'] },
      interactionDecision: { selected: false, reason: '完整讲解观察事实与解释，节末检测理解。' },
      segments: [{ id: 's1', kind: 'concept', text: '观察记录实际发生的现象；对现象原因的猜测是解释，需要另外的证据。',
        knowledgePointIds: ['topic'], sourceRefs: ['e1:original'] }],
      pages: [{ title: '观察事实与解释', type: 'slide', segmentIds: ['s1'],
        description: '通过区分事实和解释认识观察，不展开完整探究流程。', teachingObjective: '区分事实和解释',
        displayGroups: [{ kind: 'statement', text: '观察记录实际现象，解释说明可能原因。' }], estimatedTeachingWeight: 1,
        ...(selectImage ? { caseObservation: { kind: 'source-image', resourceIds: ['textbook_fig_selected'],
          imageWouldHelp: true, subjects: ['观察对象'], observableDifference: '可直接观察的现象',
          composition: '使用原图', reason: '识别可观察事实' } } : {}),
      }] });
    const blueprint = await generateSpokenTeachingBlueprint(input, 'input', author);
    const outlines = teachingBlueprintToOutlines(blueprint, '使用简体中文');
    const pages = outlines.filter((page) => page.type === 'slide' && page.generationPurpose === 'knowledge-teaching');
    expect(pages).toHaveLength(1);
    expect(pages[0]!.teachingBrief!.teachingPlan!.sourceSequenceUses).toEqual([]);
    expect(scopeSourceSequenceContracts([first, second], pages).map((contract) => contract.required)).toEqual([false, false]);
    expect(scopeSourceSequenceContracts([first, second], pages)).toEqual(scopeSourceSequenceContracts([first, second], outlines));
    expect(findSourceContentIssues([{ outline: pages[0]!, content: content(pages[0]!.keyPoints.join('。')) }], [first, second])).toEqual([]);
    const figures: CourseTextbookFigureResource[] = ['selected', 'unused'].map((id) => ({
      id: `textbook_fig_${id}`, figureId: id, assetId: `asset-${id}`, src: `/api/uploads/asset-${id}`,
      pageNumber: 1, relation: 'direct', required: true, status: 'available', description: '观察对象',
      sourceTitle: '参考教材', evidenceItemIds: ['e1'], knowledgePointIds: ['topic'],
    }));
    expect(scopeCourseTextbookFigures(figures, pages).map((figure) => figure.required)).toEqual([selectImage, false]);

    // Historical paid drafts retain the absence of an explicit selection and
    // their original source obligations; current defaults must not rewrite them.
    const historical = await generateSpokenTeachingBlueprint(input, 'input', author, undefined,
      PREVIOUS_TEXTBOOK_PROGRESSION_SPOKEN_SECTION_POLICY);
    const historicalPages = teachingBlueprintToOutlines(historical, '使用简体中文')
      .filter((page) => page.type === 'slide' && page.generationPurpose === 'knowledge-teaching');
    expect(historicalPages[0]!.teachingBrief!.teachingPlan!.sourceSequenceUses).toBeUndefined();
    expect(scopeSourceSequenceContracts([first], historicalPages)[0]!.required).toBe(true);
    expect(scopeCourseTextbookFigures(figures, historicalPages).every((figure) => figure.required)).toBe(true);
  });

  it('allows canonical cross-knowledge references only for the native contract', () => {
    const page = outline('观察', [{ resourceId: first.resourceId, coverage: 'selected', sourceStepIds: ['book-a-0'] }]);
    page.knowledgePointIds = ['application'];
    expect(hasExplicitNativeSourceSequenceUse(page, first)).toBe(false);
    page.teachingBrief!.pptPlanningVersion = PPT_PAGE_PLANNING_VERSION;
    expect(hasExplicitNativeSourceSequenceUse(page, first)).toBe(true);
    expect(hasExplicitNativeSourceSequenceUse(page, second)).toBe(false);
    page.teachingBrief!.teachingPlan!.sourceSequenceUses = [{ resourceId: first.resourceId,
      coverage: 'selected', sourceStepIds: ['other-source-step'] }];
    expect(hasExplicitNativeSourceSequenceUse(page, first)).toBe(false);
    page.teachingBrief!.teachingPlan!.sourceSequenceUses = [
      { resourceId: first.resourceId, coverage: 'complete' }, { resourceId: first.resourceId, coverage: 'complete' },
    ];
    expect(hasExplicitNativeSourceSequenceUse(page, first)).toBe(false);
    page.teachingBrief!.teachingPlan!.sourceSequenceUses = [{ resourceId: first.resourceId, coverage: 'complete' }];
    expect(hasExplicitNativeSourceSequenceUse(page, first)).toBe(true);
  });

  it('does not impose a textbook contract on a course without textbooks', () => {
    const page = outline('根据观察提出可检验的猜想，并用证据判断。', []);
    expect(scopeSourceSequenceContracts([], [page])).toEqual([]);
    expect(() => assertSourceSequencesInOutlines([page], [])).not.toThrow();
    expect(findSourceContentIssues([{ outline: page, content: content(page.description) }], [])).toEqual([]);
  });

  it('keeps unused complete references intact without adding course duties', () => {
    const page = outline('观察需要区分事实与解释，不把猜想当成已发生的结果。', []);
    const scoped = scopeSourceSequenceContracts([first, second], [page]);
    expect(scoped.every((item) => !item.required)).toBe(true);
    expect(scoped[0]?.orderedSteps).toEqual(first.orderedSteps);
    expect(() => assertSourceSequencesInOutlines([page], [first, second])).not.toThrow();
  });

  it.each([first, second])('accepts either actual source path without forcing the other book', (chosen) => {
    const text = `流程包括${chosen.orderedSteps!.map((step) => step.label).join('→')}。`;
    const page = outline(text, [{ resourceId: chosen.resourceId, coverage: 'complete' }]);
    expect(scopeSourceSequenceContracts([first, second], [page]).filter((item) => item.required)
      .map((item) => item.resourceId)).toEqual([chosen.resourceId]);
    expect(() => assertSourceSequencesInOutlines([page], [first, second])).not.toThrow();
    expect(findSourceContentIssues([{ outline: page, content: content(text) }], [first, second])).toEqual([]);
  });

  it.each([
    ['流程包括观察→验证。', '遗漏教材步骤'],
    ['流程包括猜想→观察→验证。', '步骤顺序'],
    ['流程有两个步骤，包括观察→猜想→验证。', '写成 2 个环节'],
  ])('retains actual chosen source integrity for %s', (text, error) => {
    const page = outline(text, [{ resourceId: first.resourceId, coverage: 'complete' }]);
    expect(() => assertSourceSequencesInOutlines([page], [first, second])).toThrow(error);
    expect(findSourceContentIssues([{ outline: page, content: content(text) }], [first, second])[0]?.detail).toContain(error);
  });

  it('checks selected facts without requiring a whole unused framework', () => {
    const use: SourceSequenceUse = { resourceId: first.resourceId, coverage: 'selected', sourceStepIds: ['book-a-0'] };
    const page = outline('本页选讲其中的观察：记录实际现象，区分事实与解释。', [use]);
    expect(() => assertSourceSequencesInOutlines([page], [first, second])).not.toThrow();
    expect(findSourceContentIssues([{ outline: page, content: content(page.description) }], [first, second])).toEqual([]);
    const lost = content('记录现象，区分事实与解释。');
    expect(findSourceContentIssues([{ outline: page, content: lost }], [first])[0]?.missingCanonicalLabels).toEqual(['观察']);
    expect(findSectionSourceContentIssues([page], [{ outline: page, content: lost }], [first])[0]?.missingCanonicalLabels).toEqual(['观察']);
  });

  it('never treats selected fact metadata as actual explanation or native teaching', () => {
    const page = outline('有相关步骤。', [{ resourceId: first.resourceId, coverage: 'selected', sourceStepIds: ['book-a-0'] }]);
    expect(() => assertSourceSequencesInOutlines([page], [first])).toThrow('遗漏教材步骤');
    expect(findSourceContentIssues([{ outline: page, content: content('有相关步骤。') }], [first])).not.toEqual([]);
  });

  it('keeps original whole-list counts even for selected teaching', () => {
    const page = outline('流程有两个步骤，包括观察→猜想。', [{ resourceId: first.resourceId,
      coverage: 'selected', sourceStepIds: ['book-a-0', 'book-a-1'] }]);
    expect(() => assertSourceSequencesInOutlines([page], [first])).toThrow('写成 2 个环节');
  });

  it('allows an explicit selected diagram while preserving actual step order', () => {
    const page = outline('本页选讲前两个步骤，后续还有验证。', [{ resourceId: first.resourceId,
      coverage: 'selected', sourceStepIds: ['book-a-0', 'book-a-1'] }]);
    page.visualIntent = { representation: 'native-diagram', observationGoal: '辨认选讲步骤的先后', diagram: { topology: 'sequence',
      nodes: [{ id: 'n1', label: '观察' }, { id: 'n2', label: '猜想' }] } };
    page.keyPoints = ['观察→猜想'];
    page.teachingBrief!.teachingPlan!.visibleContent = ['观察→猜想'];
    expect(() => assertSourceSequencesInOutlines([page], [first])).not.toThrow();
    page.visualIntent!.diagram!.nodes.reverse();
    expect(() => assertSourceSequencesInOutlines([page], [first])).toThrow('步骤顺序');
  });

  it('retains the contract of accepted legacy checkpoints', () => {
    const page = outline('流程包括观察→猜想。', []);
    delete page.teachingBrief!.teachingPlan!.sourceSequenceUses;
    expect(() => assertSourceSequencesInOutlines([page], [first])).toThrow('遗漏教材步骤');
  });

  it('merges actual selected source duties during page redistribution without erasing complete duties', () => {
    const pages = [outline('观察', [{ resourceId: first.resourceId, coverage: 'selected', sourceStepIds: ['book-a-0'] }]),
      outline('猜想', [{ resourceId: first.resourceId, coverage: 'selected', sourceStepIds: ['book-a-1'] }])];
    expect(mergeSourceSequenceUses(pages)).toEqual([{ resourceId: first.resourceId, coverage: 'selected',
      sourceStepIds: ['book-a-0', 'book-a-1'] }]);
    pages.push(outline('完整流程', [{ resourceId: first.resourceId, coverage: 'complete' }]));
    expect(mergeSourceSequenceUses(pages)).toEqual([{ resourceId: first.resourceId, coverage: 'complete' }]);
  });

  it('validates real adopted identities for complete and selected use', () => {
    const uses = [{ resourceId: first.resourceId, coverage: 'selected', sourceStepIds: ['book-a-0'] }];
    expect(normalizeSourceSequenceUses(uses, [first], ['topic'])).toEqual({ uses, issues: [] });
    expect(normalizeSourceSequenceUses([{ resourceId: first.resourceId, coverage: 'complete' }], [first], ['topic']).issues).toEqual([]);
  });

  it.each([
    [{ resourceId: 'unknown', coverage: 'complete' }],
    [{ resourceId: first.resourceId, coverage: 'selected', sourceStepIds: [] }],
    [{ resourceId: first.resourceId, coverage: 'selected', sourceStepIds: ['book-b-0'] }],
    [{ resourceId: first.resourceId, coverage: 'selected', sourceStepIds: ['book-a-0', 'book-a-0'] }],
    [{ resourceId: first.resourceId, coverage: 'complete' }, { resourceId: first.resourceId, coverage: 'complete' }],
  ].map((uses) => ({ uses })))('rejects uncheckable or duplicate source use %j', ({ uses }) => {
    const issues = normalizeSourceSequenceUses(uses, [first], ['topic']).issues;
    expect(issues.length).toBeGreaterThan(0);
    expect(issues).not.toContain('sourceSequenceUses 必须为数组');
  });
});
