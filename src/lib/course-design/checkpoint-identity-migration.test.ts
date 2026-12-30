import { describe, expect, it, vi } from "vitest";
import type { GenerateInput } from "@/lib/llm/types";
import { KNOWLEDGE_STRUCTURE_COMPATIBLE_POLICY_VERSIONS } from '@/lib/knowledge-structure-generation';
import { fingerprintGenerationValue } from '@/lib/course-generation/page-checkpoints';
import {
  compatibleCourseDesignKnowledgeFingerprints,
  buildKnowledgePlanningCapacity,
  generateDurableCourseDesignKnowledgeStructure,
  migrateCourseDesignCheckpointIdentity,
  recordCourseDesignKnowledgeResponse,
  restoreCourseDesignAttemptCount,
  restoreCourseDesignStageResponse,
} from "./job-runner";

const oldFingerprint = "previous-expanded-source-contract";
const newFingerprint = "current-deduplicated-source-contract";
const modelFingerprint = "same-model-and-output-budget";
const malformedRaw = '{"knowledgePoints":[';

describe("course design checkpoint identity migration", () => {
  it('does not migrate a paid selection-v4 response into the newly pinned budgeted entry policy', () => {
    const input: GenerateInput = { name: '分类', subject: '信息科技', grade: '七年级', hours: 1,
      summary: '保留已确认教学范围', drivingQuestion: '', stages: [] };
    const previousContext = { instructionalDesignPolicy: 'teacher-led-selection-v4' as const,
      teachingCapacity: buildKnowledgePlanningCapacity({ courseHours: 1 }) };
    const previousIdentities = compatibleCourseDesignKnowledgeFingerprints(input, previousContext);
    const context = { ...previousContext, learningEntryPolicy: 'budgeted-concrete-learning-entry-v1' as const };
    const projected = compatibleCourseDesignKnowledgeFingerprints(input, { ...context, authoringProjectionPolicy: 'single-copy-v1' });
    const identities = compatibleCourseDesignKnowledgeFingerprints(input, context,
      { ...context, teachingCapacity: buildKnowledgePlanningCapacity({ courseHours: 1 }, { legacyStageTime: true }) });
    expect(identities.some(identity => projected.includes(identity))).toBe(false);
    expect(identities.some(identity => previousIdentities.includes(identity))).toBe(false);
    const saved = { schemaVersion: 1, status: 'response-complete', inputFingerprint: previousIdentities[0],
      modelFingerprint, rawResponse: '已付费的原选材', attemptsStarted: 1 };
    expect(migrateCourseDesignCheckpointIdentity(saved, identities[0], modelFingerprint, identities)).toBe(saved);
    expect(restoreCourseDesignStageResponse(saved, previousIdentities[0], modelFingerprint)).toBe(saved.rawResponse);
    expect(restoreCourseDesignStageResponse(saved, identities[0], modelFingerprint)).toBeNull();
  });

  it('keeps goal-led design separate from paid v62 scopes without changing their saved response', () => {
    const input: GenerateInput = { name: '分类', subject: '信息科技', grade: '七年级', hours: 2,
      summary: '保留确认范围', drivingQuestion: '', stages: [] };
    const context = { contentSelectionPolicy: 'duration-first-clear-explanation-v1' as const,
      teachingCapacity: buildKnowledgePlanningCapacity({ courseHours: 2 }) };
    const previousContext = { ...context,
      teachingCapacity: buildKnowledgePlanningCapacity({ courseHours: 2 }, { legacyStageTime: true }) };
    const v62Identities = compatibleCourseDesignKnowledgeFingerprints(input, context, previousContext);
    const newContext = { ...context, instructionalDesignPolicy: 'goal-led-reference-grounded-v1' as const };
    const identities = compatibleCourseDesignKnowledgeFingerprints(input, newContext,
      { ...previousContext, instructionalDesignPolicy: newContext.instructionalDesignPolicy });
    expect(identities.some(identity => v62Identities.includes(identity))).toBe(false);
    const saved = { schemaVersion: 1, status: 'response-complete', inputFingerprint: v62Identities[0],
      modelFingerprint, rawResponse: '已付费的 v62 知识规划', attemptsStarted: 1 };
    expect(migrateCourseDesignCheckpointIdentity(saved, identities[0], modelFingerprint, identities)).toBe(saved);
    expect(restoreCourseDesignStageResponse(saved, identities[0], modelFingerprint)).toBeNull();
    expect(restoreCourseDesignStageResponse(saved, v62Identities[0], modelFingerprint)).toBe(saved.rawResponse);
    expect(saved.attemptsStarted).toBe(1);
  });

  it('keeps duration-first selection separate from legacy scopes even across capacity compatibility projections', () => {
    const input: GenerateInput = { name: '分类', subject: '信息科技', grade: '七年级', hours: 2,
      summary: '保留确认范围', drivingQuestion: '', stages: [] };
    const capacity = buildKnowledgePlanningCapacity({ courseHours: 2 });
    const legacyCapacity = buildKnowledgePlanningCapacity({ courseHours: 2 }, { legacyStageTime: true });
    const context = { contentSelectionPolicy: 'duration-first-clear-explanation-v1' as const, teachingCapacity: capacity };
    const identities = compatibleCourseDesignKnowledgeFingerprints(input, context,
      { ...context, teachingCapacity: legacyCapacity });
    const previousIdentities = compatibleCourseDesignKnowledgeFingerprints(input, { teachingCapacity: capacity },
      { teachingCapacity: legacyCapacity });
    expect(identities.some(identity => previousIdentities.includes(identity))).toBe(false);
    const previous = { schemaVersion: 1, status: 'validated', inputFingerprint: previousIdentities[0], modelFingerprint,
      rawResponse: '已经付费的旧知识范围', attemptsStarted: 1 };
    expect(migrateCourseDesignCheckpointIdentity(previous, identities[0], modelFingerprint, identities)).toBe(previous);
    expect(restoreCourseDesignStageResponse(previous, identities[0], modelFingerprint)).toBeNull();
    expect(previous.rawResponse).toBe('已经付费的旧知识范围');
    expect(previous.attemptsStarted).toBe(1);
  });

  it('preserves an authored graph and spent request across the student reserve policy change', () => {
    const input: GenerateInput = { name: '分类', subject: '信息科技', grade: '七年级', hours: 2,
      summary: '保留确认范围', drivingQuestion: '', stages: [] };
    const context = { teachingCapacity: buildKnowledgePlanningCapacity({ courseHours: 2 }) };
    const previousContext = { teachingCapacity: buildKnowledgePlanningCapacity({ courseHours: 2 }, { legacyStageTime: true }) };
    expect(context.teachingCapacity.planningDurationMin).toBe(18);
    expect(previousContext.teachingCapacity.planningDurationMin).toBe(24);
    const oldIdentity = compatibleCourseDesignKnowledgeFingerprints(input, previousContext)[0];
    const identities = compatibleCourseDesignKnowledgeFingerprints(input, context, previousContext);
    const saved = { schemaVersion: 1, modelFingerprint, inputFingerprint: oldIdentity,
      rawResponse: '已保存原稿', attemptsStarted: 1, status: 'response-complete' };
    const migrated = migrateCourseDesignCheckpointIdentity(saved, identities[0], modelFingerprint, identities);
    expect(restoreCourseDesignStageResponse(migrated, identities[0], modelFingerprint)).toBe('已保存原稿');
    expect(restoreCourseDesignAttemptCount(migrated, identities[0], modelFingerprint)).toBe(1);
    expect(compatibleCourseDesignKnowledgeFingerprints({ ...input, grade: '高中' }, context, previousContext)).not.toContain(oldIdentity);
  });

  it('preserves a collaborative graph and spent attempt after correcting the old source label', () => {
    const input: GenerateInput = { name: '蒸发', subject: '科学', grade: '七年级', hours: 0.75,
      summary: '保留教师确认方案指定知识，不把同义表述拆成重复节点', drivingQuestion: '湿布怎样变干？', stages: [] };
    const context = { teachingCapacity: { durationSource: 'collaborative-preparation' as const,
      durationRangeMin: 15, durationRangeMax: 15, planningDurationMin: 15, assessmentReserveMin: 3, explanationAndActivityMin: 12 } };
    const oldInput = { ...input, summary: input.summary.replace('教师确认方案', '资源包') };
    const oldIdentities = compatibleCourseDesignKnowledgeFingerprints(oldInput, context);
    const identities = compatibleCourseDesignKnowledgeFingerprints(input, context);
    const saved = { schemaVersion: 1, status: 'validated', inputFingerprint: oldIdentities[0], modelFingerprint,
      rawResponse: '完整首稿', knowledgePoints: [{ id: 'confirmed-id' }], attemptsStarted: 1 };
    expect(identities).toEqual(expect.arrayContaining(oldIdentities));
    const migrated = migrateCourseDesignCheckpointIdentity(saved, identities[0], modelFingerprint, identities);
    expect(migrated).toEqual({ ...saved, inputFingerprint: identities[0] });
    expect(restoreCourseDesignAttemptCount(migrated, identities[0], modelFingerprint)).toBe(1);
    expect(saved.inputFingerprint).toBe(oldIdentities[0]);
    expect(compatibleCourseDesignKnowledgeFingerprints({ ...input, grade: '高中' }, context)).not.toContain(oldIdentities[0]);
    expect(compatibleCourseDesignKnowledgeFingerprints(input, { teachingCapacity: { ...context.teachingCapacity,
      durationSource: 'resource-package' } })).not.toContain(oldIdentities[0]);
  });

  it.each(['textbook-evidence-mapping-v9-single-authoring', 'textbook-evidence-mapping-v8-complete-source-sequences'])(
    'replays a saved %s knowledge draft without spending another request', async (policyVersion) => {
      const input: GenerateInput = { name: '已保存知识课', subject: '信息科技', grade: '初中', hours: 1,
        summary: '保留已确认知识范围', drivingQuestion: '概念怎样解释现象', learningObjectives: ['解释概念'], stages: [] };
      const context = { teacherRequiredKnowledgePoints: ['概念'] };
      const identities = compatibleCourseDesignKnowledgeFingerprints(input, context);
      const savedFingerprint = fingerprintGenerationValue({ schemaVersion: 3, policyVersion, input, context });
      expect(KNOWLEDGE_STRUCTURE_COMPATIBLE_POLICY_VERSIONS).toContain(policyVersion);
      expect(identities).toContain(savedFingerprint);
      const rawResponse = JSON.stringify({
        knowledgePoints: [{ id: 'saved-kp', name: '概念', description: '完整解释已确认的概念', keyInfo: '原有概括' }],
        knowledgeGraph: { nodes: [{ id: 'saved-kp', instructionalRole: 'lesson' }], edges: [] },
      });
      const previous = recordCourseDesignKnowledgeResponse(undefined, savedFingerprint, modelFingerprint, {
        rawResponse, attempt: 1, status: 'response-complete', issues: [],
      });
      const checkpoint = migrateCourseDesignCheckpointIdentity(previous, identities[0], modelFingerprint, identities);
      const attempt = migrateCourseDesignCheckpointIdentity({ schemaVersion: 1, inputFingerprint: savedFingerprint,
        modelFingerprint, attemptsStarted: 1 }, identities[0], modelFingerprint, identities);
      expect(restoreCourseDesignAttemptCount(attempt, identities[0], modelFingerprint)).toBe(1);
      const aiCall = vi.fn();
      const result = await generateDurableCourseDesignKnowledgeStructure(input, context, {
        inputFingerprint: identities[0], modelFingerprint, storedCheckpoint: checkpoint, aiCall,
        getAttemptsStarted: () => 1, saveCheckpoint: vi.fn(async () => {}), setOutputPhase: vi.fn(async () => {}),
      });
      expect(result.generated.knowledgePoints[0]).toMatchObject({ id: 'saved-kp', keyInfo: '原有概括' });
      expect(result.generated.knowledgePoints[0].authoring).toBeUndefined();
      expect(result.checkpoint?.rawResponse).toBe(rawResponse);
      expect(aiCall).not.toHaveBeenCalled();
      expect(previous?.inputFingerprint).toBe(savedFingerprint);
    },
  );

  it("retains a parseable but explicitly truncated response and refuses replay as a complete response", () => {
    const previous = { schemaVersion: 1, inputFingerprint: oldFingerprint, modelFingerprint,
      status: "response-complete", attemptsStarted: 1, complete: false,
      rawResponse: JSON.stringify({ knowledgePoints: [{ id: "kp", name: "概念" }] }) };
    const migrated = migrateCourseDesignCheckpointIdentity(previous, newFingerprint, modelFingerprint, [oldFingerprint]);
    expect(migrated).toMatchObject({ complete: false, rawResponse: previous.rawResponse, attemptsStarted: 1 });
    expect(() => restoreCourseDesignStageResponse(migrated, newFingerprint, modelFingerprint))
      .toThrow(expect.objectContaining({ code: "LLM_STREAM_INCOMPLETE", isRetryable: false }));
    expect(restoreCourseDesignAttemptCount(migrated, newFingerprint, modelFingerprint)).toBe(1);
  });

  it.each(["response-complete", "invalid-output", "rejected", "validated"])(
    "preserves the %s response, diagnostics, and spent requests across a compatible policy change",
    (status) => {
      const previous = {
        schemaVersion: 1, inputFingerprint: oldFingerprint, modelFingerprint,
        status, rawResponse: malformedRaw, attemptsStarted: 2,
        validationIssues: ["JSON 无法解析"],
        responseHistory: [{ attempt: 2, rawResponse: malformedRaw, status, issues: ["JSON 无法解析"] }],
        acceptedCandidate: { knowledgePoints: [{ id: "preserved-earlier-candidate" }] },
      };
      const migrated = migrateCourseDesignCheckpointIdentity(previous, newFingerprint, modelFingerprint, [oldFingerprint]);

      expect(migrated).toEqual({ ...previous, inputFingerprint: newFingerprint });
      expect(previous.inputFingerprint).toBe(oldFingerprint);
      expect(restoreCourseDesignStageResponse(migrated, newFingerprint, modelFingerprint)).toBe(malformedRaw);
      expect(restoreCourseDesignAttemptCount(migrated, newFingerprint, modelFingerprint)).toBe(2);
    },
  );

  it("migrates a spent request checkpoint even when no response was received", () => {
    const previous = { schemaVersion: 1, inputFingerprint: oldFingerprint, modelFingerprint, attemptsStarted: 1 };
    const migrated = migrateCourseDesignCheckpointIdentity(previous, newFingerprint, modelFingerprint, [oldFingerprint]);
    expect(restoreCourseDesignAttemptCount(migrated, newFingerprint, modelFingerprint)).toBe(1);
    expect(restoreCourseDesignStageResponse(migrated, newFingerprint, modelFingerprint)).toBeNull();
  });

  it.each([
    { name: "a different model", savedModel: "another-model", savedInput: oldFingerprint, schemaVersion: 1 },
    { name: "an incompatible input", savedModel: modelFingerprint, savedInput: "different-source", schemaVersion: 1 },
    { name: "an unknown checkpoint schema", savedModel: modelFingerprint, savedInput: oldFingerprint, schemaVersion: 2 },
  ])("does not migrate $name", ({ savedModel, savedInput, schemaVersion }) => {
    const previous = { schemaVersion, inputFingerprint: savedInput, modelFingerprint: savedModel,
      status: "invalid-output", rawResponse: malformedRaw, attemptsStarted: 2 };
    const migrated = migrateCourseDesignCheckpointIdentity(previous, newFingerprint, modelFingerprint, [oldFingerprint]);
    expect(migrated).toBe(previous);
    expect(restoreCourseDesignAttemptCount(migrated, newFingerprint, modelFingerprint)).toBe(0);
    expect(restoreCourseDesignStageResponse(migrated, newFingerprint, modelFingerprint)).toBeNull();
  });

  it("validates a compatible unmarked legacy draft without another model call", async () => {
    const input: GenerateInput = {
      name: "概念与应用", subject: "信息科技", grade: "初中", hours: 1,
      summary: "理解概念并解释应用", drivingQuestion: "概念如何用于解释实际现象？",
      learningObjectives: ["解释概念"], stages: [],
    };
    const rawResponse = JSON.stringify({
      knowledgePoints: [{ id: "kp", name: "概念", description: "用明确条件解释实际现象" }],
      knowledgeGraph: { nodes: [{ id: "kp", instructionalRole: "lesson" }], edges: [] },
    });
    const previous = recordCourseDesignKnowledgeResponse(undefined, oldFingerprint, modelFingerprint, {
      rawResponse, attempt: 2, status: "response-complete", issues: [],
    });
    const storedCheckpoint = migrateCourseDesignCheckpointIdentity(previous, newFingerprint, modelFingerprint, [oldFingerprint]);
    const aiCall = vi.fn();
    const result = await generateDurableCourseDesignKnowledgeStructure(input, {}, {
      inputFingerprint: newFingerprint, modelFingerprint, storedCheckpoint,
      aiCall, getAttemptsStarted: () => 2, saveCheckpoint: vi.fn(async () => {}),
      setOutputPhase: vi.fn(async () => {}),
    });
    expect(aiCall).not.toHaveBeenCalled();
    expect(result.generated.knowledgePoints[0].id).toBe("kp");
    expect(result.checkpoint?.responseHistory).toEqual([
      { attempt: 2, rawResponse, status: "validated", issues: [] },
    ]);
    expect(result.checkpoint?.inputFingerprint).toBe(newFingerprint);
  });
});
