"use client";

import { useEffect, useState } from "react";
import { Check, RefreshCw, ShieldCheck, X } from "lucide-react";
import { TeacherPlatformHeader, TeacherPlatformPage } from "@/components/platform/teacher-shell";
import { PlatformEmpty, PlatformLoading } from "@/components/platform/platform-feedback";
import { Pill, PrimaryButton, TextArea } from "@/components/ui";

type ApplicationStatus = "PENDING" | "APPROVED" | "REJECTED";

type TeacherApplication = {
  id: string;
  version: number;
  status: ApplicationStatus;
  username: string;
  displayName: string;
  school: string;
  contact: string;
  createdAt: string;
  updatedAt: string;
  history?: Array<{ version: number; status: ApplicationStatus; reason?: string | null; reviewedAt?: string | null; reviewerName?: string | null }>;
};

const statusLabels = { PENDING: "待审核", APPROVED: "已通过", REJECTED: "已拒绝" };

export default function TeacherReviewsPage() {
  const [status, setStatus] = useState<ApplicationStatus>("PENDING");
  const [applications, setApplications] = useState<TeacherApplication[]>([]);
  const [access, setAccess] = useState<"checking" | "admin" | "denied">("checking");
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/auth/me", { cache: "no-store", headers: { "X-OpenPBL-Role": "teacher" }, signal: controller.signal })
      .then(async (response) => {
        const data = await response.json().catch(() => null);
        if (!controller.signal.aborted) setAccess(response.ok && data?.user?.role === "admin" ? "admin" : "denied");
      })
      .catch(() => {
        if (!controller.signal.aborted) { setError("无法验证管理员身份，请刷新重试。"); setAccess("denied"); }
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (access !== "admin") return;
    const controller = new AbortController();
    void fetch(`/api/platform/admin/teacher-applications?status=${status}`, { cache: "no-store", headers: { "X-OpenPBL-Role": "teacher" }, signal: controller.signal })
      .then(async (response) => {
        const data = await response.json().catch(() => null) as { applications?: TeacherApplication[]; message?: string } | null;
        if (!response.ok || !Array.isArray(data?.applications)) throw new Error(data?.message || "无法加载教师申请，请重试。");
        if (!controller.signal.aborted) setApplications(data.applications);
      })
      .catch((reason) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "无法加载教师申请，请重试。");
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [access, status, refresh]);

  function reload(clearError = true) {
    if (clearError) setError("");
    setLoading(true);
    setRefresh((value) => value + 1);
  }

  function chooseStatus(next: ApplicationStatus) {
    if (busy || next === status) return;
    setStatus(next);
    setApplications([]);
    setLoading(true);
    setRejecting(null);
    setError("");
    setNotice("");
  }

  async function review(application: TeacherApplication, decision: "APPROVED" | "REJECTED") {
    if (busy) return;
    const reason = reasons[application.id]?.trim() || "";
    if (decision === "REJECTED" && !reason) { setError("请填写拒绝原因。"); return; }
    setBusy(application.id);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/platform/admin/teacher-applications/${encodeURIComponent(application.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-OpenPBL-Role": "teacher" },
        body: JSON.stringify({ version: application.version, decision, ...(decision === "REJECTED" ? { reason } : {}) }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        if (response.status === 409) reload(false);
        throw new Error(data?.message || "审核失败，请重试。");
      }
      setNotice(`${application.displayName}的申请${decision === "APPROVED" ? "已通过" : "已拒绝"}。`);
      setRejecting(null);
      setReasons((current) => { const next = { ...current }; delete next[application.id]; return next; });
      reload();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "审核失败，请重试。");
    } finally {
      setBusy(null);
    }
  }

  return <TeacherPlatformPage>
    <TeacherPlatformHeader active="reviews"/>
    <div className="pbl-workspace-content mx-auto max-w-5xl py-7">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
        <h1 className="flex items-center gap-3 text-2xl font-semibold"><ShieldCheck size={26}/>教师审核</h1>
        {access === "admin" ? <button type="button" className="pbl-dialog-secondary inline-flex items-center gap-2" disabled={loading || Boolean(busy)} onClick={() => reload()}><RefreshCw size={16}/>刷新</button> : null}
      </div>
      {access === "checking" ? <PlatformLoading label="正在验证管理员身份…"/> : access === "denied" ? <p role="alert" className="rounded-xl border border-[var(--pbl-border)] bg-white p-5">{error || "仅管理员可查看教师申请。"}</p> : <>
        <div role="group" aria-label="申请状态" className="mb-5 flex flex-wrap gap-2">
          {(["PENDING", "APPROVED", "REJECTED"] as const).map((value) => <button key={value} type="button" className="rounded-lg border border-[var(--pbl-border)] px-4 py-2 text-sm aria-pressed:bg-[var(--pbl-teacher)] aria-pressed:text-white" aria-pressed={status === value} disabled={Boolean(busy)} onClick={() => chooseStatus(value)}>{statusLabels[value]}</button>)}
        </div>
        {error ? <p role="alert" className="mb-4 text-sm text-[var(--pbl-danger)]">{error}</p> : null}
        {notice ? <p role="status" className="mb-4 text-sm text-[var(--pbl-success)]">{notice}</p> : null}
        {loading ? <PlatformLoading label="正在加载教师申请…"/> : applications.length ? <div className="grid gap-4">
          {applications.map((application) => <article key={application.id} aria-label={`${application.displayName}的申请`} className="rounded-xl border border-[var(--pbl-border)] bg-white p-5">
            <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-lg font-semibold">{application.displayName}</h2><p className="mt-1 text-sm text-[var(--pbl-text-muted)]">@{application.username} · 第 {application.version} 次申请</p></div><Pill tone={application.status === "APPROVED" ? "green" : application.status === "REJECTED" ? "red" : "amber"}>{statusLabels[application.status]}</Pill></div>
            <dl className="my-4 grid gap-3 text-sm sm:grid-cols-2"><div><dt className="text-[var(--pbl-text-muted)]">学校或单位</dt><dd className="mt-1 break-words">{application.school}</dd></div><div><dt className="text-[var(--pbl-text-muted)]">联系方式</dt><dd className="mt-1 break-words">{application.contact}</dd></div></dl>
            <p className="text-xs text-[var(--pbl-text-muted)]">提交时间：{new Date(application.updatedAt).toLocaleString("zh-CN")}</p>
            {application.history?.length ? <details className="mt-4 text-sm"><summary className="cursor-pointer">审核历史</summary><ul className="mt-2 grid gap-2">{application.history.map((item, index) => <li key={`${item.version}-${index}`}>第 {item.version} 次申请 · {statusLabels[item.status] || item.status}{item.reviewedAt ? ` · ${new Date(item.reviewedAt).toLocaleString("zh-CN")}` : ""}{item.reviewerName ? ` · ${item.reviewerName}` : ""}{item.reason ? `：${item.reason}` : ""}</li>)}</ul></details> : null}
            {application.status === "PENDING" ? <div className="mt-5 border-t border-[var(--pbl-border)] pt-4">
              {rejecting === application.id ? <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); void review(application, "REJECTED"); }}><label className="text-sm">拒绝原因<TextArea className="mt-2" required maxLength={1000} value={reasons[application.id] || ""} disabled={Boolean(busy)} onChange={(event) => setReasons((current) => ({ ...current, [application.id]: event.target.value }))}/></label><div className="flex gap-3"><button type="submit" className="pbl-dialog-primary" disabled={Boolean(busy) || !reasons[application.id]?.trim()}>{busy === application.id ? "正在提交…" : "确认拒绝"}</button><button className="pbl-dialog-secondary" type="button" disabled={Boolean(busy)} onClick={() => setRejecting(null)}>取消</button></div></form> : <div className="flex gap-3"><PrimaryButton className="h-10" disabled={Boolean(busy)} onClick={() => void review(application, "APPROVED")}><Check size={16}/>{busy === application.id ? "正在提交…" : "通过申请"}</PrimaryButton><button className="pbl-dialog-secondary inline-flex items-center gap-2" type="button" disabled={Boolean(busy)} onClick={() => { setRejecting(application.id); setError(""); }}><X size={16}/>拒绝申请</button></div>}
            </div> : null}
          </article>)}
        </div> : !error ? <PlatformEmpty title={`暂无${statusLabels[status]}的申请`} description=""/> : null}
      </>}
    </div>
  </TeacherPlatformPage>;
}
