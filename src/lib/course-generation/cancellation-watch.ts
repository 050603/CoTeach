import { prisma } from '@/lib/db/client';
import { CourseGenerationInactiveError } from './execution-context';
import type { CourseGenerationJob } from './job-storage';

type WatchedJob = Pick<CourseGenerationJob, 'id' | 'attempt'>;
type WatchedExecution = WatchedJob & { controller: AbortController };
const watched = new Set<WatchedExecution>();
const pollMs = 1_000;
let timer: ReturnType<typeof setTimeout> | undefined;
let polling = false;

function schedule() {
  if (!watched.size || timer || polling) return;
  timer = setTimeout(() => {
    timer = undefined;
    void poll();
  }, pollMs);
  timer.unref?.();
}

async function poll() {
  polling = true;
  const executions = [...watched];
  try {
    const ids = [...new Set(executions.map(execution => execution.id))];
    const rows = await prisma.$queryRaw<Array<{ id: string; status: string; attempt: number }>>`
      SELECT id, status, attempt
      FROM "GenerationJob" WHERE id = ANY(${ids}::text[])`;
    const byId = new Map(rows.map(row => [row.id, row]));
    for (const execution of executions) {
      if (!watched.has(execution)) continue;
      const row = byId.get(execution.id);
      if (row?.status === 'CANCELLED') execution.controller.abort(new CourseGenerationInactiveError());
      else if (!row || row.status === 'CANCELLING' || row.status === 'QUEUED'
        || row.attempt !== execution.attempt) {
        execution.controller.abort(new Error('GENERATION_JOB_EXECUTION_LOST'));
      }
    }
  } catch {
    // Normal lease heartbeats still enforce ownership and report DB failures.
  } finally {
    polling = false;
    schedule();
  }
}

/** A single small read for all local executions. Reads committed state across
 * Web and worker processes and keeps working without a message broker. */
export function watchGenerationCancellation({ id, attempt }: WatchedJob, controller: AbortController): () => void {
  const execution = { id, attempt, controller };
  watched.add(execution);
  schedule();
  return () => {
    watched.delete(execution);
    if (!watched.size && timer) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
}
