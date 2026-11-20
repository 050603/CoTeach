import { getOrganizationAi, getOrganizationProvider, organizationCapabilityResponse, withOrganizationAiRequest } from "@/lib/organizations/ai-context";
import { NextRequest } from 'next/server';
import { transcribeAudio } from '@openmaic/lib/audio/asr-providers';
import {
  isServerConfiguredProvider,
  resolveASRApiKey,
  resolveASRBaseUrl,
  resolveASRModel,
  initializeServerProviderConfig,
} from '@openmaic/lib/server/provider-config';
import type { ASRProviderId } from '@openmaic/lib/audio/types';
import { createLogger } from '@openmaic/lib/logger';
import { apiError, apiSuccess } from '@openmaic/lib/server/api-response';
import { validateUrlForSSRF } from '@openmaic/lib/server/ssrf-guard';
const log = createLogger('Transcription');

export const maxDuration = 60;

async function handlePost(req: NextRequest) {
  const organizationProvider = getOrganizationProvider("asr");
  if (getOrganizationAi() && !organizationProvider) return organizationCapabilityResponse("asr");
  let resolvedProviderId: string | undefined;
  let resolvedModelId: string | undefined;
  try {
    const formData = await req.formData();
    const audioFile = formData.get('audio') as File;
    const providerId = formData.get('providerId') as ASRProviderId | null;
    const modelId = formData.get('modelId') as string | null;
    const language = formData.get('language') as string | null;
    const apiKey = formData.get('apiKey') as string | null;
    const baseUrl = formData.get('baseUrl') as string | null;

    if (!audioFile) {
      return apiError('MISSING_REQUIRED_FIELD', 400, 'Audio file is required');
    }

    // providerId is required from the client — no server-side store to fall back to
    const effectiveProviderId = (organizationProvider?.providerId || providerId || 'openai-whisper') as ASRProviderId;
    resolvedProviderId = effectiveProviderId;

    // Refresh the shared provider snapshot so changes made from another
    // deployment take effect without restarting this process.
    await initializeServerProviderConfig();

    // Managed providers are admin-owned: ignore any client-sent key/baseUrl.
    const managed = isServerConfiguredProvider('asr', effectiveProviderId);
    const clientBaseUrl = managed ? undefined : baseUrl || undefined;
    if (clientBaseUrl && process.env.NODE_ENV === 'production') {
      const ssrfError = await validateUrlForSSRF(clientBaseUrl);
      if (ssrfError) {
        return apiError('INVALID_URL', 403, ssrfError);
      }
    }

    resolvedModelId = resolveASRModel(effectiveProviderId, modelId || undefined);
    const config = {
      providerId: effectiveProviderId,
      modelId: resolvedModelId,
      language: language || 'auto',
      apiKey: resolveASRApiKey(effectiveProviderId, managed ? undefined : apiKey || undefined),
      baseUrl: resolveASRBaseUrl(effectiveProviderId, clientBaseUrl),
    };

    // Transcribe using the provider system
    const result = await transcribeAudio(config, audioFile);

    return apiSuccess({ text: result.text });
  } catch (error) {
    log.error(
      `Transcription failed [provider=${resolvedProviderId ?? 'unknown'}, model=${resolvedModelId ?? 'default'}]:`,
      error,
    );
    return apiError(
      'TRANSCRIPTION_FAILED',
      500,
      'Transcription failed',
      error instanceof Error ? error.message : 'Unknown error',
    );
  }
}

export const POST = withOrganizationAiRequest(handlePost);
