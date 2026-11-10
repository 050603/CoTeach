"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { CodeAiCollaboration } from "@/components/views/student/code-ai-collaboration";
import { DocumentAiCollaboration } from "@/components/views/student/document-ai-collaboration";
import { useRealtimeSync } from "@/hooks/use-realtime-sync";
import { useCourse, useHydrated, useSession } from "@/lib/session/store";
import { normalizePblCourseConfig } from "@/lib/pbl-course-config";
import { OtherArtifactCollaboration } from "@/components/views/student/other-artifact-collaboration";
import { StudentResourceProjection } from "@/components/classroom/simple-stage-resources";
import { StudentShowcaseProvider } from "@/components/showcase/student-showcase-projection";
import { getStudentStageIndex } from "@/lib/classroom/early-project-access";
import { StudentProjectedTeacherResource } from "@/components/openmaic-bridge/teacher-stage-resources";
import { PrimaryButton } from "@/components/ui";
import { useClassroomResourcePreparation } from "@/hooks/use-classroom-resource-preparation";
import { StudentResourceCacheProvider } from "@/components/classroom/student-resource-cache-context";

export default function StudentAiCollaborationPage() {
  const params = useParams<{ id: string }>();
  const course = useCourse(params.id);
  const hydrated = useHydrated();
  const { studentId, user } = useSession();
  const cache = useClassroomResourcePreparation({ courseId: course?.id,
    classroomId: course?.aiLearningClassroomId || course?.content?._openmaicClassroomId,
    studentId, status: course?.status, enabled: hydrated && user.role === "student" && Boolean(studentId) });
  return <StudentResourceCacheProvider value={cache.scope} getScope={cache.getScope} confirmation={cache.confirmation}>
    <StudentShowcaseProvider course={course}><StudentAiCollaborationContent /></StudentShowcaseProvider>
  </StudentResourceCacheProvider>;
}

function StudentAiCollaborationContent() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const course = useCourse(params.id);
  const hydrated = useHydrated();
  const { studentId } = useSession();
  const [optionalProjectionKey, setOptionalProjectionKey] = useState<string>();
  useRealtimeSync(params.id);
  const teacherStage = course?.stages[course.currentStageIndex];
  const currentStage = course?.stages[getStudentStageIndex(course, studentId ?? "")];
  const makeArtifactMode = normalizePblCourseConfig(course?.pblConfig).makeArtifactMode;
  const returningToClassroom = Boolean(
    hydrated
    && course
    && (course.status !== "teaching"
      || currentStage?.view !== "ai-collaboration"),
  );
  const artifactType = makeArtifactMode === "python" || makeArtifactMode === "c"
    ? makeArtifactMode
    : "document";

  useEffect(() => {
    if (!returningToClassroom || !course) return;
    router.replace(`/student/classroom/${course.id}`);
  }, [course, returningToClassroom, router]);

  if (returningToClassroom) {
    return (
      <div className="grid min-h-screen place-items-center bg-[var(--pbl-bg)] text-sm text-stone-500">
        正在进入新的课堂阶段…
      </div>
    );
  }

  // Projection always follows the teacher's actual stage, including early practice.
  const uploadedProjection = course?.uiState?.resourceProjection?.stageKey === teacherStage?.key
    ? course?.uiState?.resourceProjection : undefined;
  const projectedResource = uploadedProjection
    ? course?.resources?.find(resource => resource.id === uploadedProjection.resourceId) : undefined;
  const teacherProjection = course?.uiState?.teacherResourceProjection?.stageKey === teacherStage?.key
    ? course?.uiState?.teacherResourceProjection : undefined;
  const projectionKey = teacherProjection ? `${teacherProjection.classroomId}:${teacherProjection.startedAt}` : undefined;
  const optionalProjection = teacherProjection?.mode === "optional" ? teacherProjection : undefined;
  const viewingTeacherProjection = teacherProjection && (!optionalProjection || optionalProjectionKey === projectionKey)
    ? teacherProjection : undefined;
  const workspace = currentStage?.key === "make" && makeArtifactMode === "other"
    ? <OtherArtifactCollaboration courseId={params.id} />
    : artifactType === "python" || artifactType === "c" ? (
      <CodeAiCollaboration
        courseId={params.id}
        language={artifactType}
      />
    ) : <DocumentAiCollaboration courseId={params.id} />;

  return (
    <>
      <div inert={Boolean(viewingTeacherProjection || (projectedResource && uploadedProjection))}>{workspace}</div>
      {optionalProjection && !viewingTeacherProjection ? <div className="fixed inset-x-4 top-[4.5rem] z-[80] flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--pbl-teacher-border)] bg-[var(--pbl-surface)] px-4 py-3 shadow-lg">
        <p className="text-sm font-semibold">教师正在投屏：{optionalProjection.title}</p>
        <PrimaryButton onClick={() => setOptionalProjectionKey(projectionKey)} type="button" variant="outline">查看投屏</PrimaryButton>
      </div> : null}
      {viewingTeacherProjection ? <StudentProjectedTeacherResource
        projection={viewingTeacherProjection}
        projectionVersion={course?.uiState?.projectionVersion}
        onClose={optionalProjection ? () => setOptionalProjectionKey(undefined) : undefined}
      /> : null}
      {projectedResource && uploadedProjection ? (
        <StudentResourceProjection course={course} projection={uploadedProjection} resource={projectedResource} />
      ) : null}
    </>
  );
}
