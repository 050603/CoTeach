import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { Socket } from 'node:net';
import { isDeepStrictEqual, promisify } from 'node:util';
import type { TeachingBlueprintInput } from '../../src/lib/course-design/teaching-blueprint';
import type { TeachingBlueprintSection } from '../../src/lib/session/types';
import type { Scene } from '../../src/lib/openmaic/types/stage';
import { fingerprintGenerationValue } from '../../src/lib/course-generation/page-checkpoints';
import { getSpeechPause } from '../../src/lib/openmaic/utils/speech-pause';
import { PRIOR_TEACHING_EVIDENCE_POLICY } from '../../src/lib/course-design/prior-teaching-evidence';
import { writeAcceptanceJson } from '../../tests/course-generation-acceptance/animation-first-pass-contract';
import { archiveDirectory, arms, fileDigest, hex, json, readBundle, verifiedFile, type ArmName, type CaseMetadata, type FrozenArm, type PolicyField } from './frozen-course-input';
import { prepareBlindReviews, writeLessonPreview } from './frozen-course-review';

const execute = promisify(execFile);
type RecordValue = Record<string, unknown>;
const object = (value: unknown): RecordValue => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {};
type Evidence = { path: string; type: string; extension: string; sha256: string };
export type Outcome = { status: 'missing' | 'invalid' | 'replayed'; problems: string[]; controls?: string;
  authoringPolicy?: string; priorTeachingExposure?: 'off' | 'enabled-without-evidence' | 'sent';
  speechCalibration?: string; speechCalibrationRequired?: boolean;
  budgetsRecorded?: boolean; sourceRevisionRecorded?: boolean; sourceGroup?: string; wireEvidence?: 'provider-response' | 'reconstructed-only'; callId?: string;
  artifact?: string; requestFingerprint?: string; renderFingerprint?: string; technicalPassed?: boolean; sections?: number; slides?: number;
  questions?: number; spokenSegments?: number; animationFrames?: number; media?: number; stageResponses?: number };
export type TrialCase = CaseMetadata & { id: string; arms: Record<ArmName, Outcome>; paired: boolean; variedPolicyField?: PolicyField; reason?: string };

let networkGuard: { fetch: typeof globalThis.fetch; connect: typeof Socket.prototype.connect; users: number; attempts: number } | undefined;
/** Standalone CLI process only. Fail even when a lower-level caller swallows
 * its blocked network attempt. Overlapping readers keep the guard installed. */
export async function withoutCourseNetwork<T>(run: () => Promise<T>) {
  if (!networkGuard) {
    networkGuard = { fetch: globalThis.fetch, connect: Socket.prototype.connect, users: 0, attempts: 0 };
    const deny = () => { networkGuard!.attempts++; throw new Error('冻结回放禁止网络与供应商访问'); };
    globalThis.fetch = deny; Socket.prototype.connect = deny;
  }
  const guard = networkGuard, before = guard.attempts; guard.users++;
  try {
    const result = await run();
    if (guard.attempts !== before) throw new Error('冻结回放已拦截网络访问，本次验收无效');
    return result;
  } finally {
    if (--guard.users === 0) { globalThis.fetch = guard.fetch; Socket.prototype.connect = guard.connect; networkGuard = undefined; }
  }
}

const mediaTypes: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.gif': 'image/gif', '.webp': 'image/webp', '.avif': 'image/avif', '.wav': 'audio/wav', '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.mp4': 'video/mp4', '.webm': 'video/webm', '.pdf': 'application/pdf' };
function mediaReferences(value: unknown, output = new Set<string>()): Set<string> {
  if (Array.isArray(value)) { for (const entry of value) mediaReferences(entry, output); }
  else if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      if (typeof entry === 'string' && /^(src|audioUrl|imageUrl|videoUrl|poster|posterUrl|thumbnailUrl)$/i.test(key)
        && entry.trim() && !entry.startsWith('data:')) output.add(entry);
      else if (typeof entry === 'object') mediaReferences(entry, output);
    }
  }
  return output;
}

/** Blueprint figures often hold IDs only. An adopted original is still an
 * input even when the resulting slide refers to a different public URL. */
export function sourceFigureKeys(input: { sectionPlans?: readonly { knowledgePointIds: readonly string[] }[]; textbookFigures?: readonly {
  figureId: string; resourceId: string; knowledgePointIds: readonly string[]; required: boolean; relation: string }[] },
index: number, section: unknown, listed: string[]) {
  const result = new Set(listed.filter(key => key.startsWith('figure:')));
  const points = new Set(input.sectionPlans?.[index]?.knowledgePointIds);
  const sectionValues = new Set<string>();
  const indexValues = (value: unknown) => {
    if (typeof value === 'string') sectionValues.add(value);
    else if (value && typeof value === 'object') Object.values(value).forEach(indexValues);
  };
  indexValues(section);
  for (const figure of input.textbookFigures ?? []) {
    const applies = !figure.knowledgePointIds.length || figure.knowledgePointIds.some(id => points.has(id));
    if (applies && (figure.required || figure.relation === 'direct') || sectionValues.has(figure.resourceId) || sectionValues.has(figure.figureId)) result.add('figure:' + figure.figureId);
  }
  return result;
}

export function courseReplayControls(input: TeachingBlueprintInput, prior: TeachingBlueprintSection[], content: RecordValue,
  config: RecordValue, sourceMedia: Record<string, string>, variedPolicyField?: PolicyField) {
  const modes = Object.fromEntries(Object.entries(content).filter(([key]) => /^(enable|agentMode$|assessmentMode$|requirement$|teachingSourceContext$|knowledgePoints$|teachingConstraints$)/.test(key)));
  const common: RecordValue = { ...input };
  if (variedPolicyField) delete common[variedPolicyField];
  // Each response is checked separately against its own raw request, including
  // its derived model/policy fingerprint. Compare the actual model settings here.
  delete common.generationModelFingerprint;
  return fingerprintGenerationValue({ input: common, previous: prior, model: config.modelIdentity, modes,
    executionBudget: config.executionBudget, outputBudget: config.outputBudget, outputBudgetPolicy: config.outputBudgetPolicy,
    sourceSelection: config.sourceSelection, mediaSettings: config.mediaSettings, sourceMedia });
}

export function frozenWireIdentity(raw: RecordValue, captured: unknown, expected: {
  requestFingerprint: string; modelFingerprint: string; system: string; prompt: string; response: string;
}): string | undefined {
  if (captured !== undefined) {
    const receipt = object(captured);
    if (receipt.origin !== 'course-generation-ai-call:onResponse' || typeof receipt.callId !== 'string' || !receipt.callId.trim()
      || receipt.requestFingerprint !== expected.requestFingerprint || receipt.modelFingerprint !== expected.modelFingerprint
      || receipt.systemSha256 !== hex(expected.system) || receipt.promptSha256 !== hex(expected.prompt) || receipt.responseSha256 !== hex(expected.response)) {
      throw new Error('实际发送正文或供应商响应回执的指纹不匹配');
    }
    return receipt.callId;
  }
  // Older records often retained the logical fingerprint and character counts
  // only. Rebuilding that request can validate compilation, never wire identity.
  if (typeof raw.callId === 'string' && raw.callId.trim() && typeof raw.source === 'string' && raw.complete === true
    && raw.system === expected.system && raw.prompt === expected.prompt && (raw.text ?? raw.rawResponse) === expected.response) return raw.callId;
  return undefined;
}

export async function buildFrozenSpokenRequest(dir: string, arm: FrozenArm, input: TeachingBlueprintInput, previous: TeachingBlueprintSection[], registrationDigest?: string) {
  const read = async (key: keyof FrozenArm['files']) => json(await verifiedFile(dir, arm.files[key]));
  let speechCalibration: string | undefined, plan: RecordValue | undefined;
  if (arm.files.speechCalibration) {
    const receipt = object(await read('speechCalibration')), reference = object(receipt.reference);
    plan = object(await read('plannedRequest'));
    const selection = { ...input.speechTiming, speed: 1 };
    if (receipt.schemaVersion !== 1 || receipt.source !== 'server-provider-config:resolveTTSTimingCalibration'
      || reference.registrationDigest !== registrationDigest || reference.sectionInputSha256 !== arm.files.sectionInput?.sha256
      || typeof plan.prompt !== 'string' || typeof plan.requestFingerprint !== 'string' || reference.plannedPromptSha256 !== hex(plan.prompt)
      || reference.requestFingerprint !== plan.requestFingerprint || !isDeepStrictEqual(receipt.selection, selection)
      || receipt.calibration === undefined || !receipt.profile || receipt.calibrationSha256 !== hex(JSON.stringify(receipt.calibration))
      || receipt.profileSha256 !== hex(JSON.stringify(receipt.profile))) throw new Error('语速校准与原登记、选声或请求不匹配');
    const { registerTtsVoiceTimingCalibration, getTtsTimingProfile } = await import('../../src/lib/openmaic/audio/tts-timing');
    if (receipt.calibration) registerTtsVoiceTimingCalibration(receipt.calibration as Parameters<typeof registerTtsVoiceTimingCalibration>[0]);
    const restored = getTtsTimingProfile(selection.providerId, selection.modelId, selection.voiceId, selection.language, 1);
    if (!isDeepStrictEqual(restored, receipt.profile)) throw new Error('原始测量无法还原冻结语速曲线');
    speechCalibration = fingerprintGenerationValue({selection, calibration: receipt.calibration, profile: restored});
  }
  const author = await import('../../src/lib/course-design/teaching-section-authoring');
  const request = author.buildSpokenSectionRequest(input, arm.sectionIndex, previous, arm.policy as ReturnType<typeof author.savedSpokenSectionPolicy>);
  const payload = JSON.parse(request.prompt);
  if (plan && (plan.system !== request.system || !isDeepStrictEqual(JSON.parse(plan.prompt as string), payload))) throw new Error('恢复校准后的请求与登记正文不同');
  return { request, payload, speechCalibration };
}

/** Calibrations live in a process-wide registry. Calibrated arms run in a fresh process. */
export async function replayArm(dir: string, arm: FrozenArm | undefined, output: string, variedPolicyField?: PolicyField, registrationDigest?: string): Promise<Outcome> {
  if (!arm || arm.missing.length) return { status: 'missing', problems: arm?.missing ?? ['未提供该分组的冻结产物'] };
  const initialNetworkAttempts = networkGuard?.attempts;
  try {
    const read = async (key: keyof FrozenArm['files']) => json(await verifiedFile(dir, arm.files[key]));
    const [source, content, config, rawValue, result] = await Promise.all([
      read('sectionInput'), read('contentInput'), read('configuration'), read('response'), read('classroom'),
    ]);
    const input = source as TeachingBlueprintInput, contentInput = object(content), configuration = object(config);
    const classroom = object(object(result).classroom ?? result);
    const raw = object(object(rawValue).state ?? rawValue);
    const policy = arm.policy;
    const author = await import('../../src/lib/course-design/teaching-section-authoring');
    const { compatibleSpokenSectionRequestFingerprints } = await import('../../src/lib/course-design/spoken-section-request-identity');
    if (author.savedSpokenSectionPolicy([{ state: { authoringPolicy: policy } }]) !== policy) throw new Error('作者策略不受支持');
    if (!input.generationModelFingerprint || !input.sectionPlans?.[arm.sectionIndex] || !Array.isArray(classroom.scenes)) throw new Error('缺少小节计划、模型身份或实际课堂');
    const model = object(configuration.modelIdentity);
    if (!model.model || model.model !== contentInput.generationModelString) throw new Error('课堂和冻结配置的模型身份不匹配');
    if (configuration.modelFingerprint !== undefined && configuration.modelFingerprint !== input.generationModelFingerprint) throw new Error('冻结配置与原请求模型指纹不匹配');
    const previous = arm.files.priorSections ? await read('priorSections') as TeachingBlueprintSection[] : [];
    if (!Array.isArray(previous) || previous.length !== arm.sectionIndex) throw new Error('缺少前序小节的已保存上下文');
    const { request, payload, speechCalibration } = await buildFrozenSpokenRequest(dir, arm, input, previous, registrationDigest);
    const evidence = object(payload.priorTeachingEvidence);
    const priorTeachingExposure = input.priorTeachingEvidencePolicy !== PRIOR_TEACHING_EVIDENCE_POLICY ? 'off'
      : request.priorTeachingBudgetBaseline && evidence.policy === PRIOR_TEACHING_EVIDENCE_POLICY
        && Array.isArray(evidence.dependencies) && evidence.dependencies.length ? 'sent' : 'enabled-without-evidence';
    const responseIdentity = raw.fingerprint ?? raw.inputFingerprint;
    const draft = raw.text ?? raw.rawResponse;
    if (raw.complete !== true || typeof draft !== 'string' || !draft.trim()) throw new Error('原稿响应缺失或不完整');
    if (typeof responseIdentity !== 'string' || !compatibleSpokenSectionRequestFingerprints(request, input.generationModelFingerprint).includes(responseIdentity)
      || raw.modelFingerprint && raw.modelFingerprint !== input.generationModelFingerprint
      || raw.system !== undefined && raw.system !== request.system
      || raw.prompt !== undefined && raw.prompt !== request.prompt) throw new Error('原稿、来源、作者策略与原请求指纹不匹配');
    const wireInput = { requestFingerprint: responseIdentity, modelFingerprint: input.generationModelFingerprint, system: request.system, prompt: request.prompt, response: draft };
    const inlineCall = frozenWireIdentity(raw, raw.wireReceipt, wireInput);
    const separateCall = arm.files.wireReceipt ? frozenWireIdentity(raw, await read('wireReceipt'), wireInput) : undefined;
    if (inlineCall && separateCall && inlineCall !== separateCall) throw new Error('原稿与外部发送凭据的调用身份冲突');
    const callId = inlineCall ?? separateCall;
    const selection = object(configuration.sourceSelection);
    if (arm.files.sourceSnapshot) {
      await verifiedFile(dir, arm.files.sourceSnapshot);
      if (selection.sha256 !== arm.files.sourceSnapshot.sha256) throw new Error('已采用的原始资料快照与配置 SHA-256 不匹配');
    }
    const { section } = author.compileSavedSpokenSection(draft, input, arm.sectionIndex, request);
    const units = new Set(section.units.map(unit => unit.id));
    const points = new Set(input.sectionPlans[arm.sectionIndex].knowledgePointIds);
    const scenes = (classroom.scenes as Scene[]).filter(scene => scene.lectureSectionId === section.id
      || scene.content?.type === 'quiz' && (scene.assessmentUnitIds?.some(id => units.has(id)) || scene.content.questions.some(question =>
        question.teachingUnitIds?.length ? question.teachingUnitIds.some(id => units.has(id)) : question.knowledgePointIds?.some(id => points.has(id)))));
    if (!scenes.length || !scenes.some(scene => scene.content?.type === 'slide')) throw new Error('实际课堂缺少对应小节的 PPT');
    const planned = Array.isArray(contentInput.sceneOutlines) ? contentInput.sceneOutlines.map(object).filter(page => page.lectureSectionId === section.id) : [];
    const prepared = object(classroom.assetContext).outlines;
    const parents = new Map((Array.isArray(prepared) ? prepared.map(object) : []).map(page => [page.id, page.sourcePageIds]));
    const belongs = (scene: Scene, id: string) => scene.outlineId === id || (parents.get(scene.outlineId) as string[] | undefined)?.includes(id);
    if (!planned.length || planned.some(page => !scenes.some(scene => belongs(scene, String(page.id))))) throw new Error('实际课堂与请求的页面身份或覆盖不一致');
    const passages = new Map(section.units.flatMap(unit => (unit.explanationNodes ?? []).map(node => [node.id, node.content] as const)));
    for (const authoredPage of section.pages) {
      const spoken = scenes.filter(scene => belongs(scene, authoredPage.id)).flatMap(scene =>
        (scene.actions ?? []).flatMap(action => action.type === 'speech' && action.text?.trim() ? [action.text] : [])).join('').replace(/\s/gu, '');
      let cursor = 0;
      for (const id of authoredPage.introducesNodeIds ?? []) {
        const expected = passages.get(id)?.replace(/\s/gu, '');
        const position = expected ? spoken.indexOf(expected, cursor) : -1;
        if (position < 0) throw new Error('原稿与实际课堂的口播或页面归属不匹配 ' + id);
        cursor = position + expected!.length;
      }
    }
    const receipts = [];
    for (const ref of arm.stageResponses) {
      const entry = object(await json(await verifiedFile(dir, ref)));
      const rawStage = object(entry.state ?? entry);
      const text = rawStage.text ?? rawStage.rawResponse;
      if (rawStage.complete !== true || typeof text !== 'string' || !text.trim()
        || !rawStage.inputFingerprint || !rawStage.modelFingerprint
        || rawStage.outline && !(classroom.scenes as Scene[]).some(scene => scene.outlineId === object(rawStage.outline).id)) throw new Error('已登记的页面创作回执缺少完整响应或身份');
      receipts.push({ sha256: ref.sha256, inputFingerprint: rawStage.inputFingerprint, modelFingerprint: rawStage.modelFingerprint, stage: rawStage.stage });
    }
    const media: Record<string, Evidence> = Object.create(null);
    for (const [url, entry] of Object.entries(arm.media)) {
      const file = await verifiedFile(dir, entry.ref);
      const extension = Object.hasOwn(mediaTypes, entry.extension) ? entry.extension : '.bin';
      media[url] = { path: file, extension, type: mediaTypes[extension] ?? 'application/octet-stream', sha256: entry.ref.sha256 };
    }
    const sourceMedia = mediaReferences(input);
    for (const key of sourceFigureKeys(input, arm.sectionIndex, section, Object.keys(arm.media))) sourceMedia.add(key);
    const missingMedia = [...mediaReferences(scenes, new Set(sourceMedia))].filter(url => !media[url]);
    if (missingMedia.length) return { status: 'missing', problems: missingMedia.map(url => '媒体未冻结 ' + url) };
    const speechActions = scenes.flatMap(scene => scene.actions ?? []).filter(action => action.type === 'speech');
    const speech = speechActions.filter(action => action.text?.trim());
    if (!speech.length || speechActions.some(action => !action.text?.trim() && !getSpeechPause(action))) throw new Error('实际课堂讲稿缺失');
    const questions = scenes.flatMap(scene => scene.content.type === 'quiz' ? scene.content.questions : []);
    if (planned.some(page => page.type === 'quiz' && !scenes.some(scene => belongs(scene, String(page.id)) && scene.content.type === 'quiz' && scene.content.questions.length))) {
      throw new Error('已规划的实际小测或题目缺失');
    }
    if (contentInput.enableTTS === true && speech.some(action => !action.audioUrl && (!action.audioId || !media['audio:' + action.audioId]))) {
      return { status: 'missing', problems: ['课堂启用了语音，但口播缺少原音频（可用 audio:<audioId> 冻结）'] };
    }
    await fs.mkdir(output, { recursive: true, mode: 0o700 });
    await writeAcceptanceJson(path.join(output, 'compiled-section.json'), section);
    await writeAcceptanceJson(path.join(output, 'classroom.json'), { scenes });
    await writeAcceptanceJson(path.join(output, 'verified-responses.json'), { source: responseIdentity, stages: receipts });
    const mediaFile = path.join(output, 'frozen-media.json');
    await writeAcceptanceJson(mediaFile, Object.fromEntries(Object.entries(media).map(([url, item]) => [url, { file: item.path, type: item.type }])));
    const rendered = path.join(output, 'rendered');
    await execute(process.execPath, ['scripts/render-classroom-artifacts.mjs', '--classroom', path.join(output, 'classroom.json'),
      '--output', rendered, '--frozen-media', mediaFile], { timeout: 180_000, maxBuffer: 4_000_000, env: {
        NODE_ENV: 'production', HOME: process.env.HOME, PATH: process.env.PATH, LANG: process.env.LANG ?? 'C.UTF-8',
        PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH, NEXT_DIST_DIR: process.env.NEXT_DIST_DIR,
      } });
    const render = await json(path.join(rendered, 'report.json')) as { missingImages: number; issues: number; slides: number; renderFingerprint: string;
      unavailableResources: string[]; animationFrames: Parameters<typeof writeLessonPreview>[1]['animationFrames']; reports: Array<{ sceneId: string; screenshot: string; errors: string[] }> };
    const problems = [...render.unavailableResources.map(url => '渲染资源未冻结 ' + url), ...render.reports.flatMap(page => page.errors)];
    if (render.missingImages) problems.push('实际图像缺失 ' + render.missingImages);
    if (render.issues) problems.push('实际 PPT 渲染诊断 ' + render.issues);
    const packet = path.join(output, 'lesson');
    const artifact = await writeLessonPreview(packet, { source: payload, previous, scenes, media, rendered, slides: render.reports, animationFrames: render.animationFrames });
    const controls = courseReplayControls(input, previous, contentInput, configuration,
      Object.fromEntries([...sourceMedia].sort().map(key => [key, media[key].sha256])), variedPolicyField);
    const budgetsRecorded = Boolean(Object.keys(object(configuration.executionBudget)).length && configuration.outputBudget !== undefined
      && configuration.outputBudget !== null && (Object.hasOwn(model, 'thinking') || Object.hasOwn(model, 'thinkingConfig')));
    const sourceRevisionRecorded = Boolean(arm.files.sourceSnapshot && selection.revision !== undefined && selection.revision !== null && selection.revision !== '');
    if (networkGuard?.attempts !== initialNetworkAttempts) throw new Error('回放中有被阻止的网络访问，本分组验收无效');
    return { status: 'replayed', problems, controls, authoringPolicy: policy, priorTeachingExposure, speechCalibration,
      speechCalibrationRequired: Boolean(input.speechTiming && contentInput.enableTTS), budgetsRecorded, sourceRevisionRecorded, sourceGroup: typeof selection.source === 'string' ? selection.source : undefined,
      wireEvidence: callId ? 'provider-response' : 'reconstructed-only', callId, artifact, requestFingerprint: responseIdentity,
      renderFingerprint: render.renderFingerprint, technicalPassed: !problems.length,
      sections: 1, slides: render.slides, questions: questions.length, spokenSegments: speech.length, animationFrames: render.animationFrames.length,
      media: Object.keys(media).length, stageResponses: receipts.length };
  } catch (error) {
    return { status: 'invalid', problems: [error instanceof Error ? error.message : String(error)] };
  }
}

async function replayFrozenMaterials(dir: string, output: string) {
  const bundle = await readBundle(dir);
  const destination = await archiveDirectory(output, 'invocation');
  const results: TrialCase[] = [];
  for (const item of bundle.cases) {
    const folder = path.join(destination, 'private', item.id);
    const run = async (name: ArmName) => {
      const output = path.join(folder, name);
      if (!item.arms[name]?.files.speechCalibration) return replayArm(dir, item.arms[name], output, item.variedPolicyField, bundle.registrationDigest);
      try {
        const report = await execute(process.execPath, ['--conditions=import', '--import', 'tsx', 'scripts/lib/frozen-course-arm-worker.ts', dir, item.id, name, output],
          { timeout: 240_000, maxBuffer: 2_000_000, env: { NODE_ENV: 'production', HOME: process.env.HOME, PATH: process.env.PATH, LANG: process.env.LANG,
            PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH, NEXT_DIST_DIR: process.env.NEXT_DIST_DIR } });
        const line = report.stdout.split('\n').find(value => value.startsWith('FROZEN_OUTCOME='));
        if (!line) throw new Error('校准回放过程缺少结果');
        return JSON.parse(line.slice('FROZEN_OUTCOME='.length)) as Outcome;
      } catch (error) {
        return { status: 'invalid', problems: [error instanceof Error ? error.message.slice(0, 1_200) : '独立校准回放失败'] } satisfies Outcome;
      }
    };
    const baseline = await run('baseline'), candidate = await run('candidate');
    const reason = baseline.status !== 'replayed' || candidate.status !== 'replayed' ? '一方缺少可用产物'
      : !baseline.budgetsRecorded || !candidate.budgetsRecorded ? '缺少思考或预算的冻结身份'
      : baseline.speechCalibration !== candidate.speechCalibration ? '两臂使用了不同的冻结语速校准'
      : baseline.controls !== candidate.controls ? '资料、模型、课时、媒体或预算不相同'
      : baseline.renderFingerprint !== candidate.renderFingerprint ? '两组课件的渲染环境不同'
      : baseline.artifact === candidate.artifact && baseline.requestFingerprint === candidate.requestFingerprint ? '两个分组复用了同一原稿和实际作品，没有独立配对' : undefined;
    results.push({ id: item.id, purpose: item.purpose ?? 'calibration', source: item.source, courseGroup: item.courseGroup,
      variedPolicyField: item.variedPolicyField, arms: { baseline, candidate }, paired: !reason, reason });
  }
  await prepareBlindReviews(destination, results);
  const declaredFailures = results.flatMap((item, i) => arms.filter(name => bundle.cases[i].arms[name] && item.arms[name].status !== 'replayed'));
  const manifest = { version: 1, registration: bundle.registrationKind, registrationDigest: bundle.registrationDigest,
    reviewKeyDigest: await fileDigest(path.join(destination, 'private', 'review-key.json')),
    bundleDigest: hex(await fs.readFile(path.join(dir, 'manifest.json'))), requestedCases: results.length, expectedArms: results.length * arms.length,
    replayedArms: results.flatMap(item => Object.values(item.arms)).filter(arm => arm.status === 'replayed').length,
    pairedCases: results.filter(item => item.paired).length, qualityStatus: 'awaiting-human-review', providerCalls: 0,
    failedOrMissingDeclaredArms: declaredFailures.length, mode: 'recompile-frozen-section-and-render-saved-classroom', cases: results };
  await writeAcceptanceJson(path.join(destination, 'invocation.json'), manifest);
  await fs.writeFile(path.join(destination, 'invocation.sha256'), await fileDigest(path.join(destination, 'invocation.json')), { flag: 'wx' });
  return { destination, manifest };
}

export function replayBundle(dir: string, output: string) {
  return withoutCourseNetwork(() => replayFrozenMaterials(dir, output));
}
