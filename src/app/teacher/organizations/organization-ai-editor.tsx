"use client";

import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { Pill, PrimaryButton, TextInput } from "@/components/ui";
import {
  organizationAiLabels, organizationAiSections, supportsSpeechPitch,
  type ManagedAiSettings, type OrganizationAiSection, type PublicOrganizationProvider,
} from "@/lib/organizations/ai-policy";
import {
  organizationProviderNeedsEndpoint, organizationProviderNeedsModel, organizationProviderOptions, organizationVoiceOptions,
} from "@/lib/organizations/provider-options";
import type { OrganizationChange } from "@/lib/organizations/service";
import { OrganizationDialog } from "./organization-dialog";

const speechLabels = { voice: "音色", speed: "语速", pitch: "音高" } as const;
type Permissions = ManagedAiSettings["speechPermissions"];
type Save = (change: OrganizationChange, notice: string, version?: number) => Promise<void>;
const selectClass = "min-h-11 w-full min-w-0 rounded-lg border border-[var(--pbl-border)] bg-white px-3 text-sm";

export function OrganizationAiEditor({ providers, permissions, disabled, version, save, savePermissions }: {
  providers: Partial<Record<OrganizationAiSection, PublicOrganizationProvider>>;
  permissions: Permissions; disabled: boolean; version: number; save: Save; savePermissions: Save;
}) {
  const [editing, setEditing] = useState<{ section: OrganizationAiSection; version: number }>();
  const tts = providers.tts;

  return <div className="mt-5 grid gap-5">
    <ul className="divide-y divide-[var(--pbl-border)] rounded-lg border border-[var(--pbl-border)]">
      {organizationAiSections.map((section) => {
        const provider = providers[section];
        const providerName = organizationProviderOptions[section].find(({ id }) => id === provider?.providerId)?.name;
        const active = provider?.enabled && !provider.platformDisabled;
        const status = active ? "已开放" : provider?.enabled ? "平台停用" : provider ? "已关闭" : "未配置";
        return <li key={section}>
          <button type="button" aria-label={`配置${organizationAiLabels[section]}`}
            className="flex min-h-14 w-full items-center gap-3 px-3 py-2 text-left text-sm hover:bg-[var(--pbl-surface-soft)] focus-visible:-outline-offset-2 sm:px-4"
            disabled={disabled} onClick={() => setEditing({ section, version })}>
            <span className="min-w-0 flex-1">
              <strong className="block font-semibold">{organizationAiLabels[section]}</strong>
              {provider && <span className="block break-words text-xs text-[var(--pbl-text-muted)]">{[providerName || provider.providerId, provider.model].filter(Boolean).join(" · ")}</span>}
            </span>
            <Pill tone={active ? "green" : "gray"}>{status}</Pill>
            <ChevronRight size={16} className="shrink-0 text-[var(--pbl-text-muted)]" aria-hidden="true"/>
          </button>
        </li>;
      })}
    </ul>
    {tts?.enabled && !tts.platformDisabled && <SpeechPermissionForm key={JSON.stringify(permissions)} permissions={permissions}
      supportsPitch={supportsSpeechPitch(tts.providerId)} disabled={disabled} save={savePermissions}/>}
    {editing && <ProviderEditor section={editing.section} current={providers[editing.section]}
      onClose={() => setEditing(undefined)} save={(change, notice) => save(change, notice, editing.version)}/>}
  </div>;
}

function SpeechPermissionForm({ permissions, supportsPitch, disabled, save }: {
  permissions: Permissions; supportsPitch: boolean; disabled: boolean; save: Save;
}) {
  const [speech, setSpeech] = useState(permissions);
  const keys = (Object.keys(speechLabels) as Array<keyof Permissions>).filter((key) => key !== "pitch" || supportsPitch);
  return <form className="grid gap-2 border-t border-[var(--pbl-border)] pt-4" onSubmit={(event) => {
    event.preventDefault();
    void save({ action: "speech", permissions: speech }, "教师语音权限已保存。");
  }}>
    <fieldset disabled={disabled}>
      <legend className="font-semibold">教师可调语音设置</legend>
      <div className="flex flex-wrap gap-x-5">
        {keys.map((key) => <label key={key} className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={speech[key]} onChange={(event) => setSpeech({ ...speech, [key]: event.target.checked })}/>{speechLabels[key]}
        </label>)}
      </div>
    </fieldset>
    <PrimaryButton type="submit" className="min-h-11 justify-self-start" disabled={disabled || keys.every((key) => speech[key] === permissions[key])}>保存语音权限</PrimaryButton>
  </form>;
}

function ProviderEditor({ section, current, onClose, save }: {
  section: OrganizationAiSection; current?: PublicOrganizationProvider; onClose: () => void; save: Save;
}) {
  const options = organizationProviderOptions[section];
  const [providerId, setProviderId] = useState(current?.providerId || options[0].id);
  const [enabled, setEnabled] = useState(current?.enabled ?? false);
  const [baseUrl, setBaseUrl] = useState(current?.baseUrl || "");
  const [model, setModel] = useState(current?.model ?? options[0].defaultModel ?? "");
  const [apiKey, setApiKey] = useState("");
  const [voice, setVoice] = useState(current?.voice || "");
  const selected = options.find(({ id }) => id === providerId);
  const keySaved = current?.providerId === providerId && current.hasApiKey;
  const replacingEndpoint = keySaved && baseUrl.trim() !== current?.baseUrl;
  const modelRequired = selected && organizationProviderNeedsModel(section, selected);
  const urlRequired = selected && organizationProviderNeedsEndpoint(section, selected);
  const voices = section === "tts" ? organizationVoiceOptions(providerId, model.trim()) : [];

  return <OrganizationDialog title={organizationAiLabels[section]} onClose={onClose} submitLabel="保存设置" onSave={() =>
    save({ action: "provider", section, provider: {
      enabled, providerId, baseUrl: baseUrl.trim(), model: model.trim(),
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      ...(section === "tts" ? { voice: voice.trim() } : {}),
    } }, `${organizationAiLabels[section]}设置已保存。`)
  }>
    <label className="flex min-h-11 items-center gap-2 text-sm">
      <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)}/>向组织教师开放
    </label>
    <div className="grid min-w-0 gap-4 sm:grid-cols-2">
      <label className="grid min-w-0 gap-1.5 text-sm">服务商
        <select className={selectClass} value={providerId} onChange={(event) => {
          const next = options.find(({ id }) => id === event.target.value);
          setProviderId(event.target.value);
          setModel(next?.defaultModel ?? "");
          setBaseUrl("");
          setApiKey("");
          setVoice("");
        }}>{options.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select>
      </label>
      {modelRequired && <label className="grid min-w-0 gap-1.5 text-sm">模型 ID
        <TextInput className="min-h-11" value={model} maxLength={200} required={enabled} onChange={(event) => setModel(event.target.value)}/>
      </label>}
      {providerId !== "unpdf" && <>
        <label className="grid min-w-0 gap-1.5 text-sm sm:col-span-2">服务 URL
          <TextInput className="min-h-11" type="url" value={baseUrl} maxLength={2048} required={enabled && urlRequired}
            placeholder={selected?.defaultBaseUrl || "https://"} onChange={(event) => setBaseUrl(event.target.value)}/>
        </label>
        <label className="grid min-w-0 gap-1.5 text-sm sm:col-span-2">API 密钥
          <TextInput className="min-h-11" type="password" autoComplete="new-password" maxLength={8192} value={apiKey}
            required={replacingEndpoint || (enabled && selected?.requiresApiKey && !keySaved)}
            placeholder={replacingEndpoint ? "输入新地址对应的 API 密钥" : keySaved ? "留空保留已保存的密钥" : "输入 API 密钥"}
            onChange={(event) => setApiKey(event.target.value)}/>
        </label>
      </>}
      {section === "tts" && <label className="grid min-w-0 gap-1.5 text-sm sm:col-span-2">默认音色
        <TextInput className="min-h-11" list="organization-tts-voices" value={voice} maxLength={200}
          placeholder={voices[0]?.name || "使用服务商默认音色"} onChange={(event) => setVoice(event.target.value)}/>
        <datalist id="organization-tts-voices">{voices.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</datalist>
      </label>}
    </div>
  </OrganizationDialog>;
}
