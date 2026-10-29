CREATE TABLE "TeacherApplication" (
 "id" TEXT NOT NULL, "userId" TEXT NOT NULL, "displayName" TEXT NOT NULL,
 "school" TEXT NOT NULL, "contact" TEXT NOT NULL, "version" INTEGER NOT NULL DEFAULT 1,
 "status" TEXT NOT NULL DEFAULT 'PENDING', "reason" TEXT,
 "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMP(3) NOT NULL,
 CONSTRAINT "TeacherApplication_pkey" PRIMARY KEY ("id"),
 CONSTRAINT "TeacherApplication_version_check" CHECK ("version" >= 1),
 CONSTRAINT "TeacherApplication_status_check" CHECK ("status" IN ('PENDING', 'APPROVED', 'REJECTED'))
);
CREATE UNIQUE INDEX "TeacherApplication_userId_key" ON "TeacherApplication"("userId");
CREATE INDEX "TeacherApplication_status_updatedAt_idx" ON "TeacherApplication"("status", "updatedAt");
ALTER TABLE "TeacherApplication" ADD CONSTRAINT "TeacherApplication_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE TABLE "TeacherApplicationReview" (
 "id" TEXT NOT NULL, "applicationId" TEXT NOT NULL, "version" INTEGER NOT NULL,
 "status" TEXT NOT NULL, "reason" TEXT, "displayName" TEXT NOT NULL,
 "school" TEXT NOT NULL, "contact" TEXT NOT NULL, "reviewedById" TEXT NOT NULL,
 "reviewedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CONSTRAINT "TeacherApplicationReview_pkey" PRIMARY KEY ("id"),
 CONSTRAINT "TeacherApplicationReview_status_check" CHECK ("status" IN ('APPROVED', 'REJECTED'))
);
CREATE UNIQUE INDEX "TeacherApplicationReview_applicationId_version_key" ON "TeacherApplicationReview"("applicationId", "version");
ALTER TABLE "TeacherApplicationReview" ADD CONSTRAINT "TeacherApplicationReview_applicationId_fkey" FOREIGN KEY ("applicationId") REFERENCES "TeacherApplication"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TeacherApplicationReview" ADD CONSTRAINT "TeacherApplicationReview_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
