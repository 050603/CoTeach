// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { isBackgroundCourseGenerationEnabled, isExternalCourseGenerationWorkerEnabled, shouldStartCourseGenerationWorkers } from "./capability";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("background course generation capability", () => {
  it("is disabled by default during local development", () => {
    vi.stubEnv("COURSE_GENERATION_BACKGROUND_ENABLED", "");
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DATABASE_URL", "postgresql://localhost/openpbl");
    expect(isBackgroundCourseGenerationEnabled()).toBe(false);
  });

  it("is enabled by default on a production server with PostgreSQL", () => {
    vi.stubEnv("COURSE_GENERATION_BACKGROUND_ENABLED", "");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATABASE_URL", "postgresql://postgres/openpbl");
    expect(isBackgroundCourseGenerationEnabled()).toBe(true);
  });

  it("honors the explicit environment override", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("DATABASE_URL", "postgresql://postgres/openpbl");
    vi.stubEnv("COURSE_GENERATION_BACKGROUND_ENABLED", "false");
    expect(isBackgroundCourseGenerationEnabled()).toBe(false);
  });
});

it('keeps production Web request-bound work disabled while allowing the dedicated worker', () => {
  vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('DATABASE_URL', 'postgresql://test');
  vi.stubEnv('COURSE_GENERATION_BACKGROUND_ENABLED', 'true'); vi.stubEnv('COURSE_GENERATION_WORKER_MODE', 'external');
  expect(isBackgroundCourseGenerationEnabled()).toBe(true); expect(isExternalCourseGenerationWorkerEnabled()).toBe(true);
  expect(shouldStartCourseGenerationWorkers()).toBe(false);
  vi.stubEnv('OPENPBL_PROCESS_ROLE', 'course-generation-worker'); expect(shouldStartCourseGenerationWorkers()).toBe(true);
});
it('allows embedded workstation execution and explicit compatibility mode', () => {
  vi.stubEnv('NODE_ENV', 'development'); vi.stubEnv('DATABASE_URL', ''); vi.stubEnv('COURSE_GENERATION_WORKER_MODE', 'embedded');
  vi.stubEnv('COURSE_GENERATION_BACKGROUND_ENABLED', 'true'); expect(shouldStartCourseGenerationWorkers()).toBe(true);
});
