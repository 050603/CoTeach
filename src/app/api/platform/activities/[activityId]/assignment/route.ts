import { assignmentRoute } from "@/lib/assignments/http";
import { getAssignmentSettings, getBoard } from "@/lib/assignments/read";
import { changeBoard, teacherActionSchema } from "@/lib/assignments/teacher";

export const runtime = "nodejs";
export const GET = assignmentRoute("teacher", async (claims, id, request) => {
  const params = new URL(request.url).searchParams;
  if (params.get("present") === "1") return getBoard(claims, id, "present");
  if (params.get("view") === "settings") return { activity: await getAssignmentSettings(claims, id) };
  return getBoard(claims, id, params.get("view") === "grading" ? "grading" : "board");
});
export const POST = assignmentRoute("teacher", async (claims,id,request) => {
  await changeBoard(claims,id,teacherActionSchema.parse(await request.json()));
  return getBoard(claims,id);
});
