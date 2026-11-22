import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import type { Course } from "@/lib/session/types";

export const PROCESS_CHECKPOINT_QUEUE = "pbl-process-checkpoint";
const SUBMISSION_SETTLE_MS = 30_000;

type StageCheckpoint = "learning-complete" | "practice-complete" | "showcase-complete" | "reflection-complete" | "launch-complete";
export type ProcessCheckpoint = {
  kind: StageCheckpoint | "practice-submission";
  instanceId: string;
  occurredAt: string;
  participationId?: string;
  submissionKey?: string;
};
type CourseTransition = Pick<Course, "currentStageIndex" | "stages" | "status">;

export const checkpointStage = {
  "learning-complete": "ai-learning", "practice-submission": "make", "practice-complete": "make",
  "showcase-complete": "showcase", "reflection-complete": "reflection", "launch-complete": "launch",
} as const;

export function completedProcessStage(before: CourseTransition, after: CourseTransition): StageCheckpoint | undefined {
  if (before.status !== "teaching" || (after.status !== "finished" && after.currentStageIndex <= before.currentStageIndex)) return;
  const stage = before.stages[before.currentStageIndex]?.key;
  if (stage === "ai-learning") return "learning-complete";
  if (stage === "make") return "practice-complete";
  if (stage === "showcase") return "showcase-complete";
  if (stage === "reflection") return "reflection-complete";
  if (stage === "launch" && after.status === "finished") return "launch-complete";
}

/** Written by the stage transition or official submission in its own transaction. */
export async function recordProcessCheckpoint(tx: Prisma.TransactionClient, input: {
  instanceId: string; offeringId: string; actorId: string; kind: ProcessCheckpoint["kind"]; occurredAt: Date;
  triggerKey: string; participationId?: string; submissionKey?: string;
}): Promise<void> {
  const { instanceId, offeringId, actorId, kind, occurredAt, participationId, submissionKey, triggerKey } = input;
  const submission = kind === "practice-submission";
  if (submission && (!participationId || !submissionKey)) throw new Error("PROCESS_CHECKPOINT_SUBMISSION_REQUIRED");
  const participantScope = { queueKey: PROCESS_CHECKPOINT_QUEUE, createdById: actorId,
    input: { path: ["participationId"], equals: participationId } };
  if (submission) {
    const latest = await tx.aiTask.findFirst({
      where: { ...participantScope, status: { not: "CANCELLED" } },
      select: { input: true }, orderBy: [{ availableAt: "desc" }, { createdAt: "desc" }],
    });
    if ((latest?.input as ProcessCheckpoint | undefined)?.submissionKey === submissionKey) return;
  }
  const key = createHash("sha256").update(JSON.stringify([instanceId, kind, participationId, triggerKey])).digest("hex");
  const id = `${PROCESS_CHECKPOINT_QUEUE}:${key}`;
  const availableAt = new Date(occurredAt.getTime() + (submission ? SUBMISSION_SETTLE_MS : 0));
  const inserted = await tx.aiTask.createMany({ skipDuplicates: true, data: [{
    id, offeringId, createdById: actorId, taskType: "PBL_PROCESS_CHECKPOINT", queueKey: PROCESS_CHECKPOINT_QUEUE,
    status: "PENDING", availableAt,
    input: { instanceId, kind, occurredAt: occurredAt.toISOString(), ...(participationId ? { participationId, submissionKey } : {}) },
  }] });
  if (submission && inserted.count) {
    await tx.aiTask.updateMany({
      where: { ...participantScope, status: "PENDING", id: { not: id }, availableAt: { lte: availableAt } },
      data: { status: "CANCELLED", error: "PROCESS_SUPERSEDED", completedAt: occurredAt },
    });
  }
}
