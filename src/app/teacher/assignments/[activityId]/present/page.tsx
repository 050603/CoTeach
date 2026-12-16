import { getBoard } from "@/lib/assignments/read";
import { initialTeacherRead } from "@/lib/assignments/initial-teacher-read";
import Presentation from "./presentation";

export default async function Page({ params }: { params: Promise<{ activityId: string }> }) {
  const { activityId } = await params;
  const initial = await initialTeacherRead(claims => getBoard(claims, activityId, "present"));
  return <Presentation key={activityId} id={activityId} initial={initial} />;
}
