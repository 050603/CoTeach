// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readShowcaseReceipts, recordShowcaseReceipt } from "./projection-receipts";

const receipt = { presentationId: "present", artifactVersionId: "version", revision: 3, status: "ready" as const };
describe("showcase render receipts", () => {
  it("keeps the newest projection, revision and render state even when heartbeats arrive late", async () => {
    const current = { ...receipt, projectionVersion: 4, sequence: 9 };
    await recordShowcaseReceipt("ordered", "s", current, null, 100);
    for (const stale of [
      { ...current, projectionVersion: 3, presentationId: "old", artifactVersionId: "other", sequence: 100 },
      { ...current, revision: 2, sequence: 10 }, { ...current, sequence: 8 },
    ]) await recordShowcaseReceipt("ordered", "s", { ...stale, status: "loading" }, null, 101);
    expect(await readShowcaseReceipts("ordered", null, 102)).toMatchObject([{ ...current, receivedAt: 100 }]);
    await recordShowcaseReceipt("ordered", "s", { ...current, sequence: 10, status: "error" }, null, 103);
    expect(await readShowcaseReceipts("ordered", null, 104)).toMatchObject([{ status: "error" }]);
    await recordShowcaseReceipt("ordered", "s", { ...current, projectionVersion: 5, revision: 1, sequence: 1, presentationId: "new" }, null, 105);
    expect(await readShowcaseReceipts("ordered", null, 106)).toMatchObject([{ presentationId: "new" }]);
  });
  it("rechecks a competing Redis update before storing an older heartbeat", async () => {
    let reads = 0, writes = 0;
    const redis = {
      hGet: async () => JSON.stringify({ ...receipt, studentId: "s", receivedAt: 10, sequence: ++reads === 1 ? 1 : 3 }),
      eval: async () => { writes++; return 0; },
    };
    await recordShowcaseReceipt("race", "s", { ...receipt, status: "loading", sequence: 2 }, redis as never, 11);
    expect([reads, writes]).toEqual([2, 1]);
  });
  it("binds reports to authenticated students and expires them", async () => {
    await recordShowcaseReceipt("receipts-A", "s1", { ...receipt, studentId: "forged" }, null, 1000);
    await recordShowcaseReceipt("receipts-B", "s2", receipt, null, 1000);
    expect(await readShowcaseReceipts("receipts-A", null, 2000)).toEqual([{ ...receipt, studentId: "s1", receivedAt: 1000 }]);
    expect(await readShowcaseReceipts("receipts-A", null, 46_000)).toEqual([]);
  });
  it("does not accept malformed receipt revisions or oversized identities", async () => {
    await recordShowcaseReceipt("receipts-C", "s1", { ...receipt, revision: -1 }, null, 1000);
    await recordShowcaseReceipt("receipts-C", "s1", { ...receipt, artifactVersionId: "x".repeat(200) }, null, 1000);
    expect(await readShowcaseReceipts("receipts-C", null, 2000)).toEqual([]);
  });
});
