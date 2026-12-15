import type { Prisma } from '@prisma/client';
import { parkOneWaitingCourse } from './parked-admission';
import type { GenerationResourceKind } from './scheduling-config';
import type { CourseGenerationJob, JobWhere } from './job-storage';
import { GENERATION_PARTICIPATING_COURSES_MAXIMUM } from './scheduling-config';
export const COURSE_WORKER_LEADER_LOCK = { namespace: 1936749164, key: 1734702437 } as const;

/** A SELECT on this Prisma connection leaves a statement snapshot between
 * heartbeats. The utility command tests the same connection without a snapshot,
 * including while queues initialize or drain under the transaction lock. */
export function heartbeatCourseWorkerLeader(leader: Pick<Prisma.TransactionClient, '$executeRaw'>) {
  return leader.$executeRaw`SET LOCAL application_name = 'openpbl-course-worker-leader'`;
}

export type WorkerCandidate = Pick<CourseGenerationJob, 'id' | 'courseId' | 'requestedBy'>;
type Source = {
  claim: (exclusions: JobWhere[]) => Promise<WorkerCandidate | null>;
  run: (job: WorkerCandidate) => Promise<void>;
};

export function resolveCourseGenerationActiveCourses(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number.parseInt(env.COURSE_GENERATION_ACTIVE_COURSES ?? '', 10);
  return Number.isFinite(value) && value > 0 ? Math.min(GENERATION_PARTICIPATING_COURSES_MAXIMUM, value) : GENERATION_PARTICIPATING_COURSES_MAXIMUM;
}

/** Durable ownership is separate from execution capacity. Up to twenty courses
 * can participate; preparation/model/media/browser pools bound actual work.
 * Claims stay serialized under the dedicated worker DB leader lock. */
export function createCourseWorkerScheduler(options: { limit?: number; pollMs?: number;
  nextCandidate?: (sources: string[], activeCourses: string[]) => Promise<{ source: string; id: string; resource?: GenerationResourceKind } | null>;
  onError?: (error: unknown) => void } = {}) {
  let limit = options.limit ?? resolveCourseGenerationActiveCourses();
  const sources = new Map<string, Source>();
  const active = new Map<string, WorkerCandidate>();
  const executions = new Map<string, { source: string; promise: Promise<void> }>();
  let cursor = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pumping = false;
  let requested = false;
  const idleWaiters: Array<() => void> = [];

  const wake = () => {
    if (!sources.size) return;
    if (pumping) { requested = true; return; }
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { timer = undefined; void pump(); }, 0);
    timer.unref?.();
  };
  const pump = async () => {
    if (pumping) { requested = true; return; }
    pumping = true;
    requested = false;
    try {
      if (active.size >= limit && options.nextCandidate) {
        const busy = [...active.values()].map(job => job.courseId);
        const next = await options.nextCandidate([...sources.keys()], busy);
        if (next?.resource) parkOneWaitingCourse(next.resource, busy);
      }
      let misses = 0;
      while (sources.size && active.size < limit && misses < sources.size) {
        const names = [...sources.keys()];
        const busy = [...active.values()].map(job => job.courseId);
        const candidate = options.nextCandidate ? await options.nextCandidate(names, busy) : undefined;
        if (options.nextCandidate && !candidate) break;
        const name = candidate?.source ?? names[cursor++ % names.length]!;
        const source = sources.get(name);
        if (!source) break;
        const exclusions: JobWhere[] = busy.map(courseId => ({ courseId: { not: courseId } }));
        if (candidate) exclusions.push({ id: candidate.id });
        const job = await source.claim(exclusions);
        if (!job) { misses += 1; continue; }
        // Stop may arrive during a durable claim. Execute the claimed job even
        // then, so the caller's abort/drain lifecycle can release its lease.
        misses = 0;
        active.set(job.id, job);
        let execution: Promise<void>;
        try { execution = source.run(job); } catch (error) { execution = Promise.reject(error); }
        const tracked = execution.catch(options.onError ?? (() => {})).finally(() => {
          active.delete(job.id);
          executions.delete(job.id);
          wake();
        });
        executions.set(job.id, { source: name, promise: tracked });
      }
    } catch (error) { options.onError?.(error); }
    finally {
      pumping = false;
      idleWaiters.splice(0).forEach(resolve => resolve());
      if (sources.size) {
        if (requested) wake();
        else {
          timer = setTimeout(() => { timer = undefined; void pump(); }, options.pollMs ?? 1_500);
          timer.unref?.();
        }
      }
    }
  };
  return {
    register(name: string, source: Source) { sources.set(name, source); wake(); },
    async unregister(name: string) {
      sources.delete(name);
      if (!sources.size && timer) { clearTimeout(timer); timer = undefined; }
      if (pumping) await new Promise<void>(resolve => idleWaiters.push(resolve));
    },
    async drain(name: string) {
      await Promise.allSettled([...executions.values()].filter(execution => execution.source === name).map(execution => execution.promise));
    },
    setLimit(value: number) {
      if (!Number.isFinite(value)) return;
      limit = Math.min(GENERATION_PARTICIPATING_COURSES_MAXIMUM, Math.max(1, Math.floor(value)));
      wake();
    },
    snapshot() { return { active: active.size, limit, courses: [...active.values()].map(job => job.courseId) }; },
    /** Deterministic acceptance entrypoint; production uses wake/polling. */
    pump,
  };
}

declare global { var __openPblCourseWorkerScheduler: ReturnType<typeof createCourseWorkerScheduler> | undefined; }
export const courseWorkerScheduler = globalThis.__openPblCourseWorkerScheduler ??= createCourseWorkerScheduler({
  nextCandidate: async (sources, busy) => (await import('./course-queue')).nextCourseQueueCandidate(sources, busy),
  onError: error => console.error('Course generation scheduler failed; durable tasks remain recoverable', error),
});
