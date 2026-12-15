import { z } from "zod";
import type { AuthClaims } from "@/lib/auth/session";
import { runMutationTransaction } from "@/lib/db/transaction-retry";
import { PlatformError } from "@/lib/platform/platform-error";
import { updateActivity } from "@/lib/platform/repository";
import { memberStatuses, teacherAccess } from "./access";
import { assignmentConfig } from "./config";
import type { TeacherAssignmentAction } from "./contract";

const id = z.string().min(1).max(200);
const date = z.string().datetime().nullable();
const gradeKey = {submissionId:id,version:z.number().int().nonnegative()};
export const teacherActionSchema = z.discriminatedUnion("action", [
  z.object({action:z.literal("extend"), enrollmentIds:z.array(id).min(1).max(2000), dueAt:date}),
  z.object({action:z.literal("deadline"),dueAt:date,version:z.number().int().positive()}),
  z.object({action:z.literal("grade"),...gradeKey,score:z.number().finite().nonnegative(),comment:z.string().max(5000)}),
  z.object({action:z.literal("publish"),grades:z.array(z.object(gradeKey)).min(1).max(2000)}),
]);

function conflict(): never {
  throw new PlatformError("VERSION_CONFLICT","提交或评分已有更新，请刷新后核对最新版本",409);
}
export async function changeBoard(claims: AuthClaims, activityId: string, input: TeacherAssignmentAction) {
  if (input.action === "deadline") {
    const activity = await teacherAccess(claims,activityId);
    return updateActivity(claims,activityId,{version:input.version,config:{...assignmentConfig(activity.config),dueAt:input.dueAt}});
  }
  await runMutationTransaction(async tx => {
    await tx.$queryRaw`SELECT a.id FROM "Activity" a JOIN "Chapter" c ON c.id=a."chapterId"
      JOIN "CourseOffering" o ON o.id=c."offeringId" WHERE a.id=${activityId} FOR UPDATE OF a FOR SHARE OF o`;
    const activity = await teacherAccess(claims, activityId, tx);
    if (activity.chapter.offering.status.toUpperCase() === "ARCHIVED") throw new PlatformError("READ_ONLY","教学班已归档",409);
    const config = assignmentConfig(activity.config);
    const roster = {offeringId:activity.chapter.offeringId,status:{in:memberStatuses}};
    if (input.action === "extend") {
      const ids = [...new Set(input.enrollmentIds)];
      const extendedUntil = input.dueAt ? new Date(input.dueAt) : null;
      if (extendedUntil && (!config.dueAt || +extendedUntil <= Math.max(Date.parse(config.dueAt),Date.now()))) {
        throw new PlatformError("INVALID_EXTENSION","请设置晚于当前时间和全班截止时间的个人截止时间",400);
      }
      if (await tx.enrollment.count({where:{...roster,id:{in:ids}}}) !== ids.length) {
        throw new PlatformError("INVALID_ROSTER","请重新选择本班学生",400);
      }
      await tx.assignmentState.createMany({data:ids.map(enrollmentId => ({activityId,enrollmentId,extendedUntil})),skipDuplicates:true});
      await tx.assignmentState.updateMany({where:{activityId,enrollmentId:{in:ids}},data:{extendedUntil}});
      return;
    }
    const targets = input.action === "grade" ? [input] : input.grades;
    const ids = targets.map(row => row.submissionId);
    const rows = await tx.activitySubmission.findMany({
      where:{activityId,id:{in:ids},enrollment:roster},
      select:{id:true,assignmentGrade:true,enrollment:{select:{
        submissions:{where:{activityId},orderBy:[{submittedAt:"desc"},{id:"desc"}],take:1,select:{id:true}},
      }}},
    });
    const versions = new Map(targets.map(row => [row.submissionId,row.version]));
    if (rows.length !== ids.length || rows.some(row => row.enrollment.submissions[0]?.id !== row.id ||
        (row.assignmentGrade?.version ?? 0) !== versions.get(row.id))) conflict();
    if (input.action === "grade") {
      if (input.score > config.maxScore) throw new PlatformError("INVALID_SCORE",`分数不能超过 ${config.maxScore} 分`,400);
      const grade = {score:input.score,comment:input.comment,teacherId:claims.sub!};
      await tx.assignmentGrade.upsert({where:{submissionId:input.submissionId},
        create:{submissionId:input.submissionId,...grade},update:{...grade,version:{increment:1}}});
      return;
    }
    if (rows.some(row => !row.assignmentGrade)) conflict();
    await tx.assignmentGrade.updateMany({where:{submissionId:{in:ids}},data:{
      publishedAt:new Date(),version:{increment:1},
    }});
    // Publish a snapshot. Editing a grade later cannot expose a draft to the student.
    await tx.$executeRaw`UPDATE "AssignmentGrade" SET "publishedComment"=comment, "publishedScore"=score
      WHERE "submissionId" = ANY(${ids}::text[])`;
  });
}
