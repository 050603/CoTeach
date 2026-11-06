/** Unreviewed OCR stays visible in the library, but cannot support a lesson. */
export function isTextbookBlockUsable(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return true;
  const facts = metadata as Record<string, unknown>;
  return facts.reviewStatus !== "needs_review" && facts.reviewStatus !== "NEEDS_REVIEW" && facts.evidenceEligible !== false && facts.isHeaderFooter !== true && facts.isDirectory !== true;
}

export type TextbookBlockSourceLocation = {
  pageNumber?: number;
  bbox?: { x: number; y: number; width: number; height: number };
  sourceType?: string;
  extractionMethod?: string;
  startLine?: number;
  endLine?: number;
};

/** Missing or invalid parser coordinates must not become invented locations. */
export function textbookBlockSourceLocation(metadata: unknown): TextbookBlockSourceLocation {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return {};
  const facts = metadata as Record<string, unknown>;
  const location: TextbookBlockSourceLocation = {};
  if (Number.isInteger(facts.pageNumber) && (facts.pageNumber as number) > 0) location.pageNumber = facts.pageNumber as number;
  if (Number.isSafeInteger(facts.startLine) && (facts.startLine as number) > 0) {
    location.startLine = facts.startLine as number;
    if (Number.isSafeInteger(facts.endLine) && (facts.endLine as number) >= location.startLine) location.endLine = facts.endLine as number;
  }
  for (const key of ["sourceType", "extractionMethod"] as const) {
    if (typeof facts[key] === "string" && facts[key].trim()) location[key] = facts[key];
  }
  if (facts.bbox && typeof facts.bbox === "object" && !Array.isArray(facts.bbox)) {
    const { x, y, width, height } = facts.bbox as Record<string, unknown>;
    if (typeof x === "number" && typeof y === "number" && typeof width === "number" && typeof height === "number"
      && [x, y, width, height].every(Number.isFinite) && x >= 0 && y >= 0 && width > 0 && height > 0
      && x + width <= 1.000001 && y + height <= 1.000001) location.bbox = { x, y, width, height };
  }
  return location;
}
