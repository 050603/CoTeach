/** Durable, isolated acceptance receipts. These are provider-call accounting
 * and quality gates, never a second production retry or recovery mechanism. */
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { GeneratedSlideContent, SceneOutline } from '../../src/lib/openmaic/types/generation';
import type { NarrationModuleOutput } from '../../src/lib/openmaic/generation/action-binding-types';
import type { ActionCompilationResult } from '../../src/lib/openmaic/generation/action-bindings';

export type AnimationAcceptanceInput = {
  outline: SceneOutline; content: GeneratedSlideContent;
  narration: NarrationModuleOutput; teachingSourceContext: string;
};
export type AnimationAcceptanceCase = {
  id: string; kind: 'math' | 'code' | 'flow' | 'concept'; inputFile: string;
  animationRequired: boolean;
};
export type AnimationAcceptanceManifest = { version: 'animation-first-pass-acceptance-v1'; cases: AnimationAcceptanceCase[] };
export const acceptanceFingerprint = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function ignoredAcceptancePath(value: string): string {
  const resolved = path.resolve(value), root = path.resolve('.openpbl-runtime') + path.sep;
  if (!resolved.startsWith(root)) throw new Error('Acceptance inputs and outputs must stay inside the ignored .openpbl-runtime directory');
  return resolved;
}
export async function readAcceptanceJson<T>(file: string): Promise<T | undefined> {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) as T; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
}
export async function writeAcceptanceJson(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(value, null, 2)); await fs.rename(temporary, file);
}
export function validateAnimationAcceptanceManifest(value: unknown): AnimationAcceptanceManifest {
  const manifest = value as Partial<AnimationAcceptanceManifest> | undefined;
  if (manifest?.version !== 'animation-first-pass-acceptance-v1' || !Array.isArray(manifest.cases) || !manifest.cases.length)
    throw new Error('A versioned, nonempty animation acceptance case manifest is required');
  const ids = new Set<string>();
  for (const fixture of manifest.cases) {
    if (!fixture || typeof fixture.id !== 'string' || !/^[a-zA-Z0-9][\w-]{0,79}$/.test(fixture.id) || ids.has(fixture.id)
      || !['math', 'code', 'flow', 'concept'].includes(fixture.kind) || typeof fixture.inputFile !== 'string'
      || typeof fixture.animationRequired !== 'boolean') throw new Error('Invalid or duplicate animation acceptance case');
    ignoredAcceptancePath(fixture.inputFile); ids.add(fixture.id);
  }
  return manifest as AnimationAcceptanceManifest;
}
export function validateAnimationAcceptanceInput(value: unknown): AnimationAcceptanceInput {
  const input = value as AnimationAcceptanceInput | undefined;
  if (input?.outline?.type !== 'slide' || !input.outline.id || !Array.isArray(input.content?.elements)
    || input.narration?.pageId !== input.outline.id || !Array.isArray(input.narration.segments) || !input.narration.segments.length
    || input.narration.segments.some(segment => !segment?.id || typeof segment.text !== 'string')
    || typeof input.teachingSourceContext !== 'string' || !input.teachingSourceContext.trim())
    throw new Error('Acceptance requires the complete original source, actual slide and immutable saved manuscript');
  return { outline: input.outline, content: input.content, narration: input.narration, teachingSourceContext: input.teachingSourceContext };
}

export type AnimationAcceptancePairIdentity = {
  inputFingerprint: string; modelIdentity: unknown; executionBudget: unknown;
  pairOutputTokens: number; authorRequests: Record<string, string>;
};

/** Read a complete single-author response for a compiler/browser regression.
 * This mode has no model adapter and never creates an attempt reservation. */
export async function readAnimationAcceptanceSavedAuthor(sourceRuntime: string, caseId: string): Promise<{
  input: AnimationAcceptanceInput; inputFingerprint: string; requestFingerprint: string;
  rawResponseFingerprint: string; response: { system: string; prompt: string; text: string; complete: true };
}> {
  if (!/^[a-zA-Z0-9][\w-]{0,79}$/.test(caseId)) throw new Error('Invalid saved acceptance case identity');
  const folder = path.join(ignoredAcceptancePath(sourceRuntime), caseId);
  const pair = await readAcceptanceJson<AnimationAcceptancePairIdentity>(path.join(folder, 'pair-identity.json'));
  const immutable = await readAcceptanceJson<{ inputFingerprint: string; input: AnimationAcceptanceInput }>(path.join(folder, 'immutable-input.json'));
  if (!pair || !immutable || pair.inputFingerprint !== immutable.inputFingerprint || acceptanceFingerprint(immutable.input) !== pair.inputFingerprint)
    throw new Error('Saved compiler replay requires the exact complete immutable input fingerprint');
  const input = validateAnimationAcceptanceInput(immutable.input);
  if (acceptanceFingerprint(input) !== pair.inputFingerprint) throw new Error('Saved compiler replay input normalization changes its identity');
  const directory = path.join(folder, 'teaching-animation-v6');
  const requests = (await fs.readdir(directory)).filter(name => /^request-[a-f0-9]{64}$/.test(name));
  if (requests.length !== 1) throw new Error('Saved compiler replay requires exactly one original author request');
  const requestDirectory = path.join(directory, requests[0]);
  const request = await readAcceptanceJson<{ fingerprint: string; inputFingerprint: string; modelIdentity: unknown;
    system: string; prompt: string; maxOutputTokens: number; isRepair: boolean }>(path.join(requestDirectory, 'request.json'));
  const response = await readAcceptanceJson<{ system: string; prompt: string; text: string; complete: true }>(path.join(requestDirectory, 'response.json'));
  if (!request || request.isRepair !== false || request.inputFingerprint !== pair.inputFingerprint
    || acceptanceFingerprint(request.modelIdentity) !== acceptanceFingerprint(pair.modelIdentity)
    || request.fingerprint !== requests[0].slice('request-'.length)
    || request.fingerprint !== acceptanceFingerprint({ pairIdentity: pair, policy: 'teaching-animation-v6', system: request.system,
      prompt: request.prompt, images: undefined, maxOutputTokens: request.maxOutputTokens })
    || acceptanceFingerprint({ system: request.system, prompt: request.prompt }) !== pair.authorRequests['teaching-animation-v6']
    || response?.complete !== true || typeof response.text !== 'string' || response.system !== request.system || response.prompt !== request.prompt)
    throw new Error('Saved compiler replay refuses a changed request, incomplete/unknown raw response, or identity conflict');
  return { input, inputFingerprint: pair.inputFingerprint, requestFingerprint: request.fingerprint,
    rawResponseFingerprint: acceptanceFingerprint(response), response };
}

/** Candidate-only follow-ups read the adopted v5 result and its exact original
 * request/response receipts. They never copy, rename or modify its paid ledger.
 * A case that never reached v5 remains explicitly unpaired. */
export async function readAnimationAcceptanceBaseline(sourceRuntime: string, caseId: string,
  expected: Pick<AnimationAcceptancePairIdentity, 'inputFingerprint' | 'modelIdentity' | 'executionBudget'> & { baselineAuthorRequest: string }):
Promise<{ sourceRuntime: string; pairIdentity: AnimationAcceptancePairIdentity; adoptedFinal?: ActionCompilationResult;
  measurement?: Record<string, unknown>; missingReason?: string }> {
  const source = ignoredAcceptancePath(sourceRuntime), folder = path.join(source, caseId);
  const identity = await readAcceptanceJson<AnimationAcceptancePairIdentity>(path.join(folder, 'pair-identity.json'));
  if (!identity || identity.inputFingerprint !== expected.inputFingerprint
    || acceptanceFingerprint(identity.modelIdentity) !== acceptanceFingerprint(expected.modelIdentity)
    || acceptanceFingerprint(identity.executionBudget) !== acceptanceFingerprint(expected.executionBudget)
    || identity.authorRequests['teaching-animation-v5'] !== expected.baselineAuthorRequest
    || !Number.isInteger(identity.pairOutputTokens) || identity.pairOutputTokens < 1)
    throw new Error('Read-only baseline identity differs from the complete input, model, thinking, execution budget or exact v5 author request');
  const immutable = await readAcceptanceJson<{ inputFingerprint: string; input: AnimationAcceptanceInput }>(path.join(folder, 'immutable-input.json'));
  if (immutable?.inputFingerprint !== expected.inputFingerprint || acceptanceFingerprint(immutable.input) !== expected.inputFingerprint)
    throw new Error('Read-only baseline immutable input fingerprint differs');
  const directory = path.join(folder, 'teaching-animation-v5');
  const adoptedFinal = await readAcceptanceJson<ActionCompilationResult>(path.join(directory, 'adopted-final.json'));
  if (!adoptedFinal) return { sourceRuntime: source, pairIdentity: identity, missingReason: 'The prior run never saved an adopted v5 final; no v5 request will be purchased' };
  const comparison = await readAcceptanceJson<{ baselineFingerprint: string; measurements: Record<string, Record<string, unknown>> }>(path.join(folder, 'comparison.json'));
  if (comparison?.baselineFingerprint !== acceptanceFingerprint(adoptedFinal) || !Array.isArray(adoptedFinal.actions) || !Array.isArray(adoptedFinal.issues))
    throw new Error('Read-only baseline adopted result lacks its exact comparison fingerprint');
  const measurement = comparison.measurements['teaching-animation-v5'];
  const fingerprints = measurement?.requestFingerprints;
  if (!Array.isArray(fingerprints) || !fingerprints.length) throw new Error('Read-only baseline lacks original request fingerprints');
  for (const [index, fingerprint] of fingerprints.entries()) {
    if (typeof fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(fingerprint)) throw new Error('Invalid read-only baseline request identity');
    const requestDirectory = path.join(directory, `request-${fingerprint}`);
    const request = await readAcceptanceJson<{ fingerprint: string; inputFingerprint: string; modelIdentity: unknown; system: string; prompt: string; maxOutputTokens: number }>(path.join(requestDirectory, 'request.json'));
    const response = await readAcceptanceJson<{ system: string; prompt: string; text: string; complete: boolean }>(path.join(requestDirectory, 'response.json'));
    if (!request || request.fingerprint !== fingerprint || request.inputFingerprint !== expected.inputFingerprint
      || acceptanceFingerprint(request.modelIdentity) !== acceptanceFingerprint(expected.modelIdentity)
      || fingerprint !== acceptanceFingerprint({ pairIdentity: identity, policy: 'teaching-animation-v5', system: request.system, prompt: request.prompt, images: undefined, maxOutputTokens: request.maxOutputTokens })
      || index === 0 && acceptanceFingerprint({ system: request.system, prompt: request.prompt }) !== expected.baselineAuthorRequest
      || response?.complete !== true || typeof response.text !== 'string' || response.system !== request.system || response.prompt !== request.prompt)
      throw new Error('Read-only baseline request or complete raw response fingerprint differs; no new baseline request is allowed');
  }
  return { sourceRuntime: source, pairIdentity: identity, adoptedFinal, measurement };
}

/** Atomically reserve both an attempt identity and a paid-call ceiling before
 * provider I/O. A started/unknown request never becomes another purchase. */
export async function reserveAcceptanceProviderAttempt(runtime: string, requestDirectory: string,
  identity: { fingerprint: string; attempt: number }, maximumProviderAttempts: number): Promise<void> {
  if (!Number.isInteger(maximumProviderAttempts) || maximumProviderAttempts < 1) throw new Error('Explicit positive provider attempt budget required');
  await fs.mkdir(requestDirectory, { recursive: true });
  const receipt = path.join(requestDirectory, `attempt-${identity.attempt}.json`);
  const handle = await fs.open(receipt, 'wx').catch(error => {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('This provider attempt is already started or unknown; refusing a duplicate purchase');
    throw error;
  });
  try { await handle.writeFile(JSON.stringify({ ...identity, reservedAt: Date.now(), providerCallMayHaveStarted: true })); }
  finally { await handle.close(); }
  const reservations = path.join(runtime, 'provider-attempt-budget'); await fs.mkdir(reservations, { recursive: true });
  for (let slot = 1; slot <= maximumProviderAttempts; slot++) {
    try {
      const reservation = await fs.open(path.join(reservations, `${slot}.json`), 'wx');
      try { await reservation.writeFile(JSON.stringify({ ...identity, receipt, at: Date.now() })); }
      finally { await reservation.close(); }
      return;
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  throw new Error('Acceptance provider attempt budget exhausted; no provider call was sent');
}

/** Review is deliberately external to generation. Structural and browser
 * checks alone cannot establish factual or pedagogical noninferiority. */
export type AnimationPairQualityReview = {
  inputFingerprint: string; baselineFingerprint: string; candidateFingerprint: string;
  reviewMethod: 'human-blind-review'; reviewer: string; reviewedAt: string; sourceFactsChecked: boolean; timingChecked: boolean;
  visualEvidenceChecked: boolean; readabilityChecked: boolean;
  absoluteQualityAccepted: boolean; candidateNotWorse: boolean; severeErrors: number;
};
export function animationPairQualityAccepted(review: AnimationPairQualityReview | undefined,
  identity: Pick<AnimationPairQualityReview, 'inputFingerprint' | 'baselineFingerprint' | 'candidateFingerprint'>): boolean {
  return Boolean(review && Object.entries(identity).every(([key, value]) => review[key as keyof typeof identity] === value)
    && review.reviewMethod === 'human-blind-review' && typeof review.reviewer === 'string' && review.reviewer.trim() && Number.isFinite(Date.parse(review.reviewedAt))
    && review.sourceFactsChecked === true && review.timingChecked === true && review.visualEvidenceChecked === true
    && review.readabilityChecked === true && review.absoluteQualityAccepted === true && review.candidateNotWorse === true
    && review.severeErrors === 0);
}
