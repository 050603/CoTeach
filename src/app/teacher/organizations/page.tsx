"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Building2, Check, ChevronRight, Plus } from "lucide-react";
import { TeacherPlatformHeader, TeacherPlatformPage } from "@/components/platform/teacher-shell";
import { PlatformEmpty, PlatformLoading } from "@/components/platform/platform-feedback";
import { teacherLibraryThemeClassName } from "@/components/teacher/library-heading";
import { AiConfigTransferPanel } from "@/components/teacher/ai-config-transfer-panel";
import { Pill, PrimaryButton, TextArea, TextInput } from "@/components/ui";
import {
  organizationJoinKeySchema, ORGANIZATION_JOIN_KEY_HINT, ORGANIZATION_JOIN_KEY_MAX_LENGTH, ORGANIZATION_JOIN_KEY_MIN_LENGTH, ORGANIZATION_JOIN_KEY_PATTERN,
} from "@/lib/auth/teacher-registration";
import type { PublicOrganizationProvider, OrganizationAiSection, ManagedAiSettings } from "@/lib/organizations/ai-policy";
import type { OrganizationChange } from "@/lib/organizations/service";
import { OrganizationAiEditor } from "./organization-ai-editor";
import { OrganizationDialog } from "./organization-dialog";

const endpoint = "/api/platform/admin/organizations";
const tabs = [
  { id: "teachers", label: "教师" },
  { id: "ai", label: "AI 服务" },
  { id: "general", label: "基本信息" },
] as const;
const selectClass = "min-h-11 w-full min-w-0 rounded-lg border border-[var(--pbl-border)] bg-white px-3 text-sm";

type Summary = { id: string; name: string; description: string; version: number; teacherCount: number; acceptsJoinKey: boolean };
type Member = {
  id: string; username: string; displayName: string; status: string; lastLoginAt: string | null;
  teacherApplication: { school: string; contact: string } | null;
};
type Detail = Summary & {
  demoMode: boolean;
  whiteboardAllowed: boolean;
  teachers: Member[]; total: number; page: number; pageSize: number; pending: number;
  speechPermissions: ManagedAiSettings["speechPermissions"];
  providers: Partial<Record<OrganizationAiSection, PublicOrganizationProvider>>;
};

class RequestError extends Error {
  constructor(message: string, readonly code?: string) { super(message); }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    cache: "no-store", ...init, headers: { "Content-Type": "application/json", "X-OpenPBL-Role": "teacher" },
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new RequestError(data?.message || "无法完成组织操作，请重试。", data?.code);
  return data as T;
}

function organizationPath(id: string) {
  return `/teacher/organizations?organizationId=${encodeURIComponent(id)}`;
}

function byOrganizationName(a: Summary, b: Summary) {
  return a.name.localeCompare(b.name, "zh-CN") || a.id.localeCompare(b.id);
}

export default function OrganizationsPage() {
  return <TeacherPlatformPage className={teacherLibraryThemeClassName}>
    <TeacherPlatformHeader active="organizations" themeClassName={teacherLibraryThemeClassName}/>
    <div className="pbl-workspace-content">
      <div className="mx-auto max-w-6xl">
        <Suspense fallback={<PlatformLoading label="正在打开组织管理…"/>}><OrganizationWorkspace/></Suspense>
      </div>
    </div>
  </TeacherPlatformPage>;
}

function OrganizationWorkspace() {
  const selection = useSearchParams().get("organizationId");
  const [organizations, setOrganizations] = useState<Summary[] | null>(null);
  const [defaultOrganizationId, setDefaultOrganizationId] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void request<{ organizations: Summary[] }>(endpoint, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        const choices = data.organizations.sort(byOrganizationName);
        setOrganizations(choices);
        setDefaultOrganizationId((current) => current ?? choices[0]?.id);
      })
      .catch((reason: Error) => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [refresh]);

  const updateSummary = useCallback(({ id, name, description, version, teacherCount, acceptsJoinKey }: Summary) => {
    setOrganizations((current) => [...(current ?? []).filter((item) => item.id !== id), { id, name, description, version, teacherCount, acceptsJoinKey }]
      .sort(byOrganizationName));
  }, []);
  const refreshList = useCallback(() => { setError(""); setRefresh((value) => value + 1); }, []);
  const active = organizations?.find(({ id }) => id === (selection ?? defaultOrganizationId)) ?? organizations?.[0];

  return <>
    <header className="mb-5 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--pbl-border)] pb-4">
      <h1 className="flex items-center gap-2 text-2xl font-semibold"><Building2 size={24} aria-hidden="true"/>组织管理</h1>
      {organizations && <PrimaryButton type="button" className="min-h-11" onClick={() => setCreating(true)}><Plus size={18} aria-hidden="true"/>创建组织</PrimaryButton>}
    </header>
    {error && <div className="mb-4 flex flex-wrap items-center gap-3">
      <p role="alert" className="text-sm text-[var(--pbl-danger)]">{error}</p>
      <button type="button" className="pbl-dialog-secondary" onClick={refreshList}>重试</button>
    </div>}
    {!organizations && !error && <PlatformLoading label="正在加载组织…"/>}
    {organizations?.length === 0 && <PlatformEmpty title="暂无组织" description=""/>}
    {organizations && active && <div className="grid items-start gap-4 md:grid-cols-[13rem_minmax(0,1fr)] lg:grid-cols-[15rem_minmax(0,1fr)] lg:gap-6">
      <select aria-label="当前组织" className={`${selectClass} md:hidden`} value={active.id}
        onChange={(event) => window.history.pushState(null, "", organizationPath(event.target.value))}>
        {organizations.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select>
      <nav aria-label="组织列表" className="hidden min-w-0 gap-1.5 md:grid md:max-h-[65dvh] md:overflow-y-auto">
        {organizations.map(({ id, name, teacherCount }) => <Link
          href={organizationPath(id)} scroll={false} key={id} aria-current={id === active.id ? "page" : undefined}
          className="pbl-choice pbl-focus-ring flex min-h-12 min-w-0 items-center gap-2 rounded-lg border border-[var(--pbl-border)] bg-white px-3 py-2 text-left text-sm hover:bg-[var(--pbl-surface-soft)]"
        >
          <span className="min-w-0 flex-1 break-words font-semibold">{name}</span>
          <span className="shrink-0 whitespace-nowrap text-xs text-[var(--pbl-text-muted)]">{teacherCount} 人</span>
          {id === active.id ? <Check size={16} className="shrink-0" aria-hidden="true"/> : <ChevronRight size={16} className="shrink-0 text-[var(--pbl-text-muted)]" aria-hidden="true"/>}
        </Link>)}
      </nav>
      <OrganizationDetail key={active.id} id={active.id} organizations={organizations} onLoaded={updateSummary} onTeacherMoved={refreshList}/>
    </div>}
    {creating && <OrganizationInfoDialog title="创建组织" onClose={() => setCreating(false)} onSave={async (payload) => {
      const { organization } = await request<{ organization: Summary }>(endpoint, { method: "POST", body: JSON.stringify(payload) });
      updateSummary(organization);
      window.history.pushState(null, "", organizationPath(organization.id));
    }}/>}
  </>;
}

type DetailDialog =
  | { kind: "edit"; version: number }
  | { kind: "join-key"; version: number }
  | { kind: "assign" }
  | { kind: "move"; teacher: Member }
  | { kind: "confirm"; title: string; description: string; submitLabel: string; notice: string; change: OrganizationChange; version?: number };

function OrganizationDetail({ id, organizations, onLoaded, onTeacherMoved }: {
  id: string; organizations: Summary[]; onLoaded: (value: Summary) => void; onTeacherMoved: () => void;
}) {
  const [read, setRead] = useState<{ key: string; detail?: Detail; error?: string }>({ key: "" });
  const [tab, setTab] = useState<typeof tabs[number]["id"]>("teachers");
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [joinKey, setJoinKey] = useState("");
  const [dialog, setDialog] = useState<DetailDialog>();
  const url = `${endpoint}/${encodeURIComponent(id)}`;
  const requestKey = JSON.stringify([page, query, refresh]);
  const loading = read.key !== requestKey;
  const loadError = loading ? undefined : read.error;
  const disabled = saving || loading || Boolean(loadError);
  const detail = read.detail;

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ page: String(page), q: query });
    void request<{ organization: Detail }>(`${url}?${params}`, { signal: controller.signal })
      .then(({ organization }) => {
        if (controller.signal.aborted) return;
        const lastPage = Math.max(1, Math.ceil(organization.total / organization.pageSize));
        if (page > lastPage) { setPage(lastPage); return; }
        setRead({ key: requestKey, detail: organization });
        onLoaded(organization);
      })
      .catch((reason: Error) => {
        if (!controller.signal.aborted) setRead((current) => ({ ...current, key: requestKey, error: reason.message }));
      });
    return () => controller.abort();
  }, [onLoaded, page, query, requestKey, url]);

  const reload = () => { setError(""); setRefresh((value) => value + 1); };
  const closeDialog = () => setDialog(undefined);

  async function save(change: OrganizationChange, success: string, version?: number) {
    if (disabled || !detail) throw new Error("请先读取最新的组织信息。");
    const isMembership = change.action === "assign-teacher" || change.action === "move-teacher" || change.action === "teacher-status";
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await request<{ ok: true }>(url, {
        method: "PATCH", body: JSON.stringify(isMembership ? change : { ...change, version: version ?? detail.version }),
      });
      if (change.action === "join-key") setJoinKey(change.joinKey || "");
      setNotice(success);
      reload();
      if (change.action === "move-teacher") onTeacherMoved();
    } catch (reason) {
      if (reason instanceof RequestError) {
        if (reason.code === "ORGANIZATION_CONFLICT") {
          reload();
          throw new Error("组织设置在编辑期间已更新。请核对最新配置后重新编辑。");
        }
        if (reason.code === "TEACHER_NOT_FOUND" && change.action !== "assign-teacher") reload();
      }
      throw reason;
    } finally {
      setSaving(false);
    }
  }

  async function saveInline(change: OrganizationChange, success: string, version?: number) {
    try {
      await save(change, success, version);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "保存失败，请重试。");
    }
  }

  const feedback = (loadError || error) && <div className="mt-3 flex flex-wrap items-center gap-2">
    <p role="alert" className="text-sm text-[var(--pbl-danger)]">{loadError || error}</p>
    {loadError && <button type="button" className="pbl-dialog-secondary" onClick={reload}>重试</button>}
  </div>;
  if (!detail) return feedback || <PlatformLoading label="正在加载组织详情…"/>;

  return <section className="min-w-0 rounded-xl border border-[var(--pbl-border)] bg-white p-4 sm:p-6" aria-labelledby="organization-name">
    <h2 id="organization-name" className="break-words text-xl font-semibold">{detail.name}</h2>
    <nav className="mt-3 flex flex-wrap gap-1.5 border-b border-[var(--pbl-border)] pb-3" aria-label="组织设置">
      {tabs.map(({ id: key, label }) => <button type="button" key={key} aria-current={tab === key ? "page" : undefined}
        className="pbl-choice min-h-11 rounded-lg border border-transparent px-3 text-sm font-semibold text-[var(--pbl-text-muted)] hover:bg-[var(--pbl-surface-soft)]"
        onClick={() => { setTab(key); setError(""); setNotice(""); }} disabled={saving}>{label}</button>)}
    </nav>
    {feedback}
    {notice && <p role="status" className="mt-3 text-sm text-[var(--pbl-success)]">{notice}</p>}

    {tab === "teachers" && <div className="mt-4 grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <h3 className="font-semibold">{detail.teacherCount} 位教师</h3>
        <Link className="inline-flex min-h-11 items-center text-sm font-semibold text-[var(--pbl-teacher)]" href={`/teacher/reviews?organizationId=${encodeURIComponent(id)}`}>
          {detail.pending ? `${detail.pending} 份待审核申请` : "查看注册申请"}<ChevronRight size={16} aria-hidden="true"/>
        </Link>
      </div>
      <div className="grid gap-2 sm:flex sm:items-start">
        <form className="flex min-w-0 flex-1 gap-2" role="search" onSubmit={(event) => {
          event.preventDefault(); setPage(1); setQuery(search.trim());
        }}>
          <TextInput className="min-h-11 min-w-0 flex-1" aria-label="查找组织教师" type="search" maxLength={100} value={search}
            onChange={(event) => setSearch(event.target.value)} placeholder="姓名或登录账号"/>
          <button type="submit" className="pbl-dialog-secondary" disabled={saving}>搜索</button>
          {query && <button type="button" className="pbl-dialog-secondary" disabled={saving} onClick={() => {
            setSearch(""); setPage(1); setQuery("");
          }}>清除</button>}
        </form>
        <PrimaryButton type="button" className="min-h-11 justify-self-end sm:shrink-0" disabled={disabled} onClick={() => setDialog({ kind: "assign" })}>添加已有教师</PrimaryButton>
      </div>
      {loading ? <PlatformLoading label="正在加载组织教师…"/> : !loadError && <>
        {detail.teachers.length ? <ul className="divide-y divide-[var(--pbl-border)] border-y border-[var(--pbl-border)]">
          {detail.teachers.map((teacher) => {
            const active = teacher.status.toUpperCase() === "ACTIVE";
            return <li className="py-3" key={teacher.id}>
              <div className="flex flex-wrap items-center gap-2">
                <strong className="min-w-0 break-words">{teacher.displayName}</strong>
                <span className="min-w-0 break-all text-sm text-[var(--pbl-text-muted)]">@{teacher.username}</span>
                <Pill tone={active ? "green" : "red"}>{active ? "正常" : "停用"}</Pill>
              </div>
              <details className="text-sm">
                <summary className="min-h-11 cursor-pointer py-3 font-medium text-[var(--pbl-teacher)]">教师详情</summary>
                <dl className="mb-3 grid gap-3 rounded-lg bg-[var(--pbl-surface-soft)] p-3 sm:grid-cols-3">
                  <div><dt className="text-[var(--pbl-text-muted)]">学校或单位</dt><dd className="break-words">{teacher.teacherApplication?.school || "未填写"}</dd></div>
                  <div><dt className="text-[var(--pbl-text-muted)]">联系方式</dt><dd className="break-words">{teacher.teacherApplication?.contact || "未填写"}</dd></div>
                  <div><dt className="text-[var(--pbl-text-muted)]">最近登录</dt><dd>{teacher.lastLoginAt ? new Date(teacher.lastLoginAt).toLocaleString("zh-CN") : "无记录"}</dd></div>
                </dl>
                <div className="flex flex-wrap gap-2">
                  <button className="pbl-dialog-secondary" type="button" disabled={disabled} onClick={() => setDialog({ kind: "move", teacher })}>调整归属</button>
                  <button className="pbl-dialog-secondary" type="button" disabled={disabled} onClick={() => {
                    const change = { action: "teacher-status", teacherId: teacher.id, status: active ? "DISABLED" : "ACTIVE" } as const;
                    if (!active) { void saveInline(change, "教师账号已启用。"); return; }
                    setDialog({ kind: "confirm", title: `停用 ${teacher.displayName} 的账号？`, description: "停用后，该教师的登录会话将失效。", submitLabel: "停用账号", notice: "教师账号已停用。", change });
                  }}>{active ? "停用账号" : "启用账号"}</button>
                </div>
              </details>
            </li>;
          })}
        </ul> : <p className="text-sm text-[var(--pbl-text-muted)]">{query ? "未找到匹配的教师。" : "暂无教师。"}</p>}
        {detail.total > detail.pageSize && <div className="flex flex-wrap items-center justify-end gap-2 text-sm">
          <button className="pbl-dialog-secondary" type="button" disabled={disabled || page <= 1} onClick={() => setPage(page - 1)}>上一页</button>
          <span>{detail.page} / {Math.ceil(detail.total / detail.pageSize)}</span>
          <button className="pbl-dialog-secondary" type="button" disabled={disabled || page * detail.pageSize >= detail.total} onClick={() => setPage(page + 1)}>下一页</button>
        </div>}
      </>}
    </div>}

    {tab === "ai" && <div className="mt-5">
      <AiConfigTransferPanel organization={{ id, version: detail.version }} disabled={disabled} onImported={async () => reload()}/>
      <OrganizationAiEditor providers={detail.providers} permissions={detail.speechPermissions} disabled={disabled}
        version={detail.version} save={save} savePermissions={saveInline}/>
    </div>}

    {tab === "general" && <div className="mt-5 grid gap-5">
      <label className="flex min-h-11 items-start gap-3">
        <input type="checkbox" role="switch" aria-label="允许教师开启互动白板" className="mt-1 size-5 shrink-0 accent-[var(--pbl-teacher)]"
          checked={detail.whiteboardAllowed} disabled={disabled}
          onChange={(event) => void saveInline({ action: "whiteboard", enabled: event.target.checked }, "互动白板权限已保存。")}/>
        <span className="grid gap-1"><strong>允许教师开启互动白板</strong>
          <span className="text-sm text-[var(--pbl-text-muted)]">关闭后，本组织教师生成课程时无法启用互动白板。演示模式始终关闭白板。</span>
        </span>
      </label>
      <label className="flex min-h-11 items-start gap-3">
        <input type="checkbox" role="switch" aria-label="演示模式" className="mt-1 size-5 shrink-0 accent-[var(--pbl-teacher)]"
          checked={detail.demoMode === true} disabled={disabled}
          onChange={(event) => { const enabled = event.target.checked;
            void saveInline({ action: "demo-mode", enabled }, enabled ? "演示模式已开启。" : "演示模式已关闭。"); }}/>
        <span className="grid gap-1"><strong>演示模式</strong>
          <span className="text-sm text-[var(--pbl-text-muted)]">本组织新课最多保留一页适合动手探索的互动，其余内容用 PPT 讲授。小测照常安排。</span>
        </span>
      </label>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-prose whitespace-pre-wrap break-words text-sm">{detail.description || "暂无组织简介。"}</p>
        <button className="pbl-dialog-secondary" type="button" onClick={() => setDialog({ kind: "edit", version: detail.version })} disabled={disabled}>编辑信息</button>
      </div>
      <section className="grid gap-3 border-t border-[var(--pbl-border)] pt-4" aria-labelledby="organization-join-key">
        <div className="flex flex-wrap items-center gap-3">
          <h3 id="organization-join-key" className="font-semibold">加入密钥</h3>
          <Pill tone={detail.acceptsJoinKey ? "green" : "gray"}>{detail.acceptsJoinKey ? "已开启" : "未开启"}</Pill>
        </div>
        <div className="flex flex-wrap gap-2">
          <PrimaryButton type="button" className="min-h-11" disabled={disabled} onClick={() => setDialog({ kind: "join-key", version: detail.version })}>
            {detail.acceptsJoinKey ? "更换密钥" : "设置密钥"}
          </PrimaryButton>
          {detail.acceptsJoinKey && <button className="pbl-dialog-secondary" type="button" disabled={disabled} onClick={() => {
            setDialog({ kind: "confirm", title: "关闭密钥验证？", description: "新的注册申请将由管理员审核。", submitLabel: "关闭验证", notice: "密钥验证已关闭。", change: { action: "join-key", joinKey: null }, version: detail.version });
          }}>关闭密钥验证</button>}
        </div>
        {joinKey && detail.acceptsJoinKey && <div className="grid gap-2 rounded-lg bg-[var(--pbl-surface-soft)] p-3 sm:flex sm:items-end">
          <label className="grid min-w-0 flex-1 gap-1.5 text-sm">刚设置的密钥
            <TextInput className="min-h-11 font-mono" value={joinKey} readOnly onFocus={(event) => event.target.select()}/>
          </label>
          <button className="pbl-dialog-secondary" type="button" onClick={async () => {
            try {
              await navigator.clipboard.writeText(joinKey);
              setError("");
              setNotice("密钥已复制。");
            } catch { setError("复制失败，请选中密钥手动复制。"); }
          }}>复制密钥</button>
        </div>}
      </section>
    </div>}

    {dialog?.kind === "edit" && <OrganizationInfoDialog title="编辑组织" current={detail} onClose={closeDialog}
      onSave={(values) => save({ action: "details", ...values }, "组织信息已更新。", dialog.version)}/>}
    {dialog?.kind === "join-key" && <JoinKeyDialog replacing={detail.acceptsJoinKey} onClose={closeDialog}
      onSave={(joinKey) => save({ action: "join-key", joinKey }, "加入密钥已保存。", dialog.version)}/>}
    {dialog?.kind === "assign" && <TeacherAssignmentDialog onClose={closeDialog}
      onSave={(username) => save({ action: "assign-teacher", username }, "教师已加入组织。")}/>}
    {dialog?.kind === "move" && <MoveTeacherDialog teacher={dialog.teacher} destinations={organizations.filter((item) => item.id !== id)}
      onClose={closeDialog} onSave={(targetId) => save({ action: "move-teacher", teacherId: dialog.teacher.id, targetId }, "教师归属已更新。")}/>}
    {dialog?.kind === "confirm" && <OrganizationDialog title={dialog.title} description={dialog.description} submitLabel={dialog.submitLabel}
      onClose={closeDialog} onSave={() => save(dialog.change, dialog.notice, dialog.version)}/>}
  </section>;
}

function JoinKeyDialog({ replacing, onClose, onSave }: {
  replacing: boolean; onClose: () => void; onSave: (value: string) => Promise<void>;
}) {
  const [value, setValue] = useState("");
  const description = replacing ? `${ORGANIZATION_JOIN_KEY_HINT} 保存后，原密钥立即失效。` : ORGANIZATION_JOIN_KEY_HINT;
  return <OrganizationDialog title={replacing ? "更换组织加入密钥" : "设置组织加入密钥"} description={description}
    submitLabel="保存密钥" onClose={onClose} onSave={async () => {
      const key = organizationJoinKeySchema.safeParse(value);
      if (!key.success) throw new Error(ORGANIZATION_JOIN_KEY_HINT);
      await onSave(key.data);
    }}>
    <label className="grid gap-1.5 text-sm">加入密钥
      <TextInput required className="min-h-11 font-mono" autoComplete="off" autoCapitalize="none" spellCheck={false}
        minLength={ORGANIZATION_JOIN_KEY_MIN_LENGTH} maxLength={ORGANIZATION_JOIN_KEY_MAX_LENGTH} pattern={ORGANIZATION_JOIN_KEY_PATTERN}
        value={value} onChange={(event) => setValue(event.target.value)}/>
    </label>
  </OrganizationDialog>;
}

function OrganizationInfoDialog({ title, current, onClose, onSave }: {
  title: string; current?: Summary; onClose: () => void; onSave: (values: { name: string; description: string }) => Promise<void>;
}) {
  const [name, setName] = useState(current?.name ?? "");
  const [description, setDescription] = useState(current?.description ?? "");
  return <OrganizationDialog title={title} onClose={onClose} submitLabel={current ? "保存信息" : "创建组织"}
    onSave={async () => {
      if (!name.trim()) throw new Error("请输入组织名称。");
      await onSave({ name, description });
    }}>
    <label className="grid gap-1.5 text-sm">组织名称<TextInput required className="min-h-11" maxLength={100} value={name} onChange={(event) => setName(event.target.value)}/></label>
    <label className="grid gap-1.5 text-sm">组织简介<TextArea rows={4} maxLength={500} value={description} onChange={(event) => setDescription(event.target.value)}/></label>
  </OrganizationDialog>;
}

function TeacherAssignmentDialog({ onClose, onSave }: { onClose: () => void; onSave: (username: string) => Promise<void> }) {
  const [username, setUsername] = useState("");
  return <OrganizationDialog title="添加已有教师" onClose={onClose} submitLabel="添加到组织"
    description="输入尚未加入组织的教师账号。" onSave={async () => {
      if (!username.trim()) throw new Error("请输入教师登录账号。");
      await onSave(username);
    }}>
    <label className="grid gap-1.5 text-sm">教师登录账号<TextInput className="min-h-11" required maxLength={64} value={username} onChange={(event) => setUsername(event.target.value)}/></label>
  </OrganizationDialog>;
}

function MoveTeacherDialog({ teacher, destinations, onClose, onSave }: {
  teacher: Member; destinations: Summary[]; onClose: () => void; onSave: (targetId: string | null) => Promise<void>;
}) {
  const [destination, setDestination] = useState("");
  return <OrganizationDialog title={`调整 ${teacher.displayName} 的组织归属`} description="更改后，教师将使用新归属对应的 AI 设置。"
    submitLabel="确认调整" onClose={onClose} onSave={() => onSave(destination === "none" ? null : destination)}>
    <label className="grid gap-1.5 text-sm">新的组织<select className={selectClass} required value={destination} onChange={(event) => setDestination(event.target.value)}>
      <option value="">请选择</option>
      {destinations.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      <option value="none">移出组织</option>
    </select></label>
  </OrganizationDialog>;
}
