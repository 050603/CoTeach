"use client";

import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { PrimaryButton } from "@/components/ui";
import { boundedFetch } from "@/lib/browser/bounded-fetch";
import { earlyProjectClassroomId } from "@/lib/classroom/early-project-access";
import { ReadonlySlideCanvas } from "@openmaic/components/slide-renderer/Editor/ReadonlySlideCanvas";
import { migrateScene } from "@openmaic/lib/edit/slide-schema";
import { I18nProvider } from "@openmaic/lib/hooks/use-i18n";
import { selectStudentLearningScenes } from "@openmaic/lib/pbl/scene-routing";
import { getRelationshipFrameCount } from "@openmaic/lib/relationship-presentation";
import type { Scene, SlideContent } from "@openmaic/lib/types/stage";
import type { Course } from "@/lib/session/types";

type SlidePage = Scene & { content: SlideContent };
type Materials = { slides: SlidePage[]; offeringId?: string; failed?: boolean };
const studentHeaders = { "X-OpenPBL-Role": "student" };

function SlidePreview({ slide }: { slide: SlidePage }) {
  const viewport = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const { viewportSize, viewportRatio } = slide.content.canvas;
  const width = viewportSize || 1000;
  const height = width * (viewportRatio || 0.5625);
  const scale = Math.min(size.width / width, size.height / height);
  useEffect(() => {
    const element = viewport.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="flex min-h-0 flex-1 p-2 sm:p-4">
      <div ref={viewport} className="grid min-h-0 min-w-0 flex-1 place-items-center overflow-hidden" aria-label="课件画布" role="region">
        {scale > 0 && (
          <div className="pbl-classroom-light relative overflow-hidden rounded-md bg-white ring-1 ring-black/10" style={{ width: width * scale, height: height * scale }}>
            <div className="absolute left-0 top-0 origin-top-left" style={{ transform: `scale(${scale})` }}>
              <ReadonlySlideCanvas scene={slide} relationshipFrameIndex={getRelationshipFrameCount(slide.content.canvas) - 1} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default function StudentClassroomMaterialsPage() {
  const { id } = useParams<{ id: string }>();
  return <ClassroomMaterials courseId={id} key={id} />;
}

function ClassroomMaterials({ courseId }: { courseId: string }) {
  const [materials, setMaterials] = useState<Materials>();
  const [pageIndex, setPageIndex] = useState(0);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const init = { cache: "no-cache" as const, headers: studentHeaders, signal: controller.signal };
    let offeringId: string | undefined;
    void (async () => {
      const response = await boundedFetch(`/api/courses/${encodeURIComponent(courseId)}/state`, init);
      if (!response.ok) throw new Error("课堂资料暂不可读");
      const { course } = await response.json() as { course: Course };
      offeringId = course.platformContext?.offeringId;
      const classroomId = earlyProjectClassroomId(course);
      if (!classroomId) {
        if (!controller.signal.aborted) setMaterials({ slides: [], offeringId });
        return;
      }
      const deckResponse = await boundedFetch(`/api/openmaic/classroom?id=${encodeURIComponent(classroomId)}`, init);
      if (!deckResponse.ok) throw new Error("课件加载失败");
      const { classroom } = await deckResponse.json() as { classroom: { scenes: Scene[] } };
      const slides = selectStudentLearningScenes(classroom.scenes)
        .filter(scene => scene.type === "slide" && scene.content.type === "slide")
        .map(scene => migrateScene(scene) as SlidePage);
      if (!controller.signal.aborted) setMaterials({ slides, offeringId });
    })().catch(() => {
      if (!controller.signal.aborted) setMaterials({ slides: [], offeringId, failed: true });
    });
    return () => controller.abort();
  }, [attempt, courseId]);

  const slides = materials?.slides ?? [];
  const slide = slides[pageIndex];
  return (
    <main className="flex h-dvh min-w-0 flex-col bg-[var(--pbl-bg)] text-[var(--pbl-text)]">
      <header className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--pbl-border)] bg-[var(--pbl-surface)] px-3 sm:px-5">
        <h1 className="min-w-0 text-base font-semibold">知识讲授课件</h1>
        {materials?.offeringId && <a className="inline-flex min-h-12 shrink-0 items-center text-sm font-semibold text-[var(--pbl-student)] underline-offset-4 hover:underline"
          href={`/student/courses/${encodeURIComponent(materials.offeringId)}?tab=resources`}>课程参考资料</a>}
        {!materials?.offeringId && <span aria-hidden="true" className="h-12" />}
      </header>
      {slide ? (
        <I18nProvider locale="zh-CN">
          <SlidePreview slide={slide} />
          <nav className="flex shrink-0 items-center justify-center gap-2 border-t border-[var(--pbl-border)] bg-[var(--pbl-surface)] px-3 py-2" aria-label="课件翻页">
            <button aria-label="上一页" title="上一页" type="button" className="grid size-11 shrink-0 place-items-center rounded-md border border-[var(--pbl-border)] hover:bg-[var(--pbl-surface-soft)] disabled:opacity-40" disabled={pageIndex === 0} onClick={() => setPageIndex(pageIndex - 1)}>
              <ChevronLeft aria-hidden="true" size={20} />
            </button>
            <select aria-label="课件目录" className="min-h-11 min-w-0 max-w-md flex-1 rounded-md border border-[var(--pbl-border)] bg-[var(--pbl-surface)] px-2 text-sm" value={pageIndex} onChange={event => setPageIndex(Number(event.target.value))}>
              {slides.map((page, index) => <option key={page.id} value={index}>第 {index + 1} / {slides.length} 页 · {page.title}</option>)}
            </select>
            <button aria-label="下一页" title="下一页" type="button" className="grid size-11 shrink-0 place-items-center rounded-md border border-[var(--pbl-border)] hover:bg-[var(--pbl-surface-soft)] disabled:opacity-40" disabled={pageIndex === slides.length - 1} onClick={() => setPageIndex(pageIndex + 1)}>
              <ChevronRight aria-hidden="true" size={20} />
            </button>
          </nav>
        </I18nProvider>
      ) : <div className="grid flex-1 place-items-center px-4 text-center text-sm text-[var(--pbl-text-muted)]">
        {materials?.failed ? <div role="alert"><p>课件暂时无法加载。</p>
          <PrimaryButton className="mt-3" variant="outline" onClick={() => { setMaterials(undefined); setAttempt(attempt + 1); }}>重试</PrimaryButton>
        </div> : <p role="status">{materials ? "这节课暂无可回看的 PPT。" : "正在加载课件…"}</p>}
      </div>}
    </main>
  );
}
