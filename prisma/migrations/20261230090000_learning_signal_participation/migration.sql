-- Limit progress ingestion and post-commit class summaries to the participants involved.
CREATE INDEX "LearningSignal_participationId_idx" ON "LearningSignal"("participationId");
