import type { ParsedTextbookDocument } from "./types";

/** Checkpoints are database-backed and included in normal database recovery. */
export function encodeTextbookDocument(document: ParsedTextbookDocument) {
  return { ...document, figures: document.figures.map(figure => ({ ...figure, bytes: Buffer.from(figure.bytes).toString("base64") })) };
}

export function decodeTextbookDocument(value: unknown): ParsedTextbookDocument {
  const document = value as ReturnType<typeof encodeTextbookDocument>;
  if (!document || !Array.isArray(document.blocks) || !Array.isArray(document.sections) || !Array.isArray(document.figures)) throw new Error("教材检查点无效。");
  return { ...document, figures: document.figures.map(figure => ({ ...figure, bytes: Buffer.from(figure.bytes, "base64") })) };
}
