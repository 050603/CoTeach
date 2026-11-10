import { render, screen } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import { RichDocumentPreview } from "./rich-document-preview";

// This suite verifies the real Plate renderer. Module compilation is prepared
// outside UI assertions; the separate lazy suite controls the loading delay.
beforeAll(async () => { await import('./rich-document-preview-content'); });

describe("RichDocumentPreview", () => {
  it("renders a teacher-side read-only preview inside Plate context", async () => {
    const view = render(
      <RichDocumentPreview html="<h2>调研结论</h2><p>这是学生实时提交的内容。</p>" />,
    );

    expect(await screen.findByText("调研结论")).toBeTruthy();
    expect(screen.getByText("这是学生实时提交的内容。")).toBeTruthy();
    expect(view.container.querySelector("[data-document-preview=true]")).toBeTruthy();
  });

  it("replaces the visible document when a newer saved draft arrives", async () => {
    const { rerender } = render(<RichDocumentPreview html="<p>第一版草稿</p>" />);
    await screen.findByText("第一版草稿");
    rerender(<RichDocumentPreview html="<h2>更新后的方案</h2><p>学生刚刚保存的内容。</p>" />);
    expect(screen.queryByText("第一版草稿")).toBeNull();
    expect(screen.getByRole("heading", { name: "更新后的方案" })).toBeTruthy();
    expect(screen.getByText("学生刚刚保存的内容。")).toBeTruthy();
  });
});
