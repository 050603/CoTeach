import { describe, expect, it } from 'vitest';
import { configureCourseGenerationWorkerDatabase } from './worker-database-config';

describe('dedicated generation worker database budget', () => {
  it('uses its own bounded pool including the leader without reserving Web read pools', () => {
    const env = { DATABASE_URL: 'postgresql://worker:example@localhost/test?schema=public&connection_limit=30&pool_timeout=10',
      OPENPBL_COURSE_READ_WORKERS: '2', OPENPBL_COURSE_READ_CONNECTION_BUDGET: '57' };
    configureCourseGenerationWorkerDatabase(env);
    const url = new URL(env.DATABASE_URL);
    expect(url.searchParams.get('connection_limit')).toBe('10');
    expect(url.searchParams.get('pool_timeout')).toBe('10');
    expect(url.searchParams.get('schema')).toBe('public');
    expect(env.OPENPBL_COURSE_READ_WORKERS).toBe('0');
    expect(env.OPENPBL_COURSE_READ_CONNECTION_BUDGET).toBe('57');
  });
  it('keeps a shared provider client shared and respects an explicit primary allowance', () => {
    const url = 'postgresql://worker:example@localhost/test?connection_limit=30';
    const env = { DATABASE_URL: url, PROVIDER_CONFIG_DATABASE_URL: url, COURSE_GENERATION_DATABASE_CONNECTION_LIMIT: '12' };
    configureCourseGenerationWorkerDatabase(env);
    expect(env.PROVIDER_CONFIG_DATABASE_URL).toBe(env.DATABASE_URL);
    expect(new URL(env.DATABASE_URL).searchParams.get('connection_limit')).toBe('12');
  });
  it('bounds a separate provider pool without changing its database identity', () => {
    const env = { DATABASE_URL: 'postgresql://worker:example@localhost/test',
      PROVIDER_CONFIG_DATABASE_URL: 'postgresql://catalogue:example@other-host/catalogue?schema=config' };
    configureCourseGenerationWorkerDatabase(env);
    const url = new URL(env.PROVIDER_CONFIG_DATABASE_URL);
    expect([url.hostname, url.username, url.pathname, url.searchParams.get('schema')]).toEqual(['other-host', 'catalogue', '/catalogue', 'config']);
    expect(url.searchParams.get('connection_limit')).toBe('2');
  });
  it.each(['0', '1', '2.5', 'NaN', '9007199254740992'])('rejects invalid allowance %s before loading Prisma', limit => {
    expect(() => configureCourseGenerationWorkerDatabase({ COURSE_GENERATION_DATABASE_CONNECTION_LIMIT: limit })).toThrow('connection limit');
  });
  it('allows a dependency self-check without a database URL', () => {
    expect(() => configureCourseGenerationWorkerDatabase({ DATABASE_URL: '' })).not.toThrow();
  });
});
