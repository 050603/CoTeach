-- Older PostgreSQL deployments truncated the original three-column index name.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_index
    WHERE indrelid = to_regclass(format('%I.%I', current_schema(), 'PeerReviewAssignment'))
      AND indexrelid = to_regclass(format('%I.%I', current_schema(), 'PeerReviewAssignment_instanceId_reviewerParticipationId_targetP'))
      AND indisunique
  ) AND to_regclass(format('%I.%I', current_schema(), 'PeerReviewAssignment_instanceId_reviewerParticipationId_tar_key')) IS NULL THEN
    ALTER INDEX "PeerReviewAssignment_instanceId_reviewerParticipationId_targetP"
      RENAME TO "PeerReviewAssignment_instanceId_reviewerParticipationId_tar_key";
  END IF;
END;
$$;
