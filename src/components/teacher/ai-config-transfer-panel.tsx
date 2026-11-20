"use client";

import { useRef, useState } from "react";
import { Download, Loader2, Upload } from "lucide-react";
import { PrimaryButton } from "@/components/ui";
import {
  AI_CONFIG_MAX_BYTES, AI_CONFIG_SECTION_LABELS, AiConfigTransferSchema, type AiConfigTransfer,
} from "@/lib/teacher/ai-config-transfer";
import { planOrganizationProviderImport } from "@/lib/organizations/provider-transfer";
import { organizationProviderOptions } from "@/lib/organizations/provider-options";

export function AiConfigTransferPanel({ onImported, organization, disabled = false }: {
  onImported: () => Promise<void>; organization?: { id: string; version: number }; disabled?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<{ configuration: AiConfigTransfer; version?: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const buttonClass = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[var(--pbl-border)] bg-white px-3 text-sm font-semibold text-[var(--pbl-teacher)] disabled:opacity-50";
  const endpoint = organization ? `/api/platform/admin/organizations/${encodeURIComponent(organization.id)}/ai-config` : "/api/openmaic/provider-config/transfer";
  const plan = organization && pending ? planOrganizationProviderImport(pending.configuration) : null;
  const stale = Boolean(organization && pending && pending.version !== organization.version);
  const count = plan?.length ?? pending?.configuration.providers.length ?? 0;

  async function exportConfig() {
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "export" }),
      });
      if (!response.ok) throw new Error((await response.json()).message || "导出失败，请重试。");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `coteach-ai-config-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice({ ok: true, text: "配置已导出。" });
    } catch (error) { setNotice({ ok: false, text: error instanceof Error ? error.message : "导出失败，请重试。" }); }
    finally { setBusy(false); }
  }

  async function readFile(file?: File) {
    setPending(null);
    setNotice(null);
    if (!file) return;
    setBusy(true);
    try {
      if (file.size > AI_CONFIG_MAX_BYTES) throw new Error("配置文件不能超过 5 MB。");
      const parsed = AiConfigTransferSchema.safeParse(JSON.parse(await file.text()));
      if (!parsed.success) throw new Error("配置文件格式、版本或字段无效，请选择从 CoTeach 导出的 JSON 文件。");
      setPending({ configuration: parsed.data, version: organization?.version });
    } catch (error) { setNotice({ ok: false, text: error instanceof SyntaxError ? "文件不是有效的 JSON 配置。" : error instanceof Error ? error.message : "读取配置失败。" }); }
    finally { setBusy(false); }
  }

  async function importConfig() {
    if (!pending || !count || stale) return;
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "import", ...pending }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok) {
        if (organization && response.status === 409) await onImported();
        throw new Error(result?.message || "导入失败，请重试。");
      }
      setPending(null);
      try {
        await onImported();
        setNotice({ ok: true, text: `已导入 ${result?.imported ?? count} 项 AI 服务配置。` });
      } catch { setNotice({ ok: false, text: "配置已导入，但页面刷新失败，请刷新页面查看。" }); }
    } catch (error) { setNotice({ ok: false, text: error instanceof Error ? error.message : "导入失败，请重试。" }); }
    finally { setBusy(false); }
  }

  const groups = pending ? Object.entries(AI_CONFIG_SECTION_LABELS).flatMap(([section, label]) => {
    const entries = pending.configuration.providers.filter((item) => item.section === section).length;
    return entries ? [`${label} ${entries} 项`] : [];
  }) : [];

  return <section aria-label="AI 配置迁移" className="mb-5 border-b border-[var(--pbl-border)] pb-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <h3 className="text-sm font-semibold text-[var(--pbl-text-strong)]">一键配置迁移</h3>
        <p className="mt-1 text-xs leading-5 text-[var(--pbl-text-muted)]">导出文件含明文密钥，请妥善保管。</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={buttonClass} disabled={busy || disabled} onClick={() => void exportConfig()}><Download size={16}/>导出配置</button>
        <button type="button" className={buttonClass} disabled={busy || disabled} onClick={() => input.current?.click()}><Upload size={16}/>导入配置</button>
        <input ref={input} type="file" accept=".json,application/json" aria-label="选择 AI 配置文件" className="hidden" onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          void readFile(file);
        }}/>
      </div>
    </div>
    {pending ? <div className="mt-3 rounded-lg bg-[var(--pbl-surface-soft)] p-3">
      <p className="text-sm font-medium">{count ? `待导入 ${count} 项配置` : "文件中没有组织可用的服务"}</p>
      {plan ? <>
        <ul className="mt-2 grid gap-1 text-sm">
          {plan.map(({ section, provider }) => <li className="break-words" key={section}>
            {AI_CONFIG_SECTION_LABELS[section]} · {organizationProviderOptions[section].find(({ id }) => id === provider.providerId)?.name ?? provider.providerId}
            {provider.model ? ` · ${provider.model}` : ""}{provider.enabled ? "" : "（关闭）"}
          </li>)}
        </ul>
        {count > 0 && <p className="mt-2 text-xs leading-5 text-[var(--pbl-text-muted)]">每类服务按文件优先级选择一项，预览中的配置会替换组织的对应服务。</p>}
        {pending.configuration.providers.length > count && <p className="text-xs leading-5 text-[var(--pbl-text-muted)]">另有 {pending.configuration.providers.length - count} 项服务未列入本次导入。</p>}
        {pending.configuration.providers.some(({ entry }) => entry.proxy || entry.thinkingScenarioConfigs || entry.scenarioConfigs || entry.timingCalibrations) &&
          <p className="text-xs leading-5 text-[var(--pbl-text-muted)]">组织导入连接、模型和默认音色。平台代理和场景策略按现有设置执行。</p>}
      </> : <>
        <p className="mt-1 text-xs leading-5 text-[var(--pbl-text-muted)]">{groups.join(" · ")}</p>
        <p className="mt-1 text-xs leading-5 text-[var(--pbl-text-muted)]">将替换同类同名服务的全部连接设置，保留其他服务。知识讲授、课程检验的独立选择及本机智能体音色不在迁移范围内。</p>
        {pending.configuration.providers.some(({ entry }) => entry.proxy) ? <p className="mt-1 text-xs leading-5 text-[var(--pbl-text-muted)]">包含服务专属代理地址，请核对新系统的代理服务。</p> : null}
      </>}
      {stale && <p className="mt-2 text-sm text-[var(--pbl-danger)]">组织配置已更新，请重新选择文件后再导入。</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        <PrimaryButton type="button" disabled={busy || disabled || count === 0 || stale} onClick={() => void importConfig()}>一键应用</PrimaryButton>
        <button type="button" className={buttonClass} disabled={busy} onClick={() => setPending(null)}>取消</button>
      </div>
    </div> : null}
    {busy ? <p role="status" className="mt-2 flex items-center gap-2 text-xs"><Loader2 size={14} className="animate-spin"/>正在处理配置…</p> : null}
    {notice ? <p role={notice.ok ? "status" : "alert"} className={`mt-2 text-sm ${notice.ok ? "text-emerald-700" : "text-red-700"}`}>{notice.text}</p> : null}
  </section>;
}
