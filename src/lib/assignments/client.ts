import type {
  AssignmentAttempt, AssignmentBoard, AssignmentBoardMode, AssignmentEdit, AssignmentInfo, StudentAssignment, StudentAssignmentAction, TeacherAssignmentAction,
} from "./contract";
import { teacherPlatformFetch } from "@/lib/platform/client";

async function call<T>(role: "teacher" | "student", url: string, method = "GET", input?: unknown, signal?: AbortSignal): Promise<T> {
  const send = role === "teacher" ? teacherPlatformFetch : fetch;
  const response = await send(url, {
    method, signal, cache: "no-store", headers: {"Content-Type": "application/json", "X-OpenPBL-Role": role},
    body: input === undefined ? undefined : JSON.stringify(input),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw Object.assign(new Error(data?.message ?? "作业服务暂时不可用，请重试"), {
    code: data?.code, status: response.status,
  });
  return data;
}
const base = (id: string) => `/api/platform/activities/${encodeURIComponent(id)}`;
export function readBoard(id: string, mode: AssignmentBoardMode, signal: AbortSignal) {
  const query = mode === "present" ? "?present=1" : mode === "grading" ? "?view=grading" : "";
  return call<AssignmentBoard>("teacher", base(id) + "/assignment" + query, "GET", undefined, signal);
}
export function readAssignmentHistory(id: string, enrollmentId: string, signal: AbortSignal) {
  const params = new URLSearchParams({ view: "history", enrollmentId });
  return call<AssignmentAttempt[]>("teacher", base(id) + "/assignment?" + params, "GET", undefined, signal);
}
export async function readAssignmentSettings(id: string, signal: AbortSignal) {
  const result = await call<{activity: AssignmentInfo}>("teacher", base(id) + "/assignment?view=settings", "GET", undefined, signal);
  return result.activity;
}
export function updateBoard(id: string, input: TeacherAssignmentAction) {
  return call<AssignmentBoard>("teacher", base(id) + "/assignment", "POST", input);
}
export function readStudentAssignment(id: string) {
  return call<StudentAssignment>("student", base(id) + "/assignment/student");
}
export function writeStudentAssignment(id: string, input: StudentAssignmentAction) {
  return call<StudentAssignment>("student", base(id) + "/assignment/student", "POST", input);
}
export async function saveAssignment(scope: {offeringId: string; chapterId: string; id?: string; version?: number}, input: AssignmentEdit) {
  const url = scope.id ? base(scope.id) + "/manage"
    : `/api/platform/offerings/${encodeURIComponent(scope.offeringId)}/chapters/${encodeURIComponent(scope.chapterId)}/activities`;
  const result = await call<{activity:{id:string; version:number}}>("teacher", url, scope.id ? "PATCH" : "POST",
    {...input, ...(scope.id ? {version: scope.version} : {type: "Assignment"})});
  return { id: result.activity.id, version: result.activity.version };
}
