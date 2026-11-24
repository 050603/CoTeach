"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookOpenCheck, CheckCircle2, Clock3, Loader2 } from "lucide-react";
import type { QuizQuestion, Scene } from "@openmaic/lib/types/stage";
import {
  StudentStageHost,
  type AdaptiveSceneInsertion,
} from "@/components/openmaic-bridge/student-stage-host";
import {
  calculateAdaptiveRemainingBudgetSec,
  calculateKnowledgePointAssessmentScores,
  deriveMasteryAssessmentSceneIds,
  evaluateAdaptiveBranchDecision,
  resolveAdaptiveSceneIdentity,
} from "@/lib/adaptive-learning";
import type {
  AdaptiveAssessmentAnswer,
  AdaptiveBranchOutline,
  AdaptiveBranchRun,
  Course,
  KnowledgeLectureAttempt,
  StudentAdaptiveLearningState,
} from "@/lib/session/types";
import { QUIZ_ATTEMPT_SAVED_EVENT, QUIZ_SUBMITTED_EVENT, readSubmittedState, writeSubmittedResults, type QuizAnswers, type QuizSubmittedDetail } from "@openmaic/lib/quiz/persistence";
import { calculateQuizScore } from "@openmaic/lib/quiz/grading";
import { deriveClassroomTimingSnapshot } from "@/lib/classroom/timing";
import { KnowledgeLectureBoard } from "@/components/views/student/knowledge-lecture-board";
import { toast } from "@/components/ui";
import { KnowledgeLectureQuizLockProvider } from "@/components/openmaic-bridge/knowledge-lecture-quiz-lock";
import { firstKnowledgeLectureAttempts } from "@/lib/knowledge-lecture";
import { boundedFetch } from "@/lib/browser/bounded-fetch";
import { drainLearningWrites, enqueueLearningWrite, readLearningWrites } from "@/lib/browser/learning-outbox";
import { LearningIntroduction } from "@/components/classroom/learning-introduction";
import { StudentEarlyProjectEntry } from "@/components/classroom/student-early-project-entry";
import { getEarlyProjectAccess, isEarlyProjectWindow } from "@/lib/classroom/early-project-access";

const QUIZ_REVIEWED_EVENT = "openpbl:knowledge-lecture-quiz-reviewed";
const EXPLAIN_QUESTION_EVENT = "openpbl:knowledge-lecture-explain-question";

type LectureAttemptWrite = {
  action: "record-attempt";
  saveOnly: true;
  courseId: string;
  studentId: string;
  sectionId: string;
  quizOutlineId: string;
  runtimeSceneId: string;
  answers: QuizAnswers;
};

function publishLectureGrades(sceneId: string, attempt: KnowledgeLectureAttempt) {
  if (attempt.gradingStatus === "failed") {
    toast.error("小测已提交，批阅待重试", { description: "作答已保存，稍后可重试批阅。" });
  }
  const results = attempt.questions.map(question => ({
    questionId: question.questionId,
    correct: question.gradingStatus === "graded" ? question.correct : null,
    status: question.gradingStatus !== "graded"
      ? "pending" as const
      : question.correct === null ? "graded" as const : question.correct ? "correct" as const : "incorrect" as const,
    earned: question.gradingStatus === "graded" ? question.earned : 0,
    points: question.points,
    aiComment: question.feedback,
  }));
  writeSubmittedResults(sceneId, results);
  window.dispatchEvent(new CustomEvent("openpbl:knowledge-lecture-server-graded", { detail: { sceneId, results } }));
}

type QueuedResource = {
  branch: AdaptiveBranchOutline;
  run: Omit<AdaptiveBranchRun, "classroomId"> & { classroomId: string };
  placement: AdaptiveSceneInsertion["placement"];
  anchorSceneId?: string;
};

function questionDisplaySnapshot(question: QuizQuestion) {
  const pairs = question.matchingPairs;
  return {
    options: question.options,
    matchingOptions: pairs ? {
      left: pairs.map((pair) => pair.left),
      right: (pairs.length > 1 ? [...pairs.slice(1), pairs[0]!] : pairs)
        .map((pair) => pair.right),
    } : undefined,
  };
}

function hasUnqueuedPrerequisiteGap(
  plan: NonNullable<Course["content"]["adaptiveLearningPlan"]> | undefined,
  state: StudentAdaptiveLearningState,
): boolean {
  if (!plan?.enabled || plan.status !== "teacher-confirmed" || !state.pretestCompletedAt) return false;
  const weakIds = new Set(state.pretestWeakKnowledgePointIds ?? []);
  const queuedBranchIds = new Set(state.branchRuns.map((run) => run.branchOutlineId));
  return plan.branches.some((branch) =>
    branch.enabled !== false
    && branch.trigger?.placement === "before-main-course"
    && !queuedBranchIds.has(branch.id)
    && branch.prerequisiteKnowledgePointIds.some((id) => weakIds.has(id)),
  );
}

type AdaptiveAiLearningRuntimeProps = {
  course: Course; classroomId: string; studentId: string; studentName: string; backHref: string; variant?: "embedded" | "fullscreen";
};

export function AdaptiveAiLearningRuntime(props: AdaptiveAiLearningRuntimeProps) {
  return <LearningIntroduction studentId={props.studentId} showHelp={props.variant === "fullscreen"}
    enabled={props.course.status === "teaching" && props.course.stages[props.course.currentStageIndex]?.key === "ai-learning"}>
    <AdaptiveAiLearningContent {...props} />
  </LearningIntroduction>;
}

function AdaptiveAiLearningContent({
  course,
  classroomId,
  studentId,
  studentName,
  backHref,
  variant = "embedded",
}: AdaptiveAiLearningRuntimeProps) {
  const readOnly = course.status === "finished";
  const savedProgress = course.aiLearningProgress?.[studentId];
  const lectureProgress = savedProgress?.classroomId === classroomId ? savedProgress : undefined;
  const candidatePlan = course.content.adaptiveLearningPlan;
  // Legacy or manually changed plans may contain plausible-looking questions that
  // actually test new lesson content. Only independently reviewed prerequisite
  // boundaries are allowed to alter a student's learning path.
  const plan = candidatePlan?.prerequisiteSemanticReview?.status === "passed"
    ? candidatePlan
    : undefined;
  const initialState = lectureProgress?.adaptiveLearning ?? {
    evidence: [],
    branchRuns: [],
    microLessons: [],
  };
  const [adaptiveState, setAdaptiveState] = useState<StudentAdaptiveLearningState>(initialState);
  const [insertedResources, setInsertedResources] = useState<QueuedResource[]>([]);
  const [preCoursePreparing, setPreCoursePreparing] = useState(
    !readOnly && hasUnqueuedPrerequisiteGap(plan, initialState),
  );
  const [preCoursePreparationError, setPreCoursePreparationError] = useState<string>();
  const [reviewAttempt, setReviewAttempt] = useState<{
    attempt: KnowledgeLectureAttempt;
    questionId?: string;
  }>();
  const activeSceneRef = useRef<Scene | undefined>(undefined);
  const lectureGradingRequestsRef = useRef(new Map<string, Promise<KnowledgeLectureAttempt | undefined>>());
  const confirmedAttemptsRef = useRef(new Map<string, KnowledgeLectureAttempt>());
  const lectureAttemptScope = `lecture-attempt:${course.id}:${studentId}:${classroomId}`;
  const liveAttemptScope = useRef<string | null>(null);
  const restoredPreparationStartedRef = useRef(false);
  const switchingRef = useRef(false);
  // A timed-out write may already have committed. Reuse its run identity until
  // the complete queue is acknowledged, including on an explicit retry.
  const pendingPrerequisitesRef = useRef(new Map<string, QueuedResource>());
  const checkpointSceneIds = useMemo(
    () => new Set(deriveMasteryAssessmentSceneIds(course.content._openmaicSceneOutlines ?? [])),
    [course.content._openmaicSceneOutlines],
  );
  const remoteAdaptiveState = lectureProgress?.adaptiveLearning;
  const lectureSections = course.content.knowledgeLectureSections ?? [];
  const lockedLectureAttempts = useMemo(() => {
    const attempts = new Map<string, KnowledgeLectureAttempt>();
    firstKnowledgeLectureAttempts(lectureProgress).forEach((attempt) => {
      attempts.set(attempt.quizOutlineId, attempt);
      attempts.set(attempt.runtimeSceneId, attempt);
    });
    return attempts;
  }, [lectureProgress]);
  const knowledgePointNames = useMemo(
    () => new Map((course.content.knowledgePoints ?? []).map((point) => [point.id, point.name])),
    [course.content.knowledgePoints],
  );
  const preparedClassroomIds = useMemo(
    () => Array.from(new Set([
      ...adaptiveState.branchRuns.flatMap((run) =>
        (run.status === "ready" || readOnly && run.status === "completed") && run.classroomId ? [run.classroomId] : [],
      ),
      ...adaptiveState.microLessons.flatMap((lesson) =>
        (lesson.status === "ready" || readOnly && lesson.status === "completed") && lesson.classroomId
          ? [lesson.classroomId]
          : [],
      ),
    ])),
    [adaptiveState.branchRuns, adaptiveState.microLessons, readOnly],
  );
  const adaptiveInsertions = useMemo<AdaptiveSceneInsertion[]>(
    () => {
      const insertions = new Map<string, AdaptiveSceneInsertion>();
      for (const resource of insertedResources) {
        insertions.set(resource.run.id, {
          id: resource.run.id,
          classroomId: resource.run.classroomId,
          placement: resource.placement,
          anchorSceneId: resource.anchorSceneId,
        });
      }
      for (const run of adaptiveState.branchRuns) {
        if ((run.status !== "ready" && !(readOnly && run.status === "completed")) || !run.classroomId || insertions.has(run.id)) {
          continue;
        }
        const branch = plan?.branches.find((item) => item.id === run.branchOutlineId);
        insertions.set(run.id, {
          id: run.id,
          classroomId: run.classroomId,
          placement: branch?.trigger?.placement === "before-main-course"
            ? "before-current"
            : "after-current",
        });
      }
      for (const lesson of adaptiveState.microLessons) {
        if ((lesson.status !== "ready" && !(readOnly && lesson.status === "completed")) || !lesson.classroomId) continue;
        const id = `micro-lesson:${lesson.id}`;
        insertions.set(id, {
          id,
          classroomId: lesson.classroomId,
          placement: "after-current",
        });
      }
      return [...insertions.values()];
    },
    [adaptiveState.branchRuns, adaptiveState.microLessons, insertedResources, plan, readOnly],
  );

  useEffect(() => {
    if (!remoteAdaptiveState) return;
    queueMicrotask(() => setAdaptiveState(remoteAdaptiveState));
  }, [remoteAdaptiveState]);

  function remainingAdaptiveBudgetSec(state: StudentAdaptiveLearningState): number {
    if (!plan) return 0;
    const timing = course.uiState?.classroomTiming;
    const runtimeStageRemainingSec =
      timing?.activeStageKey === "ai-learning"
        ? deriveClassroomTimingSnapshot(
            timing,
            new Date().toISOString(),
          ).activeStage?.remainingSec
        : undefined;
    return calculateAdaptiveRemainingBudgetSec(
      plan,
      state,
      runtimeStageRemainingSec,
    );
  }

  async function persistState(body: Record<string, unknown>) {
    if (readOnly) return adaptiveState;
    const response = await boundedFetch("/api/adaptive-learning/state", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-OpenPBL-Role": "student" },
      body: JSON.stringify({ courseId: course.id, studentId, ...body }),
    });
    const payload = await response.json() as { state?: StudentAdaptiveLearningState; error?: string };
    if (!response.ok || !payload.state) throw new Error(payload.error || "学习路径保存失败");
    setAdaptiveState(payload.state);
    return payload.state;
  }

  function toQueuedResource(
    branch: AdaptiveBranchOutline,
    reason: string,
    placement: AdaptiveSceneInsertion["placement"],
    anchorSceneId?: string,
  ): QueuedResource | null {
    const preparedClassroomId = branch.preparedResource?.status === "ready"
      ? branch.preparedResource.classroomId
      : undefined;
    if (!preparedClassroomId) return null;
    return {
      branch,
      run: {
        id: `resource-run-${branch.id}-${Date.now().toString(36)}`,
        branchOutlineId: branch.id,
        kind: branch.kind,
        status: "ready",
        classroomId: preparedClassroomId,
        reason,
        createdAt: new Date().toISOString(),
      },
      placement,
      anchorSceneId,
    };
  }

  async function insertResource(resource: QueuedResource) {
    switchingRef.current = true;
    try {
      await persistState({ action: "upsert-branch-run", run: resource.run });
      setInsertedResources((current) =>
        current.some((item) => item.run.id === resource.run.id)
          ? current
          : [...current, resource],
      );
    } finally {
      switchingRef.current = false;
    }
  }

  async function preparePreCourseResources(state: StudentAdaptiveLearningState) {
    if (!plan) return;
    let simulatedState = state;
    let budget = remainingAdaptiveBudgetSec(simulatedState);
    const queue: QueuedResource[] = [];
    for (const branch of plan.branches.filter((item) => item.enabled !== false && item.trigger?.placement === "before-main-course")) {
      if (state.branchRuns.some((run) => run.branchOutlineId === branch.id)) continue;
      const result = evaluateAdaptiveBranchDecision({
        plan,
        state: simulatedState,
        anchorKnowledgePointIds: [],
        candidateBranchIds: [branch.id],
        phase: "pre-course",
        remainingBudgetSec: budget,
      });
      if (result.evaluations.length) {
        await persistState({
          action: "record-trigger-evaluations",
          evaluations: result.evaluations,
        }).catch(() => simulatedState);
      }
      const hasMatchingGap = branch.prerequisiteKnowledgePointIds.some((id) =>
        state.pretestWeakKnowledgePointIds?.includes(id),
      );
      if (result.decision.action !== "insert") {
        if (hasMatchingGap) {
          throw new Error(
            `必需的先决知识补充“${branch.title}”尚未准备完成，请重试后再进入主课。`,
          );
        }
        continue;
      }
      const resource = pendingPrerequisitesRef.current.get(branch.id) ?? toQueuedResource(
        result.decision.branch,
        result.decision.reason,
        "before-current",
      );
      if (!resource) continue;
      pendingPrerequisitesRef.current.set(branch.id, resource);
      queue.push(resource);
      simulatedState = {
        ...simulatedState,
        branchRuns: [...simulatedState.branchRuns, resource.run],
      };
      budget = remainingAdaptiveBudgetSec(simulatedState);
    }
    if (!queue.length) return;
    for (const resource of queue) {
      await persistState({ action: "upsert-branch-run", run: resource.run });
    }
    setInsertedResources((current) => [...current, ...queue]);
    for (const resource of queue) pendingPrerequisitesRef.current.delete(resource.branch.id);
  }

  async function handlePretestSubmit(answers: Record<string, AdaptiveAssessmentAnswer>) {
    setPreCoursePreparing(true);
    setPreCoursePreparationError(undefined);
    try {
      const nextState = await persistState({ action: "submit-pretest", answers });
      await preparePreCourseResources(nextState);
    } catch (cause) {
      setPreCoursePreparationError(cause instanceof Error ? cause.message : "先决知识补充准备失败");
      throw cause;
    } finally {
      setPreCoursePreparing(false);
    }
  }

  useEffect(() => {
    if (readOnly || !preCoursePreparing || !hasUnqueuedPrerequisiteGap(plan, initialState)) return;
    if (restoredPreparationStartedRef.current) return;
    restoredPreparationStartedRef.current = true;
    void preparePreCourseResources(initialState)
      .catch((cause) => {
        setPreCoursePreparationError(
          cause instanceof Error ? cause.message : "先决知识补充准备失败",
        );
      })
      .finally(() => setPreCoursePreparing(false));
    // This is deliberately a one-shot recovery for a persisted pretest. Live
    // submissions run through handlePretestSubmit above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const flushLectureAttempts = useCallback(() => drainLearningWrites<LectureAttemptWrite>(lectureAttemptScope, async body => {
    const response = await boundedFetch("/api/knowledge-lecture", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-OpenPBL-Role": "student" },
      body: JSON.stringify(body),
    });
    if (!response.ok && response.status !== 409) {
      throw Object.assign(new Error("小测作答尚未保存"), { status: response.status });
    }
    const payload = await response.json().catch(() => null) as { attempt?: KnowledgeLectureAttempt } | null;
    const attempt = payload?.attempt;
    if (attempt?.gradingSource !== "server" || attempt.sectionId !== body.sectionId
      || attempt.quizOutlineId !== body.quizOutlineId || attempt.runtimeSceneId !== body.runtimeSceneId
      || !Number.isFinite(Date.parse(attempt.submittedAt))) {
      throw Object.assign(new Error("未收到小测保存回执"), { status: response.status, retryable: response.ok });
    }
    confirmedAttemptsRef.current.set(`${lectureAttemptScope}:${body.quizOutlineId}`, attempt);
    window.dispatchEvent(new Event(QUIZ_ATTEMPT_SAVED_EVENT));
    if (liveAttemptScope.current !== lectureAttemptScope) return;
    if (attempt.gradingStatus === "graded") publishLectureGrades(body.runtimeSceneId, attempt);
  }), [lectureAttemptScope]);

  useEffect(() => {
    if (readOnly) return;
    liveAttemptScope.current = lectureAttemptScope;
    const retry = () => { void flushLectureAttempts().catch(() => undefined); };
    retry();
    window.addEventListener("online", retry);
    window.addEventListener("focus", retry);
    return () => {
      liveAttemptScope.current = null;
      window.removeEventListener("online", retry);
      window.removeEventListener("focus", retry);
    };
  }, [flushLectureAttempts, lectureAttemptScope, readOnly]);

  async function recordLectureAttempt(scene: Scene, originalAnswers?: QuizAnswers): Promise<KnowledgeLectureAttempt | undefined> {
    const quizOutlineId = scene.outlineId?.trim() || scene.id;
    const key = `${lectureAttemptScope}:${quizOutlineId}`;
    const stored = firstKnowledgeLectureAttempts(lectureProgress).find(
      (attempt) => attempt.quizOutlineId === quizOutlineId,
    );
    if (readOnly || scene.content?.type !== "quiz" || stored?.gradingSource === "server" && stored.gradingStatus === "graded") return stored;
    const section = lectureSections.find(item => item.quizOutlineId === quizOutlineId);
    if (!section) return;
    let attempt = confirmedAttemptsRef.current.get(key) ?? stored;
    if (attempt?.gradingSource !== "server") {
      const answers = originalAnswers ?? readSubmittedState(scene.id)?.answers;
      if (!answers) return;
      let queued = false;
      try {
        if (!readLearningWrites<LectureAttemptWrite>(lectureAttemptScope).some(record => record.value.quizOutlineId === quizOutlineId)) {
          enqueueLearningWrite<LectureAttemptWrite>(lectureAttemptScope, {
            action: "record-attempt", saveOnly: true, courseId: course.id, studentId,
            sectionId: section.id, quizOutlineId, runtimeSceneId: scene.id, answers,
          });
        }
        queued = true;
        await flushLectureAttempts();
      } catch {
        toast.error(queued ? "小测作答待同步" : "浏览器无法暂存小测作答", { id: `quiz-save-${scene.id}`,
          description: queued ? "请保持页面打开，连接恢复后会自动重试。" : "请保持页面打开，稍后从学习回顾返回本页重试。" });
      }
      attempt = confirmedAttemptsRef.current.get(key);
    }
    if (originalAnswers || attempt?.gradingSource !== "server" || attempt.gradingStatus === "graded") return attempt;

    const pending = lectureGradingRequestsRef.current.get(key);
    if (pending) return pending;
    const request = fetch("/api/knowledge-lecture", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-OpenPBL-Role": "student" },
      body: JSON.stringify({ action: "retry-grading", courseId: course.id, studentId, sectionId: section.id, quizOutlineId, runtimeSceneId: scene.id }),
    }).then(async response => {
      const payload = response.ok ? await response.json() as { attempt?: KnowledgeLectureAttempt } : null;
      if (payload?.attempt?.gradingSource !== "server") return attempt;
      confirmedAttemptsRef.current.set(key, payload.attempt);
      if (liveAttemptScope.current === lectureAttemptScope) publishLectureGrades(scene.id, payload.attempt);
      return payload.attempt;
    }).catch(() => attempt).finally(() => lectureGradingRequestsRef.current.delete(key));
    lectureGradingRequestsRef.current.set(key, request);
    return request;
  }

  useEffect(() => {
    function sceneForEvent(sceneId: string): Scene | undefined {
      return activeSceneRef.current?.id === sceneId ? activeSceneRef.current : undefined;
    }
    const submitted = (event: Event) => {
      const detail = (event as CustomEvent<QuizSubmittedDetail>).detail;
      const scene = detail && sceneForEvent(detail.sceneId);
      if (scene && !readOnly) void recordLectureAttempt(scene, detail.answers);
    };
    const reviewed = (event: Event) => {
      if (readOnly) return;
      const sceneId = (event as CustomEvent<{ sceneId?: string }>).detail?.sceneId;
      if (!sceneId) return;
      const scene = sceneForEvent(sceneId);
      if (scene) void recordLectureAttempt(scene);
    };
    const explain = (event: Event) => {
      const detail = (event as CustomEvent<{ sceneId?: string; questionId?: string }>).detail;
      if (!detail?.sceneId || !detail.questionId) return;
      const scene = sceneForEvent(detail.sceneId);
      if (!scene) return;
      void recordLectureAttempt(scene).then((attempt) => {
        if (!attempt && readOnly && scene.content?.type === "quiz") {
          // A review-only projection of the authored quiz, never a submission.
          attempt = {
            id: `review-${scene.id}`, sectionId: scene.lectureSectionId ?? "",
            quizOutlineId: scene.outlineId || scene.id, runtimeSceneId: scene.id,
            submittedAt: "", score: 0, maxScore: 0, knowledgePointIds: scene.knowledgePointIds ?? [],
            questions: scene.content.questions.map((question) => ({
              questionId: question.id, prompt: question.question, ...questionDisplaySnapshot(question),
              answer: "", questionType: question.type, questionFormat: question.format,
              points: question.points ?? 1, earned: 0, correct: null,
              feedback: "当时未作答", authoredAnalysis: question.analysis,
              referenceAnswer: question.referenceAnswer || question.answer?.join("、"),
              knowledgePointIds: question.knowledgePointIds ?? scene.knowledgePointIds ?? [],
            })),
          };
        }
        if (!attempt) return;
        const sourceQuestions = new Map(scene.content?.type === "quiz"
          ? scene.content.questions.map((question) => [question.id, question])
          : []);
        setReviewAttempt({
          attempt: {
            ...attempt,
            questions: attempt.questions.map((review) => {
              const source = sourceQuestions.get(review.questionId);
              const snapshot = source ? questionDisplaySnapshot(source) : undefined;
              return {
                ...review,
                options: review.options ?? snapshot?.options,
                matchingOptions: review.matchingOptions ?? snapshot?.matchingOptions,
              };
            }),
          },
          questionId: detail.questionId,
        });
      });
    };
    window.addEventListener(QUIZ_SUBMITTED_EVENT, submitted);
    window.addEventListener(QUIZ_REVIEWED_EVENT, reviewed);
    window.addEventListener(EXPLAIN_QUESTION_EVENT, explain);
    return () => {
      window.removeEventListener(QUIZ_SUBMITTED_EVENT, submitted);
      window.removeEventListener(QUIZ_REVIEWED_EVENT, reviewed);
      window.removeEventListener(EXPLAIN_QUESTION_EVENT, explain);
    };
    // Course identity and persisted progress replace the runtime component.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [course.id, studentId, lectureProgress?.knowledgeLectureAttempts, readOnly]);

  async function handleMainSceneComplete(detail: { scene: Scene; quizScore?: number }) {
    if (readOnly) return;
    if (detail.scene.content?.type === "quiz") {
      await recordLectureAttempt(detail.scene);
    }
    if (!plan || adaptiveState.enabled === false || switchingRef.current) return;
    const sceneIdentity = resolveAdaptiveSceneIdentity(detail.scene);
    const anchorKnowledgePointIds = detail.scene.knowledgePointIds ?? [];
    const submittedQuiz = readSubmittedState(sceneIdentity.runtimeSceneId);
    const questionResults = submittedQuiz?.kind === "reviewing"
      ? submittedQuiz.results.map((result) => ({ questionId: result.questionId, correct: result.correct }))
      : [];
    const quizQuestions = detail.scene.content?.type === "quiz"
      ? detail.scene.content.questions
      : [];
    // The server may have replaced local grades while recording this attempt.
    const verifiedPercentage = detail.scene.content?.type === "quiz"
      ? calculateQuizScore(quizQuestions, submittedQuiz?.kind === "reviewing" ? submittedQuiz.results : []).percentage
      : detail.quizScore;
    const quizScore = verifiedPercentage === undefined ? undefined : Math.round(verifiedPercentage);
    const knowledgePointScores = calculateKnowledgePointAssessmentScores({
      questions: quizQuestions,
      results: submittedQuiz?.kind === "reviewing" ? submittedQuiz.results : [],
      fallbackKnowledgePointIds: anchorKnowledgePointIds,
    });
    let evidenceState = adaptiveState;
    if (typeof quizScore === "number") {
      const threshold = plan.thresholds.enrichmentMasteryMin ?? 80;
      const weakKnowledgePointIds = knowledgePointScores
        .filter((item) => item.score < threshold)
        .map((item) => item.knowledgePointId);
      const masteredKnowledgePointIds = knowledgePointScores
        .filter((item) => item.score >= threshold)
        .map((item) => item.knowledgePointId);
      evidenceState = await persistState({
        action: "record-node-assessment",
        evidence: {
          id: `evidence-node-${sceneIdentity.stableSceneId}`,
          source: "node-quiz",
          score: quizScore,
          occurredAt: new Date().toISOString(),
          sceneId: sceneIdentity.stableSceneId,
          knowledgePointIds: anchorKnowledgePointIds,
          questionResults,
          knowledgePointScores,
          weakKnowledgePointIds,
          masteredKnowledgePointIds,
        },
      }).catch(() => adaptiveState);
    }
    // Only module mastery can add a resource here. Incorrect answers remain in
    // the quiz review/analysis flow and are surfaced to teacher analytics.
    const evaluation = evaluateAdaptiveBranchDecision({
      plan,
      state: evidenceState,
      nodeQuizScore: quizScore,
      anchorKnowledgePointIds,
      completedSceneId: sceneIdentity.stableSceneId,
      runtimeSceneId: sceneIdentity.runtimeSceneId,
      completedSceneTitle: detail.scene.title,
      questionResults,
      knowledgePointScores,
      isAutomaticCheckpoint: checkpointSceneIds.has(sceneIdentity.stableSceneId),
      phase: "after-module",
      remainingBudgetSec: remainingAdaptiveBudgetSec(evidenceState),
    });
    if (evaluation.evaluations.length) {
      await persistState({
        action: "record-trigger-evaluations",
        evaluations: evaluation.evaluations,
      }).catch(() => evidenceState);
    }
    if (evaluation.decision.action !== "insert") return;
    const resource = toQueuedResource(
      evaluation.decision.branch,
      evaluation.decision.reason,
      "after-current",
      sceneIdentity.runtimeSceneId,
    );
    if (resource) await insertResource(resource);
  }

  const handleActiveSceneChange = useCallback((scene: Scene) => {
    activeSceneRef.current = scene;
  }, []);

  async function handleResourceComplete(scene: Scene) {
    if (readOnly) return;
    const adaptiveScene = scene as Scene & {
      openpblAdaptiveInsertionId?: string;
      openpblAdaptiveLastScene?: boolean;
    };
    if (
      !adaptiveScene.openpblAdaptiveInsertionId ||
      !adaptiveScene.openpblAdaptiveLastScene ||
      switchingRef.current
    ) return;
    const insertionId = adaptiveScene.openpblAdaptiveInsertionId;
    const resource = insertedResources.find((item) => item.run.id === insertionId);
    switchingRef.current = true;
    try {
      if (resource) {
        await persistState({
          action: "upsert-branch-run",
          run: {
            ...resource.run,
            status: "completed",
            completedAt: new Date().toISOString(),
          },
        });
        return;
      }
      const persistedRun = adaptiveState.branchRuns.find(
        (run) => run.id === insertionId && run.status === "ready",
      );
      if (persistedRun) {
        await persistState({
          action: "upsert-branch-run",
          run: {
            ...persistedRun,
            status: "completed",
            completedAt: new Date().toISOString(),
          },
        });
        return;
      }
      if (insertionId.startsWith("micro-lesson:")) {
        await persistState({
          action: "complete-micro-lesson",
          lessonId: insertionId.slice("micro-lesson:".length),
        });
      }
    } catch {
      // The ready item stays in the persisted queue and can be retried safely.
    } finally {
      switchingRef.current = false;
    }
  }

  if (
    !readOnly && plan?.enabled
    && plan.status === "teacher-confirmed"
    && adaptiveState.enabled !== false
    && plan.pretest.questions.length > 0
    && !adaptiveState.pretestCompletedAt
  ) {
    return <AdaptivePretest plan={plan} onSubmit={handlePretestSubmit} variant={variant} />;
  }

  if (!readOnly && (preCoursePreparing || preCoursePreparationError)) {
    return (
      <div className={variant === "fullscreen"
        ? "grid h-dvh place-items-center overflow-y-auto bg-[var(--pbl-surface-soft)] p-6"
        : "grid h-full min-h-0 place-items-center overflow-y-auto bg-[var(--pbl-surface-soft)] p-6"}>
        <div className="max-w-md rounded-[12px] border border-cyan-200 bg-[var(--pbl-surface)] p-6 text-center shadow-sm">
          {preCoursePreparing ? <Loader2 className="mx-auto animate-spin text-cyan-800" size={28} /> : null}
          <h2 className="mt-3 text-lg font-bold text-[var(--pbl-text-strong)]">
            {preCoursePreparing ? "正在准备必需的先决知识回顾" : "先决知识回顾暂未准备好"}
          </h2>
          <p className="mt-2 text-sm leading-6 text-[var(--pbl-text-muted)]">
            {preCoursePreparationError
              ?? "准备完成后会直接从第一个回顾页面开始，连续学习完毕后再进入主课。"}
          </p>
          {preCoursePreparationError ? (
            <button
              className="mt-4 rounded-[8px] bg-cyan-950 px-4 py-2 text-sm font-bold text-white"
              onClick={() => {
                setPreCoursePreparationError(undefined);
                setPreCoursePreparing(true);
                void preparePreCourseResources(adaptiveState)
                  .catch((cause) => setPreCoursePreparationError(
                    cause instanceof Error ? cause.message : "先决知识补充准备失败",
                  ))
                  .finally(() => setPreCoursePreparing(false));
              }}
              type="button"
            >
              重新准备
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <span className="sr-only" aria-live="polite">
        Adaptive resources play in the main course player.
      </span>
      <div className="min-h-0 flex-1">
        <KnowledgeLectureQuizLockProvider attemptsBySceneId={lockedLectureAttempts}>
        <StudentStageHost
          completionSlot={!readOnly && getEarlyProjectAccess(course).enabled && isEarlyProjectWindow(course)
            ? <StudentEarlyProjectEntry course={course} studentId={studentId} /> : undefined}
          readOnly={readOnly}
          adaptiveInsertions={adaptiveInsertions}
          backHref={backHref}
          classroomId={classroomId}
          className="rounded-none border-0 bg-[var(--pbl-bg)]"
          courseId={course.id}
          knowledgeGraph={course.content.knowledgeGraph}
          courseMindMap={course.content.courseMindMap}
          knowledgePoints={course.content.knowledgePoints ?? []}
          onActiveSceneChange={handleActiveSceneChange}
          onSceneComplete={readOnly ? undefined : (detail) => {
            if (
              (detail.scene as Scene & { openpblAdaptiveInsertionId?: string })
                .openpblAdaptiveInsertionId
            ) {
              void handleResourceComplete(detail.scene);
            } else {
              void handleMainSceneComplete(detail).catch((error) => {
                toast.error('补充学习资源暂未加载', {
                  description: error instanceof Error ? error.message : '请检查网络连接后重试。',
                });
              });
            }
          }}
          prefetchClassroomIds={preparedClassroomIds}
          studentId={studentId}
          studentName={studentName}
          variant={variant}
        />
        </KnowledgeLectureQuizLockProvider>
      </div>
      {reviewAttempt ? (
        <KnowledgeLectureBoard
          attempt={reviewAttempt.attempt}
          courseId={course.id}
          initialQuestionId={reviewAttempt.questionId}
          initialThreads={lectureProgress?.knowledgeLectureTutorThreads ?? []}
          knowledgePointNames={knowledgePointNames}
          onClose={() => setReviewAttempt(undefined)}
          readOnly={readOnly}
          studentId={studentId}
        />
      ) : null}
    </div>
  );
}

function AdaptivePretest({
  plan,
  onSubmit,
  variant,
}: {
  plan: NonNullable<Course["content"]["adaptiveLearningPlan"]>;
  onSubmit: (answers: Record<string, AdaptiveAssessmentAnswer>) => Promise<void>;
  variant: "embedded" | "fullscreen";
}) {
  const [answers, setAnswers] = useState<Record<string, AdaptiveAssessmentAnswer>>({});
  const [submitting, setSubmitting] = useState(false);
  const [timedOut, setTimedOut] = useState(false);
  const [error, setError] = useState<string>();
  const questions = plan.pretest.questions.slice(0, 5);
  const durationSeconds = Math.max(60, Math.round(plan.pretest.estimatedMinutes * 60));
  const [remainingSeconds, setRemainingSeconds] = useState(durationSeconds);
  const answersRef = useRef(answers);
  const submitRef = useRef<(dueToTimeout?: boolean) => Promise<void>>(async () => undefined);
  const complete = questions.every((question) => {
    const answer = answers[question.id];
    if (question.type !== "matching") return typeof answer === "number";
    return Boolean(
      answer
      && typeof answer === "object"
      && (question.matchingPairs ?? []).every((pair) => answer[pair.left]),
    );
  });

  async function submitPretest(dueToTimeout = false) {
    if (submitting) return;
    const submittedAnswers = dueToTimeout
      ? Object.fromEntries(questions.map((question) => [
          question.id,
          answersRef.current[question.id] ?? (question.type === "matching" ? {} : -1),
        ]))
      : answersRef.current;
    if (dueToTimeout) {
      setTimedOut(true);
      setAnswers(submittedAnswers);
    }
    setSubmitting(true);
    setError(undefined);
    try {
      await onSubmit(submittedAnswers);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "提交失败");
    } finally {
      setSubmitting(false);
    }
  }

  useEffect(() => {
    answersRef.current = answers;
    submitRef.current = submitPretest;
  });

  useEffect(() => {
    const deadline = Date.now() + durationSeconds * 1000;
    const timer = window.setInterval(() => {
      const next = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
      setRemainingSeconds(next);
      if (next === 0) {
        window.clearInterval(timer);
        void submitRef.current(true);
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [durationSeconds]);

  const minutes = Math.floor(remainingSeconds / 60);
  const seconds = remainingSeconds % 60;

  return (
    <div className={`${variant === "fullscreen" ? "h-dvh" : "h-full min-h-0"} overflow-y-auto bg-[radial-gradient(circle_at_top_left,#cffafe_0,transparent_32%),linear-gradient(145deg,#f8fafc,#fff)] p-5 sm:p-8`}>
      <div className="mx-auto max-w-3xl">
        <div className="flex items-start gap-3">
          <span className="grid h-11 w-11 shrink-0 place-items-center rounded-[10px] bg-cyan-950 text-white">
            <BookOpenCheck size={21} />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-[11px] font-black uppercase tracking-[0.18em] text-cyan-800">
              课前热身
            </p>
            <h2 className="font-editorial mt-1 text-2xl font-semibold text-[var(--pbl-text-strong)]">
              先来做{questions.length}道小题
            </h2>
            <p className="mt-1 text-sm leading-6 text-[var(--pbl-text-muted)]">按你的第一感觉作答即可。</p>
          </div>
          <div
            aria-label={`剩余时间 ${minutes} 分 ${seconds} 秒`}
            className={`flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-bold tabular-nums ${
              remainingSeconds <= 30
                ? "border-rose-200 bg-rose-50 text-rose-700"
                : "border-cyan-200 bg-[var(--pbl-surface)]/80 text-cyan-900"
            }`}
            role="timer"
          >
            <Clock3 size={15} />
            {minutes}:{seconds.toString().padStart(2, "0")}
          </div>
        </div>
        <div className="mt-6 space-y-4">
          {questions.map((question, questionIndex) => (
            <fieldset className="rounded-[10px] border border-[var(--pbl-border)] bg-[var(--pbl-surface)] p-4 shadow-sm" key={question.id}>
              <legend className="px-1 text-sm font-bold text-[var(--pbl-text-strong)]">
                {questionIndex + 1}. {question.prompt}
              </legend>
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                {question.type === "matching" ? (
                  (question.matchingPairs ?? []).map((pair) => {
                    const current = answers[question.id];
                    const matches = current && typeof current === "object" ? current : {};
                    return (
                      <label className="rounded-[8px] border border-[var(--pbl-border)] bg-[var(--pbl-surface-soft)]/60 p-3 text-xs" key={`${question.id}-${pair.left}`}>
                        <span className="mb-2 block font-bold text-[var(--pbl-text-strong)]">{pair.left}</span>
                        <select
                          aria-label={`为${pair.left}选择匹配项`}
                          className="w-full rounded-[7px] border border-[var(--pbl-border)] bg-[var(--pbl-surface)] px-2.5 py-2 text-[var(--pbl-text-muted)] outline-none focus:border-cyan-600"
                          onChange={(event) => setAnswers((currentAnswers) => ({
                            ...currentAnswers,
                            [question.id]: { ...matches, [pair.left]: event.target.value },
                          }))}
                          value={matches[pair.left] ?? ""}
                        >
                          <option value="">请选择匹配项</option>
                          {question.options.map((option) => <option key={option} value={option}>{option}</option>)}
                        </select>
                      </label>
                    );
                  })
                ) : question.options.map((option, optionIndex) => {
                  const selected = answers[question.id] === optionIndex;
                  return (
                    <label
                      className="pbl-choice flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-[var(--pbl-border)] px-3 py-2.5 text-left text-[13px] leading-5 text-[var(--pbl-text-muted)] hover:bg-[var(--pbl-student-soft)] [--pbl-choice-accent:var(--pbl-student)]"
                      key={`${question.id}-${optionIndex}`}
                    >
                      <input type="radio" name={`adaptive-pretest-${question.id}`} className="mt-0.5 size-4 shrink-0 accent-cyan-800" checked={selected} onChange={() => setAnswers((current) => ({ ...current, [question.id]: optionIndex }))} />
                      <span>{option}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          ))}
        </div>
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-cyan-200 bg-[var(--pbl-surface)] p-4">
          <p className="text-xs text-[var(--pbl-text-muted)]">
            {timedOut
              ? "时间已到，未完成的题目已标记为“不会”。"
              : complete
              ? "检查已完成。系统只会在确有必要时，于主课开始前连续播放相应回顾内容。"
              : `还需完成 ${questions.length - Object.keys(answers).length} 题。`}
          </p>
          <button
            className="inline-flex h-10 items-center gap-2 rounded-[8px] bg-cyan-950 px-5 text-sm font-bold text-white hover:bg-cyan-900 disabled:cursor-not-allowed disabled:opacity-40"
            disabled={(!complete && !timedOut) || submitting}
            onClick={() => void submitPretest(timedOut)}
            type="button"
          >
            {submitting ? <Loader2 className="animate-spin" size={15} /> : <CheckCircle2 size={15} />}
            {submitting ? "正在提交" : timedOut ? "重新提交" : "开始学习"}
          </button>
        </div>
        {error ? <p className="mt-2 text-right text-xs text-rose-700">{error}</p> : null}
      </div>
    </div>
  );
}
