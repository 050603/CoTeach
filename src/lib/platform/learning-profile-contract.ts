import type { ProjectGrade } from "@/lib/evaluation/project-grade-contract";
import type { PblEvaluationRecord, PblProcessReport } from "@/lib/evaluation/pbl-contract";

/** Browser-safe, role-projected learning evidence. Scores retain their source and denominator. */
export type LearningProfileStageKey = "launch" | "ai-learning" | "make" | "showcase" | "reflection";
export type LearningProfileStage = { key: LearningProfileStageKey; label: string; status: "completed" | "in_progress" | "no_record" | "not_applicable"; progress: number | null };
export type LearningProfileKnowledge = {
  id: string; name: string; earned: number; possible: number; percentage: number; questionCount: number;
  questions: Array<{ id: string; sectionId: string; sectionTitle: string; submittedAt: string; question: string; answer: string; feedback: string; earned: number; possible: number }>;
};
export type LearningProfileClassroom = {
  instanceId: string; participationId: string; activityId: string; title: string; runNo: number; status: string;
  firstEnteredAt: string | null; lastLearningAt: string | null; completedAt: string | null;
  stages: LearningProfileStage[]; knowledge: LearningProfileKnowledge[];
  evaluation: {
    teacherStatus: "none" | "draft" | "submitted"; publishedAt: string | null;
    projectGrade?: ProjectGrade | null;
    teacherEvaluation: PblEvaluationRecord | null; processReport: PblProcessReport | null;
    /** Only teachers receive a distribution; each value represents one verified student's same-run score. */
    classDistribution?: { sampleCount: number; scores: number[] };
  };
  href: string; evaluationHref: string;
};
export type LearningProfileTodo = { id: string; kind: "incomplete_activity" | "pending_teacher_evaluation" | "pending_publication" | "improvement"; title: string; detail: string; instanceId: string | null; href: string };
export type LearningProfileSummary = {
  view: "summary"; role: "teacher" | "student";
  offering: { id: string; name: string; term: string | null };
  student: { id: string; enrollmentId: string; displayName: string; username: string; status: string };
  metrics: { participatedClassrooms: number; completedOpenActivities: number; openActivityCount: number; submittedArtifacts: number; publishedEvaluations: number };
  assignmentFeedback?: {id:string; title:string; score:number; maxScore:number; comment:string; href:string; publishedAt:string}[];
  classrooms: LearningProfileClassroom[]; defaultInstanceId: string | null; todos: LearningProfileTodo[]; updatedAt: string;
};
export type LearningProfileTimelineItem = {
  id: string; kind: "quiz" | "activity_submission" | "classroom_submission" | "artifact_version" | "reflection" | "feedback" | "stage_progress";
  at: string; title: string; detail: string; instanceId: string | null; classroomTitle: string | null;
  stageKey: LearningProfileStageKey | null; href: string;
  /** A saved answer/reflection or bounded evidence excerpt, never a generated replacement. */
  evidence?: string;
};
export type LearningProfileTimeline = { view: "timeline"; items: LearningProfileTimelineItem[]; nextCursor: string | null; pageSize: 50; updatedAt: string };
export type LearningProfileOptions = { view?: "summary" | "timeline"; instanceId?: string; cursor?: string };
