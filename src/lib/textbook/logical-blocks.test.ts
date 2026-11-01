import { describe, expect, it } from "vitest";
import { assembleTextbookLogicalBlocks, type TextbookLogicalInput } from "./logical-blocks";

function fragment(id: string, page: number, content: string, type = "PARAGRAPH"): TextbookLogicalInput<string> {
  return { id, block: id, sectionId: "section", type, content, position: page * 10,
    metadata: { pageNumber: page, bbox: { x: 0.1, y: 0.1, width: 0.8, height: 0.5 }, reviewStatus: "accepted", extractionMethod: "MINERU" } };
}
function link(left: TextbookLogicalInput<string>, right: TextbookLogicalInput<string>) {
  left.metadata!.continuation = { ...left.metadata!.continuation as object, next: { pageNumber: right.metadata!.pageNumber, bbox: right.metadata!.bbox } };
  right.metadata!.continuation = { ...right.metadata!.continuation as object, previous: { pageNumber: left.metadata!.pageNumber, bbox: left.metadata!.bbox } };
}
function pair(type = "PARAGRAPH") { const items = [fragment("first", 1, "条件成立时，", type), fragment("second", 2, "结果为42。", type)]; link(items[0], items[1]); return items; }

describe("textbook logical page continuity", () => {
  it("hides classified page furniture, preserves original records and real body numbers", () => {
    const page = fragment("page", 1, "42"); page.metadata!.isHeaderFooter = true;
    const body = fragment("body", 1, "42"); body.position++;
    expect(assembleTextbookLogicalBlocks([page, body])).toEqual([{ blocks: ["body"], content: "42" }]);
    expect(page.content).toBe("42");
  });
  it("uses a provider merged paragraph once with both physical sources", () => {
    const items = pair(); items[0].metadata!.raw = { text: "条件成立时，结果为42。" };
    expect(assembleTextbookLogicalBlocks(items)).toEqual([{ blocks: ["first", "second"], content: "条件成立时，结果为42。" }]);
    expect(items[0].content).toBe("条件成立时，");
  });
  it("connects three pages across groups and ignores intervening page furniture", () => {
    const items = pair(); const last = fragment("third", 3, "下一部分。"); link(items[1], last);
    items[0].metadata!.sourceGroupId = "group-one"; items[1].metadata!.sourceGroupId = "group-two";
    const footer = fragment("footer", 1, "1"); footer.position = 15; footer.metadata!.isHeaderFooter = true;
    expect(assembleTextbookLogicalBlocks([...items, footer, last])).toEqual([{ blocks: ["first", "second", "third"], content: "条件成立时，\n结果为42。\n下一部分。" }]);
  });
  it("tolerates the provider's rounding of real bbox edges", () => {
    const items = pair(); const linkValue = (items[0].metadata!.continuation as { next: { bbox: { x: number } } }).next;
    linkValue.bbox = { ...linkValue.bbox, x: 0.1008 };
    expect(assembleTextbookLogicalBlocks(items)).toHaveLength(1);
  });
  it.each(["one-sided", "section", "heading", "review", "duplicate", "directory", "intervening"])("keeps %s boundaries separate", reason => {
    const items = pair();
    if (reason === "one-sided") items[1].metadata!.continuation = null;
    if (reason === "section") items[1].sectionId = "other";
    if (reason === "heading") items[1].type = "HEADING";
    if (reason === "review") items[1].metadata!.reviewStatus = "needs_review";
    if (reason === "duplicate") { const duplicate = structuredClone(items[1]); duplicate.id = duplicate.block = "duplicate"; duplicate.position++; items.push(duplicate); }
    if (reason === "directory" || reason === "intervening") {
      const between = fragment("between", 1, "另一段"); between.position = 15;
      if (reason === "directory") between.metadata!.isDirectory = true;
      items.push(between);
    }
    expect(assembleTextbookLogicalBlocks(items).some(unit => unit.blocks.includes("first") && unit.blocks.includes("second"))).toBe(false);
  });
  it("does not overwrite a teacher's corrected paragraph with the old provider text", () => {
    const items = pair(); items[0].metadata!.raw = { text: "条件成立时，结果为42。" };
    items[1].content = "结果为43。"; items[1].metadata!.reviewStatus = "corrected";
    expect(assembleTextbookLogicalBlocks(items)[0].content).toBe("条件成立时，\n结果为43。");
  });
  it("preserves a teacher's spacing correction even when compact text is unchanged", () => {
    const items = pair(); items[0].content = "It is "; items[1].content = "now here.";
    items[0].metadata!.raw = { text: "It is nowhere." }; items[1].metadata!.reviewStatus = "corrected";
    expect(assembleTextbookLogicalBlocks(items)[0].content).toBe("It is \nnow here.");
  });
  it("reuses the provider's complete merged table with both source fragments", () => {
    const items = pair("TABLE"); items[0].content = "条件\t42"; items[1].content = "43";
    const html = '<table><tr><td rowspan="2">条件</td><td>42</td></tr><tr><td>43</td></tr></table>';
    items[0].metadata!.raw = { table_body: html };
    expect(assembleTextbookLogicalBlocks(items)[0]).toEqual({ blocks: ["first", "second"], tableHtml: html, content: "条件\t42\n43" });
  });
  it.each(["corrected", "missing-tail", "missing-start"])("keeps physical table parts when %s prevents safe reuse", reason => {
    const items = pair("TABLE"); items[0].metadata!.raw = { table_body: "<table><tr><td>stale</td></tr></table>" };
    if (reason === "corrected") items[1].metadata!.reviewStatus = "corrected";
    if (reason === "missing-tail") (items[1].metadata!.continuation as Record<string, unknown>).next = { pageNumber: 3, bbox: items[1].metadata!.bbox };
    if (reason === "missing-start") (items[0].metadata!.continuation as Record<string, unknown>).previous = { pageNumber: 0, bbox: items[0].metadata!.bbox };
    expect(assembleTextbookLogicalBlocks(items)[0]).toEqual({ blocks: ["first", "second"], content: "条件成立时，\n结果为42。" });
  });
  it("keeps a cross-group continuation when the first provider table omits later cells", () => {
    const items = pair("TABLE"); items[0].metadata!.raw = { table_body: "<table><tr><td>条件成立时，</td></tr></table>" };
    expect(assembleTextbookLogicalBlocks(items)[0].tableHtml).toBeUndefined();
    expect(assembleTextbookLogicalBlocks(items)[0].content).toContain("结果为42。");
  });
});
