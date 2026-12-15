"use client";

import { browserAppPathname } from "@/lib/browser/campus-path";
import "./platform.css";
import "./desktop-layout.css";
import "./mobile-layout.css";

import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { SessionProvider } from "@/lib/session/store";
import { StudentClassroomThemeProvider } from "@/components/classroom/student-classroom-theme";
import { isStudentLearningPath, LearningDisplayGuard } from "@/components/classroom/learning-display-guard";
import { StudentActionRetention } from "@/components/classroom/student-action-retention";

function StandaloneLearningSession({ children }: { children: ReactNode }) {
  const search = useSearchParams().toString();
  return <SessionProvider search={search}><StudentActionRetention courseId={new URLSearchParams(search).get('courseId') ?? undefined} standalone />{children}</SessionProvider>;
}

/** Course-platform pages use their own authenticated API, while classroom
 * implementation routes retain their existing session provider. */
export function PlatformSessionBoundary({ children }: { children: ReactNode }) {
  const pathname = browserAppPathname(usePathname());
  if (/^\/student\/classroom\/[^/]+\/materials\/?$/u.test(pathname)) {
    return <StudentClassroomThemeProvider>{children}</StudentClassroomThemeProvider>;
  }
  const content = <SessionBoundaryContent pathname={pathname}>{children}</SessionBoundaryContent>;
  const studentLearning = isStudentLearningPath(pathname);
  const activityDetail = /^\/student\/activities\/[^/]+\/?$/u.test(pathname);
  const teacherParticipation = /^\/teacher\/participations\/[^/]+(?:\/|$)/u.test(pathname);
  const guarded = studentLearning ? <LearningDisplayGuard>{content}</LearningDisplayGuard> : content;
  const classroom = (studentLearning && !activityDetail) || teacherParticipation;
  return classroom ? <div className="contents" data-pbl-control-feedback="classroom">{guarded}</div> : guarded;
}

function SessionBoundaryContent({ children, pathname }: { children: ReactNode; pathname: string }) {
  if (pathname === "/internal/slide-layout-audit" || pathname === "/internal/slide-export") return children;
  if (/^\/teacher\/teach\/[^/]+\/classroom(?:\/|$)/u.test(pathname)) {
    // The workbench shares this provider and its pending classroom saves.
    return <SessionProvider><div className="contents" data-pbl-control-feedback="classroom">{children}</div></SessionProvider>;
  }
  if (pathname.startsWith("/student/ai-learning/")) {
    return <Suspense fallback={<div className="grid min-h-screen place-items-center bg-white text-sm text-stone-500">正在准备学习环境...</div>}>
      <StandaloneLearningSession><StudentClassroomThemeProvider>{children}</StudentClassroomThemeProvider></StandaloneLearningSession>
    </Suspense>;
  }
  const platformPage = pathname === "/student" || pathname === "/student/profile" || pathname === "/teacher" ||
    ["/student/login", "/student/register", "/student/reset-password", "/student/courses", "/student/activities", "/student/participations", "/teacher/participations", "/teacher/classrooms", "/teacher/classes", "/teacher/activities", "/teacher/assignments", "/teacher/surveys", "/teacher/templates", "/teacher/textbooks", "/teacher/login", "/teacher/register", "/teacher/reviews", "/teacher/organizations"].some((path) => pathname === path || pathname.startsWith(`${path}/`));
  if (pathname === "/teacher/settings" || pathname.startsWith("/teacher/settings/")) {
    return <SessionProvider><div className="pbl-platform-theme">{children}</div></SessionProvider>;
  }
  if (["/student/classroom/", "/student/ai-collaboration/"].some(path => pathname.startsWith(path))) {
    return <SessionProvider><StudentActionRetention courseId={pathname.split('/')[3]} /><StudentClassroomThemeProvider>{children}</StudentClassroomThemeProvider></SessionProvider>;
  }
  return platformPage ? <div className="pbl-platform-theme">{children}</div> : <SessionProvider>{children}</SessionProvider>;
}
