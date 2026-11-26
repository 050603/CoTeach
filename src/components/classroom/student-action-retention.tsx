'use client';

import { useEffect } from 'react';
import { toast } from 'sonner';
import { useCourse, useSession } from '@/lib/session/store';
import { getStudentStageIndex } from '@/lib/classroom/early-project-access';
import { observeClassroomActions } from '@/lib/browser/classroom-action-observer';

export function StudentActionRetention({ courseId, standalone = false }: { courseId?: string; standalone?: boolean }) {
  const { user, studentId, hydrated } = useSession();
  const course = useCourse(courseId);
  const stageKey = standalone ? 'ai-learning' : course?.stages[getStudentStageIndex(course, studentId ?? '')]?.key;
  const enabled = hydrated && user.role === 'student' && Boolean(studentId && courseId && stageKey && course && course.status !== 'finished');
  useEffect(() => {
    if (!enabled || !courseId || !studentId || !stageKey) return;
    return observeClassroomActions({ courseId, studentId, stageKey }, (error) => {
      toast.error('课堂操作记录等待同步', { id: 'classroom-action-retention',
        description: error instanceof Error ? error.message : '请保持页面打开，系统会自动重试。' });
    });
  }, [enabled, courseId, studentId, stageKey]);
  return null;
}
