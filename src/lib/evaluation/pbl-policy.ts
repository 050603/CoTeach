import { z } from "zod";
import { PROCESS_LEVEL_LABELS } from "./process-contract";
import { DEFAULT_PBL_RUBRIC, pblWeightedScore, type ProcessBehaviorLevel, type PblEvaluationAnswers, type PblEvaluationConfig, type PblEvaluationRecord, type PblProcessFact, type PblProcessReport, type PblRubricDimension } from "./pbl-contract";
import { PlatformError } from "@/lib/platform/repository";
import { decodePblTemplate } from "@/lib/platform/pbl-template";
export const pblObject = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const id = z.string().trim().min(1).max(200);
const text = z.string().max(10000);
const score = z.number().min(0).max(100).nullable();
export const rubricSchema = z.array(z.object({ id, name: z.string().trim().min(1).max(200), description: z.string().max(2000), weight: z.number().min(0).max(100) }).strict()).min(1).max(20).refine(v => new Set(v.map(d => d.id)).size === v.length && Math.abs(v.reduce((s,d) => s + d.weight, 0) - 100) < 0.0001, "量规维度不能重复，权重之和须为100");
const configSchema = z.object({ rubric: rubricSchema, peerMode: z.enum(["off", "balanced", "presenters-only", "manual"]), reviewsPerStudent: z.number().int().min(1).max(20), anonymous: z.boolean() }).strict();
const answersSchema = z.object({ dimensionScores: z.record(id, score), comment: text, evidence: text, strengths: text, improvements: text, learning: text, plan: text, finalScore: score, overrideReason: text }).strict();
const version = z.number().int().min(0);
export const pblCommandSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("config"), version, config: configSchema }),
  z.object({ action: z.literal("assign"), pairs: z.array(z.object({ reviewerParticipationId: id, targetParticipationId: id }).strict()).max(10000).optional() }),
  ...(["save", "submit"] as const).map(action => z.object({ action: z.literal(action), source: z.enum(["self", "peer", "teacher"]), participationId: id, assignmentId: id.optional(), version, answers: answersSchema })),
  z.object({ action: z.literal("return"), evaluationId: id, version, reason: z.string().trim().min(1).max(2000) }),
  z.object({ action: z.literal("publish"), participationIds: z.array(id).min(1).max(1000), includeTeacher: z.boolean(), includeProcess: z.boolean(),
    reportId: id.optional(), nextStep: z.string().trim().max(2000).optional() }),
]).and(z.object({ idempotencyKey: z.string().uuid() })).refine(command =>
  command.action !== "publish" || (command.nextStep === undefined && command.reportId === undefined) ||
    (command.participationIds.length === 1 && command.includeProcess && Boolean(command.reportId)),
  "修改建议须指定一名学生和当前过程报告");
export function pblConfig(runtime: unknown, snapshot: unknown): PblEvaluationConfig {
  const saved = pblObject(pblObject(runtime).pblEvaluationConfig);
  const parsed = configSchema.safeParse(saved);
  // Strip the version before schema validation, rather than silently discarding a saved rubric.
  const { version: savedVersion, ...config } = saved;
  const known = parsed.success ? parsed : configSchema.safeParse(config);
  if (known.success) return { ...known.data, version: typeof savedVersion === "number" ? savedVersion : 0 };
  const design = decodePblTemplate(snapshot);
  const dimensions = design?.content?.stagePlan?.evaluationRubric?.dimensions ?? design?.content?.evaluationPlan?.dimensions;
  const rubric = rubricSchema.safeParse(dimensions?.map(d => ({ id: d.id, name: d.name, description: d.description ?? "", weight: d.weight })));
  return { version: 0, rubric: rubric.success ? rubric.data : structuredClone(DEFAULT_PBL_RUBRIC), peerMode: "off", reviewsPerStudent: 2, anonymous: true };
}
export function validatePblAnswers(source: PblEvaluationRecord["source"], answers: PblEvaluationAnswers, rubric: PblRubricDimension[], submit: boolean) {
  const ids = rubric.map(d => d.id);
  if (ids.some(id => !(id in answers.dimensionScores)) || Object.keys(answers.dimensionScores).some(id => !ids.includes(id))) throw new PlatformError("INVALID_INPUT", "请按当前量规填写每个维度；无法观察时选择无法判断", 400);
  if (source !== "teacher" && (answers.finalScore !== null || answers.overrideReason)) throw new PlatformError("FORBIDDEN", "只有教师可确定最终成绩", 403);
  const weighted = pblWeightedScore(rubric, answers.dimensionScores);
  if (answers.finalScore !== null && answers.finalScore !== weighted && !answers.overrideReason.trim()) throw new PlatformError("INVALID_INPUT", "调整最终成绩时请填写理由", 400);
  const required = source === "self" ? [answers.evidence, answers.learning, answers.plan] : source === "peer" ? [answers.strengths, answers.improvements] : [answers.comment];
  if (submit && required.some(v => !v.trim())) throw new PlatformError("INVALID_INPUT", source === "self" ? "请填写作品依据、主要收获和改进计划" : source === "peer" ? "请填写具体优点和改进建议" : "请填写教师评语", 400);
}
/** Deterministic circular assignment includes reviewers without submitted work. */
export function pblAssignmentPairs(reviewers: string[], targets: string[], count: number) {
  const sorted = [...new Set(reviewers)].sort();
  const candidates = [...new Set(targets)].sort();
  const positions = new Map(candidates.map((id, index) => [id, index]));
  return sorted.flatMap((reviewerParticipationId, index) => {
    const own = positions.get(reviewerParticipationId);
    const start = own === undefined ? index : own + 1;
    const available = candidates.length - (own === undefined ? 0 : 1);
    return Array.from({ length: Math.min(count, available) }, (_, offset) => ({
      reviewerParticipationId, targetParticipationId: candidates[(start + offset) % candidates.length],
    }));
  });
}
function observedStages(evidence: Iterable<Record<string, unknown>>): PblProcessFact[] {
  const latest = new Map<string, PblProcessFact>();
  for (const row of evidence) {
    if (typeof row.stageKey !== "string" || !row.stageKey || typeof row.occurredAt !== "string") continue;
    let detail = row.actor === "student" && typeof row.studentExcerpt === "string" ? row.studentExcerpt : "";
    if (row.kind === "launch-context" && !detail) detail = "已记录本次项目选题。";
    if (row.kind === "presentation" && row.actor === "system") detail = "已登记汇报安排，现场表达另由教师观察。";
    if (row.kind === "artifact" && !detail) detail = "已提交作品文件，未读取正文。";
    if (!detail || (latest.get(row.stageKey)?.occurredAt ?? "") > row.occurredAt) continue;
    latest.set(row.stageKey, { id: `stage-${row.stageKey}`, stageKey: row.stageKey, occurredAt: row.occurredAt,
      label: String(row.title ?? "课堂记录"), detail: detail.slice(0, 320), canInformJudgment: false });
  }
  return [...latest.values()].sort((left, right) => left.occurredAt.localeCompare(right.occurredAt));
}
export function pblReportView(raw: unknown, teacherPreview = false): PblProcessReport | null {
  const container = pblObject(raw), report = pblObject(container.report ?? raw);
  if (typeof report.id !== "string" || !Array.isArray(report.dimensions)) return null;
  const modern = report.schemaVersion === 2;
  const frozen = modern && report.projection === "published-process-v2";
  const evidence = new Map((Array.isArray(report.evidence) ? report.evidence : []).map(value => {
    const item = pblObject(value);
    return [item.id, item] as const;
  }));
  const evidenceNumbers = new Map(Array.from(evidence.keys(), (id, index) => [id, index + 1]));
  const dimensions = report.dimensions.map(value => {
    const d = pblObject(value);
    const refs = Array.isArray(d.evidenceIds) ? d.evidenceIds : [];
    const items = frozen && Array.isArray(d.evidence)
      ? d.evidence.map(pblObject)
      : refs.flatMap(id => { const item = evidence.get(id); return item ? [item] : []; });
    const cited = items.flatMap(item => {
      // Old raw snapshots contain grading keys, request logs and internal identifiers.
      // Reconstruct only fields that are suitable for a student on all public read paths.
      if (!frozen && (String(item.id).startsWith("interaction:knowledge-grade:") || item.actor === "ai" || item.actor === "system")) return [];
      let detail: string;
      if (frozen) detail = String(item.detail ?? "");
      else if (modern) {
        if (typeof item.studentExcerpt !== "string" || !item.studentExcerpt.trim()) return [];
        detail = item.studentExcerpt;
      } else if (item.kind === "quiz") {
        detail = "本次课堂小测的个人作答";
      } else if (item.kind === "learning-dialogue" || item.kind === "practice-dialogue") {
        detail = "本人在课堂中的交流记录";
      } else {
        detail = String(item.content ?? item.text ?? item.detail ?? item.summary ?? "");
      }
      const internal = !frozen && (modern || String(item.id).startsWith("interaction:"));
      return [{ id: internal ? `evidence-${evidenceNumbers.get(item.id) ?? 0}` : String(item.id),
        label: String(item.label ?? item.title ?? item.kind ?? "课堂记录"), detail: detail.slice(0, 720),
        ...(typeof item.stageKey === "string" ? { stageKey: item.stageKey } : {}),
        ...(typeof item.occurredAt === "string" ? { occurredAt: item.occurredAt } : {}) }];
    });
    const level = Object.hasOwn(PROCESS_LEVEL_LABELS, String(d.level))
      ? d.level as ProcessBehaviorLevel : "insufficient";
    const guidance = pblObject(d.guidance);
    const gaps = d.evidenceGaps ?? d.gaps;
    return { id: String(d.dimensionId ?? d.id ?? ""), name: String(d.name ?? ""),
      judgment: String(d.rationale ?? d.judgment ?? ""), ...(modern ? { level } : {}),
      ...(modern && teacherPreview && cited.length && typeof guidance.goal === "string" && typeof guidance.question === "string" ?
        { guidance: { goal: guidance.goal, question: guidance.question } } : {}),
      score: !modern && typeof d.score === "number" ? d.score : null, evidence: cited,
      gaps: Array.isArray(gaps) ? gaps.map(String) : [],
      suggestion: Array.isArray(d.improvements) ? d.improvements.join("\n") : String(d.suggestion ?? "") };
  });
  const stageRecords = modern ? frozen ? report.stageRecords : observedStages(evidence.values()) : undefined;
  const suggested = dimensions.find(d => d.suggestion && d.evidence.length) ?? dimensions.find(d => d.suggestion);
  const nextStep = typeof report.nextStep === "string" ? report.nextStep : suggested?.suggestion.split("\n")[0];
  return { id: report.id, ...(modern ? { schemaVersion: 2, ...(nextStep ? { nextStep } : {}) } : {}),
    ...(typeof report.snapshotAt === "string" ? { snapshotAt: report.snapshotAt } : {}),
    ...(modern && (report.judgmentThrough === null || typeof report.judgmentThrough === "string") ? { judgmentThrough: report.judgmentThrough } : {}),
    ...(modern && report.pendingJudgment === true ? { pendingJudgment: true } : {}),
    ...(Array.isArray(stageRecords) && stageRecords.length ? { stageRecords: stageRecords as PblProcessFact[] } : {}),
    ...(frozen && Array.isArray(report.laterFacts) ? { laterFacts: report.laterFacts as PblProcessReport["laterFacts"] } : {}),
    evidenceThrough: typeof report.evidenceThrough === "string" ? report.evidenceThrough : null,
    evidenceGaps: Array.isArray(report.evidenceGaps) ? report.evidenceGaps.map(String) : [],
    ...(report.confidence === "low" || report.confidence === "medium" || report.confidence === "high" ? { confidence: report.confidence } : {}),
    ...(report.source === "llm" || report.source === "insufficient-evidence" ? { source: report.source } : {}),
    generatedAt: String(report.generatedAt ?? ""), summary: String(report.summary ?? ""), dimensions };
}
