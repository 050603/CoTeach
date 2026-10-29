import { describe, expect, it } from "vitest";
import { buildDocumentChangeRecord } from "./document-change-history";
import type { DocumentCollaborationResponse } from "./document-policy";

describe("document change receipts", () => {
  it("keeps the selected original and proposed replacement after the preview is dismissed", () => {
    const suggestion = { operation: "replace" as const, title: "明确时间", targetText: "观察几天",
      replacement: "连续三天观察", reason: "保留原有观察任务。" };
    expect(buildDocumentChangeRecord({ suggestion }, "contribution", "rejected")).toEqual({
      contributionId: "contribution", title: "明确时间", status: "rejected",
      actions: [{ operation: "replace", targetText: "观察几天", content: "连续三天观察", description: "保留原有观察任务。" }],
    });
  });

  it("distinguishes a cursor insertion from an appended document action", () => {
    const record = buildDocumentChangeRecord({ suggestion: { operation: "insert", title: "记录提醒", targetText: "",
      replacement: "补充记录日期。", reason: "请核对。" } }, "cursor");
    expect(record).toMatchObject({ status: "pending", actions: [{ operation: "insert", content: "补充记录日期。" }] });
  });

  it("preserves complete delegated actions and no-op reference material without sharing mutable action objects", () => {
    const deliverable: NonNullable<DocumentCollaborationResponse["deliverable"]> = {
      title: "整理记录", summary: "完整交付", content: "可查看的完整资料", sources: [], researchMode: "model",
      documentActions: [{ operation: "delete", targetText: "重复内容", content: "", description: "删除重复段落" },
        { operation: "none", targetText: "", content: "参考资料", description: "供阅读" }],
    };
    const record = buildDocumentChangeRecord({ deliverable }, "delivery", "reference")!;
    expect(record).toEqual({ contributionId: "delivery", title: deliverable.title, status: "reference",
      actions: deliverable.documentActions, content: deliverable.content });
    record.actions[0].description = "本地展示";
    expect(deliverable.documentActions[0].description).toBe("删除重复段落");
  });

  it("does not create a change receipt for discussion", () => {
    expect(buildDocumentChangeRecord({}, "discussion")).toBeUndefined();
  });
});
