"use client";

import { browserAppPathname } from "@/lib/browser/campus-path";
import Link from "next/link";
import { ProjectGradeResult } from "@/components/evaluation/student-project-grade";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Award, BookOpen, Check, ChevronRight, Clock3, FileText, History, RefreshCw } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Tooltip, XAxis, YAxis } from "recharts";
import { EvaluationRecord, ProcessReport } from "@/components/evaluation/evaluation-record";
import { boundedFetch } from "@/lib/browser/bounded-fetch";
import type { PblProcessReport } from "@/lib/evaluation/pbl-contract";
import type { LearningProfileClassroom, LearningProfileKnowledge, LearningProfileStage, LearningProfileSummary, LearningProfileTimeline, LearningProfileTimelineItem } from "@/lib/platform/learning-profile-contract";
import styles from "./learning-profile.module.css";

type ProfileView = "overview" | "timeline" | "evaluation";
type ProfileProps = { offeringId: string; enrollmentId?: string; role: "teacher" | "student"; initialView?: ProfileView };

function dateLabel(value: string | null | undefined, withTime = false) {
  const date = value ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("zh-CN", {
    year: "numeric", month: "2-digit", day: "2-digit", ...(withTime ? { hour: "2-digit", minute: "2-digit" } as const : {}),
  }).format(date) : "暂无时间记录";
}

function message(reason: unknown) { return reason instanceof Error ? reason.message : "学习档案暂时无法读取，请重试。"; }

async function readProfile<T>(url: string, role: ProfileProps["role"], signal: AbortSignal): Promise<T> {
  const response = await boundedFetch(url, { cache: "no-store", signal, headers: { "X-OpenPBL-Role": role } }, 20_000);
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) throw new Error(payload?.message ?? payload?.error?.message ?? "学习档案暂时无法读取，请重试。");
  return payload as T;
}

function useProfileSummary(url: string, role: ProfileProps["role"], offeringId: string, enrollmentId?: string) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState<{ data?: LearningProfileSummary; error?: string; loading: boolean }>({ loading: true });
  const pending = useRef(false);
  const refresh = useCallback(() => { if (!pending.current) setRevision(value => value + 1); }, []);
  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(async () => {
      if (controller.signal.aborted) return;
      pending.current = true;
      setState(old => ({ ...old, loading: true, error: undefined }));
      try {
        const data = await readProfile<LearningProfileSummary>(url, role, controller.signal);
        if (data.view !== "summary" || data.role !== role || data.offering?.id !== offeringId || !data.student?.id
          || role === "teacher" && data.student.enrollmentId !== enrollmentId) throw new Error("档案身份与当前选择不一致，请重新读取。");
        if (!Array.isArray(data.classrooms) || !Array.isArray(data.todos) || !data.metrics) throw new Error("学习档案记录不完整，请重新读取。");
        if (!controller.signal.aborted) setState({ data, loading: false });
      } catch (reason) {
        if (!controller.signal.aborted) setState(old => ({ ...old, error: message(reason), loading: false }));
      } finally { if (!controller.signal.aborted) pending.current = false; }
    });
    return () => { controller.abort(); pending.current = false; };
  }, [url, role, offeringId, enrollmentId, revision]);
  return { ...state, refresh, revision };
}

function ReadError({ error, retry }: { error: string; retry: () => void }) {
  return <div className={styles.error} role="alert"><p>{error}</p><button type="button" className={styles.button} onClick={retry}><RefreshCw size={15} aria-hidden />重新读取</button></div>;
}

function Empty({ children }: { children: ReactNode }) { return <p className={styles.empty}>{children}</p>; }

/** A measured chart also recovers after a parent tab changes from display:none. */
function EvidenceChart({ rows, label, color, onSelect, unit = "分" }: {
  rows: Array<{ id: string; name: string; value: number | null }>; label: string; color: string; onSelect: (id: string) => void; unit?: "分" | "%";
}) {
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const measure = () => setWidth(Math.max(0, Math.floor(container.current?.getBoundingClientRect().width ?? 0)));
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (container.current) observer?.observe(container.current);
    const visible = () => { if (document.visibilityState !== "hidden") measure(); };
    window.addEventListener("resize", measure);
    document.addEventListener("visibilitychange", visible);
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); document.removeEventListener("visibilitychange", visible); };
  }, []);
  const height = Math.max(132, rows.length * 46 + 28);
  return <div ref={container} className={styles.chart} role="img" aria-label={`${label}。${rows.map(row => `${row.name}：${row.value == null ? "无法判断" : `${row.value}${unit}`}`).join("；")}`}>
    {width > 0 ? <BarChart width={width} height={height} layout="vertical" data={rows} margin={{ top: 4, right: 22, bottom: 2, left: 0 }} accessibilityLayer>
      <CartesianGrid horizontal={false} stroke="var(--pbl-border)" strokeDasharray="3 5" />
      <XAxis type="number" domain={[0, 100]} ticks={[0, 25, 50, 75, 100]} axisLine={false} tickLine={false} fontSize={11} stroke="var(--pbl-text-muted)" />
      <YAxis type="category" dataKey="name" width={width < 360 ? 95 : 120} axisLine={false} tickLine={false} fontSize={12} stroke="var(--pbl-text-muted)" tickFormatter={value => String(value).length > (width < 360 ? 7 : 9) ? `${String(value).slice(0, width < 360 ? 6 : 8)}…` : String(value)} />
      <Tooltip cursor={{ fill: "var(--pbl-surface-soft)" }} formatter={value => [`${value}${unit}`, unit === "%" ? "已核验得分率" : "参考分"]} contentStyle={{ borderRadius: 8, borderColor: "var(--pbl-border)", color: "var(--pbl-text)", background: "var(--pbl-surface)" }} />
      <Bar dataKey="value" fill={color} radius={[0, 5, 5, 0]} barSize={16} isAnimationActive={false} cursor="pointer" onClick={entry => { if (typeof entry.id === "string") onSelect(entry.id); }} />
    </BarChart> : <div style={{ height }} aria-hidden />}
  </div>;
}

function withQuery(href: string, query: Record<string, string>) {
  const url = new URL(href, "https://coteach.local");
  Object.entries(query).forEach(([key, value]) => url.searchParams.set(key, value));
  return `${url.pathname}${url.search}${url.hash}`;
}

export function LearningProfile(props: ProfileProps) {
  if (props.role === "teacher" && !props.enrollmentId) return <Empty>请先选择一位学生。</Empty>;
  return <LearningProfileContent key={`${props.role}:${props.offeringId}:${props.enrollmentId ?? "me"}`} {...props} />;
}

function LearningProfileContent({ offeringId, enrollmentId, role, initialView = "overview" }: ProfileProps) {
  const knowledgeId = useId();
  const endpoint = `/api/platform/offerings/${encodeURIComponent(offeringId)}/${role === "teacher" ? `students/${encodeURIComponent(enrollmentId!)}` : "me"}/learning-profile`;
  const { data, error, loading, refresh, revision } = useProfileSummary(endpoint, role, offeringId, enrollmentId);
  const [studentView, setStudentView] = useState<ProfileView>(initialView);
  const [classroomId, setClassroomId] = useState<string>();
  const [stageSelection, setStageSelection] = useState<{ instanceId: string; key: string }>();
  const [knowledgeSelection, setKnowledgeSelection] = useState<{ instanceId: string; id: string }>();
  const [dimensionSelection, setDimensionSelection] = useState<{ instanceId: string; id: string }>();
  const view = role === "teacher" ? initialView : studentView;
  useEffect(() => {
    let active = true;
    const read = () => {
      const params = new URLSearchParams(window.location.search);
      const nextView = params.get("profileView");
      if (role === "student") setStudentView(nextView === "overview" || nextView === "timeline" || nextView === "evaluation" ? nextView : initialView);
      setClassroomId(params.has("classroom") ? params.get("classroom") === "all" ? "" : params.get("classroom")! : undefined);
    };
    void Promise.resolve().then(() => { if (active) read(); });
    window.addEventListener("popstate", read);
    return () => { active = false; window.removeEventListener("popstate", read); };
  }, [role, initialView]);
  const missingClassroom = Boolean(data && classroomId && !data.classrooms.some(item => item.instanceId === classroomId));
  const selectedId = classroomId ?? data?.defaultInstanceId ?? "";
  const classroom = data?.classrooms.find(item => item.instanceId === selectedId);
  useEffect(() => {
    if (classroom?.status.toLowerCase() !== "teaching") return;
    const timer = window.setInterval(() => { if (document.visibilityState !== "hidden") refresh(); }, 15_000);
    return () => window.clearInterval(timer);
  }, [classroom?.status, refresh]);

  const updateLocation = (nextView: ProfileView, nextClassroomId: string) => {
    const url = new URL(window.location.href);
    if (role === "student") url.searchParams.set("profileView", nextView);
    url.searchParams.set("classroom", nextClassroomId || "all");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  };
  const selectClassroom = (id: string) => { setClassroomId(id); updateLocation(view, id); };
  const selectView = (next: ProfileView) => { setStudentView(next); updateLocation(next, selectedId); };
  const detailHref = (href: string, query: Record<string, string> = {}) => {
    const returnTo = role === "teacher" && typeof window !== "undefined" ? `${browserAppPathname()}${window.location.search}`
      : `/student/courses/${encodeURIComponent(offeringId)}?tab=records&profileView=${view}&classroom=${encodeURIComponent(selectedId || "all")}`;
    return withQuery(href, { ...query, returnTo });
  };
  const selectedStage = classroom && stageSelection && classroom.instanceId === stageSelection.instanceId ? classroom.stages.find(item => item.key === stageSelection.key) : undefined;
  const selectedKnowledge = classroom && knowledgeSelection && classroom.instanceId === knowledgeSelection.instanceId ? classroom.knowledge.find(item => item.id === knowledgeSelection.id) : undefined;
  const selectedDimension = classroom && dimensionSelection && classroom.instanceId === dimensionSelection.instanceId ? classroom.evaluation.processReport?.dimensions.find(item => item.id === dimensionSelection.id) : undefined;

  return <div className={styles.root} data-role={role}>
    <div className={styles.topline}><div><h2>{view === "timeline" ? "学习历程" : view === "evaluation" ? "评价反馈" : "成长概览"}</h2><p>{data ? `${data.offering.name} · ${data.student.displayName}` : "正在读取学习档案…"}</p></div><button type="button" className={styles.button} onClick={refresh} disabled={loading}><RefreshCw size={15} aria-hidden />{loading ? "读取中…" : "刷新档案"}</button></div>
    {role === "student" ? <nav className={styles.tabs} aria-label="学习档案导航">{([
      ["overview", "成长概览", BookOpen], ["timeline", "学习历程", History], ["evaluation", "评价反馈", Award],
    ] as const).map(([key, label, Icon]) => <button type="button" key={key} aria-pressed={view === key} onClick={() => selectView(key)}><Icon size={16} aria-hidden />{label}</button>)}</nav> : null}
    {error ? <ReadError error={error} retry={refresh} /> : null}
    {!data && !error ? <div className={styles.skeleton} role="status">正在整理课堂、作品和评价记录…</div> : null}
    {data ? <>
      {view === "overview" ? <>
        <dl className={styles.metrics} aria-label="教学班学习摘要">{[
          ["已参与课堂", data.metrics.participatedClassrooms, "次"],
          ["开放活动完成", `${data.metrics.completedOpenActivities}/${data.metrics.openActivityCount}`, "项"],
          ["已提交作品", data.metrics.submittedArtifacts, "份"],
          ["已发布评价", data.metrics.publishedEvaluations, "次"],
        ].map(([label, value, unit]) => <div key={label}><dt>{label}</dt><dd>{value}<span>{unit}</span></dd></div>)}</dl>
        {data.todos.length ? <section className={styles.todos} aria-label="待跟进事项"><h3>待跟进</h3><ul>{data.todos.map(todo => <li key={todo.id}><Link href={detailHref(todo.href)}><span><strong>{todo.title}</strong><small>{todo.detail}</small></span><ChevronRight size={17} aria-hidden /></Link></li>)}</ul></section> : <p className={styles.clear}><Check size={15} aria-hidden />目前没有待跟进事项</p>}
      </> : null}

      {view === "evaluation" && Boolean(data.assignmentFeedback?.length) && (
        <section className={styles.panel} aria-label="作业反馈">
          <h3>作业反馈</h3>
          {data.assignmentFeedback?.map(item => <div key={item.id} className={styles.inlineDetail}>
            <div><strong>{item.title} · {item.score} / {item.maxScore} 分</strong>
              {item.comment && <p className="whitespace-pre-wrap break-words">{item.comment}</p>}
              <small>{dateLabel(item.publishedAt, true)} 发布</small>
            </div>
            <Link className={styles.textAction} href={detailHref(item.href)}>查看作业<ArrowRight size={15} aria-hidden /></Link>
          </div>)}
        </section>
      )}
      <div className={styles.contextbar}><label htmlFor={`profile-classroom-${role}`}>课堂<select id={`profile-classroom-${role}`} value={selectedId} onChange={event => selectClassroom(event.target.value)}><option value="">全部课堂与活动</option>{missingClassroom ? <option value={selectedId}>所选课堂不可用</option> : null}{data.classrooms.map(item => <option value={item.instanceId} key={item.instanceId}>{item.title} · 第 {item.runNo} 次{item.status.toLowerCase() === "teaching" ? " · 授课中" : ""}</option>)}</select></label>{classroom ? <Link className={styles.textAction} href={detailHref(classroom.href)}>{role === "student" && classroom.status.toLowerCase() !== "finished" ? "进入课堂" : "查看课堂档案"}<ArrowRight size={15} aria-hidden /></Link> : null}</div>

      {missingClassroom ? <div className={styles.error} role="alert"><p>未找到所选课堂的学习记录。</p><button type="button" className={styles.button} onClick={() => selectClassroom(data.defaultInstanceId ?? "")}>查看最近课堂</button></div> : view === "timeline" ? <LearningTimeline key={`${endpoint}:${selectedId}:${revision}`} endpoint={endpoint} role={role} instanceId={selectedId} detailHref={detailHref} /> : view === "evaluation" ? <EvaluationFeedback classrooms={classroom ? [classroom] : data.classrooms} role={role} detailHref={detailHref} /> : <>
        <section className={styles.panel} aria-label="课堂阶段矩阵"><div className={styles.sectionHeading}><h3>课堂阶段</h3><span>进度表示完成情况</span></div>{data.classrooms.length ? <div className={styles.matrixScroll}><table className={styles.matrix}><caption className={styles.srOnly}>按课堂查看五个阶段的真实学习进度；点击阶段查看详情。</caption><thead><tr><th scope="col">课堂</th>{["项目启动", "知识讲授", "项目实践", "成果汇报", "项目评价"].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead><tbody>{data.classrooms.map(item => <tr key={item.instanceId} data-selected={item.instanceId === selectedId}><th scope="row"><button type="button" className={styles.classroomName} onClick={() => selectClassroom(item.instanceId)} aria-pressed={item.instanceId === selectedId}><strong>{item.title}</strong><small>第 {item.runNo} 次 · {dateLabel(item.firstEnteredAt)}</small></button></th>{(["launch", "ai-learning", "make", "showcase", "reflection"] as const).map(key => {
          const stage = item.stages.find(value => value.key === key);
          return <td key={key}><button type="button" className={styles.stageCell} data-state={stage?.status ?? "not_applicable"} aria-label={`${item.title}，${stage?.label ?? key}，${stageText(stage)}`} aria-pressed={stageSelection?.instanceId === item.instanceId && stageSelection.key === key} onClick={() => { selectClassroom(item.instanceId); setStageSelection({ instanceId: item.instanceId, key }); }}><span className={styles.stageDot} aria-hidden /><span>{stageText(stage)}</span></button></td>;
        })}</tr>)}</tbody></table></div> : <Empty>暂无已参与课堂。课程活动和提交仍可在学习历程中查看。</Empty>}{selectedStage && classroom ? <div className={styles.inlineDetail}><div><strong>{selectedStage.label}</strong><p>{selectedStage.status === "not_applicable" ? "本次课堂未采用该阶段" : stageText(selectedStage)}{selectedStage.progress != null ? ` · 已记录进度 ${selectedStage.progress}%` : ""}</p></div>{selectedStage.status !== "not_applicable" ? <Link className={styles.textAction} href={detailHref(classroom.href, { tab: role === "teacher" ? "process" : studentStageTab(selectedStage.key), stage: selectedStage.key })}>查看本阶段记录<ArrowRight size={15} aria-hidden /></Link> : null}</div> : null}</section>

        {classroom ? <div className={styles.chartGrid}>
          <section className={styles.panel} aria-label="知识点表现"><div className={styles.sectionHeading}><h3>知识点表现</h3><span>已核验小测</span></div>{classroom.knowledge.length ? <>
            <ul className={styles.knowledgeRows} aria-label="知识点已核验得分率">{classroom.knowledge.map((point, index) => {
              const expanded = selectedKnowledge?.id === point.id;
              const evidenceId = `${knowledgeId}-${index}`;
              return <li key={point.id}>
                <button type="button" className={styles.knowledgeRow} aria-label={`${point.name}，${point.earned}/${point.possible} 分，${point.questionCount} 道有效题目，得分率 ${point.percentage}%`} aria-expanded={expanded} aria-controls={evidenceId} onClick={() => setKnowledgeSelection(expanded ? undefined : { instanceId: classroom.instanceId, id: point.id })}>
                  <span className={styles.knowledgeName}>{point.name}</span><span className={styles.knowledgeValue}><strong>{point.percentage}%</strong><small>{point.earned}/{point.possible} 分 · {point.questionCount} 题</small></span><ChevronRight size={16} aria-hidden />
                  <span className={styles.knowledgeTrack} aria-hidden><span style={{ width: `${Math.max(0, Math.min(100, point.percentage))}%` }} /></span>
                </button>
                <div id={evidenceId} hidden={!expanded}>{expanded ? <KnowledgeEvidence point={point} href={detailHref(classroom.href, { tab: "answers" })} /> : null}</div>
              </li>;
            })}</ul>
          </> : <Empty>暂无已核验的小测表现。未作答、待评或无法核验的记录不计作零分。</Empty>}</section>

          <section className={styles.panel} aria-label="四维过程评价"><div className={styles.sectionHeading}><h3>过程评价</h3><span>AI 参考判断</span></div>{classroom.evaluation.processReport ? <>
            <p className={styles.note}>{role === "student" ? "已发布反馈" : "教师可见 · 当前报告"} · {dateLabel(classroom.evaluation.processReport.generatedAt)}</p>
            {classroom.evaluation.processReport.schemaVersion === 2 ? <div className={styles.report}>
              <p>{classroom.evaluation.processReport.summary}</p>
              {classroom.evaluation.processReport.nextStep ? <p className={styles.suggestion}><strong>下一步行动</strong>{classroom.evaluation.processReport.nextStep}</p> : null}
              <p className={styles.note}>{classroom.evaluation.processReport.pendingJudgment ? "有新增材料待核实" : "详细判断与引用依据见本次课堂反馈"}</p>
            </div> : <>
            <EvidenceChart rows={classroom.evaluation.processReport.dimensions.map(dimension => ({ id: dimension.id, name: dimension.name, value: dimension.score }))} label="四维过程评价参考分，不计入正式成绩" color="var(--pbl-ai, #6d28d9)" onSelect={id => setDimensionSelection({ instanceId: classroom.instanceId, id })} />
            <div className={styles.chartValues} aria-label="过程评价数值与证据">{classroom.evaluation.processReport.dimensions.map(dimension => <button type="button" key={dimension.id} aria-label={`${dimension.name}，${dimension.score == null ? "无法判断" : `${dimension.score} 分`}`} aria-expanded={selectedDimension?.id === dimension.id} onClick={() => setDimensionSelection({ instanceId: classroom.instanceId, id: dimension.id })}><span>{dimension.name}</span><strong>{dimension.score == null ? "无法判断" : `${dimension.score} 分`}</strong><ChevronRight size={15} aria-hidden /></button>)}</div>
            {selectedDimension ? <DimensionEvidence key={`${classroom.instanceId}:${selectedDimension.id}`} dimension={selectedDimension} /> : null}
            <p className={styles.note}>历史参考分按当时的判断展示，由教师综合定评。</p></>}
          </> : <Empty>{role === "student" ? "本次课堂暂无已发布的过程报告。" : "本次课堂尚无过程报告，可从课堂评价中生成或查看。"}</Empty>}
          <div className={styles.panelFooter}><Link className={styles.textAction} href={detailHref(classroom.evaluationHref)}>查看评价与反馈<ArrowRight size={15} aria-hidden /></Link></div></section>

          {role === "teacher" && classroom.evaluation.classDistribution ? <ClassDistribution classroom={classroom} /> : null}
        </div> : data.classrooms.length ? <Empty>选择一次课堂，查看知识点表现和过程评价；不同课堂的评价分别呈现。</Empty> : null}
      </>}
      <p className={styles.updated}>记录更新于 {dateLabel(data.updatedAt, true)}</p>
    </> : null}
  </div>;
}

function stageText(stage: LearningProfileStage | undefined) {
  if (!stage || stage.status === "not_applicable") return "不适用";
  if (stage.status === "no_record") return "暂无记录";
  return stage.status === "completed" ? "已完成" : stage.progress == null ? "进行中" : stage.progress === 0 ? "已记录 0%" : `${stage.progress}%`;
}

function studentStageTab(key: string) {
  return key === "launch" ? "answers" : key === "make" || key === "showcase" ? "project" : key === "reflection" ? "evaluation" : "lesson";
}

function KnowledgeEvidence({ point, href }: { point: LearningProfileKnowledge; href: string }) {
  return <div className={styles.evidence} aria-label={`${point.name}的保存答案`}><h4>{point.name}</h4><p className={styles.note}>得分率 {point.percentage}% · {point.questionCount} 道有效题目</p>{point.questions.map((question, index) => <details key={`${question.id}:${question.sectionId}`}><summary>第 {index + 1} 题 · {question.sectionTitle}<span>{question.earned}/{question.possible} 分</span></summary><dl><div><dt>当时的题目</dt><dd>{question.question}</dd></div><div><dt>保存的答案</dt><dd>{question.answer || "答案记录为空"}</dd></div>{question.feedback ? <div><dt>评分反馈</dt><dd>{question.feedback}</dd></div> : null}</dl><p className={styles.note}>{dateLabel(question.submittedAt, true)}</p></details>)}<Link className={styles.textAction} href={href}>打开完整课堂作答<ArrowRight size={15} aria-hidden /></Link></div>;
}

function DimensionEvidence({ dimension }: { dimension: PblProcessReport["dimensions"][number] }) {
  return <div className={styles.evidence} aria-label={`${dimension.name}的评价依据`}><h4>{dimension.name}</h4><p>{dimension.judgment}</p>{dimension.gaps.length ? <div className={styles.gaps}><strong>证据缺口</strong><ul>{dimension.gaps.map((gap, index) => <li key={index}>{gap}</li>)}</ul></div> : null}{dimension.suggestion ? <p className={styles.suggestion}><strong>改进建议</strong>{dimension.suggestion}</p> : null}{dimension.evidence.length ? <details><summary>报告采用的证据<span>{dimension.evidence.length} 条</span></summary><ul className={styles.evidenceList}>{dimension.evidence.map(item => <li key={item.id}><strong>{item.label}</strong><p>{item.detail}</p></li>)}</ul></details> : <p className={styles.note}>本维度没有可展示的引用证据。</p>}</div>;
}

function ClassDistribution({ classroom }: { classroom: LearningProfileClassroom }) {
  const distribution = classroom.evaluation.classDistribution!;
  const groups = [{ name: "0–59", min: 0, max: 60 }, { name: "60–79", min: 60, max: 80 }, { name: "80–100", min: 80, max: 101 }].map(group => ({ ...group, count: distribution.scores.filter(score => score >= group.min && score < group.max).length }));
  return <section className={`${styles.panel} ${styles.distribution}`} aria-label="同场匿名班级分布"><div className={styles.sectionHeading}><h3>本场小测分布</h3><span>有效样本 {distribution.sampleCount} 人</span></div><p className={styles.note}>已核验得分率 · 每名学生计一次</p>{distribution.sampleCount ? <dl>{groups.map(group => <div key={group.name}><dt>{group.name}%</dt><dd><span className={styles.distributionTrack}><span style={{ width: `${group.count / distribution.sampleCount * 100}%` }} /></span><strong>{group.count} 人</strong></dd></div>)}</dl> : <Empty>本场暂无有效小测评分。</Empty>}</section>;
}

function EvaluationFeedback({ classrooms, role, detailHref }: { classrooms: LearningProfileClassroom[]; role: ProfileProps["role"]; detailHref: (href: string, query?: Record<string, string>) => string }) {
  if (!classrooms.length) return <Empty>暂无课堂评价记录。</Empty>;
  return <div className={styles.feedbackList}>{classrooms.map(classroom => {
    const evaluation = classroom.evaluation;
    return <section key={classroom.instanceId} className={styles.panel} aria-label={`${classroom.title}的评价反馈`}><div className={styles.sectionHeading}><h3>{classroom.title} · 第 {classroom.runNo} 次</h3><span>{role === "student" ? evaluation.publishedAt ? "已发布快照" : "暂无已发布评价" : evaluation.teacherStatus === "submitted" ? "已定评" : evaluation.teacherStatus === "draft" ? "定评草稿" : "待定评"}</span></div>{evaluation.publishedAt ? <p className={styles.note}>{role === "teacher" ? "最近发布于" : "发布于"} {dateLabel(evaluation.publishedAt, true)}{role === "teacher" ? "；量规评价与过程报告可单独发布。" : ""}</p> : null}{evaluation.projectGrade && <ProjectGradeResult grade={evaluation.projectGrade} />}{evaluation.processReport ? <ProcessReport report={evaluation.processReport} /> : <Empty>{role === "student" ? "暂无已发布的过程报告。" : "尚无过程报告。"}</Empty>}{evaluation.teacherEvaluation ? <EvaluationRecord record={evaluation.teacherEvaluation} title="教师量规评价" /> : null}<Link className={styles.textAction} href={detailHref(classroom.evaluationHref)}>进入本次课堂评价<ArrowRight size={15} aria-hidden /></Link></section>;
  })}</div>;
}

const timelineKinds: Record<LearningProfileTimelineItem["kind"], string> = { quiz: "课堂作答", activity_submission: "活动提交", classroom_submission: "作品提交", artifact_version: "作品版本", reflection: "学习反思", feedback: "评价反馈", stage_progress: "阶段进度" };

function timelineQuery(item: LearningProfileTimelineItem, role: ProfileProps["role"]) {
  const query: Record<string, string> = {};
  if (!/^\/(teacher|student)\/participations\//.test(item.href)) return query;
  query.tab = item.kind === "quiz" ? "answers" : item.kind === "classroom_submission" || item.kind === "artifact_version" ? "project" : item.kind === "reflection" || item.kind === "feedback" ? "evaluation" : role === "teacher" ? "process" : "lesson";
  if (item.kind === "artifact_version" && item.id.startsWith("version:")) query.versionId = item.id.slice("version:".length);
  if (item.stageKey && item.kind === "stage_progress") {
    query.stage = item.stageKey;
    if (role === "student") query.tab = studentStageTab(item.stageKey);
  }
  return query;
}

function LearningTimeline({ endpoint, role, instanceId, detailHref }: { endpoint: string; role: ProfileProps["role"]; instanceId: string; detailHref: (href: string, query?: Record<string, string>) => string }) {
  const [page, setPage] = useState<LearningProfileTimeline>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(true);
  const lock = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const load = useCallback(async (cursor?: string) => {
    if (lock.current) return;
    lock.current = true;
    const request = new AbortController();
    controller.current = request;
    setLoading(true);
    setError(undefined);
    const params = new URLSearchParams({ view: "timeline" });
    if (instanceId) params.set("instanceId", instanceId);
    if (cursor) params.set("cursor", cursor);
    try {
      const result = await readProfile<LearningProfileTimeline>(`${endpoint}?${params}`, role, request.signal);
      if (!request.signal.aborted) setPage(previous => ({ ...result, items: cursor && previous ? [...new Map([...previous.items, ...result.items].map(item => [item.id, item])).values()] : result.items }));
    } catch (reason) { if (!request.signal.aborted) setError(message(reason)); }
    finally { if (!request.signal.aborted) { lock.current = false; setLoading(false); } }
  }, [endpoint, role, instanceId]);
  useEffect(() => { let active = true; void Promise.resolve().then(() => { if (active) void load(); }); return () => { active = false; controller.current?.abort(); lock.current = false; }; }, [load]);
  return <section className={styles.timelinePane} aria-label="学习历程记录">
    {error ? <ReadError error={error} retry={() => void load(page?.nextCursor ?? undefined)} /> : null}
    {loading && !page ? <p role="status" className={styles.empty}>正在读取学习历程…</p> : null}
    {page?.items.length ? <ol className={styles.timeline}>{page.items.map(item => <li key={item.id}><span className={styles.timelineIcon} aria-hidden>{item.kind === "quiz" ? <BookOpen size={16} /> : item.kind === "feedback" ? <Award size={16} /> : item.kind === "stage_progress" ? <Clock3 size={16} /> : <FileText size={16} />}</span><article><div className={styles.timelineHeading}><span>{timelineKinds[item.kind]}</span><time dateTime={item.at}>{dateLabel(item.at, true)}</time></div><h3>{item.title}</h3>{item.classroomTitle ? <p className={styles.note}>{item.classroomTitle}</p> : null}<p>{item.detail}</p>{item.evidence ? <details className={styles.timelineEvidence}><summary>查看原始记录</summary><p>{item.evidence}</p></details> : null}<Link className={styles.textAction} href={detailHref(item.href, timelineQuery(item, role))}>查看完整记录<ArrowRight size={15} aria-hidden /></Link></article></li>)}</ol> : page ? <Empty>当前范围暂无学习记录。可切换到“全部课堂与活动”查看其他活动。</Empty> : null}
    {page?.nextCursor ? <button type="button" className={styles.loadMore} onClick={() => void load(page.nextCursor!)} disabled={loading}>{loading ? "读取中…" : "加载更多记录"}</button> : page?.items.length ? <p className={styles.note}>已显示当前范围的全部记录</p> : null}
  </section>;
}
