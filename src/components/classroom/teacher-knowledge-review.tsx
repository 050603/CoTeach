"use client";

import { useMemo, useRef, useState } from "react";
import { Dialog } from "radix-ui";
import { BookOpenCheck, ChevronLeft, ChevronRight, MonitorUp, Presentation, Search, Square, X } from "lucide-react";
import type { Scene, SlideContent } from "@openmaic/lib/types/stage";
import { SlideThumbnail } from "@openmaic/components/slide-renderer/SlideThumbnail";
import { OpenMaicResourcePlayer } from "@/components/openmaic-bridge/openmaic-resource-player";
import { useKnowledgeReviewResources } from "@/hooks/use-knowledge-review-resources";
import { useKnowledgeReviewProjection } from "@/hooks/use-knowledge-review-projection";
import { aggregateKnowledgePointMastery } from "@/lib/knowledge-lecture";
import { findTeachingScene, initialKnowledgeReviewOrder, knowledgeReviewCommonIssues, knowledgeReviewDetail, masteryStatusLabel, teachingOutlines } from "@/lib/classroom/knowledge-review";
import type { Course, OpenMaicSceneOutlineSnapshot } from "@/lib/session/types";
import styles from "./teacher-knowledge-review.module.css";

const RELATED_PAGE_SIZE = 3;
const DRAWER_PAGE_SIZE = 6;

export function TeacherKnowledgeReview({ course, active, degraded = false }: { course: Course; active: boolean; degraded?: boolean }) {
  const [visited, setVisited] = useState(active);
  const outlines = useMemo(() => teachingOutlines(course), [course]);
  const rows = useMemo(() => aggregateKnowledgePointMastery(course), [course]);
  const issues = useMemo(() => knowledgeReviewCommonIssues(course), [course]);
  // Freeze display order while teaching; live scores must not move a touch target.
  const [initialOrder, setInitialOrder] = useState(() => active ? initialKnowledgeReviewOrder(course) : []);
  const order = [...initialOrder, ...rows.map((row) => row.knowledgePointId).filter((id) => !initialOrder.includes(id))];
  const byId = new Map(rows.map((row) => [row.knowledgePointId, row]));
  const orderedRows = order.flatMap((id) => byId.get(id) ? [byId.get(id)!] : []);
  const [pointId, setPointId] = useState(() => initialOrder[0] ?? "");
  if (active && !visited) {
    const firstOrder = initialKnowledgeReviewOrder(course);
    setVisited(true);
    setInitialOrder(firstOrder);
    setPointId(firstOrder[0] ?? "");
  }
  const selected = byId.get(pointId) ?? orderedRows[0];
  const detail = selected && knowledgeReviewDetail(course, selected, issues);
  const [filter, setFilter] = useState<"all" | "priority">("all");
  const [search, setSearch] = useState("");
  const [sectionId, setSectionId] = useState("");
  const [mobileDetail, setMobileDetail] = useState(false);
  const [preview, setPreview] = useState<{ pointId: string; outlineId: string; scope: "knowledge" | "all" }>();
  const previewMatches = Boolean(preview && preview.pointId === (selected?.knowledgePointId ?? ""));
  const previewId = previewMatches ? preview?.outlineId : detail?.pages[0]?.outline.id;
  const previewOutline = outlines.find((outline) => outline.id === previewId);
  const [relatedOffset, setRelatedOffset] = useState(0);
  const relatedPages = detail?.pages ?? [];
  const relatedLast = Math.max(0, Math.ceil(relatedPages.length / RELATED_PAGE_SIZE) - 1);
  const relatedPage = Math.min(relatedOffset, relatedLast);
  const [mode, setMode] = useState<"forced" | "optional">("forced");
  const [lecture, setLecture] = useState<{ ids: string[]; label: string }>();
  const allPagesButtonRef = useRef<HTMLButtonElement>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerSearch, setDrawerSearch] = useState("");
  const [drawerPage, setDrawerPage] = useState(0);
  const resources = useKnowledgeReviewResources(course.aiLearningClassroomId, visited);
  const control = useKnowledgeReviewProjection(course, active);
  const { projection } = control;
  const sceneFor = (outline?: OpenMaicSceneOutlineSnapshot) => outline && findTeachingScene(resources.scenes, outline);
  const previewScene = sceneFor(previewOutline);
  const projectedOutline = projection?.classroomId === course.aiLearningClassroomId
    ? outlines.find((outline) => sceneFor(outline)?.id === projection?.sceneId) : undefined;
  const isLecturing = Boolean(lecture && projection && projectedOutline && lecture.ids.includes(projectedOutline.id));
  const lectureIds = (lecture?.ids ?? []).filter((id) => outlines.some((outline) => outline.id === id));
  const lectureIndex = lectureIds.indexOf(projectedOutline?.id ?? "");
  const selectedSection = course.content.knowledgeLectureSections?.find((section) => section.id === sectionId);
  const visibleRows = orderedRows.filter((row) => (filter === "all" || row.status === "confirmed")
    && (!search.trim() || row.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
    && (!sectionId || selectedSection?.knowledgePointIds.includes(row.knowledgePointId)));
  const drawerPages = outlines.filter((outline) => outline.title.toLocaleLowerCase().includes(drawerSearch.trim().toLocaleLowerCase()));
  const drawerLast = Math.max(0, Math.ceil(drawerPages.length / DRAWER_PAGE_SIZE) - 1);
  const effectiveDrawerPage = Math.min(drawerPage, drawerLast);

  function selectPoint(id: string) {
    setPointId(id);
    setPreview(undefined);
    setRelatedOffset(0);
    setMobileDetail(true);
  }

  function start() {
    if (!previewScene) return;
    const all = previewMatches && preview?.scope === "all";
    setLecture({ ids: all ? outlines.map((outline) => outline.id) : relatedPages.map(({ outline }) => outline.id),
      label: all ? "全部知识讲授课件" : `关联课件 · ${selected?.name ?? "知识点"}` });
    control.project(previewScene, mode);
  }

  function turnPage(index: number) {
    const outline = outlines.find((item) => item.id === lectureIds[index]);
    const scene = sceneFor(outline);
    if (scene && control.controlsProjection) control.project(scene, projection?.mode ?? mode);
  }

  function stop() {
    control.stop();
    setLecture(undefined);
  }

  const status = control.pending ? "正在确认投屏同步…" : control.error ? control.error
    : projection ? `${control.confirmed ? "投屏已提交" : "正在投屏"} · ${projection.mode === "optional" ? "自主查看" : "强制全屏"}`
      : control.confirmed ? "已停止投屏" : "尚未投屏";

  function pageButton(outline: OpenMaicSceneOutlineSnapshot) {
    return <button className={styles.pageButton} type="button" key={outline.id} aria-label={`预览第 ${outlines.indexOf(outline) + 1} 页：${outline.title}`}
      aria-pressed={previewId === outline.id} onClick={() => { setPreview({ pointId: selected?.knowledgePointId ?? "", outlineId: outline.id, scope: drawerOpen ? "all" : "knowledge" }); setDrawerOpen(false); setMobileDetail(true); }}>
      <span className={styles.thumbnail} inert aria-hidden="true"><PageThumbnail scene={sceneFor(outline)} /></span>
      <span><small>第 {outlines.indexOf(outline) + 1} 页</small><strong>{outline.title}</strong></span>
    </button>;
  }

  const syncStatus = <div className={styles.sync} role={control.error ? "alert" : "status"}>
    <span>{status}</span>
    {projection ? <span>当前投屏：{projection.title.replace(/^全班补讲 · /, "")}{!control.controlsProjection ? " · 由其他教师窗口控制" : ""}</span> : null}
    {control.error && control.canRetry ? <button type="button" onClick={control.retry}>{control.needsTakeover ? "接管并重试投屏" : "重试投屏同步"}</button> : null}
  </div>;

  return <section className={styles.root} aria-label="知识点补讲" hidden={!active} data-lecturing={isLecturing}>
    {!isLecturing ? <header className={styles.heading}>
      <div><h2><BookOpenCheck aria-hidden="true" />知识点补讲</h2><p>共 {rows.length} 个知识点 · 建议优先补讲 {rows.filter((row) => row.status === "confirmed").length} 个</p></div>
      {projection ? <div className={styles.currentProjection}>{syncStatus}{control.controlsProjection ? <button type="button" onClick={stop}><Square size={18} />结束补讲</button> : null}</div> : null}
    </header> : null}
    {degraded ? <p className={styles.notice} role="status">数据同步延迟，当前显示最近收到的课堂记录。</p> : null}
    {isLecturing && projectedOutline && course.aiLearningClassroomId ? <div className={styles.lecture}>
      <div className={styles.lectureToolbar}>
        <button type="button" onClick={() => setLecture(undefined)}><ChevronLeft size={20} />返回选讲</button>
        <div className={styles.pageNavigation} role="group" aria-label="补讲翻页">
          <button aria-label="上一页" type="button" disabled={lectureIndex <= 0 || !control.controlsProjection} onClick={() => turnPage(lectureIndex - 1)}><ChevronLeft size={20} /></button>
          <span>{lectureIndex < 0 ? "—" : lectureIndex + 1} / {lectureIds.length}</span>
          <button aria-label="下一页" type="button" disabled={lectureIndex < 0 || lectureIndex >= lectureIds.length - 1 || !control.controlsProjection} onClick={() => turnPage(lectureIndex + 1)}><ChevronRight size={20} /></button>
        </div>
        <p className={styles.lectureScope}>{lecture?.label}</p>
        {syncStatus}
        <button type="button" disabled={!control.controlsProjection} onClick={stop}><Square size={18} />结束补讲</button>
      </div>
      <h3 className={styles.slideTitle}>{projectedOutline.title}</h3>
      {active ? <OpenMaicResourcePlayer key={projection!.sceneId} classroomId={course.aiLearningClassroomId} sceneId={projection!.sceneId}
        experience={control.controlsProjection ? "teacher-resource" : "projected-readonly"} className={styles.lecturePlayer}
        playbackState={!control.controlsProjection && projection?.playback ? { version: projection.version ?? 0, engineMode: projection.engineMode ?? "idle", snapshot: projection.playback } : undefined}
        interactionState={!control.controlsProjection ? projection?.interactionState : undefined} onPlaybackStateChange={control.syncPlayback} /> : null}
    </div> : <div className={styles.grid} data-mobile-detail={mobileDetail || !rows.length}>
      <aside className={styles.sidebar} aria-label="全班知识点掌握情况">
        <div className={styles.filters}>
          <div className={styles.tabs} role="group" aria-label="知识点范围"><button type="button" aria-pressed={filter === "all"} onClick={() => setFilter("all")}>全部知识点</button><button type="button" aria-pressed={filter === "priority"} onClick={() => setFilter("priority")}>优先补讲</button></div>
          <label className={styles.search}><Search aria-hidden="true" size={20} /><input aria-label="搜索知识点" value={search} placeholder="搜索知识点" onChange={(event) => setSearch(event.target.value)} /></label>
          <label className={styles.sectionFilter}>章节<select aria-label="按章节筛选" value={sectionId} onChange={(event) => setSectionId(event.target.value)}><option value="">全部章节</option>{[...(course.content.knowledgeLectureSections ?? [])].sort((a, b) => a.order - b.order).map((section) => <option key={section.id} value={section.id}>{section.title}</option>)}</select></label>
        </div>
        <p className={styles.metricNote}>未达标率＝未达 80% 人数 ÷ 有效作答人数<br />仅统计本场有效评分；未作答不代表已掌握。</p>
        <div className={styles.list}>
          {visibleRows.map((row) => <button type="button" key={row.knowledgePointId} aria-label={row.name} aria-pressed={selected?.knowledgePointId === row.knowledgePointId}
            className={styles.knowledgeRow} data-priority={row.status === "confirmed"} onClick={() => selectPoint(row.knowledgePointId)}>
            <span className={styles.rowHeading}><strong>{row.name}</strong><b>{row.answeredStudents ? `${row.unmetRate}%` : "—"}</b></span>
            <span className={styles.bar} aria-hidden="true"><i style={{ width: `${row.answeredStudents ? row.unmetRate : 0}%` }} /></span>
            <span className={styles.rowMeta}><span>{row.answeredStudents ? `${row.incorrectStudents} / ${row.answeredStudents} 人未达标` : "等待有效作答"}</span><span>{masteryStatusLabel(row)}</span></span>
          </button>)}
          {!visibleRows.length ? <p className={styles.empty}>{!rows.length ? "尚未配置知识点，可从全部课件中自主选讲。" : filter === "priority" ? "当前筛选下暂无建议补讲项，可切换全部知识点自主选讲。" : "没有符合筛选条件的知识点。"}</p> : null}
        </div>
      </aside>
      <div className={styles.detail} aria-label="补讲内容与课件">
        <div className={styles.detailContent}>
        <button className={styles.mobileBack} type="button" onClick={() => setMobileDetail(false)}><ChevronLeft size={20} />返回知识点列表</button>
        <div className={styles.detailHeading}><div><p className={styles.eyebrow}>{selected ? masteryStatusLabel(selected) : "教师自主选讲"}</p><h3>{selected?.name ?? "选择知识讲授课件"}</h3></div><button ref={allPagesButtonRef} className={styles.allPages} type="button" onClick={() => setDrawerOpen(true)}><Presentation size={20} />查看全部课件</button></div>
        {detail ? <div className={styles.guidance}>
          <p>{detail.answeredStudents ? `有效作答 ${detail.answeredStudents} 人，其中 ${detail.incorrectStudents} 人未达标。` : "当前暂无有效作答，尚不能判断掌握情况。"}{detail.minimumSampleSize > 0 && (detail.status === "observing" || detail.status === "collecting") ? ` 需至少 ${detail.minimumSampleSize} 人有效作答后判断共性问题。` : ""}</p>
          {detail.misconceptionGroups.length ? <p><strong>主要问题：</strong>{`${detail.misconceptionGroups[0].label}（${detail.misconceptionGroups[0].studentCount} 人）`}</p> : null}

        </div> : null}
        <div className={styles.previewHeading}><strong>{previewOutline ? `预览 · 第 ${outlines.indexOf(previewOutline) + 1} 页 · ${previewOutline.title}` : "课件预览"}</strong><span>{previewMatches && preview?.scope === "all" ? "从全部课件自主选择" : "知识点关联课件"}</span></div>
        <div className={styles.preview} role="region" aria-label="课件预览">
          {active && previewScene && course.aiLearningClassroomId ? <OpenMaicResourcePlayer key={previewScene.id} classroomId={course.aiLearningClassroomId} sceneId={previewScene.id} experience="teacher-resource" className={styles.previewPlayer} />
            : <div className={styles.placeholder}><Presentation aria-hidden="true" size={32} /><p>{!course.aiLearningClassroomId ? "知识讲授课堂尚未生成。" : resources.error ? resources.error : !resources.ready ? "正在加载课件…" : previewOutline ? "未找到该课件的可用页面，请重新选择。" : selected ? "此知识点暂无关联课件，可查看全部课件自主选讲。" : "请选择需要补充讲解的课件。"}</p>{resources.error ? <button type="button" onClick={resources.retry}>重试加载课件</button> : null}</div>}
        </div>
        {detail ? <details className={styles.teachingNotes}><summary>讲解重点、建议讲法与评阅反馈</summary>
          <p><strong>讲解重点：</strong>{detail.explanation}</p><p><strong>建议讲法：</strong>{detail.teachingStrategy}</p>

            {detail.issues.map((issue) => <p key={issue.id}>{issue.title} · 影响 {issue.studentIds.length} 人：{issue.summary}</p>)}
            {detail.misconceptionGroups.flatMap((group) => group.examples).slice(0, 2).map((example, index) => <p key={index}>评阅反馈：{example}</p>)}
          {detail.misconceptionGroups.length > 1 ? <p>其他错误模式：{detail.misconceptionGroups.slice(1).map((group) => `${group.label}（${group.studentCount} 人）`).join("；")}</p> : null}
        </details> : null}
        {relatedPages.length ? <div className={styles.related}>
          <div className={styles.relatedHeading}><span>关联课件 · {relatedPages.length} 页</span>{relatedLast > 0 ? <div className={styles.pageNavigation}><button aria-label="上一组关联课件" type="button" disabled={!relatedPage} onClick={() => setRelatedOffset(relatedPage - 1)}><ChevronLeft size={20} /></button><span>{relatedPage + 1}/{relatedLast + 1}</span><button aria-label="下一组关联课件" type="button" disabled={relatedPage === relatedLast} onClick={() => setRelatedOffset(relatedPage + 1)}><ChevronRight size={20} /></button></div> : null}</div>
          <div className={styles.pageCards}>{relatedPages.slice(relatedPage * RELATED_PAGE_SIZE, (relatedPage + 1) * RELATED_PAGE_SIZE).map(({ outline }) => pageButton(outline))}</div>
        </div> : null}
        </div>
        <div className={styles.startActions}><label>学生端<select aria-label="学生端展示方式" value={mode} onChange={(event) => setMode(event.target.value === "optional" ? "optional" : "forced")}><option value="forced">强制全屏</option><option value="optional">自主查看</option></select></label>
          <button className={styles.primary} type="button" disabled={!previewScene || course.status !== "teaching"} onClick={start}><MonitorUp size={20} />{control.needsTakeover ? "接管并开始补讲" : "开始补讲并同步"}</button>
        </div>
        {!projection ? syncStatus : null}
      </div>
    </div>}
    <Dialog.Root open={active && drawerOpen} onOpenChange={setDrawerOpen}>
      <Dialog.Portal container={typeof document !== "undefined" ? document.fullscreenElement : undefined}>
        <Dialog.Overlay className={styles.drawerOverlay} />
        <Dialog.Content className={styles.drawer} onCloseAutoFocus={(event) => { event.preventDefault(); allPagesButtonRef.current?.focus(); }}>
          <div className={styles.drawerHeading}><Dialog.Title>全部知识讲授课件</Dialog.Title><Dialog.Close aria-label="关闭全部课件"><X size={24} /></Dialog.Close></div>
          <Dialog.Description>选择页面先预览，点击开始补讲后再同步到学生端。</Dialog.Description>
          <label className={styles.search}><Search aria-hidden="true" size={20} /><input aria-label="搜索课件" placeholder="搜索课件标题" value={drawerSearch} onChange={(event) => { setDrawerSearch(event.target.value); setDrawerPage(0); }} /></label>
          <div className={styles.drawerCards}>{drawerPages.slice(effectiveDrawerPage * DRAWER_PAGE_SIZE, (effectiveDrawerPage + 1) * DRAWER_PAGE_SIZE).map(pageButton)}</div>
          {!drawerPages.length ? <p className={styles.empty}>{outlines.length ? "没有匹配的课件。" : "当前课程暂无可调用的知识讲授课件。"}</p> : null}
          <div className={styles.drawerFooter}><span>共 {drawerPages.length} 页</span><div className={styles.pageNavigation}><button type="button" aria-label="上一组全部课件" disabled={!effectiveDrawerPage} onClick={() => setDrawerPage(effectiveDrawerPage - 1)}><ChevronLeft size={20} /></button><span>{effectiveDrawerPage + 1}/{drawerLast + 1}</span><button type="button" aria-label="下一组全部课件" disabled={effectiveDrawerPage === drawerLast} onClick={() => setDrawerPage(effectiveDrawerPage + 1)}><ChevronRight size={20} /></button></div></div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </section>;
}

function PageThumbnail({ scene }: { scene?: Scene }) {
  if (scene?.type === "slide" && (scene.content as SlideContent)?.canvas) {
    return <SlideThumbnail slide={(scene.content as SlideContent).canvas} viewportRatio={0.5625} />;
  }
  return <span className={styles.thumbnailPlaceholder}><Presentation size={24} />{scene?.type === "interactive" ? "互动页面" : "课件"}</span>;
}
