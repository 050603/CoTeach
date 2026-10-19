import "server-only";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/client";
import type { AuthClaims } from "@/lib/auth/session";
import type { CourseContent, CompanionThread } from "@/lib/session/types";
import { loadCourseAiInteractionEvents } from "@/lib/ai-collaboration/audit-read";
import { inferResourcePackageShowcasePlan } from "@/lib/resource-package/types";
import { showcaseStore } from "./persistence";
import { getShowcaseData, ShowcasePresentationError } from "./presentation-service";
import type { ShowcaseData } from "./types";
import type { ShowcaseQualityAnalysis, ShowcaseQualityDimension, ShowcaseRecommendationCandidate, ShowcaseRecommendations } from "./recommendation-types";
import { rankShowcaseCandidates, SHOWCASE_ANALYSIS_VERSION, showcaseAiRequestCounts, showcaseArtifactDimensions, showcaseRecommendationTarget } from "./recommendations";

export const SHOWCASE_RECOMMENDATION_QUEUE = "showcase-recommendation-v1";
export const SHOWCASE_RECOMMENDATION_MAX_ATTEMPTS = 3;
const object = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
export const showcaseRecommendationDigest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export type ShowcaseRecommendationTask = {
  schemaVersion: 1;
  analysisVersion: number;
  courseId: string;
  studentId: string;
  artifactVersionId: string;
  artifactKind: "document" | "pdf";
  contextFingerprint: string;
  requirements: string;
  dimensions: ShowcaseQualityDimension[];
};

export function showcaseRecommendationTaskId(input: ShowcaseRecommendationTask): string {
  return `showcase:${showcaseRecommendationDigest(input)}`;
}

export function showcaseAnalysisContext(content: CourseContent) {
  const stage = content.stagePlan?.stages.find(item => item.key === "make");
  const requirements = JSON.stringify({ projectTask: content.stagePlan?.projectTask, drivingQuestion: content.stagePlan?.drivingQuestion,
    requirements: stage?.requirements, outputs: stage?.outputs, finalDeliverables: content.stagePlan?.finalDeliverables,
    // Older classroom designs still keep the assignment in the PBL outline.
    pblOutline: content.stagePlan ? undefined : content.pblOutline });
  const dimensions = showcaseArtifactDimensions(content.stagePlan?.evaluationRubric?.dimensions ?? content.evaluationPlan?.dimensions);
  return { requirements, dimensions, contextFingerprint: showcaseRecommendationDigest({ requirements, dimensions, rubric: content.stagePlan?.evaluationRubric }) };
}

function taskFor(courseId: string, candidate: { studentId: string; artifactVersionId: string; artifactKind: "document" | "pdf" }, content: CourseContent): ShowcaseRecommendationTask {
  // The same artifact enters through submission and through the candidate list.
  // Display metadata and analysis state must not create a different cache key.
  return { schemaVersion: 1, analysisVersion: SHOWCASE_ANALYSIS_VERSION, courseId,
    studentId: candidate.studentId, artifactVersionId: candidate.artifactVersionId, artifactKind: candidate.artifactKind,
    ...showcaseAnalysisContext(content) };
}

export async function enqueueShowcaseRecommendationTask(input: ShowcaseRecommendationTask): Promise<void> {
  await prisma.aiTask.upsert({ where: { id: showcaseRecommendationTaskId(input) },
    create: { id: showcaseRecommendationTaskId(input), createdById: input.studentId, taskType: "SHOWCASE_RECOMMENDATION",
      status: "PENDING", queueKey: SHOWCASE_RECOMMENDATION_QUEUE, availableAt: new Date(), input: json(input) }, update: {} });
}

/** Runs after a durable submission. Recommendation infrastructure cannot undo a submission. */
export async function enqueueShowcaseRecommendationForStudent(courseId: string, studentId: string): Promise<void> {
  const [course, documents, files] = await Promise.all([
    showcaseStore.loadCourse({ where: { id: courseId }, select: { content: true } }),
    showcaseStore.listDocuments({ where: { courseId, studentId }, select: { sourceHtml: false } }),
    showcaseStore.listFiles({ where: { courseId, studentId } }),
  ]);
  if (!course) return;
  const candidates = [
    ...documents.filter(item => item.status === "submitted").map(item => ({ artifactVersionId: item.id, artifactKind: "document" as const, at: item.submittedAt ?? item.createdAt })),
    ...files.filter(item => item.status === "submitted" && item.kind === "pdf").map(item => ({ artifactVersionId: item.id, artifactKind: "pdf" as const, at: item.submittedAt })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());
  const latest = candidates[0];
  if (latest) await enqueueShowcaseRecommendationTask(taskFor(courseId, { studentId, artifactVersionId: latest.artifactVersionId, artifactKind: latest.artifactKind }, course.content));
}

async function historicalPracticeThreads(courseId: string): Promise<CompanionThread[]> {
  const rows = await prisma.aiConversation.findMany({ where: { participation: { instanceId: courseId }, metadata: { path: ["legacyStageKey"], string_contains: "make" } },
    select: { id: true, userId: true, metadata: true, createdAt: true, updatedAt: true,
      messages: { where: { role: { in: ["user", "student"] } }, select: { id: true, role: true, content: true, metadata: true, createdAt: true } } } });
  return rows.map(row => ({ id: row.id, courseId, studentId: row.userId, stageKey: String(object(row.metadata).legacyStageKey ?? ""),
    createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(), messages: row.messages.filter(message => !object(message.metadata).legacyRole || object(message.metadata).legacyRole === "student").map(message => ({
      ...object(message.metadata), id: message.id, role: "student" as const, content: message.content, createdAt: message.createdAt.toISOString(), visibility: "student-and-teacher" as const,
    })) }));
}

export async function getShowcaseRecommendations(courseId: string, claims: AuthClaims, ensureAnalysis = false): Promise<ShowcaseRecommendations> {
  if (claims.role !== "teacher") throw new ShowcasePresentationError("FORBIDDEN", "只有教师可以查看汇报推荐。", 403);
  const showcase = await getShowcaseData(courseId, claims);
  const course = await showcaseStore.loadCourse({ where: { id: courseId }, select: { content: true, uiState: true } });
  if (!course) throw new ShowcasePresentationError("COURSE_NOT_FOUND", "课程不存在。", 404);
  const rawQueue = object(object(course.uiState).showcaseReporting);
  const packagePlan = course.content.stagePlan?.showcasePlan ?? inferResourcePackageShowcasePlan(course.content.stagePlan?.stages.find(item => item.key === "showcase"));
  const target = showcaseRecommendationTarget(rawQueue.presenterCount, packagePlan?.presenterCount);
  const completed = new Set(showcase.queue.filter(item => item.status === "completed" || item.status === "evaluating").map(item => item.studentId));
  const candidates: ShowcaseRecommendationCandidate[] = showcase.students.filter(item => !completed.has(item.studentId)).flatMap(student => {
    const artifact = student.artifacts.filter(item => item.kind === "document" || item.kind === "pdf").sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))[0];
    return artifact ? [{ studentId: student.studentId, studentName: student.name, artifactVersionId: artifact.versionId,
      artifactKind: artifact.kind as "document" | "pdf", analysisStatus: "pending", reasons: [], firstSubmittedAt: student.firstPresentableSubmissionAt, aiRequestCount: 0 }] : [];
  });
  const tasks = candidates.map(candidate => taskFor(courseId, candidate, course.content));
  if (ensureAnalysis) await Promise.all(tasks.map(enqueueShowcaseRecommendationTask));
  const [records, events, threads] = await Promise.all([
    tasks.length ? prisma.aiTask.findMany({ where: { id: { in: tasks.map(showcaseRecommendationTaskId) }, taskType: "SHOWCASE_RECOMMENDATION" }, select: { id: true, status: true, output: true, updatedAt: true } }) : [],
    loadCourseAiInteractionEvents(courseId), historicalPracticeThreads(courseId),
  ]);
  const requestCounts = showcaseAiRequestCounts(events, threads);
  const recordsById = new Map(records.map(record => [record.id, record]));
  for (const [index, candidate] of candidates.entries()) {
    const record = recordsById.get(showcaseRecommendationTaskId(tasks[index]));
    candidate.aiRequestCount = requestCounts.get(candidate.studentId) ?? 0;
    candidate.analysisStatus = record?.status === "COMPLETED" ? "complete" : record?.status === "RUNNING" ? "running" : record?.status === "FAILED" ? "failed" : record?.status === "UNREADABLE" ? "unreadable" : "pending";
    if (candidate.analysisStatus === "complete") {
      const analysis = record!.output as ShowcaseQualityAnalysis | null;
      if (analysis && typeof analysis.qualityScore === "number" && Array.isArray(analysis.reasons)) {
        candidate.qualityScore = analysis.qualityScore;
        candidate.reasons = analysis.reasons;
      } else candidate.analysisStatus = "failed";
    }
  }
  return buildShowcaseRecommendationResult(courseId, target, candidates, showcase, records.map(record => record.updatedAt.toISOString()),
    showcase.students.map(student => ({ firstSubmittedAt: student.firstPresentableSubmissionAt, aiRequestCount: requestCounts.get(student.studentId) ?? 0 })));
}

export function buildShowcaseRecommendationResult(courseId: string, target: Pick<ShowcaseRecommendations, "targetCount" | "targetSource">,
  candidates: ShowcaseRecommendationCandidate[], showcase: Pick<ShowcaseData, "queue" | "queueConfig">, updates: string[] = [],
  population?: Array<{ firstSubmittedAt?: string; aiRequestCount: number }>): ShowcaseRecommendations {
  const used = new Set([
    ...(showcase.queueConfig?.selectedStudentIds ?? []),
    ...showcase.queue.filter(item => ["completed", "evaluating", "presenting"].includes(item.status)).map(item => item.studentId),
  ]);
  const ranked = rankShowcaseCandidates(candidates, [...used], population);
  const recommendedStudentIds = ranked.filter(item => !used.has(item.studentId)).slice(0, Math.max(0, target.targetCount - used.size)).map(item => item.studentId);
  const result = { courseId, ...target, recommendedStudentIds, candidates: ranked,
    pendingCount: candidates.filter(item => item.analysisStatus === "pending" || item.analysisStatus === "running").length,
    updatedAt: updates.sort().at(-1) ?? "", revision: "" };
  // Lease renewals update storage timestamps without changing the recommendation.
  result.revision = showcaseRecommendationDigest({ courseId, ...target, recommendedStudentIds, candidates: ranked, pendingCount: result.pendingCount });
  return result;
}
