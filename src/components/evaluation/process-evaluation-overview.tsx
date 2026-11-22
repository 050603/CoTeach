"use client";

import { useState } from "react";
import type { Course } from "@/lib/session/types";
import { PROCESS_DIMENSIONS, PROCESS_LEVEL_LABELS } from "@/lib/evaluation/process-contract";
import { ProcessEvaluationEntry } from "./process-evaluation-panel";
import { evaluationFocusParticipants, PROCESS_SCORE_BUCKETS, processEvaluationCounts, type EvaluationFocus } from "./process-evaluation-insights";
import { useEvaluation, type EvaluationReadState } from "./use-evaluation";
import styles from "./evaluation.module.css";

const focusLabels = { all: "全部学生", reported: "已有过程报告", "no-report": "尚无过程报告", limited: "证据支持有限", "pending-evidence": "新增材料待核对", "pending-process": "过程报告待发布", self: "个人自评待提交", peer: "同伴互评待完成", teacher: "教师待定评", published: "结果待发布" };

export function ProcessEvaluationOverview({ course, evaluation, active = true, distribution = false, evaluationStates = false }: {
  course: Course; evaluation: EvaluationReadState; active?: boolean; distribution?: boolean; evaluationStates?: boolean;
}) {
  const { snapshot } = evaluation;
  const [focus, setFocus] = useState<EvaluationFocus | null>(null);
  if (!snapshot) return null;
  const counts = processEvaluationCounts(snapshot, distribution);
  const rows = focus ? evaluationFocusParticipants(snapshot, focus) : [];
  const label = !focus ? "" : focus.kind === "dimension"
    ? `${PROCESS_DIMENSIONS.find(dimension => dimension.id === focus.dimensionId)?.name ?? "过程维度"} · ${focus.bucket === "unknown" ? "未判断" : `${PROCESS_SCORE_BUCKETS.find(bucket => bucket.id === focus.bucket)?.label ?? "参考分"} 分`}`
    : focus.kind === "level" ? `${PROCESS_DIMENSIONS.find(item => item.id === focus.dimensionId)?.name} · ${PROCESS_LEVEL_LABELS[focus.level]}` : focusLabels[focus.kind];
  const metrics: Array<{ label: string; value: string; focus: EvaluationFocus }> = [
    { label: "过程报告覆盖", value: `${counts.reported}/${counts.total}`, focus: { kind: "reported" } },
    { label: "尚无过程报告", value: `${counts.total - counts.reported} 人`, focus: { kind: "no-report" } },
    { label: "证据支持有限", value: `${counts.limited} 人`, focus: { kind: "limited" } },
    ...(counts.pendingEvidence ? [{ label: "新增材料待核对", value: `${counts.pendingEvidence} 人`, focus: { kind: "pending-evidence" as const } }] : []),
    { label: "过程报告待发布", value: `${counts.pendingProcess} 人`, focus: { kind: "pending-process" } },
  ];
  const states = [
    { kind: "self" as const, label: "个人自评", done: snapshot.completion.selfSubmitted, total: snapshot.completion.total },
    { kind: "peer" as const, label: "同伴互评", done: snapshot.completion.peerSubmitted, total: snapshot.completion.peerAssigned },
    { kind: "teacher" as const, label: "教师定评", done: snapshot.completion.teacherSubmitted, total: snapshot.completion.total },
    { kind: "published" as const, label: "结果发布", done: snapshot.completion.published, total: snapshot.completion.total },
  ];
  return <div className={styles.processOverview}>
    <div className={styles.processMetrics} aria-label="本场过程评价概况">{metrics.map(metric => <button key={metric.label} type="button" className={styles.processMetric} aria-label={`${metric.label} ${metric.value}`} aria-pressed={focus?.kind === metric.focus.kind} onClick={() => setFocus(metric.focus)}><span>{metric.label}</span><strong>{metric.value}</strong></button>)}</div>
    {evaluationStates ? <section className={styles.statusChart} aria-label="评价任务完成状态"><h4>评价任务完成状态</h4>{states.map(state => <button className={styles.statusRow} key={state.kind} type="button" onClick={() => setFocus({ kind: state.kind })} aria-label={`筛选${focusLabels[state.kind]}：${state.done}/${state.total}`}><span>{state.label}</span><span className={styles.statusTrack} aria-hidden="true"><i style={{ width: `${state.total ? Math.min(100, state.done / state.total * 100) : 0}%` }} /></span><strong>{state.total ? `${state.done}/${state.total}` : "未安排"}</strong></button>)}<p className={styles.muted}>点击查看待完成学生；互评按任务计，其余按学生计。</p></section> : null}
    {distribution ? <>
      <section className={styles.supportChart} aria-label="过程报告证据支持情况"><h4>证据支持情况</h4><div className={styles.supportTrack} role="img" aria-label={`已生成 ${counts.reported} 份报告，其中证据支持一般或较充分 ${counts.supported} 人，有限 ${counts.limited} 人，未标注 ${counts.reported - counts.supported - counts.limited} 人；尚无报告 ${counts.total - counts.reported} 人`}>
        {([{ key: "supported", count: counts.supported }, { key: "limited", count: counts.limited }, { key: "unknown", count: counts.total - counts.supported - counts.limited }] as const).filter(segment => segment.count > 0).map(segment => <span key={segment.key} data-tone={segment.key} style={{ width: `${counts.total ? segment.count / counts.total * 100 : 0}%` }} />)}
      </div><p className={styles.muted}>一般或较充分 {counts.supported} 人 · 有限 {counts.limited} 人 · 尚无报告或未标注 {counts.total - counts.supported - counts.limited} 人</p></section>
      {counts.modern > 0 ? <section className={styles.distributionSection} aria-label="四维可观察表现"><h4>四维可观察表现</h4>
        <p className={styles.muted}>本场共有 {counts.modern} 份分级观察报告。选择人数可核对学生的证据和建议。</p>
        <div className={styles.distributionGrid}>{counts.dimensions.map(dimension => <section className={styles.distributionCard} key={dimension.id} aria-label={`${dimension.name}表现`}>
          <h5>{dimension.name}</h5><ul>{dimension.levels.map(({ level, count }) => <li key={level}><button type="button" className={styles.levelCount}
            aria-label={`${dimension.name} · ${PROCESS_LEVEL_LABELS[level]} ${count} 人`} aria-pressed={focus?.kind === "level" && focus.dimensionId === dimension.id && focus.level === level}
            onClick={() => setFocus({ kind: "level", dimensionId: dimension.id, level })}><span>{PROCESS_LEVEL_LABELS[level]}</span><strong>{count} 人</strong></button></li>)}</ul>
        </section>)}</div>
      </section> : null}
      {counts.legacy > 0 ? <section className={styles.distributionSection} aria-label="同场四维参考分分布"><div className={styles.header}><h4>历史报告参考分分布</h4><span className={styles.muted}>N 为该维度有参考分的人数</span></div><p className={styles.muted}>此处仅统计有历史报告的学生。保留原始参考分，未判断单列。</p><div className={styles.distributionGrid}>{counts.dimensions.map(dimension => <section className={styles.distributionCard} key={dimension.id} aria-label={`${dimension.name}分布`}><h5>{dimension.name}<span>N={dimension.n}</span></h5><div className={styles.histogram}>{dimension.buckets.map(bucket => <button key={bucket.id} type="button" aria-label={`${dimension.name} ${bucket.label} 分：${bucket.count} 人`} onClick={() => setFocus({ kind: "dimension", dimensionId: dimension.id, bucket: bucket.id })}><strong>{bucket.count}<small> 人</small></strong><span className={styles.histogramTrack} aria-hidden="true"><i style={{ height: `${dimension.n ? bucket.count / Math.max(1, ...dimension.buckets.map(value => value.count)) * 100 : 0}%` }} /></span><span>{bucket.label}</span></button>)}</div><button className={styles.unknownButton} type="button" onClick={() => setFocus({ kind: "dimension", dimensionId: dimension.id, bucket: "unknown" })}>{dimension.name}未判断 {dimension.unknown} 人</button></section>)}</div></section> : null}
    </> : null}
    {focus ? <section className={styles.focusStudents} aria-label="过程评价筛选结果"><div className={styles.header}><h4>{label} · {rows.length} 人</h4><button className={styles.button} type="button" onClick={() => setFocus(null)}>收起名单</button></div><p className={styles.muted}>按本场名单展示；缺少报告或未使用 AI 均不代表能力不足。</p>{rows.length ? <ul>{rows.map(item => <li key={item.participationId}><div><strong>{item.name}</strong><span className={styles.muted}>{item.teacherEvaluation?.status === "submitted" ? "已定评" : "待定评"} · {item.published ? "已发布结果" : "未发布结果"}</span></div><ProcessEvaluationEntry course={course} participationId={item.participationId} active={active} evaluation={evaluation} /></li>)}</ul> : <p className={styles.empty}>当前没有符合条件的学生。</p>}</section> : null}
  </div>;
}

export function ProcessEvaluationSummary({ course, active = true }: { course: Course; active?: boolean }) {
  if (course.evaluationContractVersion !== 2) return null;
  return <ProcessEvaluationSummaryContent key={course.id} course={course} active={active} />;
}

function ProcessEvaluationSummaryContent({ course, active }: { course: Course; active: boolean }) {
  const evaluation = useEvaluation(course.id, active, "teacher", { polling: course.status === "teaching" });
  return <section className={`${styles.root} ${styles.processSummary}`} aria-label="课堂过程评价">
    <div className={styles.header}><h3>过程评价</h3><ProcessEvaluationEntry course={course} active={active} evaluation={evaluation} /></div>
    {evaluation.error ? <p className={styles.error} role="status">{evaluation.error}<button className={styles.button} type="button" onClick={() => void evaluation.refresh()}>重试读取</button></p> : null}
    {evaluation.snapshot ? <ProcessEvaluationOverview course={course} active={active} evaluation={evaluation} /> : !evaluation.error ? <p className={styles.muted} role="status">正在读取本场过程评价…</p> : null}
  </section>;
}
