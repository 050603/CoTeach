'use client';

import { useCallback, useContext, useEffect, useId, useReducer, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ArrowRight } from 'lucide-react';
import { useKnowledgeLectureQuizAttempts } from '@/components/openmaic-bridge/knowledge-lecture-quiz-lock';
import { StudentLearningCompletionContext, useStudentCourseReview } from '@/components/openmaic-bridge/student-course-review-context';
import { useTeacherPreviewLearning } from '@/components/openmaic-bridge/teacher-preview-context';
import { useI18n } from '@openmaic/lib/hooks/use-i18n';
import { useStageStore } from '@openmaic/lib/store';
import type { Scene } from '@openmaic/lib/types/stage';
import { summarizeScenes, type SubmissionReader } from '@openmaic/lib/classroom/complete-summary';
import { PLAYBACK_COMPLETION_PERCENT } from '@openmaic/lib/progress/playback-coverage';
import { readSubmittedState } from '@openmaic/lib/quiz/persistence';
import type { QuestionResult } from '@openmaic/lib/quiz/grading';
import styles from './classroom-complete.module.css';

const confetti = [
  [-84, -60, -210], [-52, -86, 170], [-14, -91, -160], [31, -87, 220],
  [70, -70, -230], [91, -29, 180], [86, 22, -190], [63, 67, 240],
  [24, 86, -160], [-22, 87, 200], [-67, 64, -220], [-90, 20, 190],
  [-91, -25, -170], [-70, -80, 250], [63, -87, -200], [89, 55, 230],
] as const;

function CompletionMark() {
  return (
    <div className={styles.mark} aria-hidden="true">
      <svg viewBox="0 0 200 200" fill="none" focusable="false">
        <circle cx="100" cy="100" r="74" className={styles.halo} />
        <circle cx="100" cy="100" r="63" className={styles.pulse} />
        <circle cx="100" cy="100" r="63" className={`${styles.pulse} ${styles.secondPulse}`} />
        <circle cx="100" cy="100" r="76" pathLength="1" className={styles.rim} />
        <g className={styles.seal}>
          <path d="M67 135L62 177L82 165L97 180L103 139M98 140L105 180L120 165L140 177L133 134" className={styles.ribbon} />
          <circle cx="100" cy="100" r="61" className={styles.disc} />
          <circle cx="100" cy="100" r="52" className={styles.innerRim} />
          <path d="M73 101L92 120L128 81" pathLength="1" className={styles.checkmark} />
        </g>
        <g transform="translate(100 100)">
          {confetti.map(([x, y, rotation], index) => (
            <g key={index} className={styles.confetti} style={{
              '--confetti-x': `${x}px`, '--confetti-y': `${y}px`,
              '--confetti-turn': `${rotation}deg`, '--confetti-delay': `${.48 + index % 4 * .07}s`,
            } as CSSProperties}>
              {index % 3 === 0 ? <circle r="2.4" />
                : index % 3 === 1 ? <path d="M0 -4L1.3 -1.3L4 0L1.3 1.3L0 4L-1.3 1.3L-4 0L-1.3 -1.3Z" />
                  : <rect x="-2" y="-4" width="4" height="8" rx="1" />}
            </g>
          ))}
        </g>
      </svg>
    </div>
  );
}

interface ClassroomCompletePageProps {
  readonly scenes: Scene[];
  readonly title: string;
  readonly onReviewScene?: (sceneId: string) => void;
  readonly readSubmission?: SubmissionReader;
  readonly unsavedQuizIds?: ReadonlySet<string>;
  readonly completionSlot?: ReactNode;
}

export function ClassroomCompletePage({ scenes, title, onReviewScene, readSubmission: readSubmissionProp, unsavedQuizIds, completionSlot }: ClassroomCompletePageProps) {
  const { quizStorageSceneId } = useTeacherPreviewLearning();
  const readPreviewSubmission = useCallback<SubmissionReader>((sceneId) => readSubmittedState(quizStorageSceneId(sceneId)), [quizStorageSceneId]);
  const readSubmission = readSubmissionProp ?? readPreviewSubmission;
  const readOnly = useStudentCourseReview();
  const learningCompletion = useContext(StudentLearningCompletionContext);
  const { t } = useI18n();
  const headingId = useId();
  const [, refresh] = useReducer((value: number) => value + 1, 0);
  const serverResults = useRef(new Map<string, { reader: SubmissionReader; results: QuestionResult[] }>());

  useEffect(() => {
    if (readOnly) return;
    const onGraded = (event: Event) => {
      const detail = (event as CustomEvent<{ sceneId?: string; results?: QuestionResult[] }>).detail;
      if (!detail?.sceneId || !scenes.some((scene) => scene.id === detail.sceneId)) return;
      if (Array.isArray(detail.results)) serverResults.current.set(detail.sceneId, { reader: readSubmission, results: detail.results });
      refresh();
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || scenes.some((scene) =>
        event.key === `quizAnswers:${quizStorageSceneId(scene.id)}` || event.key === `quizResults:${quizStorageSceneId(scene.id)}`)) refresh();
    };
    window.addEventListener('openpbl:knowledge-lecture-server-graded', onGraded);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('openpbl:knowledge-lecture-server-graded', onGraded);
      window.removeEventListener('storage', onStorage);
    };
  }, [scenes, readSubmission, readOnly, quizStorageSceneId]);

  const { quiz, assessment } = summarizeScenes(scenes, (sceneId) => {
    const saved = readSubmission(sceneId);
    const latest = serverResults.current.get(sceneId);
    // A refreshed provider supersedes events received against an older snapshot.
    return !readOnly && latest?.reader === readSubmission
      ? { kind: 'reviewing', answers: saved?.answers ?? {}, results: latest.results } : saved;
  });
  const fullyGraded = quiz?.pct !== undefined;
  const reviewLabel = assessment?.unsubmittedCount ? 'continueQuiz'
    : !fullyGraded ? 'reviewAnswers' : assessment?.reviewCount ? 'reviewMistakes' : 'reviewQuiz';
  const guidance = assessment?.unsubmittedCount ? 'unfinishedGuidance'
    : !fullyGraded ? 'pendingGuidance' : assessment?.reviewCount ? 'mistakesGuidance' : 'allCorrectGuidance';
  const [showAllPages, setShowAllPages] = useState(false);
  const pages = learningCompletion?.mainScenes.map((scene, index) => {
    const completed = learningCompletion.completedSceneIds.has(scene.id);
    const awaitingSave = completed && !learningCompletion.savedSceneIds.has(scene.id);
    const needsQuizReceipt = !readOnly && completed && unsavedQuizIds?.has(scene.id);
    const percent = learningCompletion.playbackPercentByScene?.get(scene.id);
    const status = needsQuizReceipt ? '小测待保存' : awaitingSave ? '待同步' : completed ? '已完成'
      : readOnly ? '未完成' : scene.type === 'quiz' ? '继续小测' : scene.type === 'interactive' ? '继续互动' : '待补学';
    return { scene, index, completed, awaitingSave, percent, status, needsReview: !completed || needsQuizReceipt };
  }) ?? [];
  const followUp = pages.filter(page => page.needsReview || page.awaitingSave);
  const awaitingSaveCount = pages.filter(page => page.awaitingSave).length;
  const hasRemainingLearning = followUp.length > 0
    || Boolean(learningCompletion && assessment?.unsubmittedCount);
  const visiblePages = showAllPages ? pages : followUp;
  const heading = readOnly && scenes.length ? '本课回看'
    : hasRemainingLearning ? t('classroomComplete.reviewTitle')
      : t(`classroomComplete.${scenes.length ? 'headline' : 'emptyHeadline'}`);

  return (
    <section className={styles.page} aria-labelledby={headingId}>
      <span className="sr-only" role="status">{readOnly || hasRemainingLearning ? heading : t('classroomComplete.announcement')}</span>
      <div className={styles.content} data-learning-incomplete={hasRemainingLearning || undefined}>
        {scenes.length > 0 && !readOnly && !hasRemainingLearning && <CompletionMark />}
        <header className={styles.copy}>
          <h2 id={headingId}>{heading}</h2>
          {title && <p className={styles.courseTitle}>{title}</p>}
          {scenes.length === 0 && <p className={styles.emptyDescription}>{t('classroomComplete.emptyDescription')}</p>}
        </header>

        {pages.length > 0 && (
          <div className={styles.followUp}>
            <div className={styles.progressHeader}>
              <p role="status">
                已完成 {pages.filter(page => page.completed).length} / {pages.length} 页
                {awaitingSaveCount > 0 && ` · ${awaitingSaveCount} 页待同步`}
              </p>
              {followUp.length < pages.length && (
                <button type="button" aria-expanded={showAllPages} onClick={() => setShowAllPages(value => !value)}>
                  {!showAllPages ? '查看全部页面' : followUp.length ? '只看待完成' : '收起详情'}
                </button>
              )}
            </div>
            {visiblePages.length > 0 && <>
              {pages.some(page => page.percent !== undefined) && (
                <p className={styles.progressHint}>{readOnly ? '以下为课堂结束时的记录，回看不会更新进度。'
                  : <>每页讲解累计播放 {PLAYBACK_COMPLETION_PERCENT}% 即可完成，倍速播放也计入进度。</>}</p>
              )}
              <ul key={showAllPages ? 'all' : 'pending'} className={styles.pageList} aria-label={showAllPages ? '全部页面' : '待完成页面'}>
                {visiblePages.map(({ scene, index, percent, status, needsReview }) => (
                  <li key={scene.id}>
                    <button type="button" disabled={!onReviewScene} onClick={() => onReviewScene?.(scene.id)}>
                      <span className={styles.pageNumber}>第 {index + 1} 页</span>
                      <span className={styles.pageTitle}>{scene.title}</span>
                      <span className={styles.pageStatus} data-pending={needsReview || undefined}>
                        {percent !== undefined && <span>{percent}%</span>}
                        {status}
                      </span>
                      {onReviewScene && <ArrowRight size={16} className="shrink-0" aria-hidden="true" />}
                    </button>
                  </li>
                ))}
              </ul>
            </>}
            {awaitingSaveCount > 0 && <p className={styles.progressHint}>保持页面打开，进度会自动重试同步。</p>}
          </div>
        )}

        {assessment && (
          <div className={styles.recap} role="group" aria-label={t('classroomComplete.quizReview')} aria-live="polite" aria-atomic="true">
            <dl className={styles.stats}>
              <div>
                <dt>{t('classroomComplete.submittedLabel')}</dt>
                <dd>{t('classroomComplete.submittedQuestions', { count: assessment.submittedCount, total: assessment.questionCount })}</dd>
              </div>
              <div>
                <dt>{t('classroomComplete.correctLabel')}</dt>
                <dd>{t('classroomComplete.questionCount', { count: assessment.correctCount })}</dd>
              </div>
              <div>
                <dt>{t(`classroomComplete.${fullyGraded ? 'accuracyLabel' : assessment.pendingCount ? 'pendingLabel' : 'unsubmittedLabel'}`)}</dt>
                <dd className={fullyGraded ? styles.accuracy : undefined}>{fullyGraded
                  ? t('classroomComplete.accuracyPercent', { percent: Math.round(assessment.correctCount / assessment.questionCount * 100) })
                  : t('classroomComplete.questionCount', { count: assessment.pendingCount || assessment.unsubmittedCount })}</dd>
              </div>
            </dl>
            <p className={styles.guidance}>{readOnly ? '以上为本次课堂保存的作答情况，可继续回看题目与解析。' : t(`classroomComplete.${guidance}`)}</p>
          </div>
        )}

        {!readOnly && completionSlot ? <div className={styles.completionSlot}>{completionSlot}</div> : null}

        {onReviewScene && scenes.length > 0 && (
          <nav className={styles.actions}>
            {assessment && (
              <button type="button" className={styles.primaryAction} onClick={() => onReviewScene(assessment.reviewSceneId)}>
                {readOnly ? '回看题目与解析' : t(`classroomComplete.${reviewLabel}`)}<ArrowRight size={18} aria-hidden="true" />
              </button>
            )}
            <button type="button" className={assessment ? styles.secondaryAction : styles.primaryAction} onClick={() => onReviewScene(scenes[0].id)}>
              {t('classroomComplete.reviewCourse')}{!assessment && <ArrowRight size={18} aria-hidden="true" />}
            </button>
          </nav>
        )}
      </div>
    </section>
  );
}

export function ClassroomCompletePageConnected({ onReviewScene, completionSlot }: { readonly onReviewScene?: (sceneId: string) => void; readonly completionSlot?: ReactNode }) {
  const { quizStorageSceneId } = useTeacherPreviewLearning();
  const readOnly = useStudentCourseReview();
  const stage = useStageStore((state) => state.stage);
  const scenes = useStageStore((state) => state.scenes);
  const attempts = useKnowledgeLectureQuizAttempts();
  const attemptForScene = useCallback((scene: Scene) =>
    (scene.outlineId ? attempts.get(scene.outlineId) : undefined) ?? attempts.get(scene.id), [attempts]);
  const unsavedQuizIds = new Set(scenes
    .filter(scene => scene.type === 'quiz' && scene.lectureSectionId && !attemptForScene(scene)?.submittedAt)
    .map(scene => scene.id));
  const readSubmission = useCallback<SubmissionReader>((sceneId) => {
    const scene = scenes.find((item) => item.id === sceneId);
    const attempt = scene && attemptForScene(scene);
    if (!attempt) return readOnly ? null : readSubmittedState(quizStorageSceneId(sceneId));
    return {
      kind: 'reviewing',
      answers: Object.fromEntries(attempt.questions.map((question) => [question.questionId, question.rawAnswer ?? question.answer ?? ''])),
      results: attempt.questions.map((question) => ({
        questionId: question.questionId,
        correct: question.correct,
        status: question.gradingStatus === 'pending' || question.gradingStatus === 'failed' ? 'pending' : 'graded',
        earned: question.earned,
      })),
    };
  }, [attemptForScene, scenes, readOnly, quizStorageSceneId]);
  return <ClassroomCompletePage scenes={scenes} title={stage?.name ?? ''} onReviewScene={onReviewScene} readSubmission={readSubmission} unsavedQuizIds={unsavedQuizIds} completionSlot={completionSlot} />;
}
