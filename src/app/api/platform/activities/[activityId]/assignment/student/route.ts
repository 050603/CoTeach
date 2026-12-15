import { assignmentRoute } from "@/lib/assignments/http";
import { getStudentAssignment } from "@/lib/assignments/read";
import { saveStudentAssignment, studentActionSchema } from "@/lib/assignments/student";

export const runtime = "nodejs";
export const GET = assignmentRoute("student", (claims,id) => getStudentAssignment(claims,id));
export const POST = assignmentRoute("student", async (claims,id,request) => {
  await saveStudentAssignment(claims,id,studentActionSchema.parse(await request.json()));
  return getStudentAssignment(claims,id);
});
