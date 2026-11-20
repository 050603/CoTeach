export type CourseLibraryScope = "mine" | "site" | "manage";

export type CourseLibraryVersion = { id: string; number: number };

export type CourseLibraryVisibility = {
  allowed: boolean;
  published: CourseLibraryVersion | null;
  shared: CourseLibraryVersion | null;
};

export type SharedCourseSummary = {
  templateId: string;
  version: CourseLibraryVersion;
  title: string;
  summary: string;
  subject: string;
  grade: string;
  minutes: number;
  stageCount: number;
  author: string;
  coverImageUrl?: string;
  mine: boolean;
  added: boolean;
  opened: boolean;
};

export type SharedCourseDetail = SharedCourseSummary & {
  kind: "pbl" | "plan";
  objectives: string[];
  drivingQuestion?: string;
  expectedOutcome?: string;
  stages: Array<{ title: string; minutes?: number | null; description?: string }>;
  resources: Array<{ title: string; href?: string }>;
  classroomId?: string;
};
