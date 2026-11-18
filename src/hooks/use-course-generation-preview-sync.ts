"use client";

import { useEffect, useRef, useState } from "react";
import { useVisibilityPolling } from "./use-visibility-polling";

const ACTIVE_STATUSES = new Set(["queued", "pending", "running", "cancelling"]);
const POLL_MS = 3_000;

type Options = {
  courseId?: string;
  courseVersion?: number;
  classroomId?: string;
  refreshCourse: () => Promise<unknown>;
};

/** Follow this course's generation lifecycle without remounting its classroom player. */
export function useCourseGenerationPreviewSync({
  courseId,
  courseVersion,
  classroomId,
  refreshCourse,
}: Options): { refreshKey: string; previewClassroomId?: string; generationStatus?: string } {
  const [revision, setRevision] = useState(0);
  const [preview, setPreview] = useState<{ courseId: string; classroomId?: string; generationStatus?: string }>();
  const scopeKey = `${courseId ?? ""}:${courseVersion ?? ""}`;
  const [polling, setPolling] = useState<{ scopeKey: string; again: boolean }>();
  const deferredProbe = useRef(true);
  const current = useRef({ classroomId, refreshCourse });
  useEffect(() => {
    current.current = { classroomId, refreshCourse };
  }, [classroomId, refreshCourse]);

  useEffect(() => { deferredProbe.current = true; }, [scopeKey]);
  useVisibilityPolling({
    scopeKey, enabled: Boolean(courseId),
    intervalMs: polling?.scopeKey !== scopeKey || polling.again ? POLL_MS : false,
    request: async (signal) => {
        const headers = { "X-OpenPBL-Role": "teacher" };
        const response = await fetch(`/api/courses/${encodeURIComponent(courseId ?? "")}/generation`, {
          cache: "no-store", headers, signal,
        });
        if (!response.ok) throw new Error(`Generation status: ${response.status}`);
        const { job } = await response.json() as {
          job?: { status?: string; preview?: { classroomId?: string } | null } | null;
        };
        signal.throwIfAborted();
        const nextActive = ACTIVE_STATUSES.has(job?.status?.toLowerCase() ?? "");
        const stateResponse = await fetch(`/api/courses/${encodeURIComponent(courseId ?? "")}/state`, {
          cache: "no-store", headers, signal,
        });
        if (!stateResponse.ok) throw new Error(`Course state: ${stateResponse.status}`);
        const { course } = await stateResponse.json() as {
          course?: { aiLearningClassroomId?: string; content?: { _openmaicClassroomId?: string } };
        };
        signal.throwIfAborted();
        const nextClassroomId = course?.aiLearningClassroomId || course?.content?._openmaicClassroomId;
        return { nextActive, nextClassroomId, previewClassroomId: job?.preview?.classroomId, generationStatus: job?.status };
    },
    onData: ({ nextActive, nextClassroomId, previewClassroomId, generationStatus }) => {
        if (nextClassroomId && nextClassroomId !== current.current.classroomId) {
          void current.current.refreshCourse().catch(() => { /* The next read or foreground wake retries course hydration. */ });
        }
        setPreview((previous) => previous && previous.courseId === courseId
          && previous.classroomId === previewClassroomId && previous.generationStatus === generationStatus
          ? previous
          : { courseId: courseId!, classroomId: previewClassroomId, generationStatus });
        // Course-version promotion can precede enqueue. Keep one deferred
        // probe to discover that job, then stop once a terminal state is read.
        setPolling({ scopeKey, again: nextActive || deferredProbe.current });
        deferredProbe.current = false;
        setRevision((value) => value + 1);
    },
  });

  return {
    refreshKey: `${courseId ?? ""}:${revision}`,
    previewClassroomId: preview?.courseId === courseId ? preview?.classroomId : undefined,
    generationStatus: preview?.courseId === courseId ? preview?.generationStatus : undefined,
  };
}
