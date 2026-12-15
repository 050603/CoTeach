"use client";

import { Suspense, useState, type FormEvent } from "react";
import Link from "next/link";
import { Tabs } from "radix-ui";
import { useSearchParams } from "next/navigation";
import { ArrowRight, CheckCircle2, ClipboardCheck, RefreshCw, UserPlus } from "lucide-react";
import { TeacherAuthShell } from "@/components/platform/teacher-auth-shell";
import { PASSWORD_MAX_LENGTH } from "@/lib/auth/password-policy";
import { RegistrationField } from "./registration-field";
import { RegistrationForm } from "./registration-form";
import { applicationPath, RegistrationRequestError, sendRegistrationRequest, type TeacherApplication } from "./registration-request";
import styles from "./registration.module.css";

type Mode = "register" | "status";
const statusLabels = { PENDING: "待审核", APPROVED: "已通过", REJECTED: "已拒绝" };

function TeacherRegisterContent() {
  const search = useSearchParams();
  const [mode, setMode] = useState<Mode>(() => search.get("mode") === "status" ? "status" : "register");
  const [username, setUsername] = useState("");
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState<TeacherApplication | null>(null);

  function changeMode(value: string) {
    if (value === mode || busy) return;
    setSubmitted(null);
    setMode(value as Mode);
  }

  function registered(application: TeacherApplication, account: string) {
    setUsername(account);
    setSubmitted(application);
    if (application.status !== "APPROVED") setMode("status");
  }

  if (submitted?.status === "APPROVED") {
    return <TeacherAuthShell mode="register" title="已加入组织" showModeSwitch={false}>
      <div className={styles.form}>
        <p role="status" className="pbl-auth-success flex items-start gap-2">
          <CheckCircle2 size={20} className="shrink-0" aria-hidden="true"/>
          <span>{submitted.organization ? `你已加入${submitted.organization.name}，可以登录教师端。` : "教师账号已开通，可以登录教师端。"}</span>
        </p>
        <Link className="pbl-auth-primary" href="/teacher/login"><span>前往教师登录</span><ArrowRight size={18} aria-hidden="true"/></Link>
      </div>
    </TeacherAuthShell>;
  }

  return <TeacherAuthShell mode="register" title={mode === "register" ? "教师注册" : "教师申请状态"} showModeSwitch={false}>
    <Tabs.Root value={mode} onValueChange={changeMode} className={styles.workspace}>
      <Tabs.List aria-label="教师注册与审核" className={styles.tabList}>
        <Tabs.Trigger className={`pbl-choice ${styles.tab}`} value="register" disabled={busy}><UserPlus size={17} aria-hidden="true"/>申请注册</Tabs.Trigger>
        <Tabs.Trigger className={`pbl-choice ${styles.tab}`} value="status" disabled={busy}><ClipboardCheck size={17} aria-hidden="true"/>查看审核状态</Tabs.Trigger>
      </Tabs.List>
      <Tabs.Content value="register" className={styles.panel}>
        {mode === "register" && <RegistrationForm username={username} onUsernameChange={setUsername}
          busy={busy} onBusyChange={setBusy} onRegistered={registered}/>}
      </Tabs.Content>
      <Tabs.Content value="status" className={styles.panel}>
        {mode === "status" && <ApplicationStatus username={username} onUsernameChange={setUsername} initialApplication={submitted}
          busy={busy} onBusyChange={setBusy}/>}
      </Tabs.Content>
      <div className={styles.footer}><Link href="/teacher/login">返回教师登录</Link></div>
    </Tabs.Root>
  </TeacherAuthShell>;
}

function ApplicationStatus({ username, onUsernameChange, initialApplication, busy, onBusyChange }: {
  username: string;
  onUsernameChange: (value: string) => void;
  initialApplication: TeacherApplication | null;
  busy: boolean;
  onBusyChange: (value: boolean) => void;
}) {
  const [password, setPassword] = useState("");
  const [application, setApplication] = useState(initialApplication);
  const [displayName, setDisplayName] = useState(initialApplication?.displayName ?? "");
  const [school, setSchool] = useState(initialApplication?.school ?? "");
  const [contact, setContact] = useState(initialApplication?.contact ?? "");
  const [error, setError] = useState("");
  const [submitted, setSubmitted] = useState(Boolean(initialApplication));

  async function requestApplication(event: FormEvent<HTMLFormElement>, method: "POST" | "PATCH") {
    event.preventDefault();
    if (busy) return;
    setError("");
    setSubmitted(false);
    onBusyChange(true);
    try {
      const data = await sendRegistrationRequest<{ application: TeacherApplication }>(applicationPath, {
        username: username.trim(), password,
        ...(method === "PATCH" ? { version: application?.version, displayName: displayName.trim(), school: school.trim(), contact: contact.trim() } : {}),
      }, { method });
      if (!data.application) throw new Error("未收到审核结果，请重新查询。");
      setApplication(data.application);
      setDisplayName(data.application.displayName);
      setSchool(data.application.school);
      setContact(data.application.contact);
      if (method === "PATCH") setSubmitted(true);
    } catch (reason) {
      if (method === "POST" || (reason instanceof RegistrationRequestError && reason.code === "APPLICATION_CONFLICT")) setApplication(null);
      setError(reason instanceof Error ? reason.message : "暂时无法读取申请，请重试。");
    } finally {
      onBusyChange(false);
    }
  }

  return <>
    <form method="post" className={styles.form} onSubmit={(event) => void requestApplication(event, "POST")}>
      <div className={styles.fieldGrid}>
        <RegistrationField label="登录账号" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false}
          maxLength={64} value={username} readOnly={busy} onChange={(event) => {
            onUsernameChange(event.target.value);
            setApplication(null);
            setError("");
            setSubmitted(false);
          }}/>
        <RegistrationField label="登录密码" name="password" autoComplete="current-password" secret spellCheck={false}
          maxLength={PASSWORD_MAX_LENGTH} value={password} readOnly={busy} onChange={(event) => {
            setPassword(event.target.value);
            setError("");
          }}/>
      </div>
      <button className="pbl-auth-primary" type="submit" disabled={busy || !username.trim() || !password}>
        <span>{busy ? "正在处理…" : application ? "刷新审核状态" : "查询审核状态"}</span>
        {application ? <RefreshCw size={18} aria-hidden="true"/> : <ArrowRight size={18} aria-hidden="true"/>}
      </button>
    </form>
    {error && <p role="alert" className="pbl-auth-error">{error}</p>}
    {application && <section aria-label="审核结果" className={styles.applicationResult}>
      <div className={styles.applicationHeading}>
        {application.organization && <span>{application.organization.name}</span>}
        <p role="status" data-status={application.status}>{statusLabels[application.status]}</p>
      </div>
      {application.status === "PENDING" && <p>{submitted ? "申请已提交，审核通过后即可登录教师端。" : "申请正在等待管理员审核。"}</p>}
      {application.status === "APPROVED" && <Link className={styles.resultLink} href="/teacher/login">审核已通过，前往教师登录</Link>}
      {application.status === "REJECTED" && <>
        <p>拒绝原因：{application.reason || "请联系管理员确认。"}</p>
        <form method="post" className={styles.form} onSubmit={(event) => void requestApplication(event, "PATCH")}>
          <div className={styles.fieldGrid}>
            <RegistrationField label="真实姓名" name="displayName" autoComplete="name" maxLength={80} value={displayName} readOnly={busy} onChange={(event) => setDisplayName(event.target.value)}/>
            <RegistrationField label="学校或单位" name="school" autoComplete="organization" maxLength={160} value={school} readOnly={busy} onChange={(event) => setSchool(event.target.value)}/>
            <RegistrationField label="联系方式" name="contact" autoComplete="off" maxLength={160} value={contact} readOnly={busy} onChange={(event) => setContact(event.target.value)}/>
          </div>
          <button className="pbl-auth-primary" type="submit" disabled={busy || !password || !displayName.trim() || !school.trim() || !contact.trim()}>
            <span>{busy ? "正在处理…" : "修改资料并重新提交"}</span><ArrowRight size={18} aria-hidden="true"/>
          </button>
        </form>
      </>}
      {application.history?.length ? <details>
        <summary className={styles.historyToggle}>审核历史</summary>
        <ul className="grid gap-2">
          {application.history.map((item) => <li key={item.version}>
            第 {item.version} 次申请 · {statusLabels[item.status as TeacherApplication["status"]] || item.status}
            {item.reviewedAt ? ` · ${new Date(item.reviewedAt).toLocaleString("zh-CN")}` : ""}
            {item.reviewerName ? ` · ${item.reviewerName}` : ""}{item.reason ? `：${item.reason}` : ""}
          </li>)}
        </ul>
      </details> : null}
    </section>}
  </>;
}

export default function TeacherRegisterPage() {
  return <Suspense fallback={<main className="pbl-platform-page grid min-h-screen place-items-center text-sm">正在打开教师注册…</main>}>
    <TeacherRegisterContent/>
  </Suspense>;
}
