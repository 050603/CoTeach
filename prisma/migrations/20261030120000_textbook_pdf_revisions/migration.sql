-- A source file is immutable; multiple corrected parsing revisions may share it.
ALTER TABLE "TextbookRevision" ADD COLUMN "uploadKey" TEXT;
ALTER TABLE "TextbookRevision" ADD COLUMN "contentFingerprint" TEXT;
UPDATE "TextbookRevision" SET "uploadKey" = "sha256";
DROP INDEX "TextbookRevision_fileAssetId_key";
DROP INDEX "TextbookRevision_sha256_key";
CREATE UNIQUE INDEX "TextbookRevision_uploadKey_key" ON "TextbookRevision"("uploadKey");
CREATE INDEX "TextbookRevision_fileAssetId_idx" ON "TextbookRevision"("fileAssetId");
CREATE INDEX "TextbookRevision_sha256_idx" ON "TextbookRevision"("sha256");
ALTER TABLE "TextbookRevision" DROP CONSTRAINT "TextbookRevision_status_check";
ALTER TABLE "TextbookRevision" ADD CONSTRAINT "TextbookRevision_status_check"
  CHECK ("status" IN ('PENDING', 'PARSING', 'WAITING_OCR', 'NEEDS_REVIEW', 'WAITING_EMBEDDING', 'READY', 'FAILED'));
-- An unreadable PDF page is retained for review without inventing source text.
ALTER TABLE "TextbookSourceBlock" DROP CONSTRAINT "TextbookSourceBlock_content_check";
ALTER TABLE "TextbookSourceBlock" ADD CONSTRAINT "TextbookSourceBlock_content_check" CHECK (
  length("content") > 0 OR COALESCE((
    "metadata"->>'sourceType' = 'PDF' AND "metadata" ? 'pageNumber'
    AND (("metadata"->>'reviewStatus' = 'needs_review' AND "metadata"->>'originalPageRequired' = 'true') OR "blockType" = 'IMAGE')
  ), false)
);
