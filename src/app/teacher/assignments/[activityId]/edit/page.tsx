import { initialTeacherRead } from "@/lib/assignments/initial-teacher-read";
import { getAssignmentSettings } from "@/lib/assignments/read";
import { AssignmentEditor } from "@/components/assignments/editor";

export default async function EditAssignmentPage({ params }: { params: Promise<{ activityId: string }> }) {
  const { activityId } = await params;
  const initial = await initialTeacherRead(claims => getAssignmentSettings(claims, activityId));
  return <AssignmentEditor key={activityId} activityId={activityId} initial={initial} />;
}
