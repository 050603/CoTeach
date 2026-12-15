import { randomInt, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Scene } from '../../src/lib/openmaic/types/stage';
import type { TeachingBlueprintSection } from '../../src/lib/session/types';
import { getSpeechPause, getTimelinePauseDurationMs } from '../../src/lib/openmaic/utils/speech-pause';
import { animationPairQualityAccepted, writeAcceptanceJson } from '../../tests/course-generation-acceptance/animation-first-pass-contract';
import { archiveDirectory, fileDigest, hex, json, type ArmName } from './frozen-course-input';
import type { TrialCase } from './frozen-course-replay';

const escape = (value: unknown) => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const dimensions = ['sourceFacts', 'explanation', 'transitions', 'readability', 'priorTeaching', 'overallTeachability'] as const;
type Dimension = typeof dimensions[number];
type Grade = { scores: Record<Dimension, number | null>; severeErrors: number | null; absoluteAccepted: boolean | null;
  factualErrors: number | null; omittedConditions: number | null; untaughtCriticalQuestions: number | null;
  revisionMinutes: number | null; timingChecked: boolean | null; evidence: string };
type Rating = { case: string; receipt: string; reviewer: string; discipline: string; reviewedAt: string; A: Grade; B: Grade; preference: 'A' | 'B' | 'tie' | null };
type ReviewKey = { case: string; id: string; audience: string; receipt: string; A: ArmName; B: ArmName; fingerprints: Record<ArmName, string>; controls: string };

async function packetDigest(directory: string) {
  const digests: Array<[string, string]> = [];
  for (const name of (await fs.readdir(directory)).sort()) {
    const file = path.join(directory, name);
    if (!(await fs.lstat(file)).isFile()) throw new Error('评阅资料必须为普通文件');
    digests.push([name, await fileDigest(file)]);
  }
  return hex(JSON.stringify(digests));
}

export function previousLessonMarkup(previous: readonly TeachingBlueprintSection[]) {
  if (!previous.length) return '<details><summary>先前小节的实际讲稿</summary><p>本节没有前序小节。</p></details>';
  const parts = ['<details open><summary>先前小节的实际讲稿</summary>'];
  for (const [index, section] of previous.entries()) {
    parts.push('<h3>第 ' + (index + 1) + ' 节 · ' + escape(section.title) + '</h3>');
    let shown = false;
    if (section.contentMode === 'spoken') {
      const passages = new Map<string, string | null>(), pageCounts = new Map<string, number>();
      for (const unit of section.units) {
        for (const node of unit.explanationNodes ?? []) passages.set(node.id, passages.has(node.id) ? null : node.content);
      }
      for (const page of section.pages) {
        for (const id of new Set(page.introducesNodeIds ?? [])) pageCounts.set(id, (pageCounts.get(id) ?? 0) + 1);
      }
      for (const [pageIndex, page] of section.pages.entries()) {
        const ids = [...new Set(page.introducesNodeIds ?? [])];
        const paragraphs = ids.map(id => pageCounts.get(id) === 1 ? passages.get(id)?.trim() : null);
        if (!paragraphs.length) continue;
        shown ||= paragraphs.some(Boolean);
        parts.push('<h4>第 ' + (pageIndex + 1) + ' 页 · ' + escape(page.title) + '</h4>');
        for (const [i, paragraph] of paragraphs.entries()) parts.push('<p>第 ' + (i + 1) + ' 段　' +
          escape(paragraph || '原稿缺段、节点重名或跨页重复绑定，此段无法核对。') + '</p>');
      }
    }
    if (!shown) parts.push('<p>未提供可绑定到该节页面的正式讲稿。</p>');
  }
  parts.push('</details>'); return parts.join('\n');
}

export async function writeLessonPreview(directory: string, input: { source: Record<string, unknown>; scenes: Scene[]; previous: TeachingBlueprintSection[];
  media: Record<string, { path: string; extension: string; type: string }>; rendered: string; slides: Array<{ sceneId: string; screenshot: string }>;
  animationFrames: Array<{ sceneId: string; screenshot: string; title: string; goal: string; speechId: string; quote?: string }> }) {
  await fs.mkdir(directory, { recursive: true });
  const markup: string[] = ['<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src \'self\' data:; media-src \'self\' data:"><title>小节授课材料</title><style>body{max-width:64rem;margin:2rem auto;padding:0 1rem;font:17px/1.55 sans-serif}section{border-top:1px solid #aaa}img{max-width:100%}pre{white-space:pre-wrap;overflow-wrap:anywhere}audio{display:block}</style><h1>小节授课材料</h1>'];
  const source = [...(Array.isArray(input.source.sourceBlocks) ? input.source.sourceBlocks : []),
    ...(Array.isArray(input.source.additionalSources) ? input.source.additionalSources : [])];
  if (source.length) markup.push('<details open><summary>本节请求实际采用的来源</summary><pre>' + escape(JSON.stringify(source, null, 2)) + '</pre></details>');
  markup.push(previousLessonMarkup(input.previous));
  const localMedia = new Map<string, string>();
  for (const [url, media] of Object.entries(input.media)) {
    const file = 'media-' + (localMedia.size + 1) + media.extension;
    await fs.copyFile(media.path, path.join(directory, file));
    localMedia.set(url, file);
    if (url.startsWith('figure:') && media.type.startsWith('image/')) markup.push('<figure><figcaption>已冻结的教材原图</figcaption><img loading="lazy" src="' + file + '" alt="教材原图"></figure>');
  }
  for (const [index, scene] of input.scenes.entries()) {
    markup.push('<section><h2>' + (index + 1) + '. ' + escape(scene.title) + '</h2>');
    const slide = input.slides.find(item => item.sceneId === scene.id);
    if (slide) {
      const name = 'page-' + (index + 1) + '.png';
      await fs.copyFile(path.join(input.rendered, slide.screenshot), path.join(directory, name));
      markup.push('<img src="' + name + '" alt="实际课件页面">');
    }
    if (scene.content.type === 'quiz') {
      for (const question of scene.content.questions) {
        markup.push('<p><strong>' + escape(question.question) + '</strong></p><pre>' + escape(JSON.stringify({
          options: question.options, matchingPairs: question.matchingPairs, answer: question.answer, analysis: question.analysis,
          referenceAnswer: question.referenceAnswer, scoringRubric: question.scoringRubric, commentPrompt: question.commentPrompt, points: question.points,
        }, null, 2)) + '</pre>');
      }
    }
    if (scene.content.type === 'interactive') markup.push('<details><summary>互动页原始内容</summary><pre>' +
      escape(scene.content.html || JSON.stringify(scene.content.widgetConfig ?? {}, null, 2)) + '</pre></details>');
    const frames = input.animationFrames.filter(frame => frame.sceneId === scene.id);
    if (frames.length) {
      markup.push('<details><summary>演示各节拍末帧与对应讲词</summary>');
      for (const [beat, frame] of frames.entries()) {
        const name = 'animation-' + (index + 1) + '-' + (beat + 1) + '.png';
        await fs.copyFile(path.join(input.rendered, frame.screenshot), path.join(directory, name));
        markup.push('<figure><figcaption>' + escape(frame.title) + ' · ' + escape(frame.quote ?? frame.goal) + '</figcaption><img loading="lazy" src="' + name + '" alt="演示节拍末帧"></figure>');
      }
      markup.push('</details>');
    }
    for (const action of scene.actions ?? []) {
      if (action.type !== 'speech') continue;
      const pause = getSpeechPause(action);
      const seconds = pause?.kind === 'timeline' ? getTimelinePauseDurationMs(pause.seconds, pause.purpose) / 1000 : pause?.seconds;
      markup.push('<p>' + escape(action.text || (action.title ?? '停顿') + '（' + seconds + ' 秒）') + '</p>');
      const audio = action.audioUrl ? (localMedia.get(action.audioUrl) ?? (/^data:audio\//.test(action.audioUrl) ? action.audioUrl : undefined))
        : action.audioId && localMedia.get('audio:' + action.audioId);
      if (audio) markup.push('<audio controls preload="none" src="' + escape(audio) + '"></audio>');
    }
    markup.push('</section>');
  }
  markup.push('</html>');
  await fs.writeFile(path.join(directory, 'index.html'), markup.join('\n'));
  return packetDigest(directory);
}

export async function prepareBlindReviews(directory: string, cases: TrialCase[]) {
  const keys: ReviewKey[] = [];
  await fs.mkdir(path.join(directory, 'private'), { recursive: true, mode: 0o700 });
  for (const [index, item] of cases.entries()) {
    if (!item.paired) continue;
    const firstCandidate = randomInt(2);
    for (let slot = 0; slot < 2; slot++) {
      const A: ArmName = slot === firstCandidate ? 'candidate' : 'baseline';
      const B: ArmName = A === 'baseline' ? 'candidate' : 'baseline';
      const name = 'C' + String(index + 1).padStart(3, '0');
      const audience = 'reviewer-' + (slot + 1);
      const target = path.join(directory, 'review', audience, name);
      await fs.mkdir(target, { recursive: true });
      for (const [label, arm] of [['A', A], ['B', B]] as const) {
        await fs.cp(path.join(directory, 'private', item.id, arm, 'lesson'), path.join(target, label), { recursive: true, errorOnExist: true });
      }
      const receipt = randomUUID();
      const grade = (): Grade => ({ scores: { sourceFacts: null, explanation: null, transitions: null, readability: null, priorTeaching: null, overallTeachability: null },
        severeErrors: null, factualErrors: null, omittedConditions: null, untaughtCriticalQuestions: null,
        absoluteAccepted: null, revisionMinutes: null, timingChecked: null, evidence: '' });
      const form: Rating = { case: name, receipt, reviewer: '', discipline: '', reviewedAt: '', A: grade(), B: grade(), preference: null };
      await writeAcceptanceJson(path.join(target, 'rating.template.json'), form);
      await fs.writeFile(path.join(target, '评阅说明.txt'), '分别打开 A/index.html 与 B/index.html，完整核对采用原文、真实课件、逐页讲稿及测验。将 rating.template.json 另存为 rating.json。六项各评 1–5 分（来源与必要条件、解释递进、页间转场、版式可读、前序讲授能否支撑本节和检测、整体可授）。逐项记录严重错误总数、重大事实错误、必要条件遗漏、关键题未教先考。填写能否直接采用、是否实际核查时序、教师修订分钟数，举证定位到第几页、第几段或第几题。填写 A、B 或 tie 的总体偏好、独立评阅者代号、任教学科和 ISO 时间。');
      keys.push({ case: name, id: item.id, audience, receipt, A, B, controls: item.arms.baseline.controls!,
        fingerprints: { baseline: item.arms.baseline.artifact!, candidate: item.arms.candidate.artifact! } });
    }
  }
  await writeAcceptanceJson(path.join(directory, 'private', 'review-key.json'), keys);
}

function completeGrade(grade: Grade | undefined) {
  return grade && dimensions.every(dimension => Number.isInteger(grade.scores?.[dimension]) && grade.scores[dimension]! >= 1 && grade.scores[dimension]! <= 5)
    && [grade.severeErrors, grade.factualErrors, grade.omittedConditions, grade.untaughtCriticalQuestions].every(n => Number.isInteger(n) && n! >= 0)
    && typeof grade.absoluteAccepted === 'boolean'
    && typeof grade.timingChecked === 'boolean' && Number.isFinite(grade.revisionMinutes) && grade.revisionMinutes! >= 0
    && typeof grade.evidence === 'string' && /(?:第\s*[一二三四五六七八九十百\d]+\s*[页段题]|[页段题]\s*[#：:]?\s*\d+|(?:slide|page|segment|quiz|question|p)\s*[#:\-]?\s*\d+)/i.test(grade.evidence);
}

type ReviewResult = { reviewer: string; accepted: boolean; comparison: Rating; candidateLabel: 'A' | 'B' };
type ReviewedCase = { case: string; paired: boolean; reviewed: boolean; problems: string[]; reviews: ReviewResult[]; accepted: boolean };
export function teachingQualityGate(registration: string, cases: TrialCase[], results: ReviewedCase[]) {
  const reasons = new Set<string>();
  if (registration !== 'registered') reasons.add('历史校准不构成预登记留出评估');
  const holdouts = cases.filter(item => item.purpose === 'holdout');
  const courses = new Map<string, Array<{ target: number; overall: number }>>();
  const controls = new Map<string, string>();
  const pairs = new Set<string>();
  const calls = new Set<string>();
  const calibrationCourses = new Set(cases.filter(item => item.purpose !== 'holdout').map(item => item.courseGroup));
  const groups = new Set(holdouts.map(item => item.courseGroup).filter(Boolean));
  const sources = new Set(holdouts.map(item => item.source).filter(Boolean));
  if (groups.size < 4) reasons.add('需要至少四门独立的留出课程');
  if (sources.size < 2) reasons.add('需要至少两种预登记来源');
  const critical = { factualErrors: 0, omittedConditions: 0, untaughtCriticalQuestions: 0, severeErrors: 0 };
  let incomplete = 0, evaluatedRatings = 0;
  for (const item of holdouts) {
    const assessment = results.find(result => result.case === item.id);
    if (!item.courseGroup || !item.source || !item.paired || !assessment?.reviewed || assessment.reviews.length !== 2
      || new Set(assessment.reviews.map(review => review.reviewer)).size !== 2 || assessment.reviews.some(review => !review.comparison.discipline?.trim())) {
      incomplete++; reasons.add('存在缺件、未配对或未完成双人评阅的留出案例'); continue;
    }
    if (item.variedPolicyField !== 'priorTeachingEvidencePolicy') reasons.add('留出案例未预登记前置承接策略变量');
    if (!item.arms.baseline.authoringPolicy || item.arms.baseline.authoringPolicy !== item.arms.candidate.authoringPolicy
      || item.arms.baseline.priorTeachingExposure !== 'off' || item.arms.candidate.priorTeachingExposure !== 'sent') {
      reasons.add('留出对照未在同一作者策略下实际发送候选前序证据');
    }
    if (calibrationCourses.has(item.courseGroup)) reasons.add('校准课程重复进入留出组');
    if (Object.values(item.arms).some(arm => !arm.technicalPassed)) reasons.add('留出产物存在未通过的技术检查');
    if (Object.values(item.arms).some(arm => arm.speechCalibrationRequired && !arm.speechCalibration)) reasons.add('留出语音课缺少实际冻结的语速身份');
    if (Object.values(item.arms).some(arm => !arm.questions)) reasons.add('缺少与所评小节关联的实际测验');
    if (Object.values(item.arms).some(arm => !arm.sourceRevisionRecorded || arm.sourceGroup !== item.source)) reasons.add('已采用的来源类别、修订或快照指纹与登记不一致');
    for (const arm of Object.values(item.arms)) {
      if (arm.wireEvidence !== 'provider-response' || !arm.callId || calls.has(arm.callId)) reasons.add('留出创作缺少可核验且独立的实际供应商请求凭据');
      if (arm.callId) calls.add(arm.callId);
    }
    const a = item.arms.baseline, b = item.arms.candidate;
    const pair = JSON.stringify([a.requestFingerprint, a.artifact, b.requestFingerprint, b.artifact]);
    if (!a.controls || !a.requestFingerprint || !b.requestFingerprint || !a.artifact || !b.artifact || pairs.has(pair)
      || controls.has(a.controls) && controls.get(a.controls) !== item.courseGroup) reasons.add('留出作品重复或身份不明');
    pairs.add(pair); if (a.controls) controls.set(a.controls, item.courseGroup);
    let target = 0, overall = 0;
    for (const review of assessment.reviews) {
      evaluatedRatings++;
      const candidate = review.comparison[review.candidateLabel], baseline = review.comparison[review.candidateLabel === 'A' ? 'B' : 'A'];
      if (!candidate.absoluteAccepted || !candidate.timingChecked) reasons.add('留出候选尚未通过可授性或时序人工核对');
      for (const key of Object.keys(critical) as (keyof typeof critical)[]) critical[key] += candidate[key]!;
      target += candidate.scores.priorTeaching! - baseline.scores.priorTeaching!;
      overall += candidate.scores.overallTeachability! - baseline.scores.overallTeachability!;
    }
    const deltas = courses.get(item.courseGroup) ?? [];
    deltas.push({ target: target / 2, overall: overall / 2 });
    courses.set(item.courseGroup, deltas);
  }
  const byCourse = [...courses].map(([courseGroup, comparisons]) => ({ courseGroup, cases: comparisons.length,
    targetDelta: comparisons.reduce((sum, item) => sum + item.target, 0) / comparisons.length,
    overallDelta: comparisons.reduce((sum, item) => sum + item.overall, 0) / comparisons.length }));
  const wins = byCourse.filter(item => item.targetDelta > 0).length, losses = byCourse.filter(item => item.targetDelta < 0).length;
  const overallDelta = byCourse.length ? byCourse.reduce((sum, item) => sum + item.overallDelta, 0) / byCourse.length : null;
  if (wins <= losses) reasons.add('前序讲授承接的课程胜数未超过负数');
  if (overallDelta === null || overallDelta < 0) reasons.add('整体可授性未达到持平');
  if (Object.values(critical).some(count => count > 0)) reasons.add('留出作品存在严重错误、必要条件遗漏或关键题未教先考');
  return { scope: 'held-out-teaching-quality', passed: !reasons.size, reasons: [...reasons], holdouts: holdouts.length, courses: groups.size, sources: sources.size, incomplete,
    evaluatedRatings, evaluatedCourses: byCourse.length, wins, ties: byCourse.length - wins - losses, losses, overallDelta,
    criticalObservations: evaluatedRatings ? critical : null, byCourse };
}
export async function scoreReviews(directory: string, output: string) {
  const invocation = path.join(directory, 'invocation.json'), keyFile = path.join(directory, 'private', 'review-key.json');
  if (await fileDigest(invocation) !== (await fs.readFile(path.join(directory, 'invocation.sha256'), 'utf8')).trim()) throw new Error('实验场次清单身份已变化');
  const trial = await json(invocation) as { cases: TrialCase[]; registration: string; registrationDigest: string; reviewKeyDigest: string };
  if (trial.reviewKeyDigest !== await fileDigest(keyFile)) throw new Error('双盲评阅分配身份已变化');
  const keys = await json(keyFile) as ReviewKey[];
  const results: ReviewedCase[] = [];
  for (const item of trial.cases) {
    const reviews: ReviewResult[] = [];
    const problems = [];
    const matching = keys.filter(key => key.id === item.id);
    for (const key of matching) {
      const dir = path.join(directory, 'review', key.audience, key.case);
      try {
        const form = await json(path.join(dir, 'rating.json')) as Rating;
        if (form.case !== key.case || form.receipt !== key.receipt || !form.reviewer?.trim() || !form.discipline?.trim() || !Number.isFinite(Date.parse(form.reviewedAt))
          || !completeGrade(form.A) || !completeGrade(form.B) || !['A', 'B', 'tie'].includes(form.preference ?? '')) throw new Error('缺少完整且匹配的教师评阅');
        for (const label of ['A', 'B'] as const) {
          if (await packetDigest(path.join(dir, label)) !== key.fingerprints[key[label]] || item.arms[key[label]].artifact !== key.fingerprints[key[label]]) throw new Error('教师评阅材料身份已变');
        }
        const candidate = key.A === 'candidate' ? 'A' : 'B';
        const identity = { inputFingerprint: key.controls, baselineFingerprint: key.fingerprints.baseline, candidateFingerprint: key.fingerprints.candidate };
        const accepted = animationPairQualityAccepted({ ...identity, reviewMethod: 'human-blind-review', reviewer: form.reviewer, reviewedAt: form.reviewedAt,
          sourceFactsChecked: true, timingChecked: form[candidate].timingChecked === true, visualEvidenceChecked: true, readabilityChecked: true,
          absoluteQualityAccepted: form[candidate].absoluteAccepted === true, candidateNotWorse: form.preference === 'tie' || form.preference === candidate,
          severeErrors: Math.max(form[candidate].severeErrors!, form[candidate].factualErrors!, form[candidate].omittedConditions!, form[candidate].untaughtCriticalQuestions!) }, identity);
        reviews.push({ reviewer: form.reviewer.trim(), accepted, comparison: form, candidateLabel: candidate });
      } catch (error) {
        problems.push((error as NodeJS.ErrnoException).code === 'ENOENT' ? '评阅尚未提交' : error instanceof Error ? error.message : String(error));
      }
    }
    const reviewed = matching.length === 2 && reviews.length === 2 && new Set(reviews.map(review => review.reviewer)).size === 2;
    results.push({ case: item.id, paired: item.paired, reviewed, problems, reviews, accepted: reviewed && reviews.every(review => review.accepted) });
  }
  const dir = await archiveDirectory(output, 'assessment');
  const report = { source: path.resolve(directory), registrationDigest: trial.registrationDigest, requestedCases: trial.cases.length,
    reviewedCases: results.filter(item => item.reviewed).length, acceptedCases: results.filter(item => item.accepted).length,
    teachingGate: teachingQualityGate(trial.registration, trial.cases, results), results };
  await writeAcceptanceJson(path.join(dir, 'assessment.json'), report);
  return { destination: dir, report };
}
