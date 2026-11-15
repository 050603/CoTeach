"use client";

import { useEffect, useRef, useState } from "react";
import { boundedFetch } from "@/lib/browser/bounded-fetch";
import { PROJECT_PRACTICE_INVALIDATION_EVENT, notifyProjectPracticeScopeStale, type ProjectPracticeInvalidation } from "@/lib/browser/project-practice-invalidation";
import { createProjectPracticeReadLane } from "@/lib/browser/project-practice-read-lane";
import type { ProjectPracticeSummary, ProjectPracticeStudentDetail } from "@/lib/project-practice/practice-read-contract";
import type { Course } from "@/lib/session/types";

type ReadSnapshot<T> = { key: string; data?: T; loading: boolean; error: string };

function usePracticeRead<T>(course: Course, studentId: string | undefined, active: boolean, intervalMs: number) {
  const courseId = course.id;
  const stageIndex = course.currentStageIndex;
  const stageVersion = course.stageVersion ?? 1;
  const key = `${courseId}:${stageIndex}:${stageVersion}:${studentId ?? "summary"}`;
  const [snapshot, setSnapshot] = useState<ReadSnapshot<T>>();
  const refreshRef = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    if (!active || !courseId) return;
    const endpoint = studentId ? `students/${encodeURIComponent(studentId)}` : "summary";
    const url = `/api/courses/${encodeURIComponent(courseId)}/project-practice/${endpoint}?stageIndex=${stageIndex}&stageVersion=${stageVersion}`;
    let denied = false;
    const read = async (signal: AbortSignal) => {
      if (denied || document.hidden || signal.aborted) return;
      setSnapshot(previous => ({ key, data: previous?.key === key ? previous.data : undefined, loading: true, error: "" }));
      try {
        const response = await boundedFetch(url, { cache: "no-store", signal, headers: { "X-OpenPBL-Role": "teacher" } });
        if (signal.aborted) return;
        denied = [401, 403, 404, 409].includes(response.status);
        if (denied) {
          setSnapshot({ key, loading: false, error: response.status === 409 ? "课堂阶段已更新，正在核对最新状态。" : "当前课堂或学生记录已不可访问。" });
          if (response.status === 409) notifyProjectPracticeScopeStale(courseId);
          return;
        }
        const body = await response.json();
        if (signal.aborted) return;
        if (!response.ok) {
          throw new Error(body?.message ?? body?.error?.message ?? "项目实践记录同步失败，请重试。");
        }
        if (body.courseId !== courseId || body.stageIndex !== stageIndex || body.stageVersion !== stageVersion || (studentId ? body.row?.student?.id !== studentId : !Array.isArray(body.rows))) {
          throw new Error("项目实践记录响应不完整，请重试。");
        }
        setSnapshot({ key, data: body as T, loading: false, error: "" });
      } catch (reason) {
        if (!signal.aborted && !denied) setSnapshot(previous => ({
          key, data: previous?.key === key ? previous.data : undefined, loading: false,
          error: reason instanceof Error ? reason.message : "项目实践记录同步失败，请重试。",
        }));
      }
    };
    let lane = createProjectPracticeReadLane(read, intervalMs);
    const refresh = () => { if (!document.hidden && !denied) lane.request(true); };
    refreshRef.current = () => {
      if (document.hidden) return;
      denied = false;
      lane.request(true);
    };
    const onVisibility = () => {
      lane.dispose();
      lane = createProjectPracticeReadLane(read, intervalMs);
      if (!document.hidden) refresh();
    };
    const onInvalidation = (event: Event) => {
      const detail = (event as CustomEvent<ProjectPracticeInvalidation>).detail;
      if (document.hidden || denied || detail?.courseId !== courseId || (studentId && detail.studentId && detail.studentId !== studentId)) return;
      lane.request(detail.immediate);
    };
    refresh();
    const poll = window.setInterval(() => { if (!document.hidden && !denied) lane.request(); }, intervalMs);
    window.addEventListener(PROJECT_PRACTICE_INVALIDATION_EVENT, onInvalidation);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      lane.dispose();
      window.clearInterval(poll);
      window.removeEventListener(PROJECT_PRACTICE_INVALIDATION_EVENT, onInvalidation);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisibility);
      refreshRef.current = undefined;
    };
  }, [key, courseId, stageIndex, stageVersion, studentId, active, intervalMs]);
  const current = snapshot?.key === key ? snapshot : undefined;
  return { data: current?.data, loading: active && (current?.loading ?? !current), error: current?.error ?? "", refresh: () => refreshRef.current?.() };
}

export function useProjectPracticeSummary(course: Course, active: boolean) {
  return usePracticeRead<ProjectPracticeSummary>(course, undefined, active, 5_000);
}

export function useProjectPracticeStudentDetail(course: Course, studentId: string, active: boolean) {
  return usePracticeRead<ProjectPracticeStudentDetail>(course, studentId || undefined, active && !!studentId, 2_000);
}
