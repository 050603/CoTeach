import type { ProjectPracticeSummary } from "./practice-read-contract";

export const PROJECT_PRACTICE_SUMMARY_TTL_MS = 5_000;
const MAX_ENTRIES = 128;

/** No auth or database imports: the event bus can invalidate this from Redis delivery too. */
export function createProjectPracticeSummaryCache(ttlMs = PROJECT_PRACTICE_SUMMARY_TTL_MS, maxEntries = MAX_ENTRIES) {
  type Entry = { expiresAt: number; active: boolean; pending: boolean; result: Promise<ProjectPracticeSummary> };
  const entries = new Map<string, Entry>();
  async function read(key: string, query: () => Promise<ProjectPracticeSummary>): Promise<ProjectPracticeSummary> {
    const cached = entries.get(key);
    if (cached && (cached.pending || cached.expiresAt > Date.now())) return cached.result;
    if (cached) entries.delete(key);
    while (entries.size >= maxEntries) {
      const oldest = entries.keys().next().value!;
      entries.delete(oldest);
    }
    const entry: Entry = { expiresAt: Date.now() + ttlMs, active: true, pending: true, result: undefined! };
    // Schedule the query after the entry is published so synchronous throws
    // and invalidations during its first await obey the same lifecycle.
    entry.result = Promise.resolve().then(query).then(value => {
      entry.pending = false;
      // A committed submission may invalidate while a query is running. Its
      // callers must join the replacement read, never resurrect the old entry.
      if (!entry.active) return read(key, query);
      return value;
    }, error => {
      if (entries.get(key) === entry) entries.delete(key);
      throw error;
    });
    entries.set(key, entry);
    return entry.result;
  }
  function invalidate(courseId: string) {
    const prefix = `${courseId}\u0000`;
    for (const [key, entry] of entries) {
      if (!key.startsWith(prefix)) continue;
      entry.active = false;
      entries.delete(key);
    }
  }
  return { read, invalidate };
}

export const projectPracticeSummaryCacheKey = (courseId: string, stageIndex: number, stageVersion: number) =>
  `${courseId}\u0000${stageIndex}\u0000${stageVersion}`;

declare global { var __openPblProjectPracticeSummaryCache: ReturnType<typeof createProjectPracticeSummaryCache> | undefined; }
const cache = globalThis.__openPblProjectPracticeSummaryCache ??= createProjectPracticeSummaryCache();
export const readProjectPracticeSummaryCache = cache.read;
export const invalidateProjectPracticeSummary = cache.invalidate;
