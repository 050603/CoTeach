import { BookOpen } from "lucide-react";
import { earlyProjectClassroomId } from "@/lib/classroom/early-project-access";
import type { Course } from "@/lib/session/types";

export function ProjectLearningMaterialsLink({ course }: { course: Course }) {
  if (!earlyProjectClassroomId(course) && !course.platformContext?.offeringId) return null;
  return (
    <a className="inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs font-semibold text-[var(--pbl-student)] hover:bg-[var(--pbl-student-soft)] focus-visible:outline-2 focus-visible:outline-[var(--pbl-student)]"
      href={`/student/classroom/${encodeURIComponent(course.id)}/materials`} target="_blank" rel="noopener noreferrer" title="在新标签页打开学习资料">
      <BookOpen aria-hidden="true" size={16} />
      学习资料
    </a>
  );
}
