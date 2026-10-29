export const PROJECT_PRACTICE_INVALIDATION_EVENT = "openpbl:project-practice-invalidated";
export const PROJECT_PRACTICE_SCOPE_STALE_EVENT = "openpbl:project-practice-scope-stale";

export type ProjectPracticeInvalidation = {
  courseId: string;
  studentId?: string;
  immediate: boolean;
};

export function notifyProjectPracticeInvalidated(detail: ProjectPracticeInvalidation): void {
  window.dispatchEvent(new CustomEvent<ProjectPracticeInvalidation>(PROJECT_PRACTICE_INVALIDATION_EVENT, { detail }));
}

export function notifyProjectPracticeScopeStale(courseId: string): void {
  window.dispatchEvent(new CustomEvent<{ courseId: string }>(PROJECT_PRACTICE_SCOPE_STALE_EVENT, { detail: { courseId } }));
}
