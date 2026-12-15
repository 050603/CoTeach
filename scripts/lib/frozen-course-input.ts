/** Local input and result archives for course acceptance. Each invocation has its
 * own directory. The immutable input files can be moved together to another host. */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ignoredAcceptancePath, writeAcceptanceJson } from '../../tests/course-generation-acceptance/animation-first-pass-contract';

export const arms = ['baseline', 'candidate'] as const;
export type ArmName = typeof arms[number];
export type ArtifactFiles = {
  sectionInput: string; contentInput: string; configuration: string; response: string; classroom: string;
  priorSections?: string; sourceSnapshot?: string; wireReceipt?: string; mediaInventory?: string; speechCalibration?: string; plannedRequest?: string;
};
export type ArtifactRef = { sha256: string; bytes: number };
export type ArmRecipe = {
  files: ArtifactFiles; policy: string; sectionIndex?: number;
  media?: Record<string, string>; stageResponses?: string[];
};
export type PolicyField = 'sectionLecturePolicy' | 'interactiveGenerationPolicy' | 'firstAuthoringContract' | 'priorTeachingEvidencePolicy';
export type CaseMetadata = { purpose?: 'calibration' | 'holdout'; courseGroup?: string; source?: string };
type Case<T> = CaseMetadata & { id: string; variedPolicyField?: PolicyField; arms: Partial<Record<ArmName, T>> };
type Recipe = { version: 1; cases: Case<ArmRecipe>[] };
type Pins = Record<string, Partial<Record<ArmName, Record<string, string>>>>;
type Registration = { recipe: Recipe; registeredAt: string; kind: 'registered'; definitionDigest: string; pins: Pins };
export type FrozenArm = {
  policy: string; sectionIndex: number; files: Partial<Record<keyof ArtifactFiles, ArtifactRef>>;
  media: Record<string, { ref: ArtifactRef; extension: string }>; stageResponses: ArtifactRef[]; missing: string[];
};
export type Bundle = { version: 1; registrationDigest: string; registrationKind: 'registered' | 'retrospective';
  registeredAt: string; cases: Case<FrozenArm>[] };

export const json = async (file: string): Promise<unknown> => JSON.parse(await fs.readFile(file, 'utf8'));
export const hex = (value: Buffer | string) => createHash('sha256').update(value).digest('hex');
export async function fileDigest(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
export async function archiveDirectory(output: string, prefix: string) {
  const base = ignoredAcceptancePath(output);
  await fs.mkdir(base, { recursive: true, mode: 0o700 });
  const actualBase = await fs.realpath(base);
  const privateRoot = await fs.realpath('.openpbl-runtime');
  if (!actualBase.startsWith(privateRoot + path.sep)) throw new Error('输出目录必须位于隔离的 .openpbl-runtime');
  const target = path.join(actualBase, prefix + '-' + randomUUID());
  await fs.mkdir(target, { mode: 0o700 });
  return target;
}

const requiredFiles = ['sectionInput', 'contentInput', 'configuration', 'response', 'classroom'] as const;
function readRecipe(file: string, value: unknown): Recipe {
  const recipe = value as Recipe;
  if (recipe?.version !== 1 || !Array.isArray(recipe.cases) || !recipe.cases.length) throw new Error('需要 version=1 和非空 cases');
  const ids = new Set<string>();
  const resolveFile = (name: string) => {
    if (typeof name !== 'string' || !name.trim() || name.includes('\0')) throw new Error('清单文件路径无效');
    return path.resolve(path.dirname(file), name);
  };
  for (const item of recipe.cases) {
    if (!item || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(item.id) || ids.has(item.id) || !item.arms) throw new Error('案例 ID 缺失、无效或重复');
    ids.add(item.id);
    if (item.purpose !== undefined && !['calibration', 'holdout'].includes(item.purpose)) throw new Error('案例用途无效');
    if (item.purpose === 'holdout' && (!item.courseGroup?.trim() || !item.source?.trim())) throw new Error('留出案例须预先指定课程分组与来源');
    if (item.variedPolicyField && !['sectionLecturePolicy', 'interactiveGenerationPolicy', 'firstAuthoringContract', 'priorTeachingEvidencePolicy'].includes(item.variedPolicyField)) throw new Error('只可登记具体的教学策略变量');
    if (Object.keys(item.arms).some(key => !arms.includes(key as ArmName))) throw new Error('实验分组只接受 baseline/candidate');
    for (const arm of Object.values(item.arms)) {
      if (!arm || typeof arm.policy !== 'string' || !arm.policy || !arm.files) throw new Error('实验分组缺少作者策略或文件清单');
      if (!Number.isSafeInteger(arm.sectionIndex ?? 0) || (arm.sectionIndex ?? 0) < 0) throw new Error('sectionIndex 必须为非负整数');
      for (const key of requiredFiles) arm.files[key] = resolveFile(arm.files[key]);
      for (const key of ['priorSections', 'sourceSnapshot', 'wireReceipt', 'mediaInventory', 'speechCalibration', 'plannedRequest'] as const) {
        if (arm.files[key]) arm.files[key] = resolveFile(arm.files[key]);
      }
      arm.stageResponses = (arm.stageResponses ?? []).map(resolveFile);
      arm.media = Object.fromEntries(Object.entries(arm.media ?? {}).map(([url, name]) => [url, resolveFile(name)]));
    }
  }
  return recipe;
}

export async function registerRecipe(file: string, output: string) {
  const recipe = readRecipe(file, await json(file));
  const pins: Pins = {};
  for (const item of recipe.cases) {
    pins[item.id] = {};
    for (const name of arms) {
      const arm = item.arms[name]; if (!arm) continue;
      if (item.purpose === 'holdout' && name === 'candidate') {
        for (const result of [arm.files.classroom, arm.files.response]) {
          const exists = await fs.stat(result).then(() => true, error => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
            throw error;
          });
          if (exists) throw new Error('候选产物已经存在，不能登记为前瞻留出试验 ' + item.id);
        }
      }
      const values: Record<string, string> = {};
      for (const key of ['sectionInput', 'configuration', 'priorSections', 'sourceSnapshot', 'plannedRequest'] as const) {
        if (arm.files[key]) values[key] = await fileDigest(arm.files[key]);
      }
      for (const [url, media] of Object.entries(arm.media ?? {})) {
        try { values['media:' + url] = await fileDigest(media); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || url.startsWith('figure:')) throw error; }
      }
      pins[item.id][name] = values;
    }
  }
  const dir = await archiveDirectory(output, 'registration');
  const registration: Registration = { recipe, pins, kind: 'registered', registeredAt: new Date().toISOString(), definitionDigest: hex(JSON.stringify({ recipe, pins })) };
  await writeAcceptanceJson(path.join(dir, 'registration.json'), registration);
  return dir;
}

async function capture(file: string, blobs: string): Promise<ArtifactRef> {
  const temporary = path.join(blobs, randomUUID() + '.tmp');
  const hash = createHash('sha256');
  let bytes = 0;
  const meter = new Transform({ transform(chunk: Buffer, _encoding, next) { bytes += chunk.length; hash.update(chunk); next(null, chunk); } });
  try {
    await pipeline(createReadStream(file), meter, createWriteStream(temporary, { flags: 'wx', mode: 0o600 }));
    const sha256 = hash.digest('hex');
    await fs.rename(temporary, path.join(blobs, sha256));
    return { sha256, bytes };
  } finally { await fs.rm(temporary, { force: true }); }
}

/** Accept either a pre-registered definition or a retrospective local recipe. */
export async function freezeRecipe(file: string, output: string) {
  const value = await json(file) as Partial<Registration>;
  const recipe = readRecipe(file, value.recipe ?? value);
  const digest = hex(JSON.stringify(value.recipe ? { recipe, pins: value.pins } : recipe));
  const preregistered = Boolean(value.recipe);
  if (preregistered && (value.kind !== 'registered' || value.definitionDigest !== digest || !value.registeredAt)) throw new Error('预登记清单身份不匹配');
  const dir = await archiveDirectory(output, 'freeze');
  const blobs = path.join(dir, 'blobs'); await fs.mkdir(blobs);
  const bundle: Bundle = { version: 1, registrationDigest: digest, registrationKind: preregistered ? 'registered' : 'retrospective',
    registeredAt: preregistered ? value.registeredAt! : new Date().toISOString(), cases: [] };
  for (const item of recipe.cases) {
    const result: Case<FrozenArm> = { id: item.id, purpose: item.purpose ?? 'calibration', courseGroup: item.courseGroup,
      source: item.source, variedPolicyField: item.variedPolicyField, arms: {} };
    for (const name of arms) {
      const spec = item.arms[name];
      if (!spec) continue;
      const arm: FrozenArm = { policy: spec.policy, sectionIndex: spec.sectionIndex ?? 0, files: {}, media: {}, stageResponses: [], missing: [] };
      const collect = async (file: string, key: string) => {
        try {
          const captured = await capture(file, blobs);
          const expected = value.pins?.[item.id]?.[name]?.[key];
          if (expected && captured.sha256 !== expected) { arm.missing.push('预登记文件身份已变化 ' + key); return; }
          return captured;
        }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; arm.missing.push(key); }
      };
      for (const key of [...requiredFiles, 'priorSections', 'sourceSnapshot', 'wireReceipt', 'mediaInventory', 'speechCalibration', 'plannedRequest'] as const) {
        if (!spec.files[key]) continue;
        const ref = await collect(spec.files[key], key); if (ref) arm.files[key] = ref;
      }
      // Older registrations predate these roles. A supplemental calibration can
      // only authenticate against the original registration, plan and raw wire.
      const companion = path.join(path.dirname(spec.files.sectionInput), 'speech-calibration-receipt.json');
      if (!spec.files.speechCalibration && await fs.stat(companion).then(() => true, err => {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false; throw err;
      })) arm.files.speechCalibration = await collect(companion, 'speechCalibration');
      if (arm.files.speechCalibration && !arm.files.plannedRequest) {
        arm.files.plannedRequest = await collect(path.join(path.dirname(spec.files.sectionInput), 'planned-request.json'), 'plannedRequest');
      }
      if (arm.sectionIndex && !arm.files.priorSections) arm.missing.push('priorSections');
      const inventory = new Map(Object.entries(spec.media ?? {}));
      if (arm.files.mediaInventory && spec.files.mediaInventory) {
        const resources = await json(await verifiedFile(dir, arm.files.mediaInventory));
        if (!resources || typeof resources !== 'object' || Array.isArray(resources)) throw new Error('媒体清单须为原 URL 到本地文件的映射');
        for (const [url, resource] of Object.entries(resources)) {
          if (typeof resource !== 'string' || !resource.trim() || url.startsWith('figure:') && !inventory.has(url)) throw new Error('输出媒体不能替代未登记的教材原图');
          const file = path.resolve(path.dirname(spec.files.mediaInventory), resource);
          if (inventory.has(url) && inventory.get(url) !== file) throw new Error('生成媒体与已冻结原件身份冲突');
          inventory.set(url, file);
        }
      }
      for (const [url, file] of inventory) {
        const ref = await collect(file, 'media:' + url);
        if (ref) arm.media[url] = { ref, extension: path.extname(file).toLowerCase() };
      }
      for (const [i, file] of (spec.stageResponses ?? []).entries()) {
        const ref = await collect(file, 'stageResponse:' + i); if (ref) arm.stageResponses.push(ref);
      }
      result.arms[name] = arm;
    }
    bundle.cases.push(result);
  }
  await writeAcceptanceJson(path.join(dir, 'manifest.json'), bundle);
  await fs.writeFile(path.join(dir, 'manifest.sha256'), hex(await fs.readFile(path.join(dir, 'manifest.json'))) + '\n', { flag: 'wx' });
  return dir;
}

export async function readBundle(dir: string): Promise<Bundle> {
  const bytes = await fs.readFile(path.join(dir, 'manifest.json'));
  if ((await fs.readFile(path.join(dir, 'manifest.sha256'), 'utf8')).trim() !== hex(bytes)) throw new Error('冻结清单校验失败');
  const bundle = JSON.parse(bytes.toString()) as Bundle;
  if (bundle?.version !== 1 || !Array.isArray(bundle.cases) || !bundle.cases.length || new Set(bundle.cases.map(item => item.id)).size !== bundle.cases.length
    || bundle.cases.some(item => !/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(item.id))) throw new Error('冻结清单格式无效');
  return bundle;
}
export async function verifiedFile(dir: string, ref: ArtifactRef | undefined) {
  if (!ref || !/^[a-f0-9]{64}$/.test(ref.sha256) || !Number.isSafeInteger(ref.bytes) || ref.bytes < 0) throw new Error('缺少有效的冻结文件身份');
  const file = path.join(dir, 'blobs', ref.sha256);
  if (!(await fs.lstat(file)).isFile()) throw new Error('冻结件必须为普通文件');
  const hash = createHash('sha256'); let bytes = 0;
  for await (const chunk of createReadStream(file)) { hash.update(chunk); bytes += chunk.length; }
  if (hash.digest('hex') !== ref.sha256 || ref.bytes !== bytes) throw new Error('冻结件字节校验失败 ' + ref.sha256);
  return file;
}
