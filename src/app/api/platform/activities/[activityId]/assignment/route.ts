import { assignmentRoute } from "@/lib/assignments/http";
import { getAssignmentHistory, getAssignmentSettings, getBoard } from "@/lib/assignments/read";
import { z } from "zod";
import { changeBoard, teacherActionSchema } from "@/lib/assignments/teacher";

export const runtime = "nodejs";
export const GET = assignmentRoute("teacher", async (claims, id, request) => {
  const params = new URL(request.url).searchParams;
  if (params.get("present") === "1") return getBoard(claims, id, "present");
  if (params.get("view") === "settings") return { activity: await getAssignmentSettings(claims, id) };
  if (params.get("view") === "history") return getAssignmentHistory(claims, id, z.string().min(1).max(200).parse(params.get("enrollmentId")));
  return getBoard(claims, id, params.get("view") === "grading" ? "grading" : "board");
});
export const POST = assignmentRoute("teacher", async (claims,id,request) => {
  const action = teacherActionSchema.parse(await request.json());
  await changeBoard(claims,id,action);
  return getBoard(claims,id,action.action === "grade" || action.action === "publish" ? "grading" : "board");
});
