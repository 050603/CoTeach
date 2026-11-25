import { isServerTTSProviderDisabled } from "@openmaic/lib/server/provider-config";
import { getOrganizationAi, getOrganizationProvider } from "./ai-context";

export function getAvailableOrganizationTTS() {
  const tts = getOrganizationProvider("tts");
  return tts && !isServerTTSProviderDisabled(tts.providerId) ? tts : undefined;
}

export function withOrganizationMediaPermissions<T extends {
  enableInteractiveWhiteboard?: boolean; enableTTS?: boolean; enableImageGeneration?: boolean; enableVideoGeneration?: boolean; enableWebSearch?: boolean;
}>(input: T): T {
  const organization = getOrganizationAi();
  if (!organization) return input;
  return {
    ...input,
    ...(organization.settings.whiteboardAllowed === false ? { enableInteractiveWhiteboard: false } : {}),
    ...(!getAvailableOrganizationTTS() ? { enableTTS: false } : {}),
    ...(!getOrganizationProvider("image") ? { enableImageGeneration: false } : {}),
    ...(!getOrganizationProvider("video") ? { enableVideoGeneration: false } : {}),
    ...(!getOrganizationProvider("web-search") ? { enableWebSearch: false } : {}),
  };
}
