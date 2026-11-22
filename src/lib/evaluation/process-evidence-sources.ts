import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";
import { parseCodeArtifact } from "@/lib/ai-collaboration/code-artifact";
import type { AiInteractionEvent, KnowledgeLectureAttempt, KnowledgeLectureQuestionReview } from "@/lib/session/types";
import { firstKnowledgeLectureQuestions, isValidKnowledgeLectureQuestionGrade } from "@/lib/knowledge-lecture";
import type { EvidenceUse, PblProcessEvidence } from "./process-contract";

export const processObject = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
export function plain(value: unknown, limit = 3500): string {
  const text = typeof value === "string" ? value : value == null ? "" : JSON.stringify(value);
  if (!/<\/?[a-z][a-z0-9:-]*(?:\s[^>]*|\/?)>/i.test(text)) return text.replace(/\s+/g, " ").trim().slice(0, limit);
  return text.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "").replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim().slice(0, limit);
}

/** Compare what the student could read. Preserve code whitespace, operators and filenames. */
export function visibleWorkContent(raw: string, type: unknown): string {
  if (type === "code") {
    const artifact = parseCodeArtifact(raw);
    return artifact ? [...artifact.files].sort((a, b) => a.path.localeCompare(b.path)).map(file => `${file.path}\n${file.content.replaceAll("\r\n", "\n")}`).join("\n") : raw;
  }
  if (!/<(?:article|p|div|span|section|table|ul|ol|h[1-6]|pre|body|figure|html|br|strong|em)\b/i.test(raw)) return raw.trim();
  function read(node: DefaultTreeAdapterTypes.ChildNode): string {
    if (node.nodeName === "#text" && "value" in node) return node.value;
    if (!("tagName" in node) || ["script", "style", "template", "noscript"].includes(node.tagName)) return "";
    const content = node.childNodes.map(read).join("");
    return ["article", "p", "div", "section", "li", "h1", "h2", "h3", "h4", "h5", "h6", "td", "th", "br", "pre"].includes(node.tagName) ? ` ${content} ` : content;
  }
  const body = parseFragment(raw).childNodes.map(read).join("");
  return type === "CODE_ARCHIVE" ? body.trim() : body.replace(/\s+/g, " ").trim();
}

const DECISION_LABELS: Record<string, string> = { adopted: "采用", rejected: "不采用", revision: "修改", modified: "修改", undo: "撤销" };
const PRACTICE_SOURCES = ["sidebar", "selection", "proactive-comment"];
export const processInteractionSources = (learning: boolean) => learning ? ["knowledge-tutor"] : PRACTICE_SOURCES;
export function processInteractionEvidence(row: AiInteractionEvent, suggestionTitle?: string): PblProcessEvidence | undefined {
  const payload = processObject(row.payload), learning = row.stageKey === "ai-learning";
  if (row.actorRole !== "student" || !processInteractionSources(learning).includes(row.source)
    || payload.visibility === "teacher-only" || payload.initial === true || payload.contentReferenceMissing === true) return;
  const kind = learning ? "learning-dialogue" : "practice-dialogue";
  const decision = (row.eventType === "decision" || row.eventType === "undo")
    && (typeof payload.contributionId === "string" || typeof payload.sourceRequestId === "string")
    && Object.hasOwn(DECISION_LABELS, String(payload.decision));
  if (!decision && !["message", "student_message", "request"].includes(row.eventType)) return;
  const content = plain(row.content);
  if (!content) return;
  const target = suggestionTitle || /^(?:接受|拒绝|撤销) AI 代码修改[：:]\s*(.+)/.exec(content)?.[1];
  const choice = decision && target ? `针对“${plain(target, 120)}”，选择${DECISION_LABELS[String(payload.decision)]}。` : undefined;
  return { id: `interaction:${row.id}`, kind, stageKey: row.stageKey, occurredAt: row.createdAt, actor: "student",
    use: decision ? (choice ? "decision" : "context") : "question", title: decision ? "AI 建议操作记录" : learning ? "学生学习追问" : "学生实践提问",
    content: choice || content, studentExcerpt: decision ? choice : "本人在学习中提出了问题。",
    relatedEvidenceIds: [], limitations: decision ? ["只记录了操作选择，尚不能确定学生的取舍理由或修改效果"] : ["提问只能说明学生提出了问题，不能单独证明掌握或改进"] };
}

type Event = { id: string; createdAt: Date; payload: unknown };
const answerPresent = (value: unknown) => typeof value === "string" ? !!value.trim() : Array.isArray(value) && value.some(v => typeof v === "string" && !!v.trim());
export function ownedDecision(event: Event, courseId: string, studentId: string) {
  const item = processObject(processObject(processObject(processObject(event.payload).action).payload).decision);
  if (item.courseId !== courseId || item.studentId !== studentId || typeof item.contributionId !== "string" || typeof item.id !== "string"
    || (item.stageKey !== "make" && item.stageKey !== "ai-learning") || typeof item.decision !== "string" || !Object.hasOwn(DECISION_LABELS, item.decision)) return;
  return { id: item.id, contributionId: item.contributionId, stageKey: item.stageKey, decision: item.decision };
}
export function formalDecisionEvidence(event: Event, decision: NonNullable<ReturnType<typeof ownedDecision>>, title: string): PblProcessEvidence {
  const content = `针对“${plain(title, 120)}”，选择${DECISION_LABELS[decision.decision]}。`;
  // RECORD_STUDENT_AI_DECISION.reason may be populated by the editor template.
  // Only a separately submitted student explanation can support the next anchor.
  return { id: `decision:${event.id}`, kind: "practice-dialogue", stageKey: decision.stageKey, occurredAt: event.createdAt.toISOString(), actor: "student",
    title: "对具体 AI 建议的取舍", use: "decision", content, studentExcerpt: content,
    relatedEvidenceIds: [], limitations: ["操作记录能确认取舍，需要学生说明才能判断理由"] };
}

function validAttempt(raw: unknown): raw is KnowledgeLectureAttempt {
  const v = processObject(raw);
  return typeof v.id === "string" && typeof v.quizOutlineId === "string" && typeof v.submittedAt === "string" && Number.isFinite(Date.parse(v.submittedAt))
    && Array.isArray(v.questions) && v.questions.length > 0 && v.questions.every(q => {
      const question = processObject(q);
      return typeof question.questionId === "string" && typeof question.prompt === "string";
    });
}

function readableQuizAnswer(q: KnowledgeLectureQuestionReview): string | null {
  const raw = q.rawAnswer ?? q.answer;
  const options = Array.isArray(q.options) ? q.options : [];
  const composite = q.questionType === "matching" || q.questionType === "multiple";
  const parts = Array.isArray(raw) ? raw : typeof raw === "string" ? (composite ? raw.split("、") : [raw]) : [];
  const labels: string[] = [];
  for (const part of parts) {
    if (typeof part !== "string" || !part.trim()) return null;
    if (q.questionType === "matching") {
      const pair = /^L(\d+):R(\d+)$/.exec(part);
      const left = pair && q.matchingOptions?.left?.[Number(pair[1]) - 1], right = pair && q.matchingOptions?.right?.[Number(pair[2]) - 1];
      if (typeof left !== "string" || typeof right !== "string") return null;
      labels.push(`${left} → ${right}`);
    } else if (options.length) {
      const option = options.find(o => o?.value === part);
      if (!option || typeof option.label !== "string") return null;
      labels.push(option.label);
    } else {
      labels.push(part);
    }
  }
  return labels.join("；") || null;
}

/** An as-of grade comes from the immutable grading event, never a later workspace update. */
export function quizProcessEvidence(events: Event[], progress: Record<string, unknown>, classroomId: unknown, snapshotAt: string, workspaceUpdatedAt?: Date): PblProcessEvidence[] {
  const byAttempt = new Map<string, KnowledgeLectureAttempt>();
  for (const event of events) {
    const data = processObject(event.payload);
    if (event.createdAt.getTime() > Date.parse(snapshotAt) || (classroomId && data.classroomId !== classroomId) || !validAttempt(data.attempt)) continue;
    byAttempt.set(data.attempt.id, data.attempt); // oldest to newest
  }
  if (!classroomId || progress.classroomId === classroomId) {
    for (const attempt of Array.isArray(progress.knowledgeLectureAttempts) ? progress.knowledgeLectureAttempts : []) {
      if (!validAttempt(attempt) || byAttempt.has(attempt.id)) continue;
      // A legacy answer is immutable. Later changes to its grade are undated.
      const legacy = workspaceUpdatedAt && workspaceUpdatedAt.toISOString() > snapshotAt ? { ...attempt, gradingSource: "legacy-unverified" as const } : attempt;
      byAttempt.set(attempt.id, legacy);
    }
  }
  const byOutline = new Map<string, KnowledgeLectureAttempt>();
  for (const attempt of [...byAttempt.values()].sort((a, b) => Date.parse(a.submittedAt) - Date.parse(b.submittedAt))) {
    if (Date.parse(attempt.submittedAt) <= Date.parse(snapshotAt) && !byOutline.has(attempt.quizOutlineId)) byOutline.set(attempt.quizOutlineId, attempt);
  }
  return [...byOutline.values()].flatMap(attempt => {
    return firstKnowledgeLectureQuestions(attempt).flatMap((q, index): PblProcessEvidence[] => {
      if (!q.prompt.trim() || !answerPresent(q.rawAnswer ?? q.answer)) return [];
      const answer = readableQuizAnswer(q);
      const prompt = plain(q.prompt, 1200);
      const grade = attempt.gradingSource === "server" && isValidKnowledgeLectureQuestionGrade(q) ? { earned: q.earned, points: q.points } : null;
      return [{ id: `quiz:${encodeURIComponent(attempt.id)}:${encodeURIComponent(q.questionId)}`, kind: "quiz", use: answer ? "answer" : "context", stageKey: "ai-learning", occurredAt: attempt.submittedAt,
        title: `章节小测 · 第 ${index + 1} 题`, actor: "student", content: JSON.stringify({ prompt, studentAnswer: answer, serverGrading: grade }),
        answerText: answer ? plain(answer, 1500) : undefined, studentExcerpt: answer ? `题目：${prompt.slice(0, 100)}\n我的作答：${plain(answer, 160)}` : undefined,
        relatedEvidenceIds: [], limitations: [...(!answer ? ["原答卷缺少可核验的选项标签"] : []), ...(!grade ? ["此题评分未核验"] : [])] }];
    });
  });
}

const structured = {
  "knowledge-transfer": ["知识迁移说明", "transfer", ["concept", "ownExplanation", "projectConstraint", "application"]],
  "transfer-response": ["迁移应用回答", "transfer", ["scenario", "response", "rationale"]],
  "test-result": ["学生记录的测试结果", "test", ["method", "target", "observation", "result", "limitation"]],
  "presentation-claim": ["学生提交的汇报主张", "work", ["claim", "evidenceSummary", "limitation"]],
  "defense-response": ["学生提交的答辩回应", "work", ["question", "response"]],
  "reflection-chain": ["学生提交的反思", "reflection", ["choice", "action", "result", "learning"]],
  "ai-decision": ["学生说明的 AI 取舍", "reasoned-decision", ["decision", "reason"]],
} as const satisfies Record<string, readonly [string, EvidenceUse, readonly string[]]>;
export function structuredProcessEvidence(events: Event[], courseId: string, studentId: string): PblProcessEvidence[] {
  const latest = new Map<string, Event>();
  for (const event of events) {
    const action = processObject(processObject(event.payload).action);
    const material = processObject(processObject(action.payload).evidence);
    if (typeof material.id === "string" && material.courseId === courseId && material.studentId === studentId && material.source === "student") latest.set(material.id, event);
  }
  const rows: { key: string; row: PblProcessEvidence; links: unknown[] }[] = [];
  for (const [key, event] of latest) {
    const material = processObject(processObject(processObject(processObject(event.payload).action).payload).evidence);
    if (material.status !== "submitted" || typeof material.stageKey !== "string" || !["launch", "ai-learning", "make", "showcase", "reflection"].includes(material.stageKey) || typeof material.kind !== "string" || !Object.hasOwn(structured, material.kind)) continue;
    const [title, use, fields] = structured[material.kind as keyof typeof structured];
    const payload = processObject(material.payload);
    const parts = fields.flatMap(field => typeof payload[field] === "string" && payload[field].trim() ? [`${field}: ${plain(payload[field], 800)}`] : []);
    if (!parts.length || (use === "reasoned-decision" && (!payload.contributionId || !plain(payload.reason) || !["adopted", "rejected", "revision", "modified", "adapted"].includes(String(payload.decision))))
      || (use === "test" && (!plain(payload.observation) || !plain(payload.result)))) continue;
    const kind = material.stageKey === "showcase" ? "presentation" : use === "reasoned-decision" ? "practice-dialogue" : "reflection";
    rows.push({ key, links: Array.isArray(material.evidenceRefs) ? material.evidenceRefs : [],
      row: { id: `record:${event.id}`, kind, use, stageKey: material.stageKey, occurredAt: event.createdAt.toISOString(),
        title, actor: "student", content: parts.join("\n"), studentExcerpt: plain(payload.response || payload.claim || payload.observation || payload.reason || payload.ownExplanation || payload.learning, 160) || undefined,
        relatedEvidenceIds: [], limitations: ["学生提交的书面记录，结果与理由需结合原作或测试核对"] } });
  }
  const ids = new Map(rows.map(r => [r.key, r.row.id]));
  return rows.map(({ row, links }) => ({ ...row, relatedEvidenceIds: links.flatMap(ref => typeof ref === "string" && ids.has(ref) && ids.get(ref) !== row.id ? [ids.get(ref)!] : []) }));
}
