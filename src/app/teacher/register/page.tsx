"use client";

import { Suspense, useEffect, useState, type FormEvent, type ReactNode } from "react";
import Link from "next/link";
import { Tabs } from "radix-ui";
import { useSearchParams } from "next/navigation";
import { ArrowRight, Building2, ClipboardCheck, ContactRound, Lock, RefreshCw, User, UserPlus } from "lucide-react";
import styles from "./registration.module.css";
import { TeacherAuthShell } from "@/components/platform/teacher-auth-shell";
import { PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH, PASSWORD_LENGTH_HINT } from "@/lib/auth/password-policy";

type Application = {
  id: string;
  version: number;
  status: "PENDING" | "APPROVED" | "REJECTED";
  displayName: string;
  school: string;
  contact: string;
  reason?: string | null;
  history?: Array<{ version: number; status: string; reason?: string | null; reviewedAt?: string | null; reviewerName?: string | null }>;
};

const statusLabels = { PENDING: "待审核", APPROVED: "已通过", REJECTED: "已拒绝" };

function TeacherRegisterContent() {
  const search = useSearchParams();
  const [mode, setMode] = useState<"register" | "status">(() => search.get("mode") === "status" ? "status" : "register");
  const [service, setService] = useState({ loading: true, available: false, message: "" });
  const [retry, setRetry] = useState(0);
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [school, setSchool] = useState("");
  const [contact, setContact] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [application, setApplication] = useState<Application | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/platform/auth/teacher-register", { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const data = await response.json().catch(() => null);
        if (!controller.signal.aborted) setService({ loading: false, available: response.ok && data?.available === true, message: data?.message || "注册服务暂时不可用，请稍后重试。" });
      })
      .catch(() => {
        if (!controller.signal.aborted) setService({ loading: false, available: false, message: "无法连接注册服务，请稍后重试。" });
      });
    return () => controller.abort();
  }, [retry]);

  function changeMode(next: "register" | "status") {
    if (next === mode || busy) return;
    setMode(next);
    setError("");
    setNotice("");
    setApplication(null);
    setPassword("");
    setConfirmPassword("");
  }

  function acceptApplication(next: Application) {
    setApplication(next);
    setDisplayName(next.displayName);
    setSchool(next.school);
    setContact(next.contact);
  }

  async function requestApplication(method: "POST" | "PATCH", register = false) {
    if (busy) return;
    setError("");
    setNotice("");
    if (register && password !== confirmPassword) {
      setError("两次输入的密码不一致");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(register ? "/api/platform/auth/teacher-register" : "/api/platform/auth/teacher-application", {
        method,
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: username.trim(), password,
          ...(register ? { displayName: displayName.trim(), school: school.trim(), contact: contact.trim(), confirmPassword } : {}),
          ...(method === "PATCH" ? { version: application?.version, displayName: displayName.trim(), school: school.trim(), contact: contact.trim() } : {}),
        }),
      });
      const data = await response.json().catch(() => null) as { application?: Application; message?: string } | null;
      if (!response.ok || !data?.application) throw new Error(data?.message || "申请操作失败，请重试。");
      acceptApplication(data.application);
      if (register || method === "PATCH") {
        setMode("status");
        setConfirmPassword("");
        setNotice("申请已提交，审核通过后可登录教师端。");
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "网络异常，请稍后重试。");
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void requestApplication("POST", mode === "register");
  }

  const detailsComplete = Boolean(displayName.trim() && school.trim() && contact.trim());

  const credentialsForm = (
    mode === "register" && service.loading ? <p role="status">正在连接注册服务…</p> : mode === "register" && !service.available ? <div className="pbl-auth-restricted">
        <p role="alert">{service.message}</p>
        <button className="pbl-auth-inline-action" type="button" onClick={() => { setService((current) => ({ ...current, loading: true })); setRetry((value) => value + 1); }}>重新连接</button>
      </div> : <form className="pbl-auth-fields" onSubmit={submit}>
        {mode === "register" ? <p className="pbl-auth-notice">提交后由管理员审核，通过后即可登录。</p> : null}
        <Field autoComplete="username" icon={<User size={16}/>} label="登录账号" maxLength={64} minLength={mode === "register" ? 3 : undefined} onChange={(value) => { setUsername(value); setApplication(null); }} pattern="[A-Za-z0-9._-]+" placeholder="例如：teacher" value={username}/>
        {mode === "register" ? <Field autoComplete="name" icon={<UserPlus size={16}/>} label="真实姓名" onChange={setDisplayName} placeholder="请输入真实姓名" value={displayName}/> : null}
        {mode === "register" ? <>
          <Field autoComplete="organization" icon={<Building2 size={16}/>} label="学校或单位" onChange={setSchool} placeholder="请输入学校或单位" value={school} maxLength={160}/>
          <Field autoComplete="off" icon={<ContactRound size={16}/>} label="联系方式" onChange={setContact} placeholder="手机号或邮箱" value={contact} maxLength={160}/>
        </> : null}
        <Field autoComplete={mode === "register" ? "new-password" : "current-password"} icon={<Lock size={16}/>} label="登录密码" minLength={mode === "register" ? PASSWORD_MIN_LENGTH : undefined} onChange={(value) => { setPassword(value); if (mode === "status") setApplication(null); }} placeholder={mode === "register" ? PASSWORD_LENGTH_HINT : "请输入申请时设置的密码"} type="password" value={password}/>
        {mode === "register" ? <Field autoComplete="new-password" icon={<Lock size={16}/>} label="确认密码" minLength={PASSWORD_MIN_LENGTH} onChange={setConfirmPassword} placeholder="再次输入密码" type="password" value={confirmPassword}/> : null}
        {error ? <p role="alert" className="pbl-auth-error">{error}</p> : null}
        {notice ? <p role="status" className="pbl-auth-success">{notice}</p> : null}
        <button className="pbl-auth-primary" type="submit" disabled={busy || !username.trim() || !password || (mode === "register" && (!detailsComplete || password.length < PASSWORD_MIN_LENGTH || confirmPassword.length < PASSWORD_MIN_LENGTH))}>
          <span>{busy ? "正在处理…" : mode === "register" ? "提交注册申请" : application ? "刷新审核状态" : "查询审核状态"}</span>
          {mode === "status" && application ? <RefreshCw size={18} aria-hidden="true"/> : <ArrowRight size={18} aria-hidden="true"/>}
        </button>
      </form>
  );

  const applicationResult = (
    mode === "status" && application ? <section aria-label="审核结果" className="grid gap-4 rounded-xl border border-[var(--pbl-border)] bg-white/60 p-4">
        <p role="status" className="font-semibold">{statusLabels[application.status]}</p>
        {application.status === "PENDING" ? <p className="text-sm">申请正在等待管理员审核。</p> : null}
        {application.status === "APPROVED" ? <Link className="pbl-auth-inline-action" href="/teacher/login">审核已通过，前往教师登录</Link> : null}
        {application.status === "REJECTED" ? <>
          <p className="text-sm">拒绝原因：{application.reason || "请联系管理员确认。"}</p>
          <form className="grid gap-4" onSubmit={(event) => { event.preventDefault(); void requestApplication("PATCH"); }}>
            <Field autoComplete="name" icon={<UserPlus size={16}/>} label="真实姓名" onChange={setDisplayName} placeholder="请输入真实姓名" value={displayName}/>
            <Field autoComplete="organization" icon={<Building2 size={16}/>} label="学校或单位" onChange={setSchool} placeholder="请输入学校或单位" value={school} maxLength={160}/>
            <Field autoComplete="off" icon={<ContactRound size={16}/>} label="联系方式" onChange={setContact} placeholder="手机号或邮箱" value={contact} maxLength={160}/>
            <button className="pbl-auth-primary" type="submit" disabled={busy || !detailsComplete}>{busy ? "正在提交…" : "修改资料并重新提交"}</button>
          </form>
        </> : null}
        {application.history?.length ? <details className="text-sm"><summary className="cursor-pointer">审核历史</summary><ul className="mt-2 grid gap-2">{application.history.map((item, index) => <li key={`${item.version}-${index}`}>第 {item.version} 次申请 · {statusLabels[item.status as Application["status"]] || item.status}{item.reviewedAt ? ` · ${new Date(item.reviewedAt).toLocaleString("zh-CN")}` : ""}{item.reviewerName ? ` · ${item.reviewerName}` : ""}{item.reason ? `：${item.reason}` : ""}</li>)}</ul></details> : null}
      </section> : null
  );

  return <TeacherAuthShell mode="register" title={mode === "register" ? "申请教师账号" : "教师申请状态"}>
    <div className="pbl-auth-form-stack">
      <Tabs.Root value={mode} onValueChange={(value) => changeMode(value as "register" | "status")} className={styles.workspace}>
        <Tabs.List aria-label="教师注册与审核" className={styles.tabList}>
          <Tabs.Trigger className={styles.tab} value="register" disabled={busy}><UserPlus size={17} aria-hidden="true"/>申请注册</Tabs.Trigger>
          <Tabs.Trigger className={styles.tab} value="status" disabled={busy}><ClipboardCheck size={17} aria-hidden="true"/>查看审核状态</Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="register" className={styles.panel}>
          {mode === "register" ? credentialsForm : null}
        </Tabs.Content>
        <Tabs.Content value="status" className={styles.panel}>
          {mode === "status" ? credentialsForm : null}
          {applicationResult}
        </Tabs.Content>
      </Tabs.Root>
      <div className="pbl-auth-form-footer"><Link href="/teacher/login">返回教师登录</Link></div>
    </div>
  </TeacherAuthShell>;
}

export default function TeacherRegisterPage() {
  return <Suspense fallback={<main className="pbl-platform-page grid min-h-screen place-items-center text-sm">正在打开教师注册…</main>}><TeacherRegisterContent/></Suspense>;
}

function Field({ autoComplete, icon, label, minLength, maxLength = 80, onChange, pattern, placeholder, type = "text", value }: {
  autoComplete: string; icon: ReactNode; label: string; minLength?: number; maxLength?: number; onChange: (value: string) => void; pattern?: string; placeholder: string; type?: "text" | "password"; value: string;
}) {
  return <label className="pbl-auth-field"><span>{label}</span><span className="pbl-auth-input-wrap"><span className="pbl-auth-input-icon" aria-hidden="true">{icon}</span><input autoComplete={autoComplete} className="pbl-auth-input" maxLength={type === "password" ? PASSWORD_MAX_LENGTH : maxLength} minLength={minLength} onChange={(event) => onChange(event.target.value)} pattern={pattern} placeholder={placeholder} required type={type} value={value}/></span></label>;
}
