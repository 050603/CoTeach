import { authenticateRequest, requireSameOrigin } from "@/lib/auth/request-guards";
import { z } from "zod";
import { speechPreferencesSchema, supportsSpeechPitch, type ManagedAiSettings } from "@/lib/organizations/ai-policy";
import { organizationVoiceOptions } from "@/lib/organizations/provider-options";
import {
  getOrganizationAi, getOrganizationProvider, OrganizationAiError, saveOrganizationSpeech, withOrganizationAiRequest,
} from "@/lib/organizations/ai-context";
import { getAvailableOrganizationTTS } from "@/lib/organizations/media-policy";
import { ensureServerProviderConfigInitialized } from "@openmaic/lib/server/provider-config";

const headers = { "Cache-Control": "private, no-store" };
const speechUpdateSchema = speechPreferencesSchema.extend({
  organization: z.object({ id: z.uuid(), version: z.number().int().positive() }).optional(),
});

export const GET = withOrganizationAiRequest(async (request: Request) => {
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  const scope = getOrganizationAi();
  if (!scope) return Response.json({ settings: null }, { headers });
  if (getOrganizationProvider("tts")) await ensureServerProviderConfigInitialized();
  const tts = getAvailableOrganizationTTS();
  const { id, name, version } = scope.organization;
  const settings: ManagedAiSettings = {
    organization: { id, name, version },
    providers: Object.fromEntries(Object.entries(scope.settings.providers).flatMap(([section, entry]) =>
      entry.enabled && (section !== "tts" || tts) ? [[section, { providerId: entry.providerId, model: entry.model, voice: entry.voice }]] : [],
    )),
    speechPermissions: scope.settings.speechPermissions,
    speech: tts ? scope.speech : {},
  };
  return Response.json({ settings }, { headers });
}, "teacher");

export const PATCH = withOrganizationAiRequest(async (request: Request) => {
  const csrf = requireSameOrigin(request);
  if (csrf) return csrf;
  const auth = await authenticateRequest(request, "teacher");
  if ("response" in auth) return auth.response;
  const parsed = speechUpdateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ message: "请检查语音偏好。" }, { status: 400, headers });
  try {
    const scope = getOrganizationAi();
    const { organization, ...changes } = parsed.data;
    if (organization && (scope?.organization.id !== organization.id || scope.organization.version !== organization.version)) {
      throw new OrganizationAiError(409, "组织设置已变更，请重新载入。");
    }
    if (getOrganizationProvider("tts")) await ensureServerProviderConfigInitialized();
    const tts = getAvailableOrganizationTTS();
    if (!scope || !tts) throw new OrganizationAiError(403, "组织未开放语音合成。");
    const allowed = { ...scope.settings.speechPermissions, pitch: scope.settings.speechPermissions.pitch && supportsSpeechPitch(tts.providerId) };
    if ((Object.keys(changes) as Array<keyof typeof allowed>).some((key) => !allowed[key])) {
      throw new OrganizationAiError(403, "组织未开放该语音设置。");
    }
    if (changes.voice && !organizationVoiceOptions(tts.providerId, tts.model).some(({ id }) => id === changes.voice)) {
      throw new OrganizationAiError(400, "该音色与组织采用的语音模型不兼容。");
    }
    const speech = await saveOrganizationSpeech(changes);
    return Response.json({ speech }, { headers });
  } catch (error) {
    if (error instanceof OrganizationAiError) return Response.json({ message: error.message }, { status: error.status, headers });
    console.error("[organization-speech]", error);
    return Response.json({ message: "语音偏好暂时无法保存。" }, { status: 503, headers });
  }
}, "teacher");
