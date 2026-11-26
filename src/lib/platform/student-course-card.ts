type ActivityStatus = { type: string; isOpen: boolean; classroomStatus?: string | null; progress: { status: string } };

export function studentCourseCardCounts(chapters: { activities: ActivityStatus[] }[]) {
  const activities = chapters.flatMap(chapter => chapter.activities);
  const classrooms = activities.filter(activity => activity.type === "Classroom" && activity.isOpen);
  const classroomStatus = !classrooms.length ? null
    : classrooms.some(activity => activity.classroomStatus === "teaching") ? "正在上课"
    : classrooms.some(activity => activity.classroomStatus === "scheduled") ? "等待开课"
    : classrooms.every(activity => activity.classroomStatus === "finished") ? "课堂已结束"
    : classrooms.some(activity => activity.classroomStatus === "finished") ? "有课堂已结束" : "待安排课堂";
  return {
    chapterCount: chapters.length, activityCount: activities.length,
    completedCount: activities.filter(activity => activity.progress.status === "completed").length, classroomStatus,
  };
}
