-- CreateTable
CREATE TABLE "AssignmentState" (
    "activityId" TEXT NOT NULL,
    "enrollmentId" TEXT NOT NULL,
    "extendedUntil" TIMESTAMP(3),
    "draft" JSONB,
    "draftVersion" INTEGER NOT NULL DEFAULT 0,
    "lastRequestId" TEXT,
    "lastFingerprint" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssignmentState_pkey" PRIMARY KEY ("activityId","enrollmentId")
);

-- CreateTable
CREATE TABLE "AssignmentFile" (
    "id" TEXT NOT NULL,
    "offeringId" TEXT NOT NULL,
    "activityId" TEXT,
    "enrollmentId" TEXT,
    "fieldId" TEXT,
    "status" TEXT NOT NULL,
    "previewId" TEXT,
    "startedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "error" TEXT,

    CONSTRAINT "AssignmentFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AssignmentAttachment" (
    "submissionId" TEXT NOT NULL,
    "fileId" TEXT NOT NULL,
    "fieldId" TEXT NOT NULL,

    CONSTRAINT "AssignmentAttachment_pkey" PRIMARY KEY ("submissionId","fileId")
);

-- CreateTable
CREATE TABLE "AssignmentGrade" (
    "submissionId" TEXT NOT NULL,
    "score" DOUBLE PRECISION NOT NULL,
    "comment" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "teacherId" TEXT NOT NULL,
    "publishedAt" TIMESTAMP(3),
    "publishedScore" DOUBLE PRECISION,
    "publishedComment" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssignmentGrade_pkey" PRIMARY KEY ("submissionId")
);

-- CreateIndex
CREATE INDEX "AssignmentState_enrollmentId_idx" ON "AssignmentState"("enrollmentId");

-- CreateIndex
CREATE UNIQUE INDEX "AssignmentFile_previewId_key" ON "AssignmentFile"("previewId");

-- CreateIndex
CREATE INDEX "AssignmentFile_activityId_enrollmentId_idx" ON "AssignmentFile"("activityId", "enrollmentId");

-- CreateIndex
CREATE INDEX "AssignmentFile_status_createdAt_idx" ON "AssignmentFile"("status", "createdAt");

-- CreateIndex
CREATE INDEX "AssignmentAttachment_fileId_idx" ON "AssignmentAttachment"("fileId");

-- AddForeignKey
ALTER TABLE "AssignmentState" ADD CONSTRAINT "AssignmentState_activityId_fkey" FOREIGN KEY ("activityId") REFERENCES "Activity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentState" ADD CONSTRAINT "AssignmentState_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "Enrollment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentFile" ADD CONSTRAINT "AssignmentFile_offeringId_fkey" FOREIGN KEY ("offeringId") REFERENCES "CourseOffering"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentFile" ADD CONSTRAINT "AssignmentFile_activityId_fkey" FOREIGN KEY ("activityId") REFERENCES "Activity"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentFile" ADD CONSTRAINT "AssignmentFile_enrollmentId_fkey" FOREIGN KEY ("enrollmentId") REFERENCES "Enrollment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentFile" ADD CONSTRAINT "AssignmentFile_id_fkey" FOREIGN KEY ("id") REFERENCES "FileAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentFile" ADD CONSTRAINT "AssignmentFile_previewId_fkey" FOREIGN KEY ("previewId") REFERENCES "FileAsset"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentAttachment" ADD CONSTRAINT "AssignmentAttachment_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "ActivitySubmission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentAttachment" ADD CONSTRAINT "AssignmentAttachment_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "AssignmentFile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssignmentGrade" ADD CONSTRAINT "AssignmentGrade_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "ActivitySubmission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Some early assignments only wrote the progress projection. Keep it intact
-- and give completed text answers an immutable target for versioned grades.
INSERT INTO "ActivitySubmission" ("id","enrollmentId","activityId","researchKey","activityVersion","activitySnapshot","payload","submittedAt")
SELECT 'legacy-assignment:' || p.id, p."enrollmentId", a.id, e."researchKey", a.version,
       jsonb_build_object('type',a.type,'title',a.title,'config',a.config,'version',a.version,'source','legacy-progress'),
       p."progressData", p."completedAt"
FROM "ActivityProgress" p
JOIN "Activity" a ON a.id=p."activityId"
JOIN "Enrollment" e ON e.id=p."enrollmentId"
WHERE upper(a.type)='ASSIGNMENT' AND upper(p.status) IN ('COMPLETED','SUBMITTED')
  AND p."completedAt" IS NOT NULL AND jsonb_typeof(p."progressData"->'answer')='string'
  AND btrim(p."progressData"->>'answer')<>''
  AND NOT EXISTS (SELECT 1 FROM "ActivitySubmission" s WHERE s."activityId"=a.id AND s."enrollmentId"=p."enrollmentId");
