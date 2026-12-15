import fs from 'node:fs/promises';
import { Socket } from 'node:net';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { TeachingBlueprintInput } from '../../src/lib/course-design/teaching-blueprint';
import type { TeachingBlueprintSection } from '../../src/lib/session/types';
import { archiveDirectory, fileDigest, freezeRecipe, hex, readBundle, registerRecipe, verifiedFile } from '../../scripts/lib/frozen-course-input';
import { buildFrozenSpokenRequest, courseReplayControls, frozenWireIdentity, replayBundle, sourceFigureKeys, withoutCourseNetwork, type Outcome, type TrialCase } from '../../scripts/lib/frozen-course-replay';
import { prepareBlindReviews, previousLessonMarkup, scoreReviews, teachingQualityGate } from '../../scripts/lib/frozen-course-review';

let dir = '';
beforeEach(async () => { dir = await archiveDirectory('.openpbl-runtime/frozen-course-tests', 'case'); });
afterEach(async () => { await fs.rm(dir, { recursive: true, force: true }); });
const write = (file: string, value: unknown) => fs.writeFile(file, JSON.stringify(value));
const read = async (file: string) => JSON.parse(await fs.readFile(file, 'utf8'));

it('pins enrollment before creation, keeps missing arms in the denominator, and detects changed bytes', async () => {
  await write(path.join(dir, 'input.json'), { source: 'same' });
  const arm = { policy: 'original', files: { sectionInput: 'input.json', configuration: 'input.json', response: 'raw.json', contentInput: 'plan.json', classroom: 'lesson.json' } };
  const recipe = path.join(dir, 'recipe.json');
  await write(recipe, { version: 1, cases: [{ id: 'first', purpose: 'holdout', courseGroup: 'c1', source: 's1', arms: { baseline: arm, candidate: arm } },
    { id: 'other', arms: {} }] });
  const registration = path.join(await registerRecipe(recipe, dir), 'registration.json');
  const bundleDir = await freezeRecipe(registration, dir);
  const bundle = await readBundle(bundleDir);
  expect(bundle.registrationKind).toBe('registered');
  const baseline = bundle.cases[0].arms.baseline!;
  expect(baseline.missing).toContain('response');
  const first = await withoutCourseNetwork(() => replayBundle(bundleDir, dir));
  const second = await withoutCourseNetwork(() => replayBundle(bundleDir, dir));
  expect(first.destination).not.toBe(second.destination);
  expect(first.manifest).toMatchObject({ requestedCases: 2, expectedArms: 4, failedOrMissingDeclaredArms: 2, replayedArms: 0, pairedCases: 0, providerCalls: 0 });
  await write(path.join(dir, 'input.json'), { source: 'changed' });
  const changed = await readBundle(await freezeRecipe(registration, dir));
  expect(changed.cases[0].arms.baseline?.missing).toContain('预登记文件身份已变化 sectionInput');
  const blob = await verifiedFile(bundleDir, baseline.files.sectionInput);
  await fs.writeFile(blob, 'tampered');
  await expect(verifiedFile(bundleDir, baseline.files.sectionInput)).rejects.toThrow('校验失败');
  await write(path.join(dir, 'raw.json'), { complete: true });
  await expect(registerRecipe(recipe, dir)).rejects.toThrow('候选产物已经存在');
});

it('rejects provider fetch and database sockets before I/O, including after missing frozen evidence', async () => {
  const original = globalThis.fetch;
  await expect(withoutCourseNetwork(async () => {
    expect(() => fetch('https://unused.invalid')).toThrow('禁止');
    expect(() => new Socket().connect(1, '127.0.0.1')).toThrow('禁止');
  })).rejects.toThrow('已拦截');
  expect(globalThis.fetch).toBe(original);
});
it('captures content-addressed assets from the declared post-generation manifest without changing the enrollment', async () => {
  const recipe = path.join(dir, 'recipe.json');
  await write(path.join(dir, 'source.json'), { original: 'same' });
  const arm = { policy: 'policy', files: { sectionInput: 'source.json', configuration: 'source.json', contentInput: 'plan.json',
    response: 'raw.json', classroom: 'classroom.json', mediaInventory: 'generated.json', sourceSnapshot: 'source.json' } };
  await write(recipe, { version: 1, cases: [{ id: 'held', source: 'resource-pack', courseGroup: 'one', purpose: 'holdout', arms: { candidate: arm } }] });
  const record = path.join(await registerRecipe(recipe, dir), 'registration.json');
  const before = await fileDigest(record);
  await fs.writeFile(path.join(dir, 'original.wav'), Buffer.from([17, 18, 19]));
  await write(path.join(dir, 'generated.json'), { '/api/audio/original': 'original.wav' });
  const bundleDir = await freezeRecipe(record, dir), saved = (await readBundle(bundleDir)).cases[0].arms.candidate!;
  const audio = await verifiedFile(bundleDir, saved.media['/api/audio/original'].ref);
  expect([...await fs.readFile(audio)]).toEqual([17, 18, 19]);
  expect(await fileDigest(record)).toBe(before);
});
it('rejects a timing sidecar bound to another enrollment even when the older enrolled recipe omitted this file role', async () => {
  const input = { speechTiming: { providerId:'qwen-tts', modelId:'m', voiceId:'v', language:'zh-CN' } };
  await write(path.join(dir,'source.json'), input);
  const arm = { policy:'same', files:{sectionInput:'source.json',configuration:'source.json',contentInput:'content.json',response:'raw.json',classroom:'class.json'} };
  const recipe = path.join(dir,'recipe.json'); await write(recipe,{version:1,cases:[{id:'test',arms:{baseline:arm}}]});
  const enrolled = await registerRecipe(recipe,dir);
  await write(path.join(dir,'speech-calibration-receipt.json'),{schemaVersion:1,source:'server-provider-config:resolveTTSTimingCalibration',reference:{registrationDigest:'another'}});
  await write(path.join(dir,'planned-request.json'),{system:'system',prompt:'{}',requestFingerprint:'request'});
  const candidate = await freezeRecipe(path.join(enrolled,'registration.json'),dir), bundle=await readBundle(candidate);
  const frozen=bundle.cases[0].arms.baseline!;
  expect(frozen.files.speechCalibration).toBeDefined(); expect(frozen.files.plannedRequest).toBeDefined();
  await expect(buildFrozenSpokenRequest(candidate,frozen,await read(path.join(dir,'source.json')),[],bundle.registrationDigest)).rejects.toThrow('语速校准与原登记');
});

it('varies only the registered policy; course sources, prior teaching, budgets and media identity remain matched controls', () => {
  const source = { sourceContext: 'adopted original', generationModelFingerprint: 'old' } as TeachingBlueprintInput;
  const prior = [{ id: 'previous', units: [{ explanationNodes: [{ id: 'spoken', content: 'taught earlier' }] }] }] as TeachingBlueprintSection[];
  const config = { modelIdentity: { model: 'fixed', thinking: null }, outputBudget: 12000, executionBudget: { attempts: 1 } };
  const hash = (input: TeachingBlueprintInput, previous = prior, content = {}, configuration = config, media = {}) =>
    courseReplayControls(input, previous, content, configuration, media, 'priorTeachingEvidencePolicy');
  const candidate: TeachingBlueprintInput = { ...source, generationModelFingerprint: 'new', priorTeachingEvidencePolicy: 'direct-spoken-prerequisites-v1' };
  expect(hash(source)).toBe(hash(candidate, prior, { sceneOutlines: ['new candidate output'] }));
  expect(hash(source)).not.toBe(hash(candidate, []));
  expect(hash(source)).not.toBe(hash({ ...candidate, sourceContext: 'revised' }));
  expect(hash(source)).not.toBe(hash(candidate, prior, {}, { ...config, outputBudget: 900 }));
  expect(hash(source)).not.toBe(hash(candidate, prior, {}, config, { figure: 'new original bytes' }));
});

function caseResult(id: string): TrialCase {
  const result = (arm: string): Outcome => ({ status: 'replayed', problems: [], controls: 'input-' + id, technicalPassed: true,
    authoringPolicy: 'same-author', priorTeachingExposure: arm === 'b' ? 'off' : 'sent',
    requestFingerprint: id + '-' + arm, artifact: id + '-' + arm, budgetsRecorded: true, sourceRevisionRecorded: true, questions: 1,
    sourceGroup: Number(id) % 2 ? 'co-prep' : 'resource-pack', wireEvidence: 'provider-response', callId: id + arm });
  return { id, source: Number(id) % 2 ? 'co-prep' : 'resource-pack', courseGroup: 'course-' + id,
    purpose: 'holdout', variedPolicyField: 'priorTeachingEvidencePolicy', paired: true, arms: { baseline: result('b'), candidate: result('c') } };
}
it('matches adopted or explicitly registered original figure bytes even when the blueprint contains only IDs', () => {
  const source = { sectionPlans: [{ knowledgePointIds: ['k1'] }], textbookFigures: [
    { resourceId: 'r1', figureId: 'one', required: true, relation: 'direct', knowledgePointIds: ['k1'] },
    { resourceId: 'r2', figureId: 'two', required: false, relation: 'candidate', knowledgePointIds: ['k2'] },
    { resourceId: 'r3', figureId: 'three', required: false, relation: 'candidate', knowledgePointIds: ['k2'] },
  ] };
  const section = { pages: [{ resourceId: 'r3' }] };
  expect([...sourceFigureKeys(source, 0, section, ['figure:original'])]).toEqual(['figure:original', 'figure:one', 'figure:three']);
});
it('distinguishes reconstructed input from a complete transport receipt and rejects mismatched sent content', () => {
  const expected = { requestFingerprint: 'request', modelFingerprint: 'model', system: 'system', prompt: 'prompt', response: 'response' };
  expect(frozenWireIdentity({ complete: true, system: 'system', prompt: 'prompt', text: 'response' }, undefined, expected)).toBeUndefined();
  const receipt = { origin: 'course-generation-ai-call:onResponse', callId: 'call', requestFingerprint: 'request', modelFingerprint: 'model',
    systemSha256: hex('system'), promptSha256: hex('prompt'), responseSha256: hex('response') };
  expect(frozenWireIdentity({}, receipt, expected)).toBe('call');
  expect(() => frozenWireIdentity({}, { ...receipt, systemSha256: hex('different') }, expected)).toThrow('指纹不匹配');
});
it('shows both blind reviewers the same earlier spoken paragraphs in teaching-page order, independently of the candidate selection', () => {
  const previous = [{ title: '前节', contentMode: 'spoken', pages: [{title:'原页一',introducesNodeIds:['n2']},{title:'原页二',introducesNodeIds:['n1']}],
    units:[{explanationNodes:[{id:'n1',content:'后说'},{id:'n2',content:'先说'},{id:'n3',content:'未绑定稿'}]}] }] as TeachingBlueprintSection[];
  const html = previousLessonMarkup(previous);
  expect(html.indexOf('先说')).toBeLessThan(html.indexOf('后说'));
  expect(html).not.toContain('未绑定稿'); expect(html).not.toContain('priorTeachingEvidence');
  expect(previousLessonMarkup([])).toContain('没有前序小节');
  previous[0].pages[1].introducesNodeIds = ['n1', 'n1', 'n2'];
  const ambiguous = previousLessonMarkup(previous);
  expect(ambiguous).toContain('无法核对'); expect(ambiguous).not.toContain('先说');
  expect(ambiguous.split('后说')).toHaveLength(2);
});
const grade = (score: number) => ({ scores: { sourceFacts: 4, explanation: 4, transitions: 4, readability: 4, priorTeaching: score, overallTeachability: 4 },
  absoluteAccepted: true, timingChecked: true, severeErrors: 0, factualErrors: 0, omittedConditions: 0, untaughtCriticalQuestions: 0, revisionMinutes: 3, evidence: '第2页第1段交代了原定义的条件' });
const rating = (reviewer: string, score: number) => ({ reviewer, discipline: '数学', reviewedAt: new Date().toISOString(), case: '', receipt: '',
  A: grade(3), B: grade(score), preference: 'B' as const });
it('counterbalances private A/B keys, requires two independent complete responses, and verifies the works reviewed', async () => {
  const c = caseResult('1');
  for (const name of ['baseline', 'candidate'] as const) {
    const packet = path.join(dir, 'private', c.id, name, 'lesson'); await fs.mkdir(packet, { recursive: true });
    const file = path.join(packet, 'index.html'); await fs.writeFile(file, 'work for ' + name);
    c.arms[name].artifact = hex(JSON.stringify([['index.html', await fileDigest(file)]]));
  }
  await prepareBlindReviews(dir, [c]);
  await write(path.join(dir, 'invocation.json'), { cases: [c], registration: 'registered', registrationDigest: 'test',
    reviewKeyDigest: await fileDigest(path.join(dir, 'private/review-key.json')) });
  await fs.writeFile(path.join(dir, 'invocation.sha256'), await fileDigest(path.join(dir, 'invocation.json')));
  const keys = await read(path.join(dir, 'private/review-key.json'));
  expect(keys[0].A).not.toBe(keys[1].A);
  for (const key of keys) {
    const folder = path.join(dir, 'review', key.audience, key.case);
    const template = await read(path.join(folder, 'rating.template.json'));
    expect(template).not.toHaveProperty('candidate');
    await write(path.join(folder, 'rating.json'), { ...template, ...rating(key.audience, 4), case: key.case, receipt: key.receipt, preference: 'tie' });
  }
  expect((await scoreReviews(dir, dir)).report).toMatchObject({ reviewedCases: 1, teachingGate: { passed: false } });
  await fs.writeFile(path.join(dir, 'review/reviewer-1/C001/A/index.html'), 'changed');
  expect((await scoreReviews(dir, dir)).report.reviewedCases).toBe(0);
});

it('gates only held-out course-level paired evidence and excludes retrospective, duplicate, critical or missing results', () => {
  const cases = ['1','2','3','4'].map(caseResult);
  const results = cases.map(item => ({ case: item.id, reviewed: true, paired: true, accepted: true, problems: [],
    reviews: ['teacher-1','teacher-2'].map(reviewer => ({ reviewer, accepted: true, candidateLabel: 'B' as const, comparison: rating(reviewer, item.id === '4' ? 2 : 4) })) }));
  expect(teachingQualityGate('registered', cases, results)).toMatchObject({ passed: true, wins: 3, losses: 1, courses: 4, sources: 2, evaluatedRatings: 8, evaluatedCourses: 4, overallDelta: 0 });
  expect(teachingQualityGate('registered', cases, [])).toMatchObject({ passed: false, evaluatedRatings: 0, evaluatedCourses: 0, criticalObservations: null });
  expect(teachingQualityGate('retrospective', cases, results).passed).toBe(false);
  expect(teachingQualityGate('registered', cases, results.slice(1)).passed).toBe(false);
  cases[0].arms.candidate.priorTeachingExposure = 'enabled-without-evidence';
  expect(teachingQualityGate('registered', cases, results).passed).toBe(false);
  cases[0].arms.candidate.priorTeachingExposure = 'sent';
  cases[3].arms = cases[0].arms;
  expect(teachingQualityGate('registered', cases, results).passed).toBe(false);
  cases[3] = caseResult('4'); results[1].reviews[0].comparison.B.omittedConditions = 1;
  expect(teachingQualityGate('registered', cases, results)).toMatchObject({ passed: false, criticalObservations: { omittedConditions: 1 } });
});
