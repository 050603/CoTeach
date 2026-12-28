import path from 'node:path';

export const SPEECH_ALIGNMENT_MODEL = 'Qwen/Qwen3-ForcedAligner-0.6B';
export const SPEECH_ALIGNMENT_MODEL_REVISION = 'c7cbfc2048c462b0d63a45797104fc9db3ad62b7';
export const SPEECH_ALIGNMENT_VERSION = `qwen3-forced-aligner-0.6b:${SPEECH_ALIGNMENT_MODEL_REVISION}:fp32:v1`;

export function resolveSpeechAlignmentCacheDir(
  environment: Record<string, string | undefined> = process.env,
  cwd = process.cwd(),
): string {
  const configured = environment.OPENPBL_SPEECH_ALIGNMENT_CACHE_DIR?.trim();
  return configured
    ? path.resolve(configured)
    : path.join(cwd, '.openpbl-data', 'speech-alignment-cache');
}
