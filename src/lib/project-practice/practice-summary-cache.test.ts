// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectPracticeSummary } from "./practice-read-contract";
import { createProjectPracticeSummaryCache, projectPracticeSummaryCacheKey } from "./practice-summary-cache";

const summary = (courseId = "course", generation = "first"): ProjectPracticeSummary => ({ courseId, stageIndex: 2, stageVersion: 1, generatedAt: generation, rows: [] });
const key = projectPracticeSummaryCacheKey("course", 2, 1);
afterEach(() => vi.useRealTimers());

describe("project practice summary reuse", () => {
  it("shares simultaneous reads and expires exactly at five seconds", async () => {
    vi.useFakeTimers();
    const cache = createProjectPracticeSummaryCache();
    let complete!: (value: ProjectPracticeSummary) => void;
    const query = vi.fn(() => new Promise<ProjectPracticeSummary>(resolve => { complete = resolve; }));
    const first = cache.read(key, query);
    const second = cache.read(key, query);
    await Promise.resolve();
    expect(query).toHaveBeenCalledTimes(1);
    complete(summary());
    expect(await first).toEqual(await second);
    await vi.advanceTimersByTimeAsync(4_999);
    await cache.read(key, query);
    expect(query).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    query.mockResolvedValue(summary("course", "second"));
    expect((await cache.read(key, query)).generatedAt).toBe("second");
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("invalidates all stage entries for one classroom without evicting another", async () => {
    const cache = createProjectPracticeSummaryCache();
    const query = vi.fn(async () => summary());
    const otherKey = projectPracticeSummaryCacheKey("other", 2, 1);
    await Promise.all([cache.read(key, query), cache.read(projectPracticeSummaryCacheKey("course", 3, 2), query), cache.read(otherKey, query)]);
    cache.invalidate("course");
    await cache.read(otherKey, query);
    expect(query).toHaveBeenCalledTimes(3);
    await cache.read(key, query);
    expect(query).toHaveBeenCalledTimes(4);
  });

  it("a commit during a pending read cannot republish a pre-commit snapshot", async () => {
    const cache = createProjectPracticeSummaryCache();
    let complete!: (value: ProjectPracticeSummary) => void;
    const query = vi.fn().mockImplementationOnce(() => new Promise<ProjectPracticeSummary>(resolve => { complete = resolve; }))
      .mockResolvedValue(summary("course", "submitted"));
    const old = cache.read(key, query);
    await Promise.resolve();
    cache.invalidate("course");
    const current = cache.read(key, query);
    complete(summary("course", "draft"));
    expect((await current).generatedAt).toBe("submitted");
    expect((await old).generatedAt).toBe("submitted");
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("a slow query remains single flight after TTL and can still be invalidated by a commit", async () => {
    vi.useFakeTimers();
    const cache = createProjectPracticeSummaryCache();
    let complete!: (value: ProjectPracticeSummary) => void;
    const query = vi.fn().mockImplementationOnce(() => new Promise<ProjectPracticeSummary>(resolve => { complete = resolve; }))
      .mockResolvedValue(summary("course", "submitted"));
    const first = cache.read(key, query); await Promise.resolve();
    await vi.advanceTimersByTimeAsync(6_000);
    const joined = cache.read(key, query); expect(query).toHaveBeenCalledTimes(1);
    cache.invalidate("course");
    complete(summary("course", "old"));
    expect((await first).generatedAt).toBe("submitted");
    expect((await joined).generatedAt).toBe("submitted");
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("failed reads are retried and bounded eviction does not restart completed callers", async () => {
    const cache = createProjectPracticeSummaryCache(5_000, 1);
    const failure = vi.fn().mockRejectedValueOnce(new Error("database unavailable")).mockResolvedValue(summary());
    await expect(cache.read(key, failure)).rejects.toThrow("database unavailable");
    await expect(cache.read(key, failure)).resolves.toEqual(summary());
    const query = vi.fn(async () => summary());
    await Promise.all([cache.read(projectPracticeSummaryCacheKey("a", 2, 1), query), cache.read(projectPracticeSummaryCacheKey("b", 2, 1), query)]);
    expect(query).toHaveBeenCalledTimes(2);
  });
});
