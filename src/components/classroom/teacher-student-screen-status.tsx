"use client";

import { useEffect, useRef, useState } from "react";
import { LoaderCircle, MonitorOff, MonitorUp } from "lucide-react";
import type { Course } from "@/lib/session/types";
import type { ProjectionStateSnapshot } from "@/lib/realtime/projection-state";
import { ownsProjection } from "@/lib/realtime/projection-controller";
import { boundedFetch } from "@/lib/browser/bounded-fetch";
import { useSession } from "@/lib/session/store";
import type { useShowcasePresentation } from "@/hooks/use-showcase-presentation";
import styles from "./teacher-presentation.module.css";

type ScreenKind = "resource" | "courseware" | "showcase";

/** Remains visible while the teacher browses private analytics and previews. */
export function TeacherStudentScreenStatus({ course, showcase, onReveal }: {
  course: Course;
  showcase: ReturnType<typeof useShowcasePresentation>;
  onReveal: (kind: ScreenKind) => void;
}) {
  const session = useSession();
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const stopIntent = useRef<{ baseline: number; acknowledged: boolean } | null>(null);
  const activeShowcase = showcase.data?.activePresentation;
  const resource = course.uiState?.resourceProjection;
  const courseware = course.uiState?.teacherResourceProjection;
  const kind: ScreenKind | undefined = activeShowcase ? "showcase" : courseware ? "courseware" : resource ? "resource" : undefined;
  const title = activeShowcase ? `${activeShowcase.studentName ?? "学生"}的作品` : courseware?.title ?? resource?.title;
  const canStop = kind === "showcase" ? !showcase.needsTakeover : ownsProjection(course.uiState);
  const retryAllowed = Boolean(stopIntent.current && (stopIntent.current.acknowledged || !course.uiState?.projectionController || canStop));

  async function stop() {
    if (pending || (!canStop && !retryAllowed)) return;
    setPending(true); setError("");
    try {
      if (activeShowcase && !stopIntent.current) {
        await showcase.runAction({ action: "end", presentationId: activeShowcase.id });
      } else {
        const retrying = Boolean(stopIntent.current);
        const intent = stopIntent.current ?? { baseline: course.uiState?.projectionVersion ?? 0, acknowledged: false };
        stopIntent.current = intent;
        if (!retrying) session.setUiState(course.id, { resourceProjection: null, teacherResourceProjection: null });
        if (!intent.acknowledged) {
          if (retrying) await session.retrySave();
          if (!await session.flushSaves()) throw new Error("停止投屏尚未保存，请重试。");
          intent.acknowledged = true;
        }
        const deadline = Date.now() + 10_000;
        for (;;) {
          const response = await boundedFetch(`/api/courses/${encodeURIComponent(course.id)}/projection`, {
            cache: "no-store", headers: { "X-OpenPBL-Role": "teacher" },
          }, 2_500);
          if (!response.ok) throw new Error("无法确认学生画面，请重试。");
          const snapshot = await response.json() as ProjectionStateSnapshot;
          if (!live.current) return;
          if (snapshot.courseId !== course.id) throw new Error("学生画面所属课堂不匹配，请重新进入课堂。");
          if (snapshot.projectionVersion > intent.baseline && !snapshot.resourceProjection && !snapshot.teacherResourceProjection) { stopIntent.current = null; break; }
          if (Date.now() >= deadline) throw new Error("尚未确认停止投屏，请重试。");
          await new Promise(resolve => setTimeout(resolve, 300));
        }
      }
    } catch (cause) {
      if (live.current) setError(cause instanceof Error ? cause.message : "停止投屏失败，请重试。");
    } finally {
      if (live.current) setPending(false);
    }
  }

  if (!kind && !pending && !error) return null;

  return <div className={`${styles.screenRow} ${styles.studentScreen}`} aria-label="学生画面">
    <span className={styles.screenLabel}><MonitorUp aria-hidden="true" size={15} />{pending ? "正在确认学生画面…" : kind ? `学生正在看：${title}` : "学生画面待确认"}</span>
    {kind ? <button onClick={() => onReveal(kind)} type="button">查看画面</button> : null}
    {kind || error ? <button disabled={pending || (!canStop && !retryAllowed)} onClick={() => void stop()} type="button" title={!canStop && !retryAllowed ? "投屏由其他教师窗口控制" : undefined}>{pending ? <LoaderCircle aria-hidden="true" className="animate-spin" size={14} /> : <MonitorOff aria-hidden="true" size={14} />}{error ? stopIntent.current?.acknowledged ? "重新确认" : "重试停止" : kind === "showcase" ? "结束汇报" : "停止学生投屏"}</button> : null}
    {error ? <span role="alert">{error}</span> : null}
  </div>;
}
