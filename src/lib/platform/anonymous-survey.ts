import { prisma } from "@/lib/db/client";

export function countAnonymousResponses(activityId: string) {
  return prisma.anonymousSurveyResponse.count({ where: { activityId } });
}

export function listAnonymousResponses(activityId: string) {
  return prisma.anonymousSurveyResponse.findMany({
    where: { activityId, activity: { isOpen: false } },
    select: { id: true, progressData: true },
    orderBy: { id: "asc" },
  });
}
