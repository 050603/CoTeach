import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { TeachingBlueprintInput } from './teaching-blueprint';
import { buildSpokenSectionRequest, compileSpokenSection, SPOKEN_SECTION_POLICY, PREVIOUS_VISIBLE_MATERIALS_SPOKEN_SECTION_POLICY, PREVIOUS_SELECTION_SPOKEN_SECTION_POLICY } from './teaching-section-authoring';
import { buildAuthoringExcerptCatalog } from './knowledge-authoring';
import { normalizeTeachingMaterialSelection } from './teaching-material-selection';

// Freeze the source37 request identity: a saved paid/unknown request must remain
// replayable after newer selection policies change their prompts and schemas.
function historicalInput(): TeachingBlueprintInput {
  return {
    courseTitle: '分类', subject: '信息科技', grade: '高中', learningObjectives: ['理解训练与检验'],
    projectContext: '', assessmentMode: 'adaptive', generationMode: 'standard', totalDurationSec: 600,
    knowledgePoints: [
      { id: 'k1', name: '训练', description: '这份上游生成解释不应成为口播依据', level: 'core', evidenceItemIds: ['e1'] },
      { id: 'k2', name: '检验', description: '', level: 'core' },
    ],
    sectionPlans: [
      { title: '训练', knowledgePointIds: ['k1'], teachingBudgetSec: 264 },
      { title: '检验', knowledgePointIds: ['k2'], teachingBudgetSec: 264 },
    ],
    sourceEvidence: {
      schemaVersion: 2, version: 1, fingerprint: 'source-v1', createdAt: '', retrievalMode: 'hybrid',
      selections: [], mappings: [], warnings: [],
      items: [{
        id: 'e1', kind: 'source-block', title: '训练', content: '摘要不能覆盖完整原文',
        source: {
          textbookId: 'book', textbookTitle: '教材', revisionId: 'r1', revisionVersion: 1,
          sectionPath: ['训练'], sourceBlockId: 'b1',
        },
        completeSourceBlocks: [
          { sourceBlockId: 'b1', content: '训练集用于学习模型参数。' },
          { sourceBlockId: 'b2', content: '教材中完整的对应案例。' },
        ],
      }],
    },
  };
}

describe('source37 request byte compatibility', () => {
  it.each([
    ['standard', '416257300d8d090f22492b4cab621b1adae20843f5c191472766e35a3f75a9c4'],
    ['deep-interaction', '37ab31f4b9142d2b352a08166ffc29547162458ad0fabe62743066b6fff8d5d5'],
  ] as const)('preserves the complete %s system, prompt and fingerprint', (generationMode, expectedHash) => {
    expect(PREVIOUS_SELECTION_SPOKEN_SECTION_POLICY).toBe('source-spoken-section-v37-teacher-led-selection');
    const input = { ...historicalInput(), generationMode, generationModelFingerprint: 'paid-authoring-model-identity' };
    const original = structuredClone(input);
    const request = buildSpokenSectionRequest(input, 0, [], PREVIOUS_SELECTION_SPOKEN_SECTION_POLICY);
    const bytes = JSON.stringify({ system: request.system, prompt: request.prompt, fingerprint: request.fingerprint });
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(expectedHash);
    expect(input).toEqual(original);
  });
});

function selectedSequenceInput(kind: 'source' | 'figure') {
  const input = historicalInput(), item = input.sourceEvidence!.items[0]!;
  item.completeSourceBlocks![0]!.content = '训练集用于学习模型参数。检验使用独立数据。';
  const steps = [{ label: '训练与检验', sourceBlockId: 'b1', excerptBlockId: 'b2', excerpt: '教材中完整的对应案例。' }];
  if (kind === 'source') {
    item.sourceSequences = [{ kind: 'ordered-steps', anchorSourceBlockId: 'b1', steps }];
    input.sourceSequences = [{ resourceId: 'source-sequence:b1', knowledgePointIds: ['k1'], required: false,
      orderedSteps: steps, scope: 'knowledge-point', coveragePolicy: 'authored-scope' }];
  } else {
    item.figureSequences = [{ kind: 'ordered-steps', figureId: 'figure', steps }];
    input.textbookFigures = [{ resourceId: 'figure-resource', figureId: 'figure', knowledgePointIds: ['k1'],
      relation: 'direct', required: false, sourceTitle: '原文图示', orderedSteps: steps }];
  }
  const block = buildAuthoringExcerptCatalog(input.sourceEvidence).sourceBlocks.find(candidate => candidate.sourceBlockId === 'b1')!;
  input.knowledgePoints[0]!.teachingSelection = normalizeTeachingMaterialSelection({ schemaVersion: 1,
    purpose: '选择两个完整句段讲清训练与检验', excerptRefs: block.excerpts.map(excerpt => ({
      evidenceItemId: 'e1', sourceBlockId: 'b1', excerptId: excerpt.excerptId,
    })) }, input.sourceEvidence, ['e1']);
  return input;
}

function sequenceResponse(sourceRefs: string[]) {
  return JSON.stringify({ learningObjective: '说明训练与检验', assessmentPlan: { questionTypes: ['single', 'multiple'] },
    interactionDecision: { selected: false, reason: '通过连续讲授解释。' },
    pages: [{ title: '训练与检验', type: 'slide', description: '解释两种数据用途', teachingObjective: '说明用途',
      displayGroups: [{ kind: 'statement', text: '训练用于学习参数，检验采用独立数据。' }],
      segments: [{ id: 'speech', kind: 'concept', text: '训练集用于学习模型参数。检验使用独立数据。',
        knowledgePointIds: ['k1'], sourceRefs }] }] });
}

describe('selected excerpts alongside complete source sequences', () => {
  it.each(([SPOKEN_SECTION_POLICY, PREVIOUS_VISIBLE_MATERIALS_SPOKEN_SECTION_POLICY] as const).flatMap(policy =>
    (['source', 'figure'] as const).map(kind => ({ policy, kind }))))('keeps separate excerpts and exact $kind sequence identity under $policy', ({ policy, kind }) => {
    const input = selectedSequenceInput(kind), request = buildSpokenSectionRequest(input, 0, [], policy);
    expect(request.sourceBlocks).toHaveLength(2);
    expect(request.sourceBlocks.every(block => block.id.includes(':excerpt:') && block.aliases?.length === 0)).toBe(true);
    const before = structuredClone(request);
    const response = sequenceResponse([...request.sourceBlocks.map(block => block.id), 'e1:b1', 'e1:b2']);
    const section = compileSpokenSection(response, input, 0, request);
    const node = section.units[0]!.explanationNodes![0]!;
    expect(node.content).toBe('训练集用于学习模型参数。检验使用独立数据。');
    expect(node.sourceBindings).toEqual(expect.arrayContaining([
      ...request.sourceBlocks.map(block => block.source),
      { evidenceItemId: 'e1', sourceBlockIds: ['b1'], textbookId: 'book', revisionId: 'r1' },
      { evidenceItemId: 'e1', sourceBlockIds: ['b2'], textbookId: 'book', revisionId: 'r1' },
    ]));
    expect(request).toEqual(before);
  });

  it('still rejects different complete texts claiming the same immutable block', () => {
    const input = selectedSequenceInput('source'), request = buildSpokenSectionRequest(input, 0);
    request.sourceBlocks.push(...['original-a', 'original-b'].map((owner, index) => ({
      id: `${owner}:b1`, text: `互相冲突的完整原文${index}`, source: { evidenceItemId: owner,
        sourceBlockIds: ['b1'], textbookId: 'book', revisionId: 'r1' },
    })));
    expect(() => compileSpokenSection(sequenceResponse(['e1:b1']), input, 0, request))
      .toThrow('已采用原文编号对应不同的原文内容：b1');
  });
});

// Captures the shipped v38 request before source39 corrections.
describe('source38 request byte compatibility', () => {
  it.each([['standard', '9c627dbf5f94e40d5e819ebb436cb7055e0da88118eb41127043a05e689076e6'], ['deep-interaction', '8eeb583276d5e2029f8aad517988100af3dc491745895301b978b9f0e07b3c0e']] as const)(
    'preserves the complete %s request', (generationMode, expected) => {
      const request = buildSpokenSectionRequest({ ...historicalInput(), generationMode }, 0, [], PREVIOUS_VISIBLE_MATERIALS_SPOKEN_SECTION_POLICY);
      expect(createHash('sha256').update(JSON.stringify({ system: request.system,
        prompt: request.prompt, fingerprint: request.fingerprint })).digest('hex')).toBe(expected);
    });
});
