"use client";

import { useState } from "react";
import { RichDocumentPreview } from "@/components/teacher/rich-document-preview";
import type { PblArtifact, PblEvaluationRecord, PblProcessReport } from "@/lib/evaluation/pbl-contract";
import { PROCESS_DIMENSIONS, PROCESS_LEVEL_LABELS } from "@/lib/evaluation/process-contract";
import styles from "./evaluation.module.css";

export function EvaluationArtifact({ artifact }: { artifact: PblArtifact }) {
  return <details className={styles.listItem}>
    <summary className="min-h-11 cursor-pointer font-semibold">{artifact.title} · 第 {artifact.sequence} 版</summary>
    {artifact.submittedAt ? <p className={styles.muted}>提交于 {new Date(artifact.submittedAt).toLocaleString("zh-CN")}</p> : null}
    {artifact.sourceHtml ? <RichDocumentPreview className="mt-3 max-h-[32rem] overflow-auto rounded-lg bg-white p-4" html={artifact.sourceHtml} minHeight={120} /> : <p className={styles.muted}>此作品通过文件查看。</p>}
    {artifact.fileUrl ? <a className={styles.button} href={artifact.fileUrl} target="_blank" rel="noreferrer">打开作品文件</a> : null}
  </details>;
}

export function EvaluationRecord({ record, title }: { record: PblEvaluationRecord | null; title: string }) {
  if (!record) return <p className={styles.empty}>{title}尚未提交。</p>;
  const score = record.source === "teacher" ? record.score : record.suggestedScore;
  const fields = [
    ["作品与过程证据", record.answers.evidence], ["做得好的地方", record.answers.strengths],
    ["改进建议", record.answers.improvements], ["我的收获", record.answers.learning],
    ["下一步计划", record.answers.plan], ["评语", record.answers.comment],
    ["定评分数说明", record.answers.overrideReason],
  ].filter(([, value]) => Boolean(value));
  return <section className={styles.section}>
    <div className={styles.header}><h3>{title}</h3><span className={styles.badge}>{record.status === "submitted" ? "已提交" : record.status === "returned" ? "已退回修订" : "草稿"}</span></div>
    {record.evaluatorName ? <p className={styles.muted}>评价人：{record.evaluatorName}</p> : null}
    {record.rubric.map(dimension => <div className={styles.dimension} key={dimension.id}><div><strong>{dimension.name}</strong><p className={styles.muted}>{dimension.description}</p></div><span>{record.answers.dimensionScores[dimension.id] == null ? "无法判断" : `${record.answers.dimensionScores[dimension.id]} 分`}</span></div>)}
    <p className="mt-3 font-semibold">{record.source === "teacher" ? "教师定评" : "量规参考分"}：{score == null ? "暂不计分" : `${score} 分`}</p>
    {fields.map(([label, value]) => <div className="mt-4" key={label}><strong>{label}</strong><p className={styles.result}>{value}</p></div>)}
    {record.returnedReason ? <p className={styles.notice}>修订要求：{record.returnedReason}</p> : null}
  </section>;
}

const stages: Record<string, string> = { launch: "项目启动", "ai-learning": "知识学习", make: "项目实践", showcase: "成果汇报", reflection: "项目评价" };
const anchorLevels = ["observed", "explained", "verified"] as const;

function sourceLabel(stageKey?: string, occurredAt?: string) {
  return [stageKey && stages[stageKey], occurredAt && new Date(occurredAt).toLocaleString("zh-CN")].filter(Boolean).join(" · ");
}

export function ProcessReport({ report }: { report: PblProcessReport | null }) {
  const [expandedEvidence, setExpandedEvidence] = useState<string | null>(null);
  if (!report) return <p className={styles.empty}>尚无 AI 过程报告。未使用 AI、没有记录或证据不足都不会自动记为低分。</p>;
  const modern = report.schemaVersion === 2;
  const cutoff = report.judgmentThrough !== undefined ? report.judgmentThrough : report.evidenceThrough;
  const citedStages = new Set(report.dimensions.flatMap(dimension => dimension.evidence.map(item => item.stageKey)));
  const citedStageNames = Object.entries(stages).filter(([key]) => citedStages.has(key)).map(([, name]) => name);
  return <section className={styles.section} aria-label="学习过程报告">
    <h3>AI 学习过程报告</h3>
    <p className={styles.muted}>{modern ? "过程观察" : "历史参考分报告"} · {new Date(report.generatedAt).toLocaleString("zh-CN")} · 教师综合定评</p>
    {report.snapshotAt && report.snapshotAt !== cutoff ? <p className={styles.muted}>本次证据快照截至 {new Date(report.snapshotAt).toLocaleString("zh-CN")}</p> : null}
    {cutoff ? <p className={styles.muted}>本次判断依据截至 {new Date(cutoff).toLocaleString("zh-CN")}</p> : null}
    {report.pendingJudgment ? <p className={styles.notice}>新增材料待核实。各维度仍按上次已有依据展示。</p> : null}
    <p className={`${styles.result} mt-3`}>{report.summary}</p>
    {report.nextStep ? <div className={styles.nextStep}><h4>下一步行动</h4><p className={styles.result}>{report.nextStep}</p></div> : null}
    {modern && citedStageNames.length ? <p className={styles.muted}>已引用的学习阶段：{citedStageNames.join("、")}</p> : null}
    {report.stageRecords?.length ? <details className={styles.listItem}><summary className="min-h-11 cursor-pointer">按阶段查看学习记录</summary>
      <ol className={styles.list}>{report.stageRecords.map(row => <li className={styles.listItem} key={row.id}>
        <strong>{sourceLabel(row.stageKey, row.occurredAt)} · {row.label}</strong>
        <p className={styles.result}>{row.detail}</p>
      </li>)}</ol></details> : null}
    {report.confidence ? <p className={styles.muted}>证据支持程度：{{ low: "有限", medium: "一般", high: "较充分" }[report.confidence]}</p> : null}
    {report.source === "insufficient-evidence" ? <p className={styles.notice}>现有记录不足以支持进一步判断。</p> : null}
    {report.evidenceGaps?.length ? <div className={styles.notice}><strong>整体证据限制</strong><ul className="list-disc pl-5">{report.evidenceGaps.map((gap, index) => <li key={index}>{gap}</li>)}</ul></div> : null}
    {!modern && report.dimensions.length > 0 ? <details className={styles.listItem}><summary className="min-h-11 cursor-pointer">查看历史参考分图</summary><ProcessDimensionChart report={report} /></details> : null}
    {report.dimensions.map(dimension => {
      const criterion = PROCESS_DIMENSIONS.find(item => item.id === dimension.id);
      const gaps = [...new Set(dimension.gaps.map(gap => gap.trim()))].filter(gap => gap && gap !== dimension.judgment.trim());
      const level = dimension.level ?? "insufficient";
      const anchorIndex = anchorLevels.findIndex(item => item === level);
      const label = modern ? PROCESS_LEVEL_LABELS[level] : null;
      return <article className={styles.reportDimension} key={dimension.id}>
        <div className={styles.dimensionHeading}><h4>{dimension.name}</h4>{label ? <span className={styles.badge}>{label}</span> : null}</div>
        {modern && criterion && anchorIndex >= 0 ? <p className={styles.muted}>{criterion.anchors[anchorIndex]}</p> : null}
        <p className={styles.result}>{dimension.judgment}</p>
        {!modern && (dimension.score != null ? <p>历史参考分：{dimension.score}</p> : <p className={styles.muted}>本项暂不计分</p>)}
        {gaps.length ? <p className={styles.muted}>证据限制：{gaps.join("；")}</p> : null}
        {dimension.guidance ? <p className={styles.result}><strong>课堂追问</strong> · {dimension.guidance.question}</p> : null}
        {dimension.suggestion && dimension.suggestion !== report.nextStep ? <p className={styles.result}>改进建议：{dimension.suggestion}</p> : null}
        {dimension.evidence.length ? <><button className={styles.button} type="button" aria-expanded={expandedEvidence === dimension.id} onClick={() => setExpandedEvidence(old => old === dimension.id ? null : dimension.id)}>查看依据（{dimension.evidence.length}）</button>{expandedEvidence === dimension.id ? <ul className={styles.list}>{dimension.evidence.map(evidence => <li className={styles.listItem} key={evidence.id}><strong>{evidence.label}</strong><span className={styles.muted}>{sourceLabel(evidence.stageKey, evidence.occurredAt)}</span><p className={styles.result}>{evidence.detail}</p></li>)}</ul> : null}</> : null}
      </article>;
    })}
    {report.laterFacts?.length ? <section className={styles.followUp} aria-label="报告截止后的学习记录">
      <h4>报告截止后的学习记录</h4><p className={styles.muted}>以下记录单独列示，可在后续作品或反思中核对行动的落实情况。</p>
      <ol className={styles.list}>{report.laterFacts.map(fact => <li className={styles.listItem} key={fact.id}>
        <strong>{fact.label}</strong><p className={styles.muted}>{sourceLabel(fact.stageKey, fact.occurredAt)} · {fact.canInformJudgment ? "可供后续核对" : "仅记录阶段活动"}</p>
        <p className={styles.result}>{fact.detail}</p>
      </li>)}</ol>
    </section> : null}
  </section>;
}

export function ProcessDimensionChart({ report }: { report: PblProcessReport }) {
  return <figure className={styles.dimensionChart} aria-label="本次课堂过程维度参考分">
    <figcaption>过程维度参考分 <span className={styles.muted}>0–100 · 不计入正式成绩</span></figcaption>
    {report.dimensions.map(dimension => {
      const score = typeof dimension.score === "number" && Number.isFinite(dimension.score) && dimension.score >= 0 && dimension.score <= 100 ? dimension.score : null;
      return <div className={styles.dimensionBar} key={dimension.id}><span>{dimension.name}</span><span className={styles.dimensionTrack} aria-hidden="true" data-unknown={score === null}><i style={{ width: `${score ?? 0}%` }} /></span><strong>{score === null ? "未判断" : `${score} 分`}</strong></div>;
    })}
  </figure>;
}
