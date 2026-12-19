import type { Prisma } from "@prisma/client";
import { assignmentConfig, rulesChanged } from "./config";
import { PlatformError } from "@/lib/platform/platform-error";
import type { AssignmentConfig } from "./contract";

export async function validateAssignmentEdit(
  tx: Prisma.TransactionClient,
  activity: {id: string; config: unknown; opensAt: Date | null; chapter: {offering: {status: string}}},
  edit: {config?: unknown; opensAt?: string | null},
) {
  if (activity.chapter.offering.status.toUpperCase() === "ARCHIVED") throw new PlatformError("READ_ONLY", "教学班已归档", 409);
  const before = assignmentConfig(activity.config);
  const after = edit.config === undefined ? before : assignmentConfig(edit.config);
  checkWindow(after, edit.opensAt === undefined ? activity.opensAt : edit.opensAt);
  if (rulesChanged(before, after) && await tx.activitySubmission.findFirst({where:{activityId:activity.id},select:{id:true}})) {
    throw new PlatformError("ASSIGNMENT_LOCKED", "已有学生提交，提交项只能增加文件数量上限或新增格式。任务材料和满分不能更改。", 409);
  }
}
export function checkWindow(config: AssignmentConfig, opensAt?: string | Date | null) {
  if (opensAt && config.dueAt && Date.parse(config.dueAt) <= new Date(opensAt).getTime()) {
    throw new PlatformError("INVALID_WINDOW", "截止时间应晚于开放时间", 400);
  }
}
export async function bindMaterials(tx: Prisma.TransactionClient, config: AssignmentConfig, offeringId: string, activityId: string, teacherId: string) {
  const ids = [...new Set(config.materials.flatMap(item => item.fileId ? [item.fileId] : []))];
  if (!ids.length) return;
  const bound = await tx.assignmentFile.updateMany({
    where: {
      id: {in: ids}, offeringId, enrollmentId: null, asset: {deletedAt: null, assetRole:"ASSIGNMENT"},
      OR: [{activityId}, {activityId: null, asset: {uploadedById: teacherId}}],
    },
    data:{activityId},
  });
  if (bound.count !== ids.length) throw new PlatformError("INVALID_MATERIAL", "任务材料不可用，请重新上传", 409);
}
