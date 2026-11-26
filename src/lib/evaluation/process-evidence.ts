import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import { readEvaluationTemplate } from "./evaluation-template";
import { evaluationStageKeys } from "./evaluation-stage";
import { plain, processObject, processInteractionEvidence, processInteractionSources, quizProcessEvidence, structuredProcessEvidence, visibleWorkContent, ownedDecision, formalDecisionEvidence } from "./process-evidence-sources";
export { processObject } from "./process-evidence-sources";
import type { PblProcessEvidence } from "./process-contract";
import { processEvidenceUse } from "./process-judgment";
import { listAiInteractionEvents } from "@/lib/ai-collaboration/audit-read";

export const processHash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const byTime = (a: PblProcessEvidence, b: PblProcessEvidence) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id);

function sampleTimeline(rows: PblProcessEvidence[], limit: number) {
  if (!limit) return [];
  if (rows.length <= limit) return rows;
  if (limit === 1) return rows.slice(-1);
  const selected = new Set<PblProcessEvidence>([rows[0], rows.at(-1)!]);
  const byId = new Map(rows.map(row => [row.id, row]));
  function addBaseline(row: PblProcessEvidence) {
    if (row.use !== "revision" || selected.size >= limit) return;
    const before = row.relatedEvidenceIds.map(id => byId.get(id)).find(Boolean);
    if (before) selected.add(before);
  }
  addBaseline(rows.at(-1)!);
  for (let i = 1; i < limit - 1 && selected.size < limit; i++) {
    const row = rows[Math.round(i * (rows.length - 1) / (limit - 1))];
    addBaseline(row);
    if (selected.size < limit) selected.add(row);
  }
  return [...selected];
}

/** A new attendance or duplicate receipt must never displace usable work from the model window. */
export function selectProcessEvidence(evidence: PblProcessEvidence[], perKind = 24): PblProcessEvidence[] {
  const byKind = new Map<string, PblProcessEvidence[]>();
  for (const item of evidence) {
    const rows = byKind.get(item.kind) ?? []; rows.push(item); byKind.set(item.kind, rows);
  }
  return [...byKind.values()].flatMap(rows => {
    const sorted = rows.sort(byTime);
    if (sorted.length <= perKind) return sorted;
    const performances = sorted.filter(row => processEvidenceUse(row) !== "context");
    const selected = sampleTimeline(performances, perKind);
    if (selected.length < perKind) selected.push(...sampleTimeline(sorted.filter(row => processEvidenceUse(row) === "context"), perKind - selected.length));
    return selected.map(row => ({ ...row, limitations: [...row.limitations, `本类共 ${sorted.length} 条记录，本报告按时间抽取 ${selected.length} 条`] }));
  }).sort(byTime);
}

export function processVersionChange(before: string, after: string, limit = 1600): string {
  if (before === after) return "内容未变化；保存次数不代表迭代。";
  let start = 0; while (start < before.length && start < after.length && before[start] === after[start]) start++;
  let end = 0; while (end < before.length - start && end < after.length - start && before[before.length - end - 1] === after[after.length - end - 1]) end++;
  const context = Math.min(100, Math.floor(limit / 4));
  const excerpt = (value: string) => value.slice(Math.max(0, start - context), value.length - end + context).slice(0, limit);
  return `修改前：${excerpt(before)}\n修改后：${excerpt(after)}`;
}

export async function readProcessEvidence(participationId: string, checkpoint?: { at: string; stageKey: string }) {
  const snapshotAt = checkpoint?.at ?? new Date().toISOString();
  const through = checkpoint ? new Date(checkpoint.at) : undefined;
  const createdBeforeCheckpoint = through ? { createdAt: { lte: through } } : {};
  const participation = await prisma.classroomParticipation.findUnique({ where: { id: participationId }, select: {
    instanceId: true,
    enrollment: { select: { userId: true, offeringId: true } },
    instance: { select: { templateVersionId: true, runtimeConfig: true } },
  } });
  if (!participation) throw new Error("PROCESS_PARTICIPATION_NOT_FOUND");
  const studentId = participation.enrollment.userId;
  const scope = { participationId, classroomInstanceId: participation.instanceId, actorId: studentId, ...createdBeforeCheckpoint };
  const template = await readEvaluationTemplate(prisma, participation.instance.templateVersionId);
  const design = processObject(processObject(template).design);
  const classroomId = design.aiLearningClassroomId || processObject(design.content)._openmaicClassroomId;
  const [workspace, messages, interactions, learningInteractions, saves, artifacts, showcases, reflections, selfEvaluations, submissions, quizEvents, topics, materials, decisionEvents] = await Promise.all([
    prisma.studentProjectWorkspace.findUnique({ where: { participationId }, select: { projectState: true, updatedAt: true } }),
    prisma.aiMessage.findMany({ where: { ...createdBeforeCheckpoint, role: "user", conversation: { participationId, userId: studentId, metadata: { path: ["feature"], equals: "lecture-chat" } } }, include: { conversation: { select: { title: true } } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 201 }),
    listAiInteractionEvents({ courseId: participation.instanceId, studentId, stageKey: "make", limit: 300, through, evidenceSources: processInteractionSources(false) }),
    listAiInteractionEvents({ courseId: participation.instanceId, studentId, stageKey: "ai-learning", limit: 300, through, evidenceSources: processInteractionSources(true) }),
    prisma.domainEvent.findMany({ where: { participationId, classroomInstanceId: participation.instanceId, actorId: studentId,
      ...createdBeforeCheckpoint, eventType: "COURSE_ACTION", payload: { path: ["action", "type"], equals: "UPSERT_SUBMISSION" } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 151 }),
    prisma.artifactVersion.findMany({ where: { artifact: { participationId }, status: "SUBMITTED",
      ...(through ? { OR: [{ submittedAt: { lte: through } }, { submittedAt: null, ...createdBeforeCheckpoint }] } : {}) }, include: { artifact: { select: { title: true, type: true } } }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 51 }),
    prisma.showcasePresentation.findMany({ where: { participationId, ...createdBeforeCheckpoint }, orderBy: { createdAt: "asc" }, take: 30 }),
    prisma.reflection.findMany({ where: { participationId, authorId: studentId, ...createdBeforeCheckpoint }, orderBy: { createdAt: "desc" }, take: 20 }),
    prisma.evaluation.findMany({ where: { participationId, evaluatorId: studentId, ...createdBeforeCheckpoint, type: "PBL_SELF", result: { path: ["status"], equals: "submitted" } }, orderBy: { createdAt: "desc" }, take: 20 }),
    prisma.domainEvent.findMany({ where: { participationId, actorId: studentId, classroomInstanceId: participation.instanceId,
      eventType: { in: ["document_version_submitted", "code_version_submitted", "file_artifact_submitted"] },
      ...(through ? { OR: [createdBeforeCheckpoint, { payload: { path: ["submittedAt"], lte: snapshotAt } }] } : {}),
    }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 50 }),
    prisma.domainEvent.findMany({ where: { ...scope, eventType: { in: ["KNOWLEDGE_QUIZ_SUBMITTED", "KNOWLEDGE_QUIZ_GRADED"] },
      ...(typeof classroomId === "string" && classroomId ? { payload: { path: ["classroomId"], equals: classroomId } } : {}) },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 300, select: { id: true, createdAt: true, payload: true } }),
    prisma.domainEvent.findMany({ where: { ...scope, eventType: "COURSE_ACTION", payload: { path: ["action", "type"], equals: "SET_GROUP_TOPIC" } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1, select: { id: true, createdAt: true, payload: true } }),
    prisma.domainEvent.findMany({ where: { ...scope, eventType: "COURSE_ACTION", payload: { path: ["action", "type"], equals: "UPSERT_LEARNING_EVIDENCE" } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 160, select: { id: true, createdAt: true, payload: true } }),
    prisma.domainEvent.findMany({ where: { ...scope, eventType: "COURSE_ACTION", payload: { path: ["action", "type"], equals: "RECORD_STUDENT_AI_DECISION" } },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 100, select: { id: true, createdAt: true, payload: true } }),
  ]);
  const evidence: PblProcessEvidence[] = [];
  const progress = processObject(processObject(workspace?.projectState).aiLearningProgress);
  evidence.push(...quizProcessEvidence(quizEvents.reverse(), progress, classroomId, snapshotAt, workspace?.updatedAt));
  evidence.push(...structuredProcessEvidence(materials.reverse(), participation.instanceId, studentId));
  for (const row of topics) {
    const payload = processObject(processObject(processObject(row.payload).action).payload);
    const topic = plain(processObject(payload.patch).topic, 300);
    if (topic) evidence.push({ id: `topic:${row.id}`, stageKey: "launch", kind: "launch-context", actor: "student", use: "context",
      occurredAt: row.createdAt.toISOString(), title: "选择项目主题", content: topic, studentExcerpt: topic, relatedEvidenceIds: [], limitations: ["选择主题只记录学习情境"] });
  }
  for (const row of messages.slice(0, 200)) {
    const content = plain(row.content);
    if (content) evidence.push({ id: `message:${row.id}`, kind: "learning-dialogue", stageKey: "ai-learning", occurredAt: row.createdAt.toISOString(),
      title: "学生学习提问", actor: "student", use: "question", content, studentExcerpt: "本人在学习中提出了问题。", relatedEvidenceIds: [], limitations: ["提问只能表明提出了问题"] });
  }
  const decisions = decisionEvents.reverse().flatMap(row => {
    const decision = ownedDecision(row, participation.instanceId, studentId);
    return decision ? [{ row, decision }] : [];
  });
  const contributionIds = [...new Set([...decisions.map(x => x.decision.contributionId), ...interactions.events.flatMap(row =>
    typeof row.payload?.contributionId === "string" ? [row.payload.contributionId] : [])])];
  const proposalTitles = contributionIds.length ? await prisma.$queryRaw<Array<{ id: string; stage: string; title: string }>>`
    SELECT DISTINCT ON (c->>'id') c->>'id' AS id, c->>'stageKey' AS stage, left(c->>'proposedChange', 160) AS title
    FROM "DomainEvent" ev CROSS JOIN LATERAL (SELECT ev.payload#>'{action,payload,contribution}' AS c) item
    WHERE ev."participationId"=${participationId} AND ev."classroomInstanceId"=${participation.instanceId}
      AND ev."actorId"=${studentId} AND ev."eventType"='COURSE_ACTION' AND ev."createdAt"<=${new Date(snapshotAt)}
      AND ev.payload#>>'{action,type}'='UPSERT_AI_CONTRIBUTION' AND c->>'id' IN (${Prisma.join(contributionIds)})
      AND c->>'studentId'=${studentId} AND c->>'courseId'=${participation.instanceId}
      AND length(trim(c->>'proposedChange'))>0 ORDER BY c->>'id', ev."createdAt", ev.id` : [];
  const titles = new Map(proposalTitles.map(p => [JSON.stringify([p.stage, p.id]), p.title]));
  const formal = new Set<string>();
  for (const { row, decision } of decisions) {
    const key = JSON.stringify([decision.stageKey, decision.contributionId, decision.decision]);
    const title = titles.get(JSON.stringify([decision.stageKey, decision.contributionId]));
    if (!title || formal.has(key)) continue;
    evidence.push(formalDecisionEvidence(row, decision, title));
    formal.add(key);
  }
  for (const row of [...interactions.events, ...learningInteractions.events]) {
    const payload = processObject(row.payload);
    if (formal.has(JSON.stringify([row.stageKey, payload.contributionId, payload.decision]))) continue;
    const title = titles.get(JSON.stringify([row.stageKey, payload.contributionId]));
    const projected = processInteractionEvidence(row, title);
    if (projected) evidence.push(projected);
  }
  const savedIds = new Map<string, string>();
  const previousVersions = new Map<string, { id: string; content: string }>();
  for (const row of saves.slice(0, 150).reverse()) {
    const actionPayload = processObject(processObject(processObject(row.payload).action).payload);
    const submission = processObject(actionPayload.submission);
    const source = typeof submission.content === "string" ? submission.content : "";
    const content = visibleWorkContent(source, submission.type);
    if (!content) continue;
    const stageKey = String(submission.stageKey ?? "make");
    const id = `save:${row.id}`;
    const versionKey = `${stageKey}:${submission.id ?? submission.type ?? "default"}`;
    const previous = previousVersions.get(versionKey);
    if (typeof submission.id === "string" && typeof submission.version === "number") {
      savedIds.set(JSON.stringify([submission.id, submission.version]), previous?.content === content ? previous.id : id);
    }
    if (previous?.content === content) continue;
    const provenance = processObject(actionPayload.verifiedAiRevision);
    const linked = provenance.status === "verified" && typeof provenance.eventId === "string" ? `interaction:${provenance.eventId}` : undefined;
    const change = previous ? processVersionChange(previous.content, content) : content.slice(0, 3500);
    evidence.push({ id, kind: "saved-version", stageKey, occurredAt: row.createdAt.toISOString(), title: `已保存版本 ${submission.version ?? ""}`,
      actor: "student", use: previous ? "revision" : "work", studentExcerpt: previous ? processVersionChange(previous.content, content, 76) : content.slice(0, 160), content: change,
      relatedEvidenceIds: [previous?.id, linked].filter((v): v is string => !!v),
      limitations: ["仅包含已保存内容；内容变化不自动证明质量改善", ...(linked ? ["服务端已核验请求归属和保存前后版本；来源由编辑操作申报，不证明每处变化均来自AI或学生独立完成"] : ["AI 来源关联未确认，不因相邻对话推断改动来源"])] });
    previousVersions.set(versionKey, { id, content });
  }
  const artifactStages = new Map<string, string>();
  const artifactSaves = new Map<string, string>();
  for (const row of submissions) {
    const payload = processObject(row.payload), id = payload.artifactVersionId ?? payload.versionId;
    const saved = savedIds.get(JSON.stringify([payload.submissionId, payload.sourceVersion]));
    if (typeof id === "string" && saved) artifactSaves.set(id, saved);
    if (typeof id === "string" && (payload.stageKey === "showcase" || payload.stageKey === "make")) artifactStages.set(id, payload.stageKey);
  }
  const seenContent = new Set<string>();
  for (const row of artifacts.slice(0, 50).reverse()) {
    const body = visibleWorkContent(row.sourceHtml ?? "", row.artifact.type);
    const digest = processHash([row.artifactId, body]);
    const duplicate = seenContent.has(digest);
    seenContent.add(digest);
    const content = body.slice(0, 6000);
    const stageKey = artifactStages.get(row.id) ?? (["DOCUMENT_ARCHIVE", "CODE_ARCHIVE"].includes(row.artifact.type) ? "make" : "unknown");
    evidence.push({ id: `artifact:${row.id}`, kind: "artifact", stageKey, occurredAt: (row.submittedAt ?? row.createdAt).toISOString(),
      title: `正式作品 · 版本 ${row.sequence}`, actor: "student", use: content && !duplicate ? "work" : "context",
      content: content || "已提交文件，未读取正文。", studentExcerpt: content ? content.slice(0, 160) : undefined, relatedEvidenceIds: artifactSaves.has(row.id) ? [artifactSaves.get(row.id)!] : [],
      limitations: ["最终成果不等于独立完成过程", ...(duplicate ? ["该提交与既有版本正文相同"] : []), ...(!content ? ["未读取文件正文，不能评价内容质量"] : [])] });
  }
  for (const row of showcases) evidence.push({ id: `showcase:${row.id}`, kind: "presentation", stageKey: "showcase", occurredAt: row.createdAt.toISOString(),
    title: "汇报安排记录", actor: "system", use: "context", content: "已建立汇报安排。", relatedEvidenceIds: [], limitations: ["安排本身不能证明实际表达或答辩表现"] });
  for (const row of reflections) {
    if (through && row.updatedAt > through) continue;
    evidence.push({ id: `reflection:${row.id}`, kind: "reflection", stageKey: "reflection", occurredAt: row.updatedAt.toISOString(),
      title: "学生反思", actor: "student", use: "reflection", content: plain(row.content), studentExcerpt: plain(row.content, 160),
      relatedEvidenceIds: [], limitations: ["学生自述，应与实际记录交叉核对"] });
  }
  for (const row of selfEvaluations) {
    const answers = processObject(processObject(row.result).answers);
    evidence.push({ id: `self:${row.id}`, kind: "reflection", stageKey: "reflection", occurredAt: String(processObject(row.result).updatedAt ?? row.createdAt.toISOString()), title: "已提交的个人自评",
      actor: "student", use: "reflection", studentExcerpt: plain(answers.learning, 160), content: plain({ evidence: answers.evidence, learning: answers.learning, plan: answers.plan }), relatedEvidenceIds: [], limitations: ["学生自述，应与实际记录交叉核对；自评分数不作为AI评分依据"] });
  }
  for (const row of submissions) {
    const payload = processObject(row.payload);
    const artifactVersionId = payload.artifactVersionId ?? payload.versionId;
    if (typeof payload.revisionNote !== "string" || !payload.revisionNote.trim()) continue;
    // Receipt timestamps may follow the version timestamp by a few milliseconds.
    const submittedAt = typeof payload.submittedAt === "string" ? new Date(payload.submittedAt) : null;
    const occurredAt = submittedAt && Number.isFinite(submittedAt.getTime()) ? submittedAt.toISOString() : row.createdAt.toISOString();
    evidence.push({ id: `revision-note:${row.id}`, kind: "reflection", stageKey: "make", occurredAt, title: "正式提交的修改说明",
      actor: "student", use: "revision-note", studentExcerpt: plain(payload.revisionNote, 160), content: plain(payload.revisionNote), relatedEvidenceIds: typeof artifactVersionId === "string" ? [`artifact:${artifactVersionId}`] : [], limitations: ["学生自述的修改理由，需要与保存版本核对"] });
  }
  const gaps = [decisionEvents.length === 100 ? "AI 取舍仅读取最近 100 条记录" : "", materials.length === 160 ? "结构化证据仅读取最近 160 次保存" : "", quizEvents.length === 300 ? "小测回执仅读取最近 300 条" : "", messages.length > 200 ? "学习问答仅读取最近 200 条" : "", interactions.nextCursor ? "实践协作仅读取最近 300 条" : "", learningInteractions.nextCursor ? "学习追问审计仅读取最近 300 条" : "",
    saves.length > 150 ? "草稿仅读取最近 150 个保存版本" : "", artifacts.length > 50 ? "正式作品仅读取最近 50 个版本" : ""].filter(Boolean);
  const selected = selectProcessEvidence(through ? evidence.filter(item => Date.parse(item.occurredAt) <= through.getTime()) : evidence);
  const context = { name: design.name, drivingQuestion: design.drivingQuestion, learningObjectives: design.learningObjectives };
  const runtime = processObject(participation.instance.runtimeConfig);
  const enabledStageKeys = evaluationStageKeys(template);
  const stageKey = checkpoint?.stageKey ?? enabledStageKeys[Number(runtime.currentStageIndex ?? 0)] ?? "";
  return { enabledStageKeys, participationId, instanceId: participation.instanceId, studentId, offeringId: participation.enrollment.offeringId, snapshotAt,
    context, stageKey, contractVersion: runtime.evaluationContractVersion,
    evidence: selected, gaps, evidenceThrough: selected.at(-1)?.occurredAt ?? null,
    fingerprint: processHash({ version: 2, context, stageKey, enabledStageKeys, evidence: selected, gaps }) };
}
