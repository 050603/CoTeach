import type { AiConfigTransfer } from "@/lib/teacher/ai-config-transfer";
import { organizationAiSections, type OrganizationAiSection, type StoredOrganizationProvider } from "./ai-policy";
import { organizationConnectionModel, organizationProviderOptions, organizationVoiceOptions } from "./provider-options";

export type OrganizationProviderImport = {
  section: OrganizationAiSection;
  provider: Omit<StoredOrganizationProvider, "encryptedKey"> & { apiKey: string };
};

/** Organization policy selects one connection per service, in the same priority order as the platform. */
export function planOrganizationProviderImport(configuration: AiConfigTransfer): OrganizationProviderImport[] {
  return organizationAiSections.flatMap((section) => {
    const options = organizationProviderOptions[section];
    const [item] = configuration.providers
      .filter((item) => item.section === section && options.some(({ id }) => id === item.providerId))
      .sort(({ entry: a }, { entry: b }) =>
        Number(a.enabled === false) - Number(b.enabled === false)
        || (a.priority ?? Number.MAX_SAFE_INTEGER) - (b.priority ?? Number.MAX_SAFE_INTEGER)
        || Number(Boolean(b.defaultModel)) - Number(Boolean(a.defaultModel)));
    if (!item) return [];
    const { providerId, entry } = item;
    const option = options.find(({ id }) => id === providerId);
    const scenario = section === "tts" ? entry.scenarioConfigs?.["realtime-interaction"] : undefined;
    const model = option?.defaultModel === "" ? "" : entry.defaultModel || entry.models?.[0] || scenario?.modelId || option?.defaultModel || "";
    const candidateVoice = entry.defaultVoice || (scenario?.modelId === model ? scenario?.voiceId : undefined);
    const voices = section === "tts" ? organizationVoiceOptions(providerId, model) : [];
    const voice = candidateVoice && (providerId !== "qwen-tts" || voices.some(({ id }) => id === candidateVoice)) ? candidateVoice : undefined;
    return [{ section, provider: { providerId, apiKey: entry.apiKey, baseUrl: entry.baseUrl ?? "", enabled: entry.enabled !== false,
      model: organizationConnectionModel(section, providerId, model, entry.baseUrl),
      ...(section === "tts" && voice ? { voice } : {}),
    } }];
  });
}
