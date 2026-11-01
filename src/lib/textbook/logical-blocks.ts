import { isTextbookBlockUsable, textbookBlockSourceLocation } from "./quality";

export type TextbookLogicalInput<T> = {
  block: T;
  id: string;
  sectionId: string | null;
  type: string;
  content: string;
  position: number;
  metadata?: Record<string, unknown> | null;
};

export type TextbookLogicalBlock<T> = { blocks: T[]; content: string; tableHtml?: string };

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function compact(value: string): string { return value.replace(/\s/gu, ""); }
function htmlText(value: string): string {
  return value.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/giu, "")
    .replace(/<br\s*\/?\s*>/giu, "\n").replace(/<[^>]*>/gu, "")
    .replace(/&nbsp;/giu, " ").replace(/&lt;/giu, "<").replace(/&gt;/giu, ">")
    .replace(/&quot;/giu, '"').replace(/&#39;/giu, "'").replace(/&amp;/giu, "&");
}
function tableCells(value: string): string[] {
  return [...value.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/giu)].map(cell => compact(htmlText(cell[1]))).filter(Boolean);
}
function unedited(item: TextbookLogicalInput<unknown>): boolean {
  return item.metadata?.reviewStatus !== "corrected" && item.metadata?.correctedBy === undefined && item.metadata?.correctedFrom === undefined;
}
function locationMatches(value: unknown, target: TextbookLogicalInput<unknown>): boolean {
  const expected = textbookBlockSourceLocation(value);
  const actual = textbookBlockSourceLocation(target.metadata);
  if (!expected.pageNumber || expected.pageNumber !== actual.pageNumber || !expected.bbox || !actual.bbox) return false;
  const edges = (box: NonNullable<typeof actual.bbox>) => [box.x, box.y, box.x + box.width, box.y + box.height];
  return edges(expected.bbox).every((edge, index) => Math.abs(edge - edges(actual.bbox!)[index]) <= 0.002);
}
function canJoin<T>(left: TextbookLogicalInput<T>, right: TextbookLogicalInput<T>, all: TextbookLogicalInput<T>[]): boolean {
  if (!left.sectionId || left.sectionId !== right.sectionId || left.type !== right.type
    || !["PARAGRAPH", "TABLE"].includes(left.type)
    || !isTextbookBlockUsable(left.metadata) || !isTextbookBlockUsable(right.metadata)) return false;
  const leftPage = textbookBlockSourceLocation(left.metadata).pageNumber;
  const rightPage = textbookBlockSourceLocation(right.metadata).pageNumber;
  if (!leftPage || rightPage !== leftPage + 1) return false;
  const next = record(left.metadata?.continuation).next;
  const previous = record(right.metadata?.continuation).previous;
  const sources = all.filter(item => item.metadata?.isHeaderFooter !== true && item.metadata?.isDirectory !== true);
  // Coordinates must identify exactly one physical fragment on each page.
  return locationMatches(next, right) && locationMatches(previous, left)
    && sources.filter(item => locationMatches(next, item)).length === 1
    && sources.filter(item => locationMatches(previous, item)).length === 1;
}

function assemble<T>(chain: TextbookLogicalInput<T>[]): TextbookLogicalBlock<T> {
  const first = chain[0];
  const result: TextbookLogicalBlock<T> = { blocks: chain.map(item => item.block), content: chain.map(item => item.content).join("\n") };
  if (chain.length === 1) return result;
  const raw = record(first.metadata?.raw);
  // Reuse the provider's semantic text only if it covers exactly the physical
  // fragments, including teacher corrections. Never attach it to one bbox.
  if (first.type === "PARAGRAPH" && chain.every(unedited) && typeof raw.text === "string" && compact(raw.text) === compact(result.content)) {
    result.content = raw.text;
  }
  // A table's merged HTML belongs to the complete provider-confirmed chain.
  // A missing boundary or a human edit must not resurrect stale provider text.
  if (first.type === "TABLE" && !record(first.metadata?.continuation).previous
    && !record(chain.at(-1)!.metadata?.continuation).next
    && chain.every(item => item.metadata?.extractionMethod === "MINERU" && unedited(item))
    && typeof raw.table_body === "string" && raw.table_body.trim()
    && chain.every(item => {
      const cells = typeof item.metadata?.tableHtml === "string" ? tableCells(item.metadata.tableHtml) : item.content.split(/[\t\n]/u).map(compact).filter(Boolean);
      const merged = compact(htmlText(raw.table_body as string));
      return cells.length > 0 && cells.every(cell => merged.includes(cell));
    })) {
    result.tableHtml = raw.table_body;
    // Use the same provider representation for retrieval and reading. The
    // physical table text/HTML and every source location stay on their blocks.
    result.content = htmlText(raw.table_body.replace(/<\/t[dh]\s*>\s*<t[dh]\b[^>]*>/giu, "\t").replace(/<\/tr\s*>/giu, "\n")).trim();
  }
  return result;
}

/** Logical reading units never replace the immutable physical source blocks.
 * Only the provider's reciprocal continuation links authorize a cross-page join;
 * headings, review blocks and unrelated content remain boundaries. */
export function assembleTextbookLogicalBlocks<T>(inputs: TextbookLogicalInput<T>[]): TextbookLogicalBlock<T>[] {
  const ordered = [...inputs].sort((a, b) => a.position - b.position);
  const visible = ordered.filter(item => item.metadata?.isHeaderFooter !== true);
  const result: TextbookLogicalBlock<T>[] = [];
  for (let index = 0; index < visible.length; index++) {
    const first = visible[index];
    if (first.metadata?.isDirectory === true) continue;
    const chain = [first];
    while (index + 1 < visible.length && canJoin(chain.at(-1)!, visible[index + 1], ordered)) chain.push(visible[++index]);
    result.push(assemble(chain));
  }
  return result;
}
