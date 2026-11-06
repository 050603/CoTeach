import { describe, expect, it } from "vitest";
import { isTextbookBlockUsable, textbookBlockSourceLocation } from "./quality";

describe("textbook evidence quality", () => {
  it.each([undefined, null, [], "legacy", {}, { reviewStatus: "accepted" }, { reviewStatus: "corrected" }])
    ("keeps accepted and legacy source metadata usable (%j)", (metadata) => {
      expect(isTextbookBlockUsable(metadata)).toBe(true);
    });

  it.each([{ reviewStatus: "needs_review" }, { evidenceEligible: false },
    { reviewStatus: "needs_review", evidenceEligible: true }, { reviewStatus: "corrected", evidenceEligible: false }])
    ("excludes unresolved or explicitly ineligible evidence (%j)", (metadata) => {
      expect(isTextbookBlockUsable(metadata)).toBe(false);
    });

  it("retains the real PDF source location without inventing missing values", () => {
    expect(textbookBlockSourceLocation({ pageNumber: 13, sourceType: "PDF", extractionMethod: "mineru",
      bbox: { x: 0.1, y: 0.2, width: 0.8, height: 0.3 } })).toEqual({
      pageNumber: 13, sourceType: "PDF", extractionMethod: "mineru",
      bbox: { x: 0.1, y: 0.2, width: 0.8, height: 0.3 },
    });
    expect(textbookBlockSourceLocation({ pageNumber: 0, bbox: { x: 0.1, y: 0.2, width: 2, height: 0.3 } })).toEqual({});
    expect(textbookBlockSourceLocation({ pageNumber: "13", bbox: [0.1, 0.2, 0.9, 0.5] })).toEqual({});
    expect(textbookBlockSourceLocation(null)).toEqual({});
  });

  it("keeps Markdown source lines in course evidence and rejects invalid ranges", () => {
    expect(textbookBlockSourceLocation({ sourceType: "MARKDOWN", startLine: 4, endLine: 9 })).toEqual({ sourceType: "MARKDOWN", startLine: 4, endLine: 9 });
    expect(textbookBlockSourceLocation({ startLine: 0, endLine: 9 })).toEqual({});
    expect(textbookBlockSourceLocation({ startLine: 4, endLine: 3 })).toEqual({ startLine: 4 });
  });
});
