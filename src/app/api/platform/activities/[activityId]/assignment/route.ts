import { assignmentRoute } from "@/lib/assignments/http";
import { getBoard } from "@/lib/assignments/read";
import { changeBoard, teacherActionSchema } from "@/lib/assignments/teacher";

export const runtime = "nodejs";
export const GET = assignmentRoute("teacher", (claims,id,request) =>
  getBoard(claims,id,new URL(request.url).searchParams.get("present") === "1"));
export const POST = assignmentRoute("teacher", async (claims,id,request) => {
  await changeBoard(claims,id,teacherActionSchema.parse(await request.json()));
  return getBoard(claims,id);
});
