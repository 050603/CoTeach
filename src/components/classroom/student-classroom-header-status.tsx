"use client";

import { StudentStageCountdown } from "@/components/classroom/student-stage-countdown";
import type { Course } from "@/lib/session/types";
import styles from "./student-classroom-header-status.module.css";

export function StudentClassroomHeaderStatus({ course }: { course: Course }) {
  const currentIndex = course.currentStageIndex;
  const total = course.stages.length;
  const stage = course.stages[currentIndex];
  const stagePosition = currentIndex / Math.max(1, total - 1) * 100;
  if (!stage) return null;

  return (
    <div className={styles.status}>
      <div
        aria-label="课堂学习进度"
        aria-valuemax={total}
        aria-valuemin={1}
        aria-valuenow={currentIndex + 1}
        aria-valuetext={`第 ${currentIndex + 1}/${total} 阶段：${stage.label}`}
        className={styles.progress}
        role="progressbar"
      >
        <span
          aria-hidden="true"
          className={styles.currentLabel}
          style={{ left: `${stagePosition}%`, transform: `translateX(-${stagePosition}%)` }}
          title={stage.label}
        >{stage.label}</span>
        <div className={styles.steps} aria-hidden="true">
          {course.stages.map((item, index) => (
            <div
              className={styles.step}
              data-state={index === currentIndex ? "current" : index < currentIndex ? "past" : "upcoming"}
              key={item.key}
              title={`${index + 1}/${total} · ${item.label}`}
            >
              <span className={styles.segment} />
            </div>
          ))}
        </div>
      </div>
      {currentIndex === 2 && stage.key === "make" ? <div className={styles.countdown}><StudentStageCountdown course={course} /></div> : null}
    </div>
  );
}
