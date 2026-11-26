import type { Course, LearningEvent, LearningSignal, Student, StudentAiProgress } from "@/lib/session/types";
import { isReliableAiProgress } from "@openmaic/lib/progress/completion-model";
import { calculateToleratedDurationSec, isLearningSignalRelevant } from "@/lib/learning-analytics/analyzer";
import { firstKnowledgeLectureAttempts, isCurrentAiLearningEntry } from "@/lib/knowledge-lecture";

// Shared statistics must stay independent of teacher UI and playback bundles.
export function computeAiLearningProgress(entry?: StudentAiProgress): number {
  return Math.round(preciseAiLearningProgress(entry) ?? 0);
}

/** Completion is evidenced by exhausted scenes, never by the player's cursor. */
export function preciseAiLearningProgress(entry?: StudentAiProgress): number | undefined {
  if (!entry) return 0;
  if (!isReliableAiProgress(entry) || !Number.isSafeInteger(entry.totalScenes) || entry.totalScenes <= 0) return undefined;
  const completedCount = new Set(entry.completedScenes ?? []).size;
  if (completedCount > entry.totalScenes) return undefined;
  return completedCount / entry.totalScenes * 100;
}

type StudentEvidence = { events: LearningEvent[]; signals: LearningSignal[] };

export function summarizeAiLearningClass(course: Course) {
  const byStudent = new Map<string, StudentEvidence>(course.students.map((student) => [student.id, { events: [], signals: [] }]));
  for (const event of course.learningEvents ?? []) {
    if (event.stageKey === "ai-learning") byStudent.get(event.studentId)?.events.push(event);
  }
  for (const signal of course.learningSignals ?? []) {
    if (signal.stageKey === "ai-learning" && signal.status === "open") byStudent.get(signal.studentId)?.signals.push(signal);
  }
  return course.students.map((student) => summarizeStudentEvidence(course, student, byStudent.get(student.id)!));
}

export function summarizeAiLearningStudent(course: Course, student: Student) {
  return summarizeStudentEvidence(course, student, {
    events: (course.learningEvents ?? []).filter((event) => event.studentId === student.id && event.stageKey === "ai-learning"),
    signals: (course.learningSignals ?? []).filter((signal) => signal.studentId === student.id && signal.stageKey === "ai-learning" && signal.status === "open"),
  });
}

function summarizeStudentEvidence(course: Course, student: Student, { events, signals: openSignals }: StudentEvidence) {
  events.sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
  const eventDurationMs = events.reduce(
    (sum, event) => event.type === "heartbeat" && event.visible !== false
      ? sum + Math.max(0, event.durationMs ?? 0)
      : sum,
    0,
  );
  const expectedByScene = new Map<string, number>();
  for (const event of events) {
    if (event.sceneId && typeof event.expectedDurationSec === "number") {
      expectedByScene.set(event.sceneId, calculateToleratedDurationSec({
        expectedDurationSec: event.expectedDurationSec,
        ttsDurationSec: event.ttsDurationSec,
        plannedStudentActivitySec: event.plannedStudentActivitySec,
      }) * 1_000);
    }
  }
  const eventExpectedDurationMs = [...expectedByScene.values()].reduce((sum, value) => sum + value, 0);
  const completeTiming = course.aiLearningTimingByStudent?.[student.id];
  const effectiveDurationMs = completeTiming?.effectiveDurationMs ?? eventDurationMs;
  const expectedDurationMs = completeTiming?.expectedDurationMs ?? eventExpectedDurationMs;
  const lastEvent = events.at(-1);
  const signals = openSignals.filter((signal) => isLearningSignalRelevant(
    signal,
    course.learningEvents ?? [],
    ["completed", "mastered"].includes(course.aiLearningProgress?.[student.id]?.masteryLevel ?? ""),
  ));
  const storedEntry = course.aiLearningProgress?.[student.id];
  const entry = storedEntry && isCurrentAiLearningEntry(course, storedEntry) ? storedEntry : undefined;
  const quizAttempts = firstKnowledgeLectureAttempts(entry);
  const scoredQuestions = quizAttempts
    .filter((attempt) => attempt.gradingSource === "server")
    .flatMap((attempt) => attempt.questions.filter((question) => question.gradingStatus === "graded"));
  const quizEarned = scoredQuestions.reduce((sum, question) => sum + question.earned, 0);
  const quizMaxScore = scoredQuestions.reduce((sum, question) => sum + question.points, 0);
  const objectiveQuestions = scoredQuestions.filter((question) => question.correct !== null);
  const preciseProgress = storedEntry && !entry ? undefined : preciseAiLearningProgress(entry);
  return {
    student,
    events,
    progress: Math.round(preciseProgress ?? 0),
    preciseProgress,
    effectiveDurationMs,
    expectedDurationMs,
    lastEvent,
    signals,
    hasEvidence: Boolean(completeTiming?.hasEvidence) || events.length > 0 || (preciseProgress !== undefined && preciseProgress > 0) || quizAttempts.length > 0,
    accuracy: objectiveQuestions.length ? Math.round(objectiveQuestions.filter((question) => question.correct === true).length / objectiveQuestions.length * 100) : undefined,
    scoreRate: quizMaxScore > 0 ? Math.round(quizEarned / quizMaxScore * 100) : undefined,
    scoreEarned: quizEarned,
    scoreMax: quizMaxScore,
    answeredQuestions: quizAttempts.reduce((sum, attempt) => sum + attempt.questions.length, 0),
  };
}

