"use client";

import { useRef, useState } from "react";
import { Download, Loader2, Upload } from "lucide-react";
import { PrimaryButton } from "@/components/ui";
import {
  AI_CONFIG_MAX_BYTES, AI_CONFIG_SECTION_LABELS, AiConfigTransferSchema, type AiConfigTransfer,
} from "@/lib/teacher/ai-config-transfer";

export function AiConfigTransferPanel({ onImported }: { onImported: () => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState<AiConfigTransfer | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const buttonClass = "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-[var(--pbl-border)] bg-white px-3 text-sm font-semibold text-[var(--pbl-teacher)] disabled:opacity-50";

  async function exportConfig() {
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch("/api/openmaic/provider-config/transfer", {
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
      setNotice({ ok: true, text: "配置已导出，可在新系统的同一入口导入。" });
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
      setPending(parsed.data);
    } catch (error) { setNotice({ ok: false, text: error instanceof SyntaxError ? "文件不是有效的 JSON 配置。" : error instanceof Error ? error.message : "读取配置失败。" }); }
    finally { setBusy(false); }
  }

  async function importConfig() {
    if (!pending) return;
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch("/api/openmaic/provider-config/transfer", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "import", configuration: pending }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || "导入失败，请重试。");
      setPending(null);
      try {
        await onImported();
        setNotice({ ok: true, text: `已导入 ${result.imported} 项 AI 服务配置。` });
      } catch { setNotice({ ok: false, text: "配置已导入，但页面刷新失败，请刷新页面查看。" }); }
    } catch (error) { setNotice({ ok: false, text: error instanceof Error ? error.message : "导入失败，请重试。" }); }
    finally { setBusy(false); }
  }

  const groups = pending ? Object.entries(AI_CONFIG_SECTION_LABELS).flatMap(([section, label]) => {
    const count = pending.providers.filter((item) => item.section === section).length;
    return count ? [`${label} ${count} 项`] : [];
  }) : [];

  return <section aria-label="AI 配置迁移" className="mb-5 border-b border-[var(--pbl-border)] pb-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <h3 className="text-sm font-semibold text-[var(--pbl-text-strong)]">一键配置迁移</h3>
        <p className="mt-1 text-xs leading-5 text-[var(--pbl-text-muted)]">迁移各类服务的模型、API 地址、密钥和默认策略。导出文件含明文密钥，请妥善保管。</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={buttonClass} disabled={busy} onClick={() => void exportConfig()}><Download size={16}/>导出配置</button>
        <button type="button" className={buttonClass} disabled={busy} onClick={() => input.current?.click()}><Upload size={16}/>导入配置</button>
        <input ref={input} type="file" accept=".json,application/json" aria-label="选择 AI 配置文件" className="hidden" onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          void readFile(file);
        }}/>
      </div>
    </div>
    {pending ? <div className="mt-3 rounded-lg bg-[var(--pbl-surface-soft)] p-3">
      <p className="text-sm font-medium">待导入 {pending.providers.length} 项配置</p>
      <p className="mt-1 text-xs leading-5 text-[var(--pbl-text-muted)]">{groups.join(" · ")}</p>
      <p className="mt-1 text-xs leading-5 text-[var(--pbl-text-muted)]">将替换同类同名服务的全部连接设置，保留其他服务。知识讲授、课程检验的独立选择及本机智能体音色不在迁移范围内。</p>
      {pending.providers.some(({ entry }) => entry.proxy) ? <p className="mt-1 text-xs leading-5 text-[var(--pbl-text-muted)]">包含服务专属代理地址，请核对新系统的代理服务。</p> : null}
      <div className="mt-2 flex flex-wrap gap-2">
        <PrimaryButton type="button" disabled={busy} onClick={() => void importConfig()}>一键应用</PrimaryButton>
        <button type="button" className={buttonClass} disabled={busy} onClick={() => setPending(null)}>取消</button>
      </div>
    </div> : null}
    {busy ? <p role="status" className="mt-2 flex items-center gap-2 text-xs"><Loader2 size={14} className="animate-spin"/>正在处理配置…</p> : null}
    {notice ? <p role={notice.ok ? "status" : "alert"} className={`mt-2 text-sm ${notice.ok ? "text-emerald-700" : "text-red-700"}`}>{notice.text}</p> : null}
  </section>;
}
