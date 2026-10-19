// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ update: vi.fn(), query: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/client", () => ({ isDatabaseConfigured: () => false, prisma: { aiTask: { updateMany: mocks.update }, $queryRaw: mocks.query } }));
vi.mock("@/lib/llm/classroom-capacity", () => ({ isBackgroundAiCapacityError: (error: { code?: string }) => error?.code === "CLASSROOM_BACKGROUND_CAPACITY" }));
vi.mock("./recommendation-service", () => ({ SHOWCASE_RECOMMENDATION_QUEUE: "showcase-recommendation-v1", SHOWCASE_RECOMMENDATION_MAX_ATTEMPTS: 3 }));
vi.mock("./recommendation-analysis", () => ({ executeShowcaseRecommendationAnalysis: vi.fn(), ShowcaseUnreadableArtifact: class extends Error {}, ShowcaseRecommendationScopeChanged: class extends Error {} }));
import { claimShowcaseRecommendation, runShowcaseRecommendationJob } from "./recommendation-worker";
import { ShowcaseRecommendationScopeChanged, ShowcaseUnreadableArtifact } from "./recommendation-analysis";
const task = { schemaVersion: 1 as const, analysisVersion: 1, courseId: "course", studentId: "s", artifactVersionId: "v", artifactKind: "document" as const, contextFingerprint: "digest", requirements: "req", dimensions: [] };
const job = () => ({ id: "job", attemptCount: 1, startedAt: new Date(), input: task });
beforeEach(() => { vi.clearAllMocks(); mocks.update.mockResolvedValue({ count: 1 }); mocks.query.mockResolvedValue([]); });

it("claims work atomically and recovers expired leases while retiring exhausted ones", async () => {
  await expect(claimShowcaseRecommendation()).resolves.toBeNull();
  expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ status: "RUNNING", attemptCount: { gte: 3 } }), data: expect.objectContaining({ status: "FAILED" }) }));
  const sql = mocks.query.mock.calls[0][0].join("?");
  expect(sql).toContain("FOR UPDATE SKIP LOCKED"); expect(sql).toContain("leaseUntil"); expect(sql).toContain("date_trunc('milliseconds'");
});

it("commits only the current lease and caches quality independently of course grades", async () => {
  const current = job();
  const output = { qualityScore: 86, dimensionScores: { work: 86 }, reasons: [] };
  await runShowcaseRecommendationJob(current, new AbortController().signal, vi.fn(async () => output));
  expect(mocks.update).toHaveBeenCalledWith({ where: { id: current.id, startedAt: current.startedAt, status: "RUNNING" }, data: expect.objectContaining({ status: "COMPLETED", output, leaseUntil: null }) });
});

it("retries transient failure finitely and preserves unreadable/stale diagnoses", async () => {
  const execute = vi.fn(async () => { throw new Error("upstream unavailable"); });
  await runShowcaseRecommendationJob(job(), new AbortController().signal, execute);
  expect(mocks.update.mock.calls.at(-1)?.[0].data).toMatchObject({ status: "PENDING", error: "QUALITY_ANALYSIS_FAILED" });
  await runShowcaseRecommendationJob({ ...job(), attemptCount: 3 }, new AbortController().signal, execute);
  expect(mocks.update.mock.calls.at(-1)?.[0].data).toMatchObject({ status: "FAILED" });
  await runShowcaseRecommendationJob(job(), new AbortController().signal, vi.fn(async () => { throw new ShowcaseUnreadableArtifact("QUALITY_TEXT_INSUFFICIENT"); }));
  expect(mocks.update.mock.calls.at(-1)?.[0].data).toMatchObject({ status: "UNREADABLE", error: "QUALITY_TEXT_INSUFFICIENT" });
  await runShowcaseRecommendationJob(job(), new AbortController().signal, vi.fn(async () => { throw new ShowcaseRecommendationScopeChanged("QUALITY_CONTEXT_CHANGED"); }));
  expect(mocks.update.mock.calls.at(-1)?.[0].data).toMatchObject({ status: "CANCELLED" });
});

it("capacity deferrals and graceful shutdown do not consume model retry attempts", async () => {
  await runShowcaseRecommendationJob(job(), new AbortController().signal, vi.fn(async () => { throw { code: "CLASSROOM_BACKGROUND_CAPACITY", retryAfterMs: 5_000 }; }));
  expect(mocks.update.mock.calls.at(-1)?.[0].data).toMatchObject({ status: "PENDING", attemptCount: { decrement: 1 }, error: "QUALITY_CAPACITY_BUSY" });
  const stopped = new AbortController(); stopped.abort();
  await runShowcaseRecommendationJob(job(), stopped.signal, vi.fn(async () => { throw new Error("stopped"); }));
  expect(mocks.update.mock.calls.at(-1)?.[0].data).toMatchObject({ status: "PENDING", attemptCount: { decrement: 1 }, error: "QUALITY_WORKER_STOPPED" });
});
