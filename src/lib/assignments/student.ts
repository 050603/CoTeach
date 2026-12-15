import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import type { AuthClaims } from "@/lib/auth/session";
import { runMutationTransaction } from "@/lib/db/transaction-retry";
import { PlatformError } from "@/lib/platform/platform-error";
import { studentAccess } from "./access";
import { fileAnswers, validFile, validateAnswers } from "./config";
import type { StudentAssignmentAction } from "./contract";

export const studentActionSchema = z.object({
  action: z.enum(["draft","submit"]), requestId:z.string().min(1).max(100), latestId:z.string().max(200).nullable(),
  version:z.number().int().positive(), draftVersion:z.number().int().nonnegative(),
  answers:z.record(z.string().max(100),z.union([z.string().max(30000),z.array(z.string().max(200)).max(30)]))
    .refine(value => Object.keys(value).length <= 30),
}).strict();

export async function saveStudentAssignment(claims: AuthClaims, activityId: string, input: StudentAssignmentAction) {
  const fingerprint = createHash("sha256").update(JSON.stringify(input)).digest("hex");
  return runMutationTransaction(async tx => {
    // The enrollment row serializes only this student's writes. Shared parent
    // locks allow a whole class to hand in concurrently while excluding edits.
    await tx.$queryRaw`SELECT e.id FROM "Activity" a JOIN "Chapter" c ON a."chapterId"=c.id
      JOIN "CourseOffering" o ON o.id=c."offeringId" JOIN "Enrollment" e ON e."offeringId"=o.id
      WHERE a.id=${activityId} AND e."userId"=${claims.sub} FOR SHARE OF a,c,o FOR UPDATE OF e`;
    const {activity, enrollment, state, config, canSubmit} = await studentAccess(claims, activityId, tx);
    const enrollmentId = enrollment.id;
    if (state?.lastRequestId === input.requestId) {
      if (state.lastFingerprint !== fingerprint) throw new PlatformError("ID_CONFLICT","提交编号冲突，请重新提交",409);
      return;
    }
    if (!canSubmit) throw new PlatformError("ACTIVITY_LOCKED","已截止或暂停收交，原有提交已保留",403);
    const latest = await tx.activitySubmission.findFirst({
      where:{activityId,enrollmentId}, orderBy:[{submittedAt:"desc"},{id:"desc"}], select:{id:true,submittedAt:true},
    });
    if (input.version !== activity.version || (latest?.id ?? null) !== input.latestId || input.draftVersion !== (state?.draftVersion ?? 0)) {
      throw new PlatformError("VERSION_CONFLICT","作业或草稿已有更新，请刷新后核对再提交",409);
    }
    const formal = input.action === "submit";
    const error = validateAnswers(config.fields,input.answers,formal);
    if (error) throw new PlatformError("INVALID_ANSWER",error,400);
    const refs = fileAnswers(config.fields,input.answers);
    if (refs.length) {
      const files = await tx.assignmentFile.findMany({
        where:{id:{in:refs.map(item => item.fileId)},activityId,enrollmentId,offeringId:activity.chapter.offeringId,
          asset:{deletedAt:null,uploadedById:enrollment.userId,assetRole:"ASSIGNMENT"}},
        include:{asset:true},
      });
      if (files.length !== refs.length || refs.some(ref => {
        const file = files.find(row => row.id===ref.fileId && row.fieldId===ref.fieldId);
        return !file || !validFile(config.fields.find(item => item.id===ref.fieldId)!,file.asset.originalName,Number(file.asset.size));
      })) throw new PlatformError("INVALID_ATTACHMENT","附件不属于本次作业或不符合上传限制，请重新选择",400);
    }
    const change = {
      draft:formal ? Prisma.DbNull : input.answers, draftVersion:formal ? 0 : input.draftVersion+1,
      lastRequestId:input.requestId, lastFingerprint:fingerprint,
    };
    await tx.assignmentState.upsert({
      where:{activityId_enrollmentId:{activityId,enrollmentId}},create:{activityId,enrollmentId,...change},update:change,
    });
    if (!formal) return;
    const now = new Date();
    const payload = {answers:input.answers, submittedAt:now.toISOString()};
    const submission = await tx.activitySubmission.create({data:{
      enrollmentId,activityId,researchKey:enrollment.researchKey,activityVersion:activity.version,
      activitySnapshot:{type:activity.type,title:activity.title,description:activity.description,config,version:activity.version},
      payload,submittedAt:now,
    },select:{id:true}});
    if (refs.length) await tx.assignmentAttachment.createMany({data:refs.map(ref => ({...ref,submissionId:submission.id}))});
    const progress = {status:"COMPLETED",completedAt:now,lastAccessedAt:now,progressData:payload};
    await tx.activityProgress.upsert({where:{enrollmentId_activityId:{enrollmentId,activityId}},
      create:{enrollmentId,activityId,startedAt:now,...progress},update:progress});
  });
}
