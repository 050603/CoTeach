import { AssignmentEditor } from "@/components/assignments/editor";

export default async function EditAssignmentPage({ params }: { params: Promise<{ activityId: string }> }) {
  const { activityId } = await params;
  return <AssignmentEditor key={activityId} activityId={activityId} />;
}
