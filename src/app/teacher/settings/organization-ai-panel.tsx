"use client";

import { useEffect, useState, type FormEvent } from "react";
import { LockKeyhole } from "lucide-react";
import { PlatformLoading } from "@/components/platform/platform-feedback";
import { Pill, PrimaryButton, TextInput } from "@/components/ui";
import {
  organizationAiLabels, organizationAiSections, supportsSpeechPitch, type ManagedAiSettings, type SpeechPreferences,
} from "@/lib/organizations/ai-policy";
import { organizationProviderOptions, organizationVoiceOptions } from "@/lib/organizations/provider-options";
import { useSettingsStore } from "@openmaic/lib/store/settings";

const endpoint = "/api/teacher/organization-ai";

export function OrganizationAiPanel({ onUnmanaged }: { onUnmanaged: () => void }) {
  const [settings, setSettings] = useState<ManagedAiSettings | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(endpoint, { signal: controller.signal, cache: "no-store", headers: { "X-OpenPBL-Role": "teacher" } }).then(async (response) => {
      const data = await response.json().catch(() => null) as { settings?: ManagedAiSettings | null; message?: string } | null;
      if (!response.ok || data?.settings === undefined) throw new Error(data?.message || "暂时无法读取组织 AI 设置。");
      if (controller.signal.aborted) return;
      if (data.settings) setSettings(data.settings);
      else onUnmanaged();
    }).catch((reason: Error) => { if (!controller.signal.aborted) setError(reason.message); });
    return () => controller.abort();
  }, [onUnmanaged, retry]);

  function reload() {
    setSettings(null);
    setError("");
    setRetry((value) => value + 1);
  }

  if (error) return <p role="alert" className="text-sm text-[var(--pbl-danger)]">{error} <button type="button" className="min-h-11 underline" onClick={reload}>重新载入</button></p>;
  if (!settings) return <PlatformLoading label="正在加载组织 AI 服务…"/>;
  const tts = settings.providers.tts;

  return <section className="grid gap-5 rounded-xl border border-[var(--pbl-border)] bg-white p-4 sm:p-6" aria-labelledby="managed-ai-organization">
    <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <h3 id="managed-ai-organization" className="break-all text-lg font-semibold">{settings.organization.name}</h3>
      <span className="inline-flex items-center gap-1.5 text-sm text-[var(--pbl-text-muted)]"><LockKeyhole size={15} aria-hidden="true"/>由组织统一配置</span>
    </header>
    <dl className="divide-y divide-[var(--pbl-border)] border-y border-[var(--pbl-border)]">
      {organizationAiSections.map((section) => {
        const provider = settings.providers[section];
        const name = organizationProviderOptions[section].find(({ id }) => id === provider?.providerId)?.name;
        return <div key={section} className="grid grid-cols-[minmax(6rem,1fr)_minmax(0,2fr)] items-baseline gap-2 py-3 text-sm">
          <dt className="font-medium">{organizationAiLabels[section]}</dt>
          <dd className="min-w-0 break-words">{provider ? <>{name || provider.providerId}{provider.model ? ` · ${provider.model}` : ""}</> : <Pill tone="gray">未开放</Pill>}</dd>
        </div>;
      })}
    </dl>
    {tts && <SpeechPreferencesForm tts={tts} settings={settings} onReload={reload} onSaved={(speech) => setSettings({ ...settings, speech })}/>}
  </section>;
}

function SpeechPreferencesForm({ tts, settings, onReload, onSaved }: {
  tts: NonNullable<ManagedAiSettings["providers"]["tts"]>; settings: ManagedAiSettings;
  onReload: () => void; onSaved: (value: SpeechPreferences) => void;
}) {
  const voices = organizationVoiceOptions(tts.providerId, tts.model);
  const defaultVoice = voices.find(({ id }) => id === tts.voice)?.name || tts.voice;
  const allowed = { ...settings.speechPermissions,
    voice: settings.speechPermissions.voice && voices.length > 0,
    pitch: settings.speechPermissions.pitch && supportsSpeechPitch(tts.providerId),
  };
  const [voice, setVoice] = useState(settings.speech.voice ?? "");
  const [speed, setSpeed] = useState(settings.speech.speed?.toString() ?? "");
  const [pitch, setPitch] = useState(settings.speech.pitch?.toString() ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [stale, setStale] = useState(false);
  const changes: SpeechPreferences = {};
  if (allowed.voice && voice !== (settings.speech.voice ?? "")) changes.voice = voice || null;
  if (allowed.speed && speed !== (settings.speech.speed?.toString() ?? "")) changes.speed = speed ? Number(speed) : null;
  if (allowed.pitch && pitch !== (settings.speech.pitch?.toString() ?? "")) changes.pitch = pitch ? Number(pitch) : null;
  const canSave = !busy && !stale && Object.keys(changes).length > 0;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!canSave) return;
    setBusy(true);
    setError("");
    setSaved(false);
    try {
      const response = await fetch(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "X-OpenPBL-Role": "teacher" },
        body: JSON.stringify({ ...changes, organization: { id: settings.organization.id, version: settings.organization.version } }),
      });
      const data = await response.json().catch(() => null);
      if (response.status === 409) setStale(true);
      if (!response.ok || !data?.speech) throw new Error(data?.message || "保存语音偏好失败。");
      onSaved(data.speech);
      setVoice(data.speech.voice ?? "");
      setSpeed(data.speech.speed?.toString() ?? "");
      setPitch(data.speech.pitch?.toString() ?? "");
      setSaved(true);
      void useSettingsStore.getState().fetchServerProviders("teacher");
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return Object.values(allowed).some(Boolean) ? <form className="grid gap-3" onSubmit={save}>
    <h4 className="font-semibold">语音偏好</h4>
    <fieldset className="grid gap-3 sm:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]" disabled={busy || stale}>
      {allowed.voice && <label className="grid min-w-0 gap-1.5 text-sm">音色
        <select className="min-h-11 min-w-0 rounded-lg border border-[var(--pbl-border)] bg-white px-3" value={voice} onChange={(event) => { setVoice(event.target.value); setSaved(false); }}>
          <option value="">组织默认{defaultVoice ? ` · ${defaultVoice}` : ""}</option>
          {voices.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>}
      {allowed.speed && <label className="grid min-w-0 gap-1.5 text-sm">语速<TextInput className="min-h-11" type="number" min={0.5} max={2} step="any" placeholder="默认 1 倍" value={speed} onChange={(event) => { setSpeed(event.target.value); setSaved(false); }}/></label>}
      {allowed.pitch && <label className="grid min-w-0 gap-1.5 text-sm">音高（半音）<TextInput className="min-h-11" type="number" min={-12} max={12} step={1} placeholder="默认 0" value={pitch} onChange={(event) => { setPitch(event.target.value); setSaved(false); }}/></label>}
    </fieldset>
    {error && <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="text-sm text-[var(--pbl-danger)]">{error}</p>
      {stale && <button type="button" className="pbl-dialog-secondary min-h-11" onClick={onReload}>重新载入</button>}
    </div>}
    {saved && <p role="status" className="text-sm text-[var(--pbl-success)]">语音偏好已保存。</p>}
    <PrimaryButton className="min-h-11 justify-self-start" type="submit" disabled={!canSave}>{busy ? "正在保存…" : "保存语音偏好"}</PrimaryButton>
  </form> : defaultVoice ? <p className="text-sm text-[var(--pbl-text-muted)]">音色 · {defaultVoice}</p> : null;
}
