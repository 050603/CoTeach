'use client';

import { readWorkspaceIdentity } from "@/lib/platform/workspace-identity";
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { generationSchedulingConfigSchema, type GenerationSchedulingConfig, type GenerationSchedulingConstraints, type ProviderQuotaGroup } from '@/lib/course-generation/scheduling-config';
import type { CourseDispatchActivity } from '@/lib/course-generation/dispatch-activity';
import type { RuntimeCapacitySnapshot } from '@/lib/course-generation/scheduling-controller';

const labels = { llm: '模型', browser: '动画检查', image: '图片', video: '视频', tts: '语音', download: '下载', preparation: '资料装载' } as const;
const kinds = Object.keys(labels) as Array<keyof typeof labels>;
const field = 'min-h-11 w-full rounded-[8px] border border-[var(--pbl-border)] bg-white px-3 text-sm';
export function GenerationSchedulingPanel() {
  const [authorized, setAuthorized] = useState(false);
  const [settings, setSettings] = useState<GenerationSchedulingConfig | null>(null);
  const [constraints, setConstraints] = useState<GenerationSchedulingConstraints | null>(null);
  const [capacity, setCapacity] = useState<RuntimeCapacitySnapshot[]>([]);
  const [activity, setActivity] = useState<CourseDispatchActivity[] | null>([]);
  const [serverRevision, setServerRevision] = useState<number | null>(null);
  const [reloadNeeded, setReloadNeeded] = useState(false);
  const [message, setMessage] = useState('');
  const [capacityError, setCapacityError] = useState('');
  const [activationMessage, setActivationMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [reloading, setReloading] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let capacityTimer: ReturnType<typeof setInterval> | undefined;
    void readWorkspaceIdentity("teacher", controller.signal).then(async payload => {
      if (payload?.user?.role !== 'admin' || controller.signal.aborted) return;
      setAuthorized(true);
      const response = await fetch('/api/admin/generation-scheduling', { cache: 'no-store', signal: controller.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message ?? '无法读取课程生成调度');
      if (controller.signal.aborted) return;
      setSettings(data.settings); setCapacity(data.capacity ?? []); setActivity(data.activity === null ? null : data.activity ?? []); setConstraints(data.constraints ?? null);
      setServerRevision(data.settings.revision);
      setActivationMessage(data.activation?.state === 'pending' ? data.activation.message : '');
      capacityTimer = setInterval(() => {
        void fetch('/api/admin/generation-scheduling', { cache: 'no-store', signal: controller.signal })
          .then(async response => { if (!response.ok) throw new Error('运行状态刷新失败，显示上次结果。'); return response.json(); })
          .then(latest => { if (!controller.signal.aborted) {
            // Refresh live state without replacing the administrator's draft.
            setCapacity(latest.capacity ?? []); setActivity(latest.activity === null ? null : latest.activity ?? []); setConstraints(latest.constraints ?? null); setCapacityError('');
            setServerRevision(current => Math.max(current ?? 0, latest.settings.revision));
            setActivationMessage(latest.activation?.state === 'pending' ? latest.activation.message : '');
          } })
          .catch(error => { if (!controller.signal.aborted) setCapacityError(error instanceof Error ? error.message : '无法刷新运行状态'); });
      }, data.constraints?.settingsRefreshMs ?? 10_000);
    }).catch(error => { if (!controller.signal.aborted) setMessage(error.message); });
    return () => { controller.abort(); if (capacityTimer) clearInterval(capacityTimer); };
  }, []);
  if (!settings) return message ? <p role="alert" className="text-sm text-[var(--pbl-danger)]">{message}</p>
    : authorized ? <p role="status" className="text-sm text-[var(--pbl-text-muted)]">正在读取课程生成配置</p> : null;
  const capFor = (kind: keyof typeof labels): number | undefined => {
    const values = [constraints?.deploymentCaps[kind], ...capacity.map(item => item.deploymentCaps?.[kind])]
      .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
    return values.length ? Math.min(...values) : undefined;
  };
  const codeMaximum = constraints?.resourceConcurrencyMaximum ?? 64;
  const courseMaximum = constraints?.participatingCoursesMaximum ?? 20;
  const deploymentMismatch = kinds.some(kind => new Set([constraints?.deploymentCaps[kind], ...capacity.map(item => item.deploymentCaps?.[kind])].filter(value => value !== undefined)).size > 1);
  let configurationIssue = '';
  for (const kind of kinds) {
    const pool = settings.pools[kind], cap = capFor(kind);
    if (cap !== undefined && pool.max > cap) { configurationIssue = `${labels[kind]}最大并发不能超过部署硬上限 ${cap}；提高此上限需要修改部署配置并重启相关服务。`; break; }
    if (![pool.min, pool.initial, pool.max].every(value => Number.isInteger(value) && value >= 1 && value <= codeMaximum)
      || pool.min > pool.initial || pool.initial > pool.max) { configurationIssue = `${labels[kind]}并发需满足 1 ≤ 最小值 ≤ 初始值 ≤ 调度最大值 ≤ ${codeMaximum}。`; break; }
  }
  if (!configurationIssue && !generationSchedulingConfigSchema.safeParse(settings).success) configurationIssue = '请检查核心预留、课程数、压力阈值和供应商额度的输入范围。';
  const stale = reloadNeeded || serverRevision !== null && serverRevision !== settings.revision;
  const initialReserved = Math.max(0, Math.min(settings.llmCoreReserved, settings.pools.llm.initial - 1));
  const updatePool = (kind: keyof typeof labels, key: 'min' | 'initial' | 'max', value: string) => {
    setSettings(current => current && ({ ...current, pools: { ...current.pools, [kind]: { ...current.pools[kind], [key]: Number(value) } } }));
  };
  async function reload() {
    setReloading(true); setMessage('');
    try {
      const response = await fetch('/api/admin/generation-scheduling', { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message ?? '无法重新读取配置');
      setSettings(data.settings); setServerRevision(data.settings.revision); setCapacity(data.capacity ?? []); setActivity(data.activity === null ? null : data.activity ?? []);
      setConstraints(data.constraints ?? null); setReloadNeeded(false); setCapacityError('');
      setActivationMessage(data.activation?.state === 'pending' ? data.activation.message : '');
    } catch (error) { setMessage(error instanceof Error ? error.message : '重新读取失败'); }
    finally { setReloading(false); }
  }
  async function save() {
    if (!settings || saving || configurationIssue) return;
    setSaving(true); setMessage('');
    try {
      const response = await fetch('/api/admin/generation-scheduling', { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ settings, expectedRevision: settings.revision }) });
      const data = await response.json();
      if (!response.ok) {
        if (response.status === 409 && data.error !== 'SCHEDULING_BINDING_ACTIVATION_PENDING') setReloadNeeded(true);
        throw new Error(data.message ?? '保存失败');
      }
      setSettings(data.settings); setServerRevision(data.settings.revision); setReloadNeeded(false);
      if (data.constraints) setConstraints(data.constraints);
      setActivationMessage(data.activation?.state === 'pending' ? data.activation.message : '');
      setMessage(data.activation?.state === 'pending' ? '' : '已保存，10 秒内用于新的资源派发。');
    } catch (error) { setMessage(error instanceof Error ? error.message : '保存失败'); }
    finally { setSaving(false); }
  }
  return <section aria-labelledby="generation-scheduling-title" className="min-w-0">
    <fieldset disabled={saving || reloading} className="min-w-0">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h3 id="generation-scheduling-title" className="text-base font-semibold text-[var(--pbl-text-strong)]">课程生成调度</h3>
        <label className="flex items-center gap-2 text-sm">派发方式<select aria-label="课程生成派发方式" className={field} value={settings.mode} onChange={event => setSettings({ ...settings, mode: event.target.value as GenerationSchedulingConfig['mode'] })}>
          <option value="automatic">根据压力动态调整</option><option value="fixed">固定并发</option>
        </select></label>
      </div>
      <p className="mb-3 text-sm">按初始配置：模型 {settings.pools.llm.initial} 并发 · 核心预留 {initialReserved} · 动画最多 {settings.pools.llm.initial - initialReserved}</p>
      <a href="#generation-fixed-limits-title" className="mb-3 inline-flex min-h-11 items-center text-sm font-medium text-[var(--pbl-teacher)]">查看固定规则与部署来源</a>
      <div className="overflow-x-auto"><table className="w-full min-w-[640px] text-left text-sm"><caption className="sr-only">可调整的资源并发与只读部署硬上限</caption><thead><tr className="text-[var(--pbl-text-muted)]">
        <th className="py-2 font-medium">资源</th><th className="p-2 font-medium">最小</th><th className="p-2 font-medium">初始 / 固定</th><th className="p-2 font-medium">调度最大</th><th className="p-2 font-medium">部署硬上限</th>
      </tr></thead><tbody>{kinds.map(kind => <tr key={kind} className="border-t border-[var(--pbl-border)]">
        <th className="py-2 font-medium">{labels[kind]}</th>{(['min', 'initial', 'max'] as const).map(key => <td className="p-2" key={key}><input className={field} aria-label={`${labels[kind]}${key === 'min' ? '最小并发' : key === 'initial' ? '初始并发' : '最大并发'}`} type="number" min={1} max={capFor(kind) ?? codeMaximum} value={settings.pools[kind][key]} onChange={event => updatePool(kind, key, event.target.value)} /></td>)}
        <td className="p-2 font-medium"><span aria-label={`${labels[kind]}部署硬上限`}>{capFor(kind) ?? '未读取'}</span></td>
      </tr>)}</tbody></table></div>
      <p className="mt-2 text-xs leading-5 text-[var(--pbl-text-muted)]">前三项可保存；部署硬上限只读，按已报告实例的最小上限显示。自动模式从初始值启动，修改初始值不会重置当前压力退让；实际派发额度见下方运行状态。</p>
      {deploymentMismatch ? <p role="alert" className="mt-2 text-sm text-[var(--pbl-danger)]">运行实例的部署上限不一致；当前按较低上限校验，提高上限时需同步相关服务。</p> : null}
      <div className="mt-4 flex flex-wrap gap-x-6 gap-y-4">
        <label className="block text-sm font-medium">参与排布的课程数<input className={`${field} mt-2 max-w-32`} type="number" min={1} max={courseMaximum} value={settings.participatingCourses} onChange={event => setSettings({ ...settings, participatingCourses: Number(event.target.value) })} /></label>
        <label className="block text-sm font-medium">核心任务预留<input className={`${field} mt-2 max-w-32`} type="number" min={0} max={Math.min(codeMaximum - 1, settings.pools.llm.max)} aria-describedby="generation-core-reserved-description" value={settings.llmCoreReserved} onChange={event => setSettings({ ...settings, llmCoreReserved: Number(event.target.value) })} /></label>
      </div>
      <p id="generation-core-reserved-description" className="mt-2 text-xs leading-5 text-[var(--pbl-text-muted)]">为正文、讲稿和检测预留模型并发，避免动画占满额度；设为 0 可关闭。实际预留随可用额度收缩，并发额度为 1 时暂停预留。</p>
      <details className="mt-5"><summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">供应商共享账号额度</summary>
        <p className="mb-3 text-xs leading-5 text-[var(--pbl-text-muted)]">同一账号的服务商标识应归入同一组；仅在确认购买额度后勾选已核实。并发、每分钟请求数和令牌额度共同约束派发。更改账号绑定需等待在途请求结束。</p>
        {!settings.providerQuotas.length ? <p className="mb-3 text-sm">尚未配置账号额度：未绑定账号的人工并发基线为 {Math.max(...(['llm', 'image', 'video', 'tts'] as const).map(kind => settings.pools[kind].initial))}，不会自动升额。</p> : null}
        <div className="space-y-3">{settings.providerQuotas.map((group, index) => <ProviderQuotaEditor key={index} group={group} onChange={next => setSettings({ ...settings, providerQuotas: settings.providerQuotas.map((item, i) => i === index ? next : item) })} onRemove={() => setSettings({ ...settings, providerQuotas: settings.providerQuotas.filter((_, i) => i !== index) })} />)}</div>
        <button type="button" className="mt-3 min-h-11 rounded-[8px] border border-[var(--pbl-border)] px-3 text-sm" onClick={() => setSettings({ ...settings, providerQuotas: [...settings.providerQuotas, { id: `account-${settings.providerQuotas.length + 1}`, providerIds: [''], kinds: ['llm'], concurrency: 4, verified: false, models: {} }] })}>添加共享账号</button>
      </details>
      <details className="mt-2"><summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">压力阈值</summary><div className="mt-2 grid gap-3 sm:grid-cols-2">
        {([{ key: 'cpu', label: 'CPU 使用率（%）', min: 10, max: 100 }, { key: 'memoryAvailable', label: '最少可用内存（%）', min: 5, max: 90 }] as const).map(item => <label key={item.key} className="text-sm">{item.label}<input className={`${field} mt-1`} type="number" min={item.min} max={item.max} step={1} value={Math.round(settings.pressure[item.key] * 10_000) / 100} onChange={event => setSettings({ ...settings, pressure: { ...settings.pressure, [item.key]: Number(event.target.value) / 100 } })} /></label>)}
        {([{ key: 'eventLoopP95Ms', label: '事件循环 P95（毫秒）', max: 5_000 }, { key: 'databaseWaitP95Ms', label: '数据库等待 P95（毫秒）', max: 30_000 }] as const).map(item => <label key={item.key} className="text-sm">{item.label}<input className={`${field} mt-1`} type="number" min={10} max={item.max} step={10} value={settings.pressure[item.key]} onChange={event => setSettings({ ...settings, pressure: { ...settings.pressure, [item.key]: Number(event.target.value) } })} /></label>)}
        {([{ key: 'overloadMs', label: 'CPU 高负载持续（秒）', min: 10, max: 120 }, { key: 'healthyMs', label: '健康观察窗口（秒）', min: 60, max: 600 }] as const).map(item => <label key={item.key} className="text-sm">{item.label}<input className={`${field} mt-1`} type="number" min={item.min} max={item.max} step={1} value={settings.pressure[item.key] / 1000} onChange={event => setSettings({ ...settings, pressure: { ...settings.pressure, [item.key]: Number(event.target.value) * 1000 } })} /></label>)}
      </div><p className="mt-2 text-xs leading-5 text-[var(--pbl-text-muted)]">降额仅限制新派发，不中断在途请求。升额还需要健康指标、完成样本、等待任务和已核实的供应商额度。</p></details>
      <div className="mt-5 flex flex-wrap items-center gap-3"><button type="button" disabled={saving || Boolean(configurationIssue) || stale} className="min-h-11 rounded-[8px] bg-[var(--pbl-teacher)] px-4 text-sm font-semibold text-white disabled:opacity-60" onClick={() => void save()}>{saving ? '正在保存' : '保存调度配置'}</button><span className="text-xs text-[var(--pbl-text-muted)]">编辑版本 {settings.revision}</span></div>
    </fieldset>
    {configurationIssue ? <p role="alert" className="mt-3 text-sm text-[var(--pbl-danger)]">{configurationIssue}</p> : null}
    {message ? <p role="status" className="mt-3 text-sm">{message}</p> : null}
    {activationMessage ? <p role="status" className="mt-3 text-sm text-[var(--pbl-text-muted)]">{activationMessage}</p> : null}
    {stale ? <div className="mt-3 flex flex-wrap items-center gap-3 text-sm"><p>服务端配置已有更新。重新载入会替换未保存修改。</p><button type="button" disabled={saving || reloading} className="min-h-11 rounded-[8px] border border-[var(--pbl-border)] px-3" onClick={() => void reload()}>{reloading ? '正在载入' : '重新载入服务器配置'}</button></div> : null}
    <section aria-labelledby="generation-fixed-limits-title" className="mt-6 border-t border-[var(--pbl-border)] pt-5">
      <h4 id="generation-fixed-limits-title" className="text-sm font-semibold">部署与固定规则</h4>
      <p className="mt-2 text-xs leading-5 text-[var(--pbl-text-muted)]">此处只读。部署上限需由运维修改环境变量并重启 Web 与生成 worker；系统固定规则需修改代码、验证后发布。</p>
      {constraints ? <>
        <dl className="mt-3 grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
          <div><dt className="text-[var(--pbl-text-muted)]">系统允许的资源并发最大值</dt><dd className="mt-1 font-medium">{constraints.resourceConcurrencyMaximum}</dd></div>
          <div><dt className="text-[var(--pbl-text-muted)]">系统允许参与的课程最大数</dt><dd className="mt-1 font-medium">{constraints.participatingCoursesMaximum}</dd></div>
          <div><dt className="text-[var(--pbl-text-muted)]">配置读取周期</dt><dd className="mt-1 font-medium">{constraints.settingsRefreshMs / 1000} 秒</dd></div>
          <div><dt className="text-[var(--pbl-text-muted)]">压力采样周期</dt><dd className="mt-1 font-medium">{constraints.pressureSamplingMs / 1000} 秒</dd></div>
        </dl>
        <details className="mt-3"><summary className="min-h-11 cursor-pointer py-3 text-sm">部署上限来源</summary><p className="mb-3 text-xs text-[var(--pbl-text-muted)]">以下为 Web 进程的来源；各实例的实际部署上限见运行状态。</p><dl className="space-y-3 text-xs">{kinds.map(kind => <div key={kind}>
          <dt className="font-medium">{labels[kind]}：{constraints.deploymentCaps[kind]} · {constraints.deploymentSources[kind] === 'environment' ? '环境变量' : '系统默认值'}</dt>
          <dd className="mt-1 break-all text-[var(--pbl-text-muted)]">COURSE_GENERATION_{kind.toUpperCase()}_VERIFIED_MAX_CONCURRENCY</dd>
        </div>)}</dl></details>
      </> : <p className="mt-3 text-sm text-[var(--pbl-text-muted)]">部署限制尚未读取，不能将当前调度值当作部署上限。</p>}
      <p className="mt-3 text-xs leading-5 text-[var(--pbl-text-muted)]">各门课程按提交顺序领取空闲资源。同一位教师可以同时生成多门课。已发送且结果未知的请求会保留原许可。调度不会自动降低模型、思考配置、输出预算或教学内容要求。</p>
      <Link href="/teacher/settings?section=ai&tab=llm" className="mt-2 inline-flex min-h-11 items-center text-sm font-medium text-[var(--pbl-teacher)]">查看模型与思考配置</Link>
    </section>
    <section aria-labelledby="generation-runtime-title" className="mt-5 border-t border-[var(--pbl-border)] pt-5">
      <h4 id="generation-runtime-title" className="text-sm font-semibold">实际运行状态</h4>
      <p className="mt-2 text-xs text-[var(--pbl-text-muted)]">每项显示在途 / 当前目标及等待数；当前目标可能因压力或供应商限流低于调度最大值。</p>
      {!capacity.length ? <p className="mt-3 text-sm text-[var(--pbl-text-muted)]">尚未取得运行实例状态，不代表当前占用为零。</p> : null}
      {capacityError ? <p role="alert" className="mt-3 text-sm text-[var(--pbl-danger)]">{capacityError}</p> : null}
      {capacity.map(item => <div key={item.instanceId ?? item.processId} className="mt-4 rounded-[8px] bg-[var(--pbl-surface-soft)] p-3 text-xs">
        <p className="mb-2 break-all font-medium">运行实例 {item.instanceId ?? item.processId} · 配置版本 {item.revision}</p>{item.configurationError ? <p className="mb-2 text-[var(--pbl-danger)]">{item.configurationError}</p> : null}
        <div className="flex flex-wrap gap-x-5 gap-y-2">{kinds.map(kind => <span key={kind}>{labels[kind]} {item.pools[kind].active}/{item.pools[kind].limit} · 等待 {item.pools[kind].queued} · {capacityReason(item.pools[kind].reason)}{item.deploymentCaps ? ` · 部署上限 ${item.deploymentCaps[kind]}` : ''}</span>)}</div>
        {item.observedModels && <p className="mt-2">本次 worker 启动以来，模型在途峰值 {item.observedModels.peak} 路。{item.observedModels.sustained
          ? `连续健康运行至少 60 秒的最高观测区间为 ${item.observedModels.sustained.low}–${item.observedModels.sustained.high} 路，期间完成 ${item.observedModels.sustained.completed} 次响应（配置版本 ${item.observedModels.sustained.revision}）。`
          : '持续并发区间尚待真实样本。'}</p>}
        {item.llmDispatch ? <p className="mt-2 text-[var(--pbl-text-muted)]">核心在途 {item.llmDispatch.activeCore} · 等待 {item.llmDispatch.queuedCore}；动画在途 {item.llmDispatch.activeAnimation} · 等待 {item.llmDispatch.queuedAnimation}；实际预留 {item.llmDispatch.effectiveCoreReserved}</p> : null}
      </div>)}
      {capacity.flatMap(item => item.providerQuotaError ? [<p key={item.instanceId ?? item.processId} role="alert" className="mt-3 text-sm text-[var(--pbl-danger)]">{item.providerQuotaError}</p>] : [])}
      {capacity.some(item => item.providerQuotas?.length) ? <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[540px] text-left text-xs"><caption className="mb-2 text-left font-medium">供应商共享额度（包含结果未知的在途请求）</caption><thead><tr><th className="py-2">账号 / 服务商</th><th>在途 / 当前目标</th><th>等待</th><th>退让状态</th></tr></thead><tbody>
        {[...new Map(capacity.flatMap(item => item.providerQuotas ?? []).map(quota => [quota.account, quota])).values()].map(quota => <tr key={quota.account} className="border-t border-[var(--pbl-border)]"><td className="py-2">{(quota.groupId ?? quota.providerId) || quota.account.slice(0, 12)}
          {quota.models?.map(model => <div key={model.name} className="mt-1 text-[var(--pbl-text-muted)]">{model.name} · 在途 {model.active} / 型号上限 {model.limit} · 等待 {model.queued}
            {model.maxInFlight > 0 && ` · 传输上限 ${model.maxInFlight}`}{model.windowTokens > 0 && ` · 每 ${model.windowMs / 1000} 秒 ${model.windowTokens} token`}</div>)}</td><td>{quota.active} / {quota.target ?? '待核实'}</td><td>{quota.queued}</td><td>{capacityReason(quota.reason)}{quota.cooldownUntil ? ` · 至 ${new Date(quota.cooldownUntil).toLocaleTimeString('zh-CN', { hour12: false })}` : ''}</td></tr>)}
      </tbody></table></div> : null}
      {activity === null ? <p role="status">课程派发明细暂不可用。</p> : activity.length > 0 ? <details className="mt-4">
        <summary className="min-h-11 cursor-pointer py-2 font-bold">近期课程派发明细</summary>
        {activity.map(job => <details key={job.jobId} className="border-t py-2 text-sm">
          <summary className="cursor-pointer">{job.title} · {job.kind === 'COURSE_DESIGN' ? '设计' : '课堂'} · {job.step === 'waiting_for_admission' ? '等待名额，自动续排' : job.step}</summary>
          {job.submittedAt && job.completedAt && <p>提交至完成 {Math.round((new Date(job.completedAt).getTime() - new Date(job.submittedAt).getTime()) / 1000)} 秒</p>}
          {job.retryAt && <p>下次派发检查 {new Date(job.retryAt).toLocaleTimeString()}</p>}
          {job.firstPreviewAt && <p>首个可预览页面 {new Date(job.firstPreviewAt).toLocaleTimeString()}</p>}
          <ul>{job.calls.map(call => <li key={call.callId} className="mt-1 break-words">
            {call.pageId ?? call.sectionId ?? '课程'} · {call.source} · {new Date(call.queuedAt).toLocaleTimeString()} 入队 ·
            等待 {Math.max(0, Math.round(((call.admittedAt ?? call.finishedAt ?? Date.now()) - call.queuedAt) / 1000))} 秒
            {call.firstOutputAt ? ` · 首段输出 ${new Date(call.firstOutputAt).toLocaleTimeString()}` : ''}
            {call.savedAt ? ` · 已保存 ${new Date(call.savedAt).toLocaleTimeString()}` : ''}
            {call.outcome ? ` · ${({ response: '响应完成', 'quota-store': '共享配额命令超时', 'model-queue': '等待模型名额超时', 'provider-429': '供应商限流', failed: '请求失败' })[call.outcome]}` : call.startedAt ? ' · 请求执行中' : ' · 等待派发'}
          </li>)}</ul>
        </details>)}
      </details> : null}
    </section>
  </section>;
}

function capacityReason(reason: string) {
  return ({ initial: '初始配置', 'configuration-updated': '配置已更新', 'system-pressure': '系统压力退让',
    'provider-429-backoff': '供应商限流等待', 'provider-503-backoff': '供应商暂不可用',
    'provider-cooldown-finished': '退让结束', 'throughput-regressed': '吞吐下降回退', 'healthy-backlog': '空闲容量增加' } as Record<string, string>)[reason] ?? reason;
}
function ProviderQuotaEditor({ group, onChange, onRemove }: { group: ProviderQuotaGroup; onChange: (next: ProviderQuotaGroup) => void; onRemove: () => void }) {
  const [newModel, setNewModel] = useState('');
  return <div className="rounded-[8px] border border-[var(--pbl-border)] p-3">
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="text-xs">共享账号标识<input className={`${field} mt-1`} value={group.id} onChange={event => onChange({ ...group, id: event.target.value })} /></label>
      <label className="text-xs">服务商标识（逗号分隔）<input className={`${field} mt-1`} value={group.providerIds.join(',')} onChange={event => onChange({ ...group, providerIds: event.target.value.split(',').map(value => value.trim()) })} /></label>
      <label className="text-xs">账号最大并发<input className={`${field} mt-1`} type="number" min={1} max={64} value={group.concurrency} onChange={event => onChange({ ...group, concurrency: Number(event.target.value) })} /></label>
      <label className="flex min-h-10 items-center gap-2 text-xs"><input type="checkbox" checked={group.verified} onChange={event => onChange({ ...group, verified: event.target.checked })} />已核实供应商额度，允许在此上限内动态提速</label>
      <label className="text-xs">每分钟请求上限（可留空）<input className={`${field} mt-1`} type="number" min={1} value={group.requestsPerMinute ?? ''} onChange={event => onChange({ ...group, requestsPerMinute: event.target.value ? Number(event.target.value) : undefined })} /></label>
      <label className="text-xs">每分钟令牌上限（可留空）<input className={`${field} mt-1`} type="number" min={1} value={group.tokensPerMinute ?? ''} onChange={event => onChange({ ...group, tokensPerMinute: event.target.value ? Number(event.target.value) : undefined })} /></label>
    </div>
    <div className="mt-3 flex flex-wrap gap-3">{(['llm', 'image', 'video', 'tts'] as const).map(kind => <label key={kind} className="flex min-h-10 items-center gap-2 text-xs"><input type="checkbox" checked={group.kinds.includes(kind)} onChange={event => onChange({ ...group, kinds: event.target.checked ? [...group.kinds, kind] : group.kinds.filter(value => value !== kind) })} />{labels[kind]}</label>)}</div>
    <details className="mt-2"><summary className="cursor-pointer text-xs">模型单独额度</summary>
      {Object.entries(group.models).map(([id, quota]) => <div key={id} className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <span className="col-span-2 break-all text-xs sm:col-span-4">{id}</span>
        {([{ key: 'concurrency', label: '并发' }, { key: 'requestsPerMinute', label: '请求 / 分钟' }, { key: 'tokensPerMinute', label: '令牌 / 分钟' }] as const).map(item => <label key={item.key} className="text-xs">{item.label}<input className={`${field} mt-1`} type="number" min={1} value={quota[item.key] ?? ''} onChange={event => onChange({ ...group, models: { ...group.models, [id]: { ...quota, [item.key]: event.target.value ? Number(event.target.value) : undefined } } })} /></label>)}
        <button type="button" className="min-h-10 self-end text-xs text-[var(--pbl-danger)]" onClick={() => onChange({ ...group, models: Object.fromEntries(Object.entries(group.models).filter(([key]) => key !== id)) })}>移除模型限制</button>
      </div>)}
      <div className="mt-3 flex gap-2"><input aria-label="新增模型标识" placeholder="模型标识" className={field} value={newModel} onChange={event => setNewModel(event.target.value)} /><button type="button" disabled={!newModel.trim() || Boolean(group.models[newModel.trim()])} className="min-h-10 shrink-0 rounded-[8px] border border-[var(--pbl-border)] px-3 text-xs disabled:opacity-50" onClick={() => { onChange({ ...group, models: { ...group.models, [newModel.trim()]: { concurrency: group.concurrency } } }); setNewModel(''); }}>添加模型</button></div>
    </details>
    <button type="button" className="mt-3 min-h-10 text-xs text-[var(--pbl-danger)]" onClick={onRemove}>移除账号额度组</button>
  </div>;
}
