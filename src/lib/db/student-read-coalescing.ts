import { prisma } from "./client";

const MAX_PENDING_READS = 512;
const MAX_JOIN_AGE_MS = 2_000;
type Pending<T> = { result: Promise<T>; shared: boolean };
declare global { var __openPblStudentCourseReads: Map<string, Pending<unknown>> | undefined; }
// Route bundles share the same in-flight work as well as the same Prisma client.
const pending = globalThis.__openPblStudentCourseReads ??= new Map<string, Pending<unknown>>();

/** Coalesce only identical, currently running queries on the default student's
 * read connection. Private queries must include their owner in parameters.
 * Never reuse a settled value, an authorization result or a transaction snapshot.
 */
export async function readStudentCourseCommon<T>(
  db: object,
  studentId: string | undefined,
  courseId: string,
  operation: string,
  parameters: unknown,
  query: () => PromiseLike<T>,
): Promise<T> {
  if (!studentId || db !== prisma) return query();
  const key = JSON.stringify([courseId, operation, parameters]);
  let running = pending.get(key) as Pending<T> | undefined;
  if (running) {
    running.shared = true;
  } else {
    // Bound memory during multi-course bursts; independent execution preserves
    // correctness when all slots are occupied. This is not an admission queue.
    if (pending.size >= MAX_PENDING_READS) return query();
    running = { result: Promise.resolve().then(query), shared: false };
    pending.set(key, running);
    const cleanup = () => { if (pending.get(key) === running) pending.delete(key); };
    // A hung database call must not capture every later retry forever. Expiry
    // only stops new callers joining it; it does not cancel the original query.
    const expiry = setTimeout(cleanup, MAX_JOIN_AGE_MS);
    expiry.unref?.();
    const settled = () => { clearTimeout(expiry); cleanup(); };
    // Handle both outcomes without creating an unobserved rejected finally().
    void running.result.then(settled, settled);
  }
  const value = await running.result;
  // The cleanup handler above runs before the first caller can take ownership.
  // A single requester can keep its fresh DB result, avoiding a second deep
  // copy of the entire student snapshot. Clone for all callers on every join.
  return running.shared ? structuredClone(value) : value;
}
