export function isBackgroundCourseGenerationEnabled(): boolean {
  const configured = process.env.COURSE_GENERATION_BACKGROUND_ENABLED;
  if (configured === "true") return true;
  if (configured === "false") return false;

  // Workstations stay request-bound by default. Production servers backed by
  // PostgreSQL enable durable generation without exposing technical details.
  return process.env.NODE_ENV === "production" && Boolean(process.env.DATABASE_URL);
}

/** Host production deployments execute paid course work in one separately
 * supervised process. Embedded mode remains available for workstation/dev. */
export function isExternalCourseGenerationWorkerEnabled(): boolean {
  return process.env.COURSE_GENERATION_WORKER_MODE === 'external'
    || (process.env.COURSE_GENERATION_WORKER_MODE !== 'embedded'
      && process.env.NODE_ENV === 'production' && Boolean(process.env.DATABASE_URL));
}

export function shouldStartCourseGenerationWorkers(): boolean {
  return isBackgroundCourseGenerationEnabled()
    && (!isExternalCourseGenerationWorkerEnabled() || process.env.OPENPBL_PROCESS_ROLE === 'course-generation-worker');
}
