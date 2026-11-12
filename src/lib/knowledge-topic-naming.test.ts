import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { buildKnowledgeGraphPrompt } from '@/lib/llm/prompts';
import type { GenerateInput } from '@/lib/llm/types';
import type { AICallFn } from '@/lib/openmaic/generation/pipeline-types';
import { generateKnowledgeStructureOnce, type KnowledgeStructureGenerationContext } from './knowledge-structure-generation';
import { COURSE_GENERATION_POLICY_VERSION, PREVIOUS_CONCISE_TOPIC_GENERATION_POLICY_VERSION, PREVIOUS_PPT_CASE_CONTEXT_GENERATION_POLICY_VERSION,
  usesConciseKnowledgeTopicNamingPolicy } from '@/lib/openmaic/generation/course-generation-policy';
import { deriveKnowledgeTeachingClusters } from '@/lib/classroom/new-system-ai-duration';
import { teachingInteractionCapabilities } from '@/lib/openmaic/generation/interaction-mode-policy';
import { buildSpokenSectionRequest } from '@/lib/course-design/teaching-section-authoring';
import { spokenSectionPolicyForSavedRequest } from '@/lib/course-design/saved-spoken-section-policy';
import { teachingBlueprintInputFingerprint, type TeachingBlueprintInput } from '@/lib/course-design/teaching-blueprint';

const input: GenerateInput = { name: '决策主题', subject: '人工智能', grade: '本科一年级', hours: 1,
  summary: '解释决策的概念、要素与类型', drivingQuestion: '', learningObjectives: ['理解决策的概念与基本要素'], stages: [] };
const sourceContext = { teacherKnowledgePoints: [{ id: 'source-1', name: '决策概念与要素', description: '解释概念与基本要素',
  groupId: 'source-group', groupName: '智能体决策' }] };
const candidate = { authoringContract: 'knowledge-plan-v1', knowledgePoints: [
  { id: 'k1', name: '决策的概念', description: '理解行动选择的含义', masteryBoundary: '说明行动选择',
    objectiveIndexes: [0], level: 'core', groupId: 'section-1', groupName: '决策的概念与要素', sourceKnowledgePointIds: ['source-1'] },
  { id: 'k2', name: '决策的要素', description: '理解目标、状态、行动与反馈', masteryBoundary: '识别给定情境的要素',
    objectiveIndexes: [0], level: 'core', groupId: 'section-1', groupName: '决策的概念与要素', sourceKnowledgePointIds: ['source-1'] },
], knowledgeGraph: { nodes: [], edges: [] } };

describe('knowledge topic names at their first authoring source', () => {
  it('preserves the exact pre60 knowledge prompt bytes', () => {
    const prompt = buildKnowledgeGraphPrompt(input, sourceContext);
    expect(createHash('sha256').update(JSON.stringify(prompt)).digest('hex'))
      .toBe('a033ec80509611173d82da652146d611b176114b3a6372b8d508caa143c2e56f');
    expect(prompt.user).not.toContain('小节命名职责');
  });

  it.each(['standard', 'deep-interaction'] as const)('authors concise knowledge names in the original %s knowledge call and carries them unchanged to timing', async generationMode => {
    const context: KnowledgeStructureGenerationContext = { ...sourceContext,
      teachingCapabilities: teachingInteractionCapabilities({ generationMode, generationPolicyVersion: COURSE_GENERATION_POLICY_VERSION }),
      ...(usesConciseKnowledgeTopicNamingPolicy(COURSE_GENERATION_POLICY_VERSION) ? { sectionNamingPolicy: 'concise-knowledge-topics-v1' as const } : {}) };
    const before = structuredClone(context);
    const author = vi.fn<AICallFn>(async () => JSON.stringify(candidate));
    const result = await generateKnowledgeStructureOnce(input, context, { aiCall: author });
    expect(author).toHaveBeenCalledOnce();
    const prompt = author.mock.calls[0]![1];
    expect(prompt).toContain('groupName 会直接作为时长规划、课程目录和后续小节的名称');
    expect(prompt).toContain('简洁、规范的知识主题名称');
    expect(prompt).toContain('小节名称不用“是什么、为什么、如何、怎样、能否”等设问句式');
    expect(prompt).toContain('教师明确要求保留的精确 name 与严谨术语继续保留');
    expect(prompt).toContain('不机械删除问号，不按固定字数截短');
    expect(deriveKnowledgeTeachingClusters(result.knowledgePoints, result.knowledgeGraph)).toMatchObject([
      { title: '决策的概念与要素', knowledgePointIds: ['k1', 'k2'] },
    ]);
    expect(result.knowledgePoints.map(point => point.name)).toEqual(candidate.knowledgePoints.map(point => point.name));
    expect(context).toEqual(before);
  });

  it('replays a saved59 question title without renaming or repurchasing its knowledge response', async () => {
    const saved = structuredClone(candidate);
    saved.knowledgePoints.forEach(point => { point.groupName = '决策如何把认知转化为行动'; });
    const raw = JSON.stringify(saved), author = vi.fn();
    const result = await generateKnowledgeStructureOnce(input, { ...sourceContext,
      ...(usesConciseKnowledgeTopicNamingPolicy(PREVIOUS_PPT_CASE_CONTEXT_GENERATION_POLICY_VERSION)
        ? { sectionNamingPolicy: 'concise-knowledge-topics-v1' as const } : {}) }, { initialResponse: raw, aiCall: author });
    expect(author).not.toHaveBeenCalled();
    expect(deriveKnowledgeTeachingClusters(result.knowledgePoints)[0]!.title).toBe('决策如何把认知转化为行动');
    expect(JSON.stringify(saved)).toBe(raw);
  });

  it('keeps source31 authoring bytes while separating new60 blueprint identities from saved59', () => {
    const source: TeachingBlueprintInput = { courseTitle: input.name, subject: input.subject, grade: input.grade,
      learningObjectives: input.learningObjectives ?? [], projectContext: '', totalDurationSec: 300, assessmentMode: 'adaptive', generationMode: 'standard',
      generationPolicyVersion: PREVIOUS_PPT_CASE_CONTEXT_GENERATION_POLICY_VERSION,
      knowledgePoints: [{ id: 'k1', name: '决策概念', description: '', level: 'core' }],
      sectionPlans: [{ title: '决策的概念与要素', knowledgePointIds: ['k1'], teachingBudgetSec: 264 }] };
    const fresh: TeachingBlueprintInput = { ...source, generationPolicyVersion: PREVIOUS_CONCISE_TOPIC_GENERATION_POLICY_VERSION };
    // Exercise the durable-request selector used by recovery. The default
    // authoring policy belongs to a new course, not either saved v59/v60 job.
    const savedRequest = buildSpokenSectionRequest(source, 0, [], spokenSectionPolicyForSavedRequest(source));
    const newRequest = buildSpokenSectionRequest(fresh, 0, [], spokenSectionPolicyForSavedRequest(fresh));
    expect(newRequest.authoringPolicy).toBe('source-spoken-section-v31-ppt-case-context-planning');
    expect(newRequest.system).toBe(savedRequest.system);
    expect(newRequest.prompt).toBe(savedRequest.prompt);
    expect(newRequest.fingerprint).toBe(savedRequest.fingerprint);
    expect(teachingBlueprintInputFingerprint(fresh)).not.toBe(teachingBlueprintInputFingerprint(source));
  });
});
