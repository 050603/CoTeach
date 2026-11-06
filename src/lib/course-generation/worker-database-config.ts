/** Configure pools before importing any module that constructs Prisma. The
 * dedicated leader connection is included in this worker's primary budget. */
export function configureCourseGenerationWorkerDatabase(env: Record<string, string | undefined> = process.env): void {
  const configured = env.COURSE_GENERATION_DATABASE_CONNECTION_LIMIT ?? '10';
  if (!/^\d+$/u.test(configured) || !Number.isSafeInteger(Number(configured)) || Number(configured) < 2) {
    throw new Error('Course generation worker database connection limit must be an integer of at least 2');
  }
  // Read workers belong to the Web process and its separately reserved pools.
  env.OPENPBL_COURSE_READ_WORKERS = '0';
  const primary = env.DATABASE_URL;
  if (!primary?.trim()) return; // Artifact self-check never connects to a DB.
  const limited = (value: string, limit: string): string => {
    let url: URL;
    try { url = new URL(value); } catch { throw new Error('Invalid course generation worker database URL'); }
    if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('Course generation worker requires PostgreSQL');
    url.searchParams.set('connection_limit', limit);
    return url.toString();
  };
  env.DATABASE_URL = limited(primary, configured);
  if (env.PROVIDER_CONFIG_DATABASE_URL?.trim()) {
    env.PROVIDER_CONFIG_DATABASE_URL = env.PROVIDER_CONFIG_DATABASE_URL === primary
      ? env.DATABASE_URL : limited(env.PROVIDER_CONFIG_DATABASE_URL, '2');
  }
}
