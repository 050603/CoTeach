import { getBoard } from "@/lib/assignments/read";
import { initialTeacherRead } from "@/lib/assignments/initial-teacher-read";
import Board from "./board";

function loadBoardSnapshot(activityId: string) {
  return initialTeacherRead(async claims => ({
    board: await getBoard(claims, activityId, "board"), now: Date.now(),
  }));
}

export default async function Page({ params }: { params: Promise<{ activityId: string }> }) {
  const { activityId } = await params;
  const initial = await loadBoardSnapshot(activityId);
  return <Board key={activityId} id={activityId} initial={initial?.board} initialNow={initial?.now} />;
}
