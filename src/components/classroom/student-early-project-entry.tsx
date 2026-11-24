"use client";

import { useContext, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Loader2 } from "lucide-react";
import { PrimaryButton } from "@/components/ui";
import { boundedFetch } from "@/lib/browser/bounded-fetch";
import { StudentLearningCompletionContext } from "@/components/openmaic-bridge/student-course-review-context";
import { QUIZ_ATTEMPT_SAVED_EVENT } from "@openmaic/lib/quiz/persistence";
import { canStudentAccessStage, getEarlyProjectAccess, getEarlyProjectEligibility, isEarlyProjectWindow } from "@/lib/classroom/early-project-access";
import { useSession } from "@/lib/session/store";
import type { Course } from "@/lib/session/types";

/** Mounted by the completion report, after the main lesson and saved quiz recap. */
export function StudentEarlyProjectEntry({ course, studentId }: { course: Course; studentId: string }) {
  const router = useRouter();
  const session = useSession();
  const refreshRef = useRef(session.refresh);
  useEffect(() => { refreshRef.current = session.refresh; }, [session.refresh]);
  const [entering, setEntering] = useState(false);
  const [requestedWindowId, setRequestedWindowId] = useState<string>();
  const [error, setError] = useState<string>();
  const access = getEarlyProjectAccess(course);
  const entryRequested = requestedWindowId === access.windowId;
  const visible = access.enabled && isEarlyProjectWindow(course);
  const entered = canStudentAccessStage(course, studentId, "make");
  const learning = useContext(StudentLearningCompletionContext);
  const eligibility = getEarlyProjectEligibility(course, studentId, learning?.mainScenes);
  const waitingForPages = learning?.mainScenes.some(scene => !learning.savedSceneIds.has(scene.id));

  useEffect(() => {
    if (!visible) return;
    // The report may open while the final scene/quiz write is still finishing.
    // Refresh only here and on a successful save, without an extra polling loop.
    const refresh = () => { void refreshRef.current("student").catch(() => undefined); };
    const progressSaved = (event: Event) => {
      const detail = (event as CustomEvent<{ courseId?: string; studentId?: string }>).detail;
      if (detail?.courseId === course.id && detail.studentId === studentId) refresh();
    };
    refresh();
    window.addEventListener("openpbl:learning-progress-saved", progressSaved);
    window.addEventListener(QUIZ_ATTEMPT_SAVED_EVENT, refresh);
    window.addEventListener("openpbl:knowledge-lecture-server-graded", refresh);
    window.addEventListener("online", refresh);
    return () => {
      window.removeEventListener("openpbl:learning-progress-saved", progressSaved);
      window.removeEventListener(QUIZ_ATTEMPT_SAVED_EVENT, refresh);
      window.removeEventListener("openpbl:knowledge-lecture-server-graded", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [course.id, studentId, visible]);

  useEffect(() => {
    // Wait for the authoritative course snapshot before mounting a guarded page.
    if (entryRequested && entered) router.push(`/student/ai-collaboration/${course.id}`);
  }, [course.id, entered, entryRequested, router]);

  async function enterProject() {
    if (entering || (!eligibility.eligible && !entered && !entryRequested)) return;
    if (entered) {
      router.push(`/student/ai-collaboration/${course.id}`);
      return;
    }
    setEntering(true);
    setError(undefined);
    try {
      if (!entryRequested) {
        const response = await boundedFetch(`/api/courses/${encodeURIComponent(course.id)}/early-project-access/enter`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-OpenPBL-Role": "student" },
          body: JSON.stringify({ windowId: access.windowId }),
        });
        const payload = await response.json() as { message?: string; error?: string };
        if (!response.ok) throw new Error(payload.message || payload.error || "暂时无法进入项目，请重试。");
        setRequestedWindowId(access.windowId);
      }
      await refreshRef.current("student");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "暂时无法进入项目，请重试。");
    } finally {
      setEntering(false);
    }
  }

  if (!visible) return null;
  return (
    <div className="flex w-full flex-col items-center gap-3 rounded-xl border border-[var(--pbl-student-border)] bg-[var(--pbl-student-soft)] px-5 py-5 text-center">
      <p className="text-base font-semibold text-[var(--pbl-text-strong)]">{entered ? "继续你的项目实践" : "准备好开始项目了吗？"}</p>
      {entered || eligibility.eligible || !waitingForPages ? (
        <p className="max-w-md text-sm leading-6 text-[var(--pbl-text-muted)]">
          {entered || eligibility.eligible ? "教师已开放提前实践。现在进入属于额外时间，正式项目计时从教师切换阶段后开始。" : eligibility.reason}
        </p>
      ) : null}
      {error ? <p className="max-w-md text-xs leading-5 text-[var(--pbl-danger)]" role="alert">{error}</p> : null}
      {entryRequested && !entered && !entering && !error ? <p className="max-w-md text-xs leading-5 text-[var(--pbl-text-muted)]" role="status">进入已确认，正在等待课堂状态同步。可点击下方按钮重试同步。</p> : null}
      <PrimaryButton className="mt-1 min-h-11 w-full max-w-[220px]" tone="green" disabled={entering || (!eligibility.eligible && !entered && !entryRequested)} onClick={() => void enterProject()} type="button">
        {entering ? "正在进入…" : entered ? "继续项目实践" : entryRequested ? "同步后进入项目" : "提前开始项目"}
        {entering ? <Loader2 size={16} className="animate-spin" /> : <ArrowRight size={16} />}
      </PrimaryButton>
    </div>
  );
}
