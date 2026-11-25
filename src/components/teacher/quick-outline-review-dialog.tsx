"use client";

import { Check, ChevronDown, List, Minimize2, Search, X } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { OutlinesEditor } from "@/components/openmaic/generation/outlines-editor";
import { TeachingBlueprintDetails } from "@/components/teacher/teaching-blueprint-details";
import { I18nProvider } from "@/lib/openmaic/hooks/use-i18n";
import { countBlockingOutlines, validateOutline } from "@/lib/openmaic/edit/content-validation";
import type { SceneOutline } from "@/lib/openmaic/types/generation";
import type { TeachingBlueprint } from "@/lib/session/types";

export function QuickOutlineReviewDialog({
  initialOutlines,
  blueprint,
  readOnly = false,
  refreshing = false,
  refreshError,
  testMode = false,
  testLessonPlanning,
  onClose,
  onConfirm,
}: {
  initialOutlines: SceneOutline[];
  blueprint?: TeachingBlueprint | null;
  readOnly?: boolean;
  refreshing?: boolean;
  refreshError?: string;
  testMode?: boolean;
  testLessonPlanning?: "first-section-v1";
  onClose: () => void;
  onConfirm?: (outlines: SceneOutline[], testSectionId?: string) => Promise<void>;
}) {
  const [outlines, setOutlines] = useState(initialOutlines);
  const [selectedSectionId, setSelectedSectionId] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [activeTab, setActiveTab] = useState<"outlines" | "blueprint">("outlines");
  const [activeSectionId, setActiveSectionId] = useState<string>();
  const [search, setSearch] = useState("");
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{ id: string; nonce: number }>();
  const contentRef = useRef<HTMLDivElement>(null);
  const displayedOutlines = readOnly ? initialOutlines : outlines;
  const blockingCount = countBlockingOutlines(outlines);
  const sectionSummaries = useMemo(() => {
    const nodesBySection = new Map(blueprint?.sections.filter((section) => section.contentMode === "spoken")
      .map((section) => [section.id, new Map(section.units.flatMap((unit) => unit.explanationNodes ?? [])
        .map((node) => [node.id, node.content]))]));
    const groups = new Map<string, SceneOutline[]>();
    for (const outline of displayedOutlines) {
      const key = outline.lectureSectionId || outline.parentActivityId || outline.activityId || "course";
      groups.set(key, [...(groups.get(key) ?? []), outline]);
    }
    for (const section of blueprint?.sections ?? []) {
      if (!groups.has(section.id)) groups.set(section.id, []);
    }
    return [...groups.entries()].map(([id, pages]) => {
      const blueprintSection = blueprint?.sections.find((section) => section.id === id);
      const teaching = pages.filter((page) => page.type !== "quiz");
      const criteria = pages.find((page) => page.teachingBrief?.understandingCriteria)
        ?.teachingBrief?.understandingCriteria;
      return {
        id,
        title: pages[0]?.lectureSectionTitle || blueprintSection?.title || pages[0]?.title || "知识小节",
        pageCount: pages.length,
        pages,
        stage: pages[0]?.stageLabel,
        selectable: pages.every((page) => page.lectureSectionId?.trim() === id)
          && (pages.some((page) => page.type === "quiz") || teaching.every(page => page.assessmentPlacement === "lecture-end"))
          && teaching.length > 0
          && pages.every((page) => (page.targetDurationSec ?? page.estimatedDuration ?? 0) > 0),
        minutes: Math.max(1, Math.round(pages.reduce((sum, page) => sum + (page.targetDurationSec ?? page.estimatedDuration ?? 0), 0) / 60)),
        mainline: teaching.flatMap((page) => {
          const manuscript = page.teachingBrief?.manuscript;
          if (manuscript) return manuscript.segmentIds.flatMap((id) => {
            const text = nodesBySection.get(manuscript.sectionId)?.get(id);
            return text ? [text] : [];
          });
          return page.teachingBrief?.teachingPlan?.newContent ? [page.teachingBrief.teachingPlan.newContent] : [];
        }),
        reasoning: teaching.flatMap((page) => page.teachingBrief?.teachingPlan?.reasoningSteps ?? []),
        examples: [...new Set(teaching.flatMap((page) => page.teachingBrief?.examples ?? []))],
        criteria,
      };
    });
  }, [displayedOutlines, blueprint]);
  const activeSection = sectionSummaries.find((section) => section.id === activeSectionId) ?? sectionSummaries[0];
  const selectedSection = sectionSummaries.find((section) => section.id === selectedSectionId && section.selectable);
  const filteredSections = sectionSummaries.filter((section) =>
    `${section.title} ${section.stage ?? ""} ${section.pages.map((page) => `${page.title} ${(page.keyPoints ?? []).join(" ")}`).join(" ")}`
      .toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));
  const firstSectionTest = testMode && testLessonPlanning === "first-section-v1";
  const choosingTest = testMode && !firstSectionTest && !readOnly;

  function browseSection(id: string) {
    setActiveSectionId(id);
    setDirectoryOpen(false);
  }

  useLayoutEffect(() => {
    if (contentRef.current) contentRef.current.scrollTop = 0;
  }, [activeSection?.id, activeTab]);

  function selectTestSection(id: string) {
    setSelectedSectionId(id);
    setError(undefined);
    browseSection(id);
  }

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !saving) onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose, saving]);

  async function confirm() {
    if (readOnly || !onConfirm || saving || outlines.length === 0 || blockingCount > 0) return;
    if (choosingTest && !sectionSummaries.some((section) => section.id === selectedSectionId && section.selectable)) {
      setError("请先选择一个包含讲授页面和节末检测的完整知识小节。");
      return;
    }
    setSaving(true);
    setError(undefined);
    try {
      if (choosingTest) await onConfirm(outlines, selectedSectionId);
      else await onConfirm(outlines);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法保存大纲，请稍后重试。");
    } finally {
      setSaving(false);
    }
  }

  function jumpToFirstInvalidOutline() {
    const first = outlines.find((outline) => validateOutline(outline).length > 0);
    if (!first) return;
    const section = sectionSummaries.find((section) => section.pages.some((page) => page.id === first.id));
    if (section) browseSection(section.id);
    setActiveTab("outlines");
    setFocusRequest((previous) => ({ id: first.id, nonce: (previous?.nonce ?? 0) + 1 }));
  }

  return (
    <motion.div animate={{ opacity: 1 }} className="fixed inset-0 z-[90] bg-stone-950/45 p-2 backdrop-blur-sm sm:p-4" exit={{ opacity: 0 }} initial={{ opacity: 0 }} role="dialog" aria-modal="true" aria-label={firstSectionTest ? "查看首小节大纲与教学蓝图" : readOnly ? "查看课程大纲与教学蓝图" : "审阅课程页面大纲"}>
      <motion.div className="mx-auto flex h-full max-w-[1180px] flex-col overflow-hidden rounded-[18px] border border-white/70 bg-[#f8f7f3] shadow-[0_32px_90px_rgba(28,25,23,.28)]" layoutId="quick-course-outline-surface" transition={{ type: "spring", stiffness: 155, damping: 24, mass: .9 }}>
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-stone-200 bg-white px-4 py-3 sm:px-5">
          <div className="min-w-0">
            <h2 className="font-editorial text-lg font-semibold text-stone-950">{firstSectionTest ? "首小节大纲与教学蓝图" : readOnly ? "课程大纲与教学蓝图" : "课程详细大纲"}</h2>
            <p className="mt-1 text-xs text-stone-500">{firstSectionTest
              ? "仅展开首个知识小节。满意后可保留首节，继续补齐全课。"
              : readOnly
              ? "按小节查看页面安排与讲授内容。后台生成会继续进行。"
              : testMode
              ? "从目录选择一个完整知识小节，生成后预览。"
              : "按小节审阅和修改，确认后继续生成整门课程。"}</p>
          </div>
          <button className="grid size-11 shrink-0 place-items-center rounded-full border border-stone-200 bg-white text-stone-500 transition hover:border-stone-400 hover:text-stone-900 disabled:opacity-50" disabled={saving} onClick={onClose} type="button" aria-label="缩小并返回快速生成卡片">
            <Minimize2 size={16} />
          </button>
        </header>
        {readOnly || blueprint ? (
          <div className="flex shrink-0 flex-wrap gap-2 border-b border-stone-200 bg-white px-5 py-2" role="group" aria-label="课程设计详情视图">
            {([ ["outlines", "页面大纲"], ["blueprint", "教学蓝图"] ] as const).map(([tab, label]) => (
              <button aria-pressed={activeTab === tab} className={`min-h-11 rounded-[8px] px-4 text-sm font-semibold transition focus-visible:outline-2 focus-visible:outline-[var(--pbl-teacher)] ${activeTab === tab ? "bg-[var(--pbl-teacher-soft)] text-[var(--pbl-teacher)]" : "text-stone-500 hover:bg-stone-100"}`} key={tab} onClick={() => setActiveTab(tab)} type="button">{label}</button>
            ))}
          </div>
        ) : null}
        <div className="relative flex min-h-0 flex-1 flex-col md:flex-row">
          <button aria-expanded={directoryOpen} aria-controls="outline-section-directory" className="flex min-h-11 shrink-0 items-center gap-2 border-b border-stone-200 bg-white px-4 text-sm font-semibold text-[var(--pbl-teacher)] md:hidden" onClick={() => setDirectoryOpen(!directoryOpen)} type="button">
            <List className="size-4" />小节目录 · {sectionSummaries.length}<ChevronDown className={`ml-auto size-4 transition ${directoryOpen ? "rotate-180" : ""}`} />
          </button>
          <nav aria-label={choosingTest ? "浏览与选择测试小节" : "课程小节目录"} className={`${directoryOpen ? "absolute inset-0 z-10 flex" : "hidden"} min-h-0 flex-col border-r border-stone-200 bg-white md:static md:flex md:w-64 md:shrink-0`} id="outline-section-directory">
            <div className="shrink-0 border-b border-stone-100 p-3">
              <div className="mb-2 flex items-center justify-between text-xs text-stone-500"><span>{sectionSummaries.length} 个小节 · {displayedOutlines.length} 页</span><button aria-label="收起小节目录" className="grid size-9 place-items-center rounded-lg hover:bg-stone-100 md:hidden" onClick={() => setDirectoryOpen(false)} type="button"><X className="size-4" /></button></div>
              <label className="flex items-center gap-2 rounded-lg border border-stone-200 bg-stone-50 px-3" data-pbl-focus-surface>
                <Search aria-hidden className="size-4 shrink-0 text-stone-400" />
                <input aria-label="搜索小节或页面" className="min-h-11 min-w-0 flex-1 bg-transparent text-sm text-stone-800 outline-none" onChange={(event) => setSearch(event.target.value)} placeholder="搜索小节或页面" type="search" value={search} />
              </label>
            </div>
            <div className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain p-2" data-testid="outline-section-list">
              {filteredSections.length === 0 ? <p className="px-2 py-6 text-center text-sm text-stone-500">没有匹配的小节</p> : filteredSections.map((section) => (
                <div className={`flex items-start gap-1 rounded-lg border ${activeSection?.id === section.id ? "border-[var(--pbl-teacher-border)] bg-[var(--pbl-teacher-soft)]" : "border-transparent hover:bg-stone-50"}`} key={section.id}>
                  {choosingTest ? <label className="flex min-h-11 w-11 shrink-0 cursor-pointer items-center justify-center"><input aria-label={section.title} checked={selectedSection?.id === section.id} className="size-4 accent-[var(--pbl-teacher)]" disabled={!section.selectable || saving} name="test-section" onChange={() => selectTestSection(section.id)} type="radio" value={section.id} /></label> : null}
                  <button aria-current={activeSection?.id === section.id ? "true" : undefined} aria-label={`查看${section.title}`} className="min-h-11 min-w-0 flex-1 rounded-lg px-3 py-3 text-left focus-visible:outline-2 focus-visible:outline-[var(--pbl-teacher)]" onClick={() => browseSection(section.id)} type="button">
                    <span className="flex gap-2 text-sm font-semibold leading-5 text-stone-900"><span className="shrink-0 text-xs tabular-nums text-stone-400">{String(sectionSummaries.indexOf(section) + 1).padStart(2, "0")}</span><span className="line-clamp-2 min-w-0 break-words" title={section.title}>{section.title}</span></span>
                    <span className="mt-1 block text-xs leading-5 text-stone-500">{section.pageCount} 页 · 约 {section.minutes} 分钟{selectedSection?.id === section.id ? <span className="ml-2 font-semibold text-[var(--pbl-teacher)]">已选测试</span> : null}</span>
                    {choosingTest && !section.selectable ? <span className="mt-1 block text-xs leading-5 text-amber-700">小节不完整，暂不可测试</span> : null}
                  </button>
                </div>
              ))}
            </div>
          </nav>
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5" data-testid="outline-review-scroll-area" ref={contentRef}>
          {refreshing ? <p className="mb-4 text-xs text-stone-500" role="status">正在读取最新课程设计…</p> : null}
          {refreshError ? <p className="mb-4 text-sm text-amber-700" role="alert">{refreshError}</p> : null}
          {activeSection ? <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0"><h3 className="break-words text-base font-semibold text-stone-950">{activeSection.title}</h3><p className="mt-1 text-xs text-stone-500">{activeSection.stage ? `${activeSection.stage} · ` : ""}{activeSection.pageCount} 页 · 约 {activeSection.minutes} 分钟</p></div>
            {choosingTest ? <button className="min-h-11 shrink-0 rounded-lg border border-[var(--pbl-teacher-border)] bg-white px-3 text-sm font-semibold text-[var(--pbl-teacher)] disabled:opacity-50" disabled={!activeSection.selectable || saving} onClick={() => selectTestSection(activeSection.id)} type="button">{selectedSection?.id === activeSection.id ? "已选为测试小节" : "选择此小节测试"}</button> : null}
          </div> : null}
          {activeTab === "blueprint" ? <TeachingBlueprintDetails blueprint={blueprint} sectionId={activeSection?.id} /> : <>
          {activeSection ? <section className="mb-4" aria-label="小节知识主线与理解标准">
            {[activeSection].map((section) => (
              <details className="rounded-xl border border-stone-200 bg-white p-4" key={section.id}>
                <summary className="cursor-pointer text-sm font-semibold text-stone-800">讲授内容与理解标准</summary>
                <div className="mt-4 grid gap-4 lg:grid-cols-2">
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-wide text-stone-500">知识主线与关键解释</p>
                    <ul className="mt-1.5 space-y-1 text-sm leading-6 text-stone-700">
                      {section.mainline.map((item, index) => <li key={`${section.id}-main-${index}`}>{item}</li>)}
                    </ul>
                  </div>
                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-wide text-stone-500">怎样算理解</p>
                    <ul className="mt-1.5 space-y-1 text-sm leading-6 text-stone-700">
                      {(section.criteria?.goals ?? []).map((item, index) => <li key={`${section.id}-goal-${index}`}>{item}</li>)}
                      {(section.criteria?.answerEssentials ?? []).map((item, index) => <li key={`${section.id}-answer-${index}`}>回答要点：{item}</li>)}
                    </ul>
                  </div>
                </div>
                {section.reasoning.length || section.examples.length || section.criteria?.misconceptions?.length ? (
                  <details className="mt-3 rounded-lg bg-stone-50 px-3 py-2 text-sm text-stone-700">
                    <summary className="cursor-pointer font-semibold text-stone-800">查看推理连接、例子与边界</summary>
                    {section.reasoning.map((item, index) => <p className="mt-2 leading-6" key={`${section.id}-reason-${index}`}>{item}</p>)}
                    {section.examples.map((item, index) => <p className="mt-2 leading-6" key={`${section.id}-example-${index}`}>例子：{item}</p>)}
                    {(section.criteria?.misconceptions ?? []).map((item, index) => <p className="mt-2 leading-6" key={`${section.id}-misconception-${index}`}>典型误解：{item}</p>)}
                  </details>
                ) : null}
              </details>
            ))}
          </section> : null}
          {activeSection && activeSection.pages.length === 0 ? <p className="py-8 text-center text-sm text-stone-500">当前小节的页面大纲尚未生成，可先查看教学蓝图。</p> : null}
          <div hidden={activeSection?.pages.length === 0}>
          <I18nProvider>
            <OutlinesEditor
              alwaysReview
              bare
              distinguishAudience
              focusRequest={focusRequest}
              hideFooter
              hideHeader
              isLoading={saving}
              readOnly={readOnly}
              naturalFlow
              onBack={onClose}
              onChange={setOutlines}
              onConfirm={() => void confirm()}
              outlines={displayedOutlines}
              scriptWorkspace
              visibleOutlineIds={activeSection?.pages.map((page) => page.id)}
            />
          </I18nProvider>
          </div>
          </>}
        </div>
        </div>
        {readOnly ? (
          <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-stone-200 bg-white px-4 py-3 sm:px-6">
            <p className="text-xs text-stone-500">{displayedOutlines.length} 个页面 · {blueprint?.sections.length ?? 0} 个蓝图小节</p>
            <button className="min-h-11 rounded-[8px] border border-stone-300 px-5 text-sm font-semibold text-stone-700 transition hover:bg-stone-50" onClick={onClose} type="button">返回生成进度</button>
          </footer>
        ) : <footer className="shrink-0 border-t border-stone-200 bg-white px-4 py-3 sm:px-6" aria-label="大纲确认操作">
          {error ? <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">{error}</p> : null}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 text-xs text-stone-500">
              {choosingTest ? <p className="mb-1 break-words font-semibold text-stone-800" aria-live="polite">{selectedSection ? `已选：${selectedSection.title} · ${selectedSection.pageCount} 页 · 约 ${selectedSection.minutes} 分钟` : "尚未选择测试小节"}</p> : null}
              {blockingCount > 0 ? (
                <button className="font-semibold text-amber-700 underline underline-offset-2" onClick={jumpToFirstInvalidOutline} type="button">
                  {blockingCount} 个页面缺少标题，点击定位
                </button>
              ) : `${outlines.length} 个页面可确认`}
            </div>
            <button
              className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--pbl-teacher)] px-5 text-sm font-semibold text-white transition hover:bg-[var(--pbl-teacher-hover)] disabled:cursor-not-allowed disabled:opacity-50"
              disabled={saving || outlines.length === 0 || blockingCount > 0}
              onClick={() => void confirm()}
              type="button"
            >
              <Check size={16} />
              {saving ? "正在保存并继续生成…" : choosingTest ? "生成所选小节" : "确认大纲并继续生成"}
            </button>
          </div>
        </footer>}
      </motion.div>
    </motion.div>
  );
}
