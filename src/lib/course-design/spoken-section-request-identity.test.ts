import { describe, expect, it } from 'vitest';
import { fingerprintGenerationValue } from '@/lib/course-generation/page-checkpoints';
import { knowledgeLectureContentBudget } from '@/lib/classroom/knowledge-lecture-budget';
import type { TeachingBlueprintInput } from './teaching-blueprint';
import { buildSpokenSectionRequest } from './teaching-section-authoring';
import { compatibleSpokenSectionRequestFingerprints, spokenSectionRequestFingerprint } from './spoken-section-request-identity';

function input(): TeachingBlueprintInput {
  return { courseTitle: '光线的传播', subject: '物理', grade: '八年级', learningObjectives: ['解释光沿直线传播'],
    projectContext: '', assessmentMode: 'adaptive', generationMode: 'standard', totalDurationSec: 600,
    generationModelFingerprint: 'unchanged-model-and-budgets',
    classroomTimeBudget: knowledgeLectureContentBudget(800),
    knowledgePoints: [{ id: 'light', name: '光的直线传播', description: '', level: 'core' }],
    sectionPlans: [{ title: '传播与观察', knowledgePointIds: ['light'], teachingBudgetSec: 600 }],
    teachingRequirements: { schemaVersion: 1, items: [{ id: 'requirement', kind: 'teacher-directive',
      source: 'teacher', text: '保留现象与成立条件', responsibility: 'instruction', sourceKnowledgePointIds: [] }], conflicts: [] } };
}

function reorderObjects(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reorderObjects);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).reverse().map(([key, entry]) => [key, reorderObjects(entry)]));
}

function legacyFingerprint(request: ReturnType<typeof buildSpokenSectionRequest>, model: string | undefined): string {
  return fingerprintGenerationValue({ policy: request.authoringPolicy, model, system: request.system, prompt: request.prompt });
}

describe('spoken section request identity', () => {
  it('reuses the same request after persistence reorders nested objects without changing the actual prompt', () => {
    const original = input(), persisted = reorderObjects(original) as TeachingBlueprintInput;
    const first = buildSpokenSectionRequest(original, 0), resumed = buildSpokenSectionRequest(persisted, 0);
    expect(first.prompt).not.toBe(resumed.prompt);
    expect(JSON.parse(first.prompt)).toEqual(JSON.parse(resumed.prompt));
    expect(first.system).toBe(resumed.system);
    expect(first.fingerprint).toBe(resumed.fingerprint);
  });

  it('recognizes the exact pre-fix receipt after JSONB reorders only the classroom budget', () => {
    const original = input(), first = buildSpokenSectionRequest(original, 0);
    const oldFingerprint = legacyFingerprint(first, original.generationModelFingerprint);
    const budget = original.classroomTimeBudget!;
    const persisted = { ...original, classroomTimeBudget: {
      contentRatio: budget.contentRatio, policyVersion: budget.policyVersion,
      totalDurationSec: budget.totalDurationSec, contentDurationSec: budget.contentDurationSec,
      studentReserveDurationSec: budget.studentReserveDurationSec,
    } };
    const resumed = buildSpokenSectionRequest(persisted, 0);
    expect(legacyFingerprint(resumed, original.generationModelFingerprint)).not.toBe(oldFingerprint);
    expect(compatibleSpokenSectionRequestFingerprints(resumed, original.generationModelFingerprint)).toContain(oldFingerprint);
    expect(compatibleSpokenSectionRequestFingerprints(resumed, original.generationModelFingerprint)).toContain(resumed.fingerprint);
  });

  it.each([
    ['source content', (value: Record<string, unknown>) => { value.sourceBlocks = [{ id: 'new-passage', text: '已修改原文' }]; }],
    ['duration', (value: Record<string, unknown>) => { (value.classroomTimeBudget as Record<string, unknown>).contentDurationSec = 500; }],
    ['teacher requirement', (value: Record<string, unknown>) => { value.teacherBrief = '修改后的教学要求'; }],
    ['section order', (value: Record<string, unknown>) => { value.priorKnowledge = ['第二节', '第一节']; }],
  ] as const)('rejects changed %s for both semantic and legacy receipts', (_label, change) => {
    const source = input(), request = buildSpokenSectionRequest(source, 0), prompt = JSON.parse(request.prompt);
    change(prompt);
    const changed = { ...request, prompt: JSON.stringify(prompt) };
    const identities = compatibleSpokenSectionRequestFingerprints(changed, source.generationModelFingerprint);
    expect(identities).not.toContain(request.fingerprint);
    expect(identities).not.toContain(legacyFingerprint(request, source.generationModelFingerprint));
  });

  it('retains array order, model configuration, system instructions and authoring policy as strict identity', () => {
    const request = { authoringPolicy: 'saved-policy', system: 'original-system', prompt: '{"steps":["first","second"]}' };
    const saved = spokenSectionRequestFingerprint(request, 'original-model');
    for (const [changed, model] of [
      [{ ...request, prompt: '{"steps":["second","first"]}' }, 'original-model'],
      [{ ...request, system: 'new-system' }, 'original-model'],
      [{ ...request, authoringPolicy: 'new-policy' }, 'original-model'],
      [request, 'new-model'],
    ] as const) {
      expect(compatibleSpokenSectionRequestFingerprints(changed, model)).not.toContain(saved);
    }
  });
});
