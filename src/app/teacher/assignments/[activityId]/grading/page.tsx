import { getBoard } from "@/lib/assignments/read";
import { initialTeacherRead } from "@/lib/assignments/initial-teacher-read";
import GradingPage from "./grading";

export default async function Page({ params }: { params: Promise<{ activityId: string }> }) {
  const { activityId } = await params;
  const initial = await initialTeacherRead(claims => getBoard(claims, activityId, "grading"));
  return <GradingPage key={activityId} id={activityId} initial={initial} />;
}
