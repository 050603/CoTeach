import { fingerprintGenerationValue } from '@/lib/course-generation/page-checkpoints';

type SpokenSectionRequestIdentity = { authoringPolicy: string; system: string; prompt: string };

/** JSONB may reorder nested object properties between authoring and resume.
 * Arrays and every prompt value remain part of the immutable request identity. */
export function spokenSectionRequestFingerprint(request: SpokenSectionRequestIdentity, model: string | undefined): string {
  return fingerprintGenerationValue({ policy: request.authoringPolicy, model,
    system: request.system, prompt: JSON.parse(request.prompt) });
}

/** Old receipts hashed the JSON text. Recognize only exact old hashes: the
 * current serialization and the original lecture-budget factory key order. */
export function compatibleSpokenSectionRequestFingerprints(request: SpokenSectionRequestIdentity,
  model: string | undefined): string[] {
  const legacyHash = (prompt: string) => fingerprintGenerationValue({ policy: request.authoringPolicy,
    model, system: request.system, prompt });
  const fingerprints = [spokenSectionRequestFingerprint(request, model), legacyHash(request.prompt)];
  const parsed = JSON.parse(request.prompt) as Record<string, unknown>;
  const budget = parsed.classroomTimeBudget;
  if (budget && typeof budget === 'object' && !Array.isArray(budget)) {
    const value = budget as Record<string, unknown>;
    const originalKeys = ['policyVersion', 'contentRatio', 'totalDurationSec', 'contentDurationSec',
      'studentReserveDurationSec'];
    parsed.classroomTimeBudget = Object.fromEntries([
      ...originalKeys.filter((key) => Object.hasOwn(value, key)).map((key) => [key, value[key]]),
      ...Object.entries(value).filter(([key]) => !originalKeys.includes(key)),
    ]);
    fingerprints.push(legacyHash(JSON.stringify(parsed)));
  }
  return [...new Set(fingerprints)];
}
