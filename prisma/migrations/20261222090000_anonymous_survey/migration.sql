CREATE TABLE "AnonymousSurveyResponse" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "activityId" TEXT NOT NULL REFERENCES "Activity"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "progressData" JSONB NOT NULL
);
CREATE INDEX "AnonymousSurveyResponse_activityId_idx" ON "AnonymousSurveyResponse"("activityId");
