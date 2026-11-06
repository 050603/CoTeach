import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { animationPairQualityAccepted, reserveAcceptanceProviderAttempt, validateAnimationAcceptanceManifest, ignoredAcceptancePath,
  acceptanceFingerprint as hash, readAnimationAcceptanceBaseline, readAnimationAcceptanceSavedAuthor, writeAcceptanceJson as write,
  type AnimationPairQualityReview } from './animation-first-pass-contract';

it('rejects unlabeled inputs and paths outside ignored acceptance storage', () => {
  expect(() => ignoredAcceptancePath('/tmp/private-source.json')).toThrow();
  expect(() => ignoredAcceptancePath('.openpbl-runtime/../src/provider-response.json')).toThrow();
  const fixture = { id: 'math-1', kind: 'math', inputFile: '.openpbl-runtime/acceptance/input.json', animationRequired: true };
  expect(validateAnimationAcceptanceManifest({ version: 'animation-first-pass-acceptance-v1', cases: [fixture] }).cases).toHaveLength(1);
  expect(() => validateAnimationAcceptanceManifest({ cases: [fixture] })).toThrow();
  expect(() => validateAnimationAcceptanceManifest({ version: 'animation-first-pass-acceptance-v1', cases: [fixture, fixture] })).toThrow();
});

it('replays only one exact complete saved author response and leaves its original attempt ledger unchanged', async () => {
  await mkdir(path.resolve('.openpbl-runtime'), { recursive: true });
  const runtime = await mkdtemp(path.resolve('.openpbl-runtime/animation-compiler-contract-'));
  try {
    const input = { outline: { id: 'page', type: 'slide', title: '条件', description: '原文', order: 0, keyPoints: [] },
      content: { elements: [] }, narration: { pageId: 'page', segments: [{ id: 'speech', pageId: 'page', text: '保持完整条件。', semanticIds: [] }] }, teachingSourceContext: '完整来源与必要条件。' };
    const author = { system: 'saved original author rules', prompt: JSON.stringify({ pageId: 'page', source: input.teachingSourceContext }) };
    const modelIdentity = { model: 'same-model', thinking: 'same-thinking' };
    const pair = { inputFingerprint: hash(input), modelIdentity, executionBudget: { maxDurationMs: 7200000 }, pairOutputTokens: 100000,
      authorRequests: { 'teaching-animation-v6': hash(author) } };
    const fingerprint = hash({ pairIdentity: pair, policy: 'teaching-animation-v6', ...author, images: undefined, maxOutputTokens: 100000 });
    const folder = path.join(runtime, 'math'), request = path.join(folder, 'teaching-animation-v6', `request-${fingerprint}`);
    await write(path.join(folder, 'pair-identity.json'), pair);
    await write(path.join(folder, 'immutable-input.json'), { inputFingerprint: hash(input), input });
    await write(path.join(request, 'request.json'), { fingerprint, inputFingerprint: hash(input), modelIdentity, ...author, maxOutputTokens: 100000, isRepair: false });
    const responseFile = path.join(request, 'response.json');
    const response = { ...author, text: '{"pageId":"page","teachingAnimations":[]}', complete: true };
    await write(responseFile, response);
    const ledgerFile = path.join(request, 'attempt-1.json'); await write(ledgerFile, { fingerprint, providerCallMayHaveStarted: true });
    const originalLedger = await readFile(ledgerFile, 'utf8');
    expect(await readAnimationAcceptanceSavedAuthor(runtime, 'math')).toMatchObject({ input, requestFingerprint: fingerprint,
      rawResponseFingerprint: hash(response), response });
    await write(responseFile, { ...response, complete: false });
    await expect(readAnimationAcceptanceSavedAuthor(runtime, 'math')).rejects.toThrow('incomplete/unknown');
    await write(responseFile, { ...response, prompt: 'changed evidence' });
    await expect(readAnimationAcceptanceSavedAuthor(runtime, 'math')).rejects.toThrow('identity conflict');
    await expect(readAnimationAcceptanceSavedAuthor(runtime, '../another-case')).rejects.toThrow('case identity');
    expect(await readFile(ledgerFile, 'utf8')).toBe(originalLedger);
  } finally { await rm(runtime, { recursive: true, force: true }); }
});

it('reads only an exactly identified adopted baseline, preserves its ledger, and never fills a missing baseline by purchase', async () => {
  await mkdir(path.resolve('.openpbl-runtime'), { recursive: true });
  const runtime = await mkdtemp(path.resolve('.openpbl-runtime/animation-baseline-contract-'));
  try {
    const input = { complete: 'immutable original source/slide/manuscript' };
    const modelIdentity = { model: 'same-model', thinking: 'same-thinking' }, executionBudget = { maxDurationMs: 7200000 };
    const author = { system: 'original v5 system', prompt: 'complete original request' };
    const identity = { inputFingerprint: hash(input), modelIdentity, executionBudget, pairOutputTokens: 101376,
      authorRequests: { 'teaching-animation-v5': hash(author), 'teaching-animation-v6': 'old-candidate-only' } };
    const expected = { inputFingerprint: hash(input), modelIdentity, executionBudget, baselineAuthorRequest: hash(author) };
    const fingerprint = hash({ pairIdentity: identity, policy: 'teaching-animation-v5', ...author, images: undefined, maxOutputTokens: identity.pairOutputTokens });
    const folder = path.join(runtime, 'math'), request = path.join(folder, 'teaching-animation-v5', `request-${fingerprint}`);
    const adopted = { actions: [], issues: [] };
    await write(path.join(folder, 'pair-identity.json'), identity);
    await write(path.join(folder, 'immutable-input.json'), { inputFingerprint: hash(input), input });
    await write(path.join(folder, 'comparison.json'), { baselineFingerprint: hash(adopted), measurements: { 'teaching-animation-v5': { requests: 1, requestFingerprints: [fingerprint] } } });
    const finalFile = path.join(folder, 'teaching-animation-v5/adopted-final.json'); await write(finalFile, adopted);
    await write(path.join(request, 'request.json'), { fingerprint, inputFingerprint: hash(input), modelIdentity, ...author, maxOutputTokens: identity.pairOutputTokens });
    const responseFile = path.join(request, 'response.json'); await write(responseFile, { ...author, text: 'complete raw baseline response', complete: true });
    const ledgerFile = path.join(request, 'attempt-1.json'); await write(ledgerFile, { fingerprint, providerCallMayHaveStarted: true });
    const ledger = await readFile(ledgerFile, 'utf8');
    const result = await readAnimationAcceptanceBaseline(runtime, 'math', expected);
    expect(result.adoptedFinal).toEqual(adopted); expect(result.pairIdentity.pairOutputTokens).toBe(101376);
    expect(await readFile(ledgerFile, 'utf8')).toBe(ledger);
    for (const patch of [{ inputFingerprint: 'different-input' }, { modelIdentity: { ...modelIdentity, thinking: 'lower' } },
      { executionBudget: { maxDurationMs: 1 } }, { baselineAuthorRequest: 'different-prompt' }])
      await expect(readAnimationAcceptanceBaseline(runtime, 'math', { ...expected, ...patch })).rejects.toThrow('identity differs');
    await write(responseFile, { ...author, text: 'partial raw', complete: false });
    await expect(readAnimationAcceptanceBaseline(runtime, 'math', expected)).rejects.toThrow('complete raw response fingerprint differs');
    await write(responseFile, { ...author, text: 'complete raw baseline response', complete: true });
    await write(finalFile, { ...adopted, tampered: true });
    await expect(readAnimationAcceptanceBaseline(runtime, 'math', expected)).rejects.toThrow('comparison fingerprint');
    await rm(finalFile);
    expect(await readAnimationAcceptanceBaseline(runtime, 'math', expected)).toMatchObject({ missingReason: expect.stringContaining('no v5 request will be purchased') });
    expect(await readFile(ledgerFile, 'utf8')).toBe(ledger);
  } finally { await rm(runtime, { recursive: true, force: true }); }
});

it('reserves at most the explicit paid attempt budget across concurrent callers and never repeats an unknown request', async () => {
  const runtime = await mkdtemp(path.join(tmpdir(), 'animation-paid-ledger-'));
  try {
    const attempts = await Promise.allSettled(Array.from({ length: 8 }, (_, index) => reserveAcceptanceProviderAttempt(runtime,
      path.join(runtime, `request-${index}`), { fingerprint: `request-${index}`, attempt: 1 }, 3)));
    expect(attempts.filter(result => result.status === 'fulfilled')).toHaveLength(3);
    const first = JSON.parse(await readFile(path.join(runtime, 'provider-attempt-budget/1.json'), 'utf8')) as { receipt: string; fingerprint: string };
    await expect(reserveAcceptanceProviderAttempt(runtime, path.dirname(first.receipt), { fingerprint: first.fingerprint, attempt: 1 }, 20)).rejects.toThrow('already started or unknown');
    await expect(reserveAcceptanceProviderAttempt(runtime, path.join(runtime, 'disabled'), { fingerprint: 'disabled', attempt: 1 }, 0)).rejects.toThrow();
  } finally { await rm(runtime, { recursive: true, force: true }); }
});

it('requires identity-bound source, timing, visual and readability review in addition to structural success', () => {
  const identity = { inputFingerprint: 'input', baselineFingerprint: 'old-final', candidateFingerprint: 'new-first' };
  const review: AnimationPairQualityReview = { ...identity, reviewMethod: 'human-blind-review', reviewer: 'Independent reviewer', reviewedAt: '2026-11-05T10:00:00Z',
    sourceFactsChecked: true, timingChecked: true, visualEvidenceChecked: true, readabilityChecked: true,
    absoluteQualityAccepted: true, candidateNotWorse: true, severeErrors: 0 };
  expect(animationPairQualityAccepted(undefined, identity)).toBe(false);
  expect(animationPairQualityAccepted(review, identity)).toBe(true);
  for (const patch of [{ severeErrors: 1 }, { candidateNotWorse: false }, { absoluteQualityAccepted: false }, { timingChecked: false },
    { sourceFactsChecked: false }, { visualEvidenceChecked: false }, { readabilityChecked: false }, { candidateFingerprint: 'another-draft' },
    { reviewer: '' }, { reviewedAt: 'unknown' }]) expect(animationPairQualityAccepted({ ...review, ...patch }, identity)).toBe(false);
});
