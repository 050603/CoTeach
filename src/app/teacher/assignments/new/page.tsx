import { initialTeacherRead } from "@/lib/assignments/initial-teacher-read";
import { getNewAssignmentTarget } from "@/lib/assignments/read";
import { AssignmentEditor } from "@/components/assignments/editor";

export default async function NewAssignmentPage({ searchParams }: {
  searchParams: Promise<{ offeringId?: string | string[]; chapterId?: string | string[] }>;
}) {
  const params = await searchParams;
  const offeringId = typeof params.offeringId === "string" ? params.offeringId : "";
  const chapterId = typeof params.chapterId === "string" ? params.chapterId : "";
  const initial = offeringId && chapterId
    ? await initialTeacherRead(claims => getNewAssignmentTarget(claims, offeringId, chapterId))
    : undefined;
  return <AssignmentEditor key={`${offeringId}:${chapterId}`} offeringId={offeringId} chapterId={chapterId} initial={initial} />;
}
