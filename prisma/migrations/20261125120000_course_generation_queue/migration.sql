BEGIN;
CREATE TABLE "GenerationQueueTicket" (
  id SERIAL PRIMARY KEY,
  "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "startedAt" TIMESTAMP(3)
);
ALTER TABLE "GenerationJob" ADD COLUMN "queueTicketId" INTEGER REFERENCES "GenerationQueueTicket"(id) ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "GenerationJob_status_queueTicketId_idx" ON "GenerationJob"(status, "queueTicketId");
-- Restore the order of unfinished work without touching saved requests or leases.
DO $$
DECLARE job RECORD;
DECLARE ticket INTEGER;
BEGIN
  FOR job IN SELECT id, "startedAt", "createdAt" FROM "GenerationJob"
    WHERE "targetType" = 'CLASSROOM_TEMPLATE' AND "jobType" IN ('COURSE_DESIGN','COURSE_CONTENT','COURSE_RESOURCE_REPAIR','COURSE_SPEECH_SYNC')
      AND status IN ('QUEUED','RUNNING','PAUSED','REVIEW_AVAILABLE','CANCELLING','FAILED')
    ORDER BY "createdAt", id
  LOOP
    INSERT INTO "GenerationQueueTicket" ("startedAt","submittedAt") VALUES (job."startedAt",job."createdAt") RETURNING id INTO ticket;
    UPDATE "GenerationJob" SET "queueTicketId" = ticket WHERE id = job.id;
  END LOOP;
END $$;
COMMIT;
