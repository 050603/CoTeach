import { saveGenerationCheckpoint } from './checkpoint-storage';
import { recoveryRecord } from './recovery-policy';
import { findCourseContextCapacityFailure, sanitizeCourseContextBudget } from './failure-policy';

/** Machine identity survives teacher-message formatting and outer scene errors. */
export async function saveGenerationFailureMetadata(jobId: string, executionId: string, error: unknown): Promise<void> {
  const seen = new Set<unknown>(); let current = error;
  const metadata: Record<string, unknown> = { schemaVersion: 1, at: new Date().toISOString() };
  while (current && !seen.has(current)) {
    seen.add(current); const value = recoveryRecord(current);
    for (const key of ['code', 'artifactId', 'pageId', 'stage', 'status', 'statusCode', 'generationFailureKind', 'responseFingerprint']) {
      if (typeof value[key] === 'string' || typeof value[key] === 'number') metadata[key] = value[key];
    }
    if (Array.isArray(value.localFailures)) metadata.localFailures = value.localFailures.map(row => {
      const { pageId, stage, code } = recoveryRecord(row);
      return { pageId, stage, code };
    });
    if (Array.isArray(value.runtimeIssues)) metadata.runtimeIssues = value.runtimeIssues.slice(0, 4)
      .filter((issue): issue is string => typeof issue === 'string').map(issue => issue.slice(0, 180));
    current = value.cause;
  }
  const contextFailure = findCourseContextCapacityFailure(error);
  const contextBudget = sanitizeCourseContextBudget(contextFailure?.contextBudget);
  if (contextBudget) metadata.contextBudget = contextBudget;
  if (!metadata.artifactId && typeof metadata.pageId === 'string') metadata.artifactId = metadata.pageId;
  await saveGenerationCheckpoint(jobId, 'failure:current', metadata, { executionId });
}
