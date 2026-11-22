import { createHash } from "node:crypto";
import { PROCESS_DIMENSIONS, type EvidenceUse, type PblProcessEvidence, type ProcessLevel, type RawPblProcessReport } from "./process-contract";
import type { ProcessEvidenceSnapshot } from "./process-analysis";

type Dimension = typeof PROCESS_DIMENSIONS[number]["id"];

/** Never reinterpret an old, unclassified audit row as a student's question or decision. */
export function processEvidenceUse(row: PblProcessEvidence): EvidenceUse {
  if (row.actor !== "student" || !row.content.trim()) return "context";
  if (row.use) return row.use;
  if (row.kind === "saved-version") return row.content.startsWith("内容未变化") ? "context" : "work";
  if (row.kind === "artifact" && !row.limitations.some(text => text.includes("未读取文件正文"))) return "work";
  if (row.kind === "quiz") return "answer";
  if (row.kind === "reflection") return "reflection";
  if (row.kind === "learning-dialogue" && row.id.startsWith("message:")) return "question";
  return "context";
}

type ModelRow = Pick<PblProcessEvidence, "id" | "stageKey" | "kind" | "content" | "relatedEvidenceIds"> & { use: EvidenceUse; answerText?: string };

export function processJudgmentRows(snapshot: Pick<ProcessEvidenceSnapshot, "evidence">): ModelRow[] {
  const data = snapshot.evidence.filter(row => processEvidenceUse(row) !== "context");
  const limit = Math.min(3500, Math.floor(60000 / Math.max(1, data.length)));
  const ids = new Set(data.map(row => row.id));
  return data.map(row => ({
    id: row.id, stageKey: row.stageKey, kind: row.kind, use: processEvidenceUse(row),
    content: row.content.slice(0, limit),
    ...(processEvidenceUse(row) === "answer" && row.answerText ? { answerText: row.answerText.slice(0, limit) } : {}),
    relatedEvidenceIds: row.relatedEvidenceIds.filter(id => ids.has(id)).sort(),
  }));
}

export function hasProcessJudgmentEvidence(snapshot: Pick<ProcessEvidenceSnapshot, "evidence">): boolean {
  return snapshot.evidence.some(row => !["context", "reflection", "revision-note"].includes(processEvidenceUse(row)));
}

/** Same fixed-order DTO used in the model prompt and the worker's reuse key. */
export function processJudgmentInput(snapshot: ProcessEvidenceSnapshot) {
  const { name, drivingQuestion, learningObjectives } = snapshot.context;
  return { context: { name, drivingQuestion, learningObjectives }, evidence: processJudgmentRows(snapshot) };
}
export function processJudgmentFingerprint(snapshot: ProcessEvidenceSnapshot) {
  return createHash("sha256").update(JSON.stringify(processJudgmentInput(snapshot))).digest("hex");
}

const notEnough = "所引用的记录不足以支持这个维度的判断。";
export function processLevelAvailable(id: Dimension, snapshot: Pick<ProcessEvidenceSnapshot, "stageKey" | "evidence" | "enabledStageKeys">) {
  // Early project access can produce genuine work even during launch or instruction.
  if (snapshot.stageKey === "launch" && !hasProcessJudgmentEvidence(snapshot)) return false;
  const practical = snapshot.enabledStageKeys?.includes("make") !== false;
  const hasWork = snapshot.evidence.some(e => e.kind === "saved-version" || e.kind === "artifact");
  if (id === "iteration-improvement" && !hasWork && (!practical || snapshot.stageKey === "ai-learning")) return false;
  if (id === "ai-judgment" && (!practical || snapshot.stageKey === "ai-learning")
    && !snapshot.evidence.some(e => ["decision", "reasoned-decision"].includes(processEvidenceUse(e)))) return false;
  return true;
}

type Basis = { evidenceId: string; role: string; quote: string };

/** Require verbatim student work for each higher anchor in the exact excerpt sent to the model. */
export function admissibleLevel(id: Dimension, level: ProcessLevel, refs: ModelRow[], available: boolean, basis: Basis[]): ProcessLevel {
  if (!available) return "not-applicable";
  if (level === "insufficient" || level === "not-applicable") return "insufficient";
  const has = (...uses: EvidenceUse[]) => refs.some(row => uses.includes(row.use));
  const revision = refs.find(row => row.use === "revision" && refs.some(before => row.relatedEvidenceIds.includes(before.id) && ["work", "revision"].includes(before.use)));
  const qualified = id === "knowledge-application" ? has("work", "revision", "answer", "transfer")
    : id === "inquiry-validation" ? has("work", "revision", "answer", "test", "question")
    : id === "iteration-improvement" ? revision : has("decision", "reasoned-decision");
  if (!qualified) return "insufficient";
  if (level === "observed" && id !== "inquiry-validation") return level;
  const chainStart = id === "iteration-improvement" ? revision : id === "ai-judgment" ? refs.find(row => row.use === "reasoned-decision") : undefined;
  const related = new Set<string>();
  if (chainStart) {
    const pending = [chainStart];
    while (pending.length) {
      const row = pending.pop()!;
      if (related.has(row.id)) continue;
      related.add(row.id);
      for (const item of refs) {
        if (!related.has(item.id) && (row.relatedEvidenceIds.includes(item.id) || item.relatedEvidenceIds.includes(row.id))) pending.push(item);
      }
    }
  }
  const distinct = new Set<string>();
  function proof(role: string, ...uses: EvidenceUse[]): boolean {
    return basis.some(item => {
      const row = refs.find(e => e.id === item.evidenceId);
      if (!row || (chainStart && !related.has(row.id)) || item.role !== role || !uses.includes(row.use) || !item.quote.trim() || distinct.has(item.quote)) return false;
      // Quiz text also includes the prompt, references and grading metadata; only the student's own answer is admissible.
      if (!(row.use === "answer" ? row.answerText?.includes(item.quote) : row.content.includes(item.quote))) return false;
      distinct.add(item.quote);
      return true;
    });
  }
  const work: EvidenceUse[] = ["work", "revision", "test", "answer", "transfer"];
  if (level === "observed") return proof("question", ...work, "question") ? level : "insufficient";
  let supported: boolean;
  if (id === "knowledge-application") {
    supported = proof("application", ...work) && (level !== "verified" || proof("transfer", ...work));
  } else if (id === "inquiry-validation") {
    supported = proof("method", ...work) && proof("result", ...work) && (level !== "verified" || proof("correction", ...work));
  } else if (id === "iteration-improvement") {
    supported = proof("trigger", ...work, "revision-note") && proof("change", "revision") && (level !== "verified" || proof("comparison", "revision", "test", "work"));
  } else {
    supported = proof("reason", "reasoned-decision") && (level !== "verified" || (proof("result", ...work) && proof("correction", "reasoned-decision", "revision", "test")));
  }
  return supported ? level : "insufficient";
}

export function blankProcessDimension(dimension: typeof PROCESS_DIMENSIONS[number], available: boolean) {
  const level: ProcessLevel = available ? "insufficient" : "not-applicable";
  const rationale = available ? notEnough : "当前阶段尚未提供观察这一表现的任务机会。";
  return { dimensionId: dimension.id, name: dimension.name, level, score: null, rationale, evidenceIds: [] as string[],
    evidenceGaps: available ? [notEnough] : [], improvements: [] as string[] };
}

function currentReportFields(snapshot: ProcessEvidenceSnapshot, id: string) {
  return { id, stageKey: snapshot.stageKey, snapshotAt: snapshot.snapshotAt, evidenceThrough: snapshot.evidenceThrough,
    fingerprint: snapshot.fingerprint, evidence: snapshot.evidence };
}

export function rebaseProcessReport(report: RawPblProcessReport, snapshot: ProcessEvidenceSnapshot, id: string): RawPblProcessReport {
  return { ...report, ...currentReportFields(snapshot, id), evidenceGaps: [...new Set([...snapshot.gaps, ...report.evidenceGaps])],
    dimensions: report.dimensions.map(d => {
      if (d.level !== "insufficient" && d.level !== "not-applicable") return d;
      const expected = PROCESS_DIMENSIONS.find(spec => spec.id === d.dimensionId);
      if (!expected || (d.level === "not-applicable") === !processLevelAvailable(expected.id, snapshot)) return d;
      return blankProcessDimension(expected, processLevelAvailable(expected.id, snapshot));
    }) };
}

export function projectProcessEvidence(snapshot: ProcessEvidenceSnapshot, id: string, previous?: RawPblProcessReport): RawPblProcessReport {
  const rows = new Map(snapshot.evidence.map(e => [e.id, e]));
  const pending = hasProcessJudgmentEvidence(snapshot);
  const current = currentReportFields(snapshot, id);
  const previousEvidence = new Map(previous?.evidence.map(e => [e.id, e]));
  const dimensions = PROCESS_DIMENSIONS.map(d => {
    const saved = previous?.schemaVersion === 2 && previous.dimensions.find(dim => dim.dimensionId === d.id);
    if (saved && saved.evidenceIds.length && saved.evidenceIds.every(ref => {
      const row = rows.get(ref), original = previousEvidence.get(ref);
      return row && original && row.content === original.content && processEvidenceUse(row) === processEvidenceUse(original);
    })) return saved;
    return blankProcessDimension(d, processLevelAvailable(d.id, snapshot));
  });
  const retained = dimensions.some(d => d.evidenceIds.length > 0);
  return { ...current, schemaVersion: 2, instanceId: snapshot.instanceId, studentId: snapshot.studentId, participationId: snapshot.participationId,
    generatedAt: previous?.generatedAt ?? snapshot.snapshotAt, judgmentThrough: retained ? previous?.judgmentThrough ?? previous?.evidenceThrough ?? null : null,
    pendingJudgment: pending, source: retained ? "llm" : "insufficient-evidence", confidence: retained ? previous!.confidence : "low",
    summary: retained ? "已保留有原始记录支持的上次判断，新材料可供教师核对。" : pending ? "已整理本次学习记录，具体表现待教师核对。" : "当前还没有足以判断学生学习表现的过程证据。",
    evidenceGaps: [...snapshot.gaps], dimensions };
}
