import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import type { AuthClaims } from "@/lib/auth/session";
import { jsonError } from "@/lib/platform/http";
import { PlatformError } from "@/lib/platform/platform-error";
import { ZodError } from "zod";

export type AssignmentContext = {params:Promise<{activityId:string}>};
export function assignmentRoute(role:"teacher"|"student", run:(claims:AuthClaims,id:string,request:Request)=>Promise<unknown>) {
  return async (request:Request, context:AssignmentContext) => {
    if (request.method !== "GET") {
      const csrf = requireSameOrigin(request);
      if (csrf) return csrf;
    }
    const auth = await authenticateRequest(request,role);
    if ("response" in auth) return auth.response;
    try {
      const data = await run(auth.claims, (await context.params).activityId,request);
      if (data instanceof Response) return data;
      return Response.json(data,{headers:{"Cache-Control":"private, no-store"}});
    } catch (error) {
      if (error instanceof PlatformError) return jsonError(request,error.code,error.message,error.status);
      if (error instanceof ZodError || error instanceof SyntaxError) return jsonError(request,"INVALID_INPUT","请检查作业内容并重试",400);
      console.error("[assignment]",role,error instanceof Error ? error.name : "unknown error");
      return jsonError(request,"ASSIGNMENT_UNAVAILABLE","暂时无法处理作业，请稍后重试",503);
    }
  };
}
