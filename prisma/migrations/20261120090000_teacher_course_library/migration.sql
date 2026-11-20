ALTER TABLE "ClassroomTemplateVersion"
  ADD COLUMN "librarySharedAt" TIMESTAMP(3),
  ADD COLUMN "libraryAssets" JSONB;

CREATE UNIQUE INDEX "ClassroomTemplateVersion_one_library_share"
  ON "ClassroomTemplateVersion" ("templateId") WHERE "librarySharedAt" IS NOT NULL;

ALTER TABLE "ClassroomInstance" ADD COLUMN "libraryReuse" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "TeacherCourseLibraryEntry" (
  "teacherId" TEXT NOT NULL,
  "templateId" TEXT NOT NULL,
  "versionNumber" INTEGER NOT NULL,
  "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TeacherCourseLibraryEntry_pkey" PRIMARY KEY ("teacherId", "templateId"),
  CONSTRAINT "TeacherCourseLibraryEntry_teacherId_fkey"
    FOREIGN KEY ("teacherId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "TeacherCourseLibraryEntry_templateId_versionNumber_fkey"
    FOREIGN KEY ("templateId", "versionNumber") REFERENCES "ClassroomTemplateVersion" ("templateId", "version") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "TeacherCourseLibraryEntry_templateId_versionNumber_idx"
  ON "TeacherCourseLibraryEntry" ("templateId", "versionNumber");
