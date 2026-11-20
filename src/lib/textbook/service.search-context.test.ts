import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ queryRaw: vi.fn(), embed: vi.fn(), profile: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ prisma: { $queryRaw: mocks.queryRaw, embeddingProfile: { findUnique: mocks.profile } } }));
vi.mock("./embedding", () => ({
  embedTextbookTexts: mocks.embed,
  TextbookEmbeddingUnavailableError: class extends Error {},
  vectorSqlLiteral: () => "[1]",
}));

import { createTextbookSearchContext, searchLibraryTextbookEvidence, searchTextbookEvidence } from "./service";

const row = (id: string) => ({
  id, revisionId: "revision-1", sectionId: "section-1", sourceBlockId: "source-1", conceptId: null, exampleId: null,
  kind: "TEXT", title: "控制变量", content: "只改变研究因素，其余条件保持一致。", rank: 1,
});
const embedded = { profile: { fingerprint: "configured-model" }, vectors: [[1]] };

describe("bounded shared textbook retrieval", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mocks.queryRaw.mockReset().mockImplementation((sql: { sql: string }) => Promise.resolve([row(sql.sql.includes('FROM "TextbookEmbedding"') ? "semantic" : "lexical")]));
    mocks.embed.mockReset().mockResolvedValue(embedded);
    mocks.profile.mockReset().mockResolvedValue({ id: "active-profile", status: "ACTIVE", isActive: true });
  });
  afterEach(() => { vi.useRealTimers(); });

  it("shares one query vector across concurrent and subsequent permitted scopes", async () => {
    const context = createTextbookSearchContext({ query: "控制变量" });
    try {
      const results = await Promise.all([
        searchTextbookEvidence({ query: "控制变量", revisionIds: ["revision-1"], sectionIds: ["section-1"], searchContext: context }),
        searchTextbookEvidence({ query: "控制变量", revisionIds: ["revision-2"], searchContext: context }),
      ]);
      await searchLibraryTextbookEvidence({ query: "控制变量", searchContext: context });
      expect(mocks.embed).toHaveBeenCalledTimes(1);
      expect(context.metrics.embeddingCalls).toBe(1);
      expect(results.every(result => !result.degraded && result.hits.length === 2)).toBe(true);
      const sql = mocks.queryRaw.mock.calls[0][0] as { sql: string; values: unknown[] };
      expect(sql.values).toContain("revision-1");
      expect(sql.values).toContain("section-1");
      expect(sql.sql).toContain("evidenceEligible");
    } finally { context.dispose(); }
  });

  it("starts embedding before lexical retrieval completes", async () => {
    let finishLexical: ((value: ReturnType<typeof row>[]) => void) | undefined;
    mocks.queryRaw.mockImplementation((sql: { sql: string }) => sql.sql.includes('FROM "TextbookEmbedding"')
      ? Promise.resolve([row("semantic")])
      : new Promise(resolve => { finishLexical = resolve; }));
    const context = createTextbookSearchContext({ query: "控制变量" });
    const result = searchTextbookEvidence({ query: "控制变量", revisionIds: ["revision-1"], searchContext: context });
    expect(mocks.embed).toHaveBeenCalledTimes(1);
    finishLexical?.([row("lexical")]);
    expect((await result).hits).toHaveLength(2);
    context.dispose();
  });

  it("supports a focused lexical query and a semantic relevance floor for library matching", async () => {
    const result = await searchLibraryTextbookEvidence({ query: "我想给学生讲控制变量", lexicalQuery: "控制变量", maxSemanticDistance: 0.4 });
    const queries = mocks.queryRaw.mock.calls.map(([query]) => query as { sql: string; values: unknown[] });
    expect(queries[0].values).toContain("'控制' | '制变' | '变量'");
    expect(queries[1].sql).toContain("embedding.embedding <=> ?::vector <= ?");
    expect(queries[1].values).toContain(0.4);
    expect(result.hits).toHaveLength(2);
  });

  it("limits both retrieval branches to the selected same-version chapter tree", async () => {
    await searchTextbookEvidence({ query: "控制变量", revisionIds: ["revision-1"],
      sectionIds: ["chapter-1"], includeDescendantSections: true });
    for (const [query] of mocks.queryRaw.mock.calls) {
      expect(query.sql).toContain('WITH RECURSIVE scope');
      expect(query.sql).toContain('child."revisionId" = parent."revisionId"');
      expect(query.values).toContain("chapter-1");
    }
  });

  it("keeps lexical evidence at the shared deadline and aborts the in-flight embedding", async () => {
    let receivedSignal: AbortSignal | undefined;
    mocks.embed.mockImplementation((_inputs: string[], options: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      receivedSignal = options.signal;
      options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
    }));
    const context = createTextbookSearchContext({ query: "控制变量", timeoutMs: 1_200 });
    const pending = searchTextbookEvidence({ query: "控制变量", revisionIds: ["revision-1"], searchContext: context });
    await vi.advanceTimersByTimeAsync(1_199);
    expect(receivedSignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const result = await pending;
    expect(receivedSignal?.aborted).toBe(true);
    expect(result.hits.map(hit => hit.retrievalItemId)).toEqual(["lexical"]);
    expect(result.degraded).toBe(true);
    expect(result.degradationReason).toContain("预算");
    const queries = mocks.queryRaw.mock.calls.length;
    const second = await searchTextbookEvidence({ query: "控制变量", revisionIds: ["revision-2"], searchContext: context });
    expect(second.hits).toEqual([]);
    expect(mocks.queryRaw).toHaveBeenCalledTimes(queries);
    expect(mocks.embed).toHaveBeenCalledTimes(1);
    context.dispose();
  });

  it("keeps completed semantic evidence when lexical retrieval exceeds the deadline", async () => {
    mocks.queryRaw.mockImplementation((sql: { sql: string }) => sql.sql.includes('FROM "TextbookEmbedding"')
      ? Promise.resolve([row("semantic")]) : new Promise(() => {}));
    const context = createTextbookSearchContext({ query: "控制变量" });
    const pending = searchTextbookEvidence({ query: "控制变量", revisionIds: ["revision-1"], searchContext: context });
    await vi.advanceTimersByTimeAsync(1_200);
    const result = await pending;
    expect(result.hits.map(hit => hit.retrievalItemId)).toEqual(["semantic"]);
    expect(result.degraded).toBe(true);
    context.dispose();
  });

  it("cancels from the caller without discarding lexical evidence", async () => {
    const controller = new AbortController();
    mocks.embed.mockImplementation((_inputs: string[], options: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
    }));
    const context = createTextbookSearchContext({ query: "控制变量", signal: controller.signal });
    const pending = searchTextbookEvidence({ query: "控制变量", revisionIds: ["revision-1"], searchContext: context });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort(new Error("课堂请求已取消"));
    const result = await pending;
    expect(result.hits.map(hit => hit.retrievalItemId)).toEqual(["lexical"]);
    expect(result.degradationReason).toBe("课堂请求已取消");
    expect(context.signal.aborted).toBe(true);
    context.dispose();
  });

  it("does not reuse a vector for a different query", async () => {
    const context = createTextbookSearchContext({ query: "控制变量" });
    await expect(searchTextbookEvidence({ query: "实验结论", revisionIds: ["revision-1"], searchContext: context })).rejects.toThrow("相同查询");
    expect(mocks.embed).not.toHaveBeenCalled();
    expect(mocks.queryRaw).not.toHaveBeenCalled();
    context.dispose();
  });
});
