export const PROCESS_DIMENSIONS = [
  { id: "knowledge-application", name: "知识理解与应用", anchors: ["说明所学概念", "在本任务中运用概念并说明依据", "迁移到新情境或说明适用局限"] },
  { id: "inquiry-validation", name: "问题分析与求证", anchors: ["指出可检验的问题", "使用数据或测试检验自己的解释", "根据检验结果修正解释"] },
  { id: "iteration-improvement", name: "迭代与改进", anchors: ["对同一任务作出实质修改", "能指出修改所针对的问题或反馈", "通过复测或前后对照说明修改效果"] },
  { id: "ai-judgment", name: "AI 协作与自主判断", anchors: ["对一项具体 AI 建议作出取舍", "依据任务要求解释取舍理由", "核验建议的实际结果并作出调整"] },
] as const;

export const PROCESS_LEVEL_LABELS = {
  observed: "已观察到表现",
  explained: "能说明或运用",
  verified: "能核验或迁移",
  insufficient: "证据不足",
  "not-applicable": "本阶段不适用",
} as const;
export type ProcessLevel = keyof typeof PROCESS_LEVEL_LABELS;
export type EvidenceUse = "context" | "test" | "transfer" | "answer" | "work" | "revision" | "question" | "decision" | "reasoned-decision" | "reflection" | "revision-note";

export type PblProcessEvidence = {
  id: string;
  kind: "launch-context" | "quiz" | "learning-dialogue" | "practice-dialogue" | "saved-version" | "artifact" | "presentation" | "reflection";
  stageKey: string;
  occurredAt: string;
  title: string;
  actor: "student" | "ai" | "system";
  content: string;
  /** Assigned by the server after verifying ownership, source and purpose. */
  use?: EvidenceUse;
  studentExcerpt?: string;
  /** Authored answer only, for matching citations without matching the prompt or reference answer. */
  answerText?: string;
  /** Only server-verified associations belong here. Temporal proximity is not causation. */
  relatedEvidenceIds: string[];
  limitations: string[];
};

export type RawPblProcessReport = {
  schemaVersion: 1 | 2;
  judgmentThrough?: string | null;
  pendingJudgment?: boolean;
  id: string;
  instanceId: string;
  participationId: string;
  studentId: string;
  stageKey: string;
  generatedAt: string;
  snapshotAt: string;
  evidenceThrough: string | null;
  fingerprint: string;
  summary: string;
  dimensions: Array<{
    dimensionId: string;
    name: string;
    score: number | null;
    level?: ProcessLevel;
    guidance?: { goal: string; question: string };
    rationale: string;
    evidenceIds: string[];
    evidenceGaps: string[];
    improvements: string[];
  }>;
  evidence: PblProcessEvidence[];
  evidenceGaps: string[];
  confidence: "low" | "medium" | "high";
  source: "llm" | "insufficient-evidence";
};

export type ProcessEvaluationSnapshot = {
  reports: RawPblProcessReport[];
  jobs: Array<{ id: string; participationId: string; status: string; error?: string; updatedAt: string }>;
  participants: Array<{ participationId: string; studentId: string; name: string }>;
};
