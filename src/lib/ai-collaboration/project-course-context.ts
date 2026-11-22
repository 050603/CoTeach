import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { prisma } from "@/lib/db/client";
import { readClassroomDesign } from "@/lib/db/classroom-design-cache";
import { pblConfig } from "@/lib/evaluation/pbl-policy";
import { evaluationContractVersion } from "@/lib/platform/experiment";
import type { Course, CourseContent, StudentAiProgress } from "@/lib/session/types";
import type { CourseEvidenceSource, CourseTextbookSelection } from "@/lib/textbook/course-evidence-types";
import { knowledgeTutorEvidence } from "@/lib/courses/knowledge-tutor-evidence-shared";
import { CLASSROOMS_DIR, isValidClassroomId, readClassroom } from "@openmaic/lib/server/classroom-storage";
import { selectStudentLearningScenes } from "@openmaic/lib/pbl/scene-routing";
import type { Scene } from "@openmaic/lib/types/stage";
import type { ProjectSupportSource } from "./project-support-types";

type LecturePage = {
  sceneId: string; outlineId: string; title: string; text: string;
  knowledgePointIds: string[]; teachingUnitIds: string[];
};
type LectureIndex = { fingerprint: string; revision: number; pages: LecturePage[] };
const clean = (value: unknown, limit = 2_000): string => typeof value === "string"
  ? value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, limit) : "";

function plainText(value: string): string {
  return value.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<\s*br\s*\/?>|<\/(?:p|div|li|tr)>/gi, "\n").replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").trim();
}

function sceneText(scene: Scene): string {
  const texts: string[] = [];
  const collect = (value: unknown, depth = 0) => {
    if (!value || typeof value !== "object" || depth > 12) return;
    if (Array.isArray(value)) { value.forEach(item => collect(item, depth + 1)); return; }
    for (const [key, item] of Object.entries(value)) {
      if (["content", "text", "latex"].includes(key) && typeof item === "string") {
        const text = plainText(item);
        if (text) texts.push(text);
      } else if (item && typeof item === "object") collect(item, depth + 1);
    }
  };
  if (scene.content.type === "slide") collect(scene.content.canvas.elements);
  const narration = (scene.actions ?? []).flatMap(action => action.type === "speech" ? [action.text] : []);
  return [...new Set([...texts, ...narration].filter(Boolean))].join("\n");
}

/** Cache authored resources only. Student progress, permission, rubric overrides
 * and project memories must never become part of this shared cache. */
export function createProjectLectureCache() {
  const entries = new Map<string, { identity: string; index: LectureIndex; bytes: number }>();
  const pending = new Map<string, Promise<LectureIndex | null>>();
  let bytes = 0;
  const identity = async (id: string) => {
    const stat = await fs.stat(path.join(CLASSROOMS_DIR, `${id}.json`), { bigint: true });
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
  };
  return async (classroomId: string): Promise<LectureIndex | null> => {
    if (!isValidClassroomId(classroomId)) return null;
    let currentIdentity: string;
    try { currentIdentity = await identity(classroomId); }
    catch { return null; }
    const current = entries.get(classroomId);
    if (current?.identity === currentIdentity) return current.index;
    const key = `${classroomId}:${currentIdentity}`;
    const existing = pending.get(key);
    if (existing) return existing;
    const job = (async () => {
      const classroom = await readClassroom(classroomId);
      if (!classroom) return null;
      const pages = selectStudentLearningScenes(classroom.scenes)
        .filter(scene => scene.content.type === "slide" || scene.content.type === "interactive")
        .map(scene => ({ sceneId: scene.id, outlineId: scene.outlineId || scene.id,
          title: scene.title, text: sceneText(scene),
          knowledgePointIds: scene.knowledgePointIds ?? [], teachingUnitIds: scene.teachingUnitIds ?? [] }));
      const serialized = JSON.stringify(pages);
      const index = { fingerprint: createHash("sha256").update(serialized).digest("hex"),
        revision: classroom.revision ?? 1, pages };
      // An atomic resource replacement during the read must not enter the cache.
      if (await identity(classroomId) !== currentIdentity) return null;
      const size = Buffer.byteLength(serialized);
      if (size <= 16 * 1024 * 1024) {
        const old = entries.get(classroomId);
        if (old) { bytes -= old.bytes; entries.delete(classroomId); }
        while (entries.size && (entries.size >= 32 || bytes + size > 16 * 1024 * 1024)) {
          const oldest = entries.keys().next().value!;
          bytes -= entries.get(oldest)!.bytes; entries.delete(oldest);
        }
        entries.set(classroomId, { identity: currentIdentity, index, bytes: size }); bytes += size;
      }
      return index;
    })();
    pending.set(key, job);
    try { return await job; } finally { if (pending.get(key) === job) pending.delete(key); }
  };
}
const readLectureIndex = createProjectLectureCache();

async function optionalLectureRead<T>(read: Promise<T>, signal?: AbortSignal): Promise<T | null> {
  signal?.throwIfAborted();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: () => void = () => {};
  try {
    return await Promise.race([read, new Promise<null>((resolve, reject) => {
      timer = setTimeout(() => resolve(null), 250);
      abort = () => reject(signal?.reason);
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
    })]);
  } finally { clearTimeout(timer); signal?.removeEventListener("abort", abort); }
}

const STOP_WORDS = new Set(["这个", "这些", "怎么", "什么", "我们", "一个", "可以", "是否", "如何", "需要", "没有", "一下", "现在", "问题", "进行"]);
function queryTerms(query: string): string[] {
  const terms = query.toLocaleLowerCase("zh-CN").match(/[a-z][a-z0-9_+-]{1,}|[\p{Script=Han}]{2,}/gu) ?? [];
  return [...new Set(terms.flatMap(term => /^[\p{Script=Han}]+$/u.test(term)
    ? Array.from({ length: term.length - 1 }, (_, index) => term.slice(index, index + 2)) : [term]))]
    .filter(term => !STOP_WORDS.has(term)).slice(0, 160);
}
export function projectEvidenceRelevance(query: string, title: string, body: string): number {
  const terms = queryTerms(query);
  const heading = title.toLocaleLowerCase("zh-CN"), text = body.toLocaleLowerCase("zh-CN");
  return terms.reduce((score, term) => score + (heading.includes(term) ? 4 : 0) + (text.includes(term) ? 1 : 0), 0);
}

/** A search rank is relative to a book. A nearest result can still be about a
 * different subject. Match the topic against the original passage and its
 * immediate section, never the book title repeated on every result. */
export function projectEvidenceTopic(query: string): string[] {
  const quoted = Array.from(query.matchAll(/[“「]([^”」]{2,160})[”」]/gu), match => match[1]);
  const text = (quoted.length ? quoted.join(" ") : query).toLocaleLowerCase("zh-CN")
    .replace(/老师|教师|有没有|是不是|是否|必须|一定要|至少|要求|为什么|是什么意思|是什么|什么是|请问|请帮我|请用|请|教材|课本|讲义|课件|根据|结合|本课|解释|说明|原理|区别|含义|这里|这个词|这个|怎么|怎样|如何|有什么|能否|一下|里的|中的|上的|书上|课上|举例/gu, " ");
  return queryTerms(text);
}

export function projectPassageScore(terms: string[], source: ProjectSupportSource): number {
  if (!terms.length) return 0;
  const body = source.excerpt.toLocaleLowerCase("zh-CN");
  const heading = (source.type === "lecture" ? source.title : source.locator?.split("/").at(-1) ?? "").toLocaleLowerCase("zh-CN");
  const bodyHits = terms.filter(term => body.includes(term)).length;
  const matched = terms.filter(term => body.includes(term) || heading.includes(term)).length;
  if (matched < Math.min(2, terms.length) || matched / terms.length < 0.22) return 0;
  return (bodyHits + 0.35 * (matched - bodyHits)) / terms.length;
}

export function adoptedTextbookCoversQuery(terms: string[], sources: ProjectSupportSource[], pointNames: string[], query: string): boolean {
  const passages = sources.filter(source => source.type === "textbook");
  // A named two-character subject is specific; a lone generic match such as
  // “方法” is insufficient. Long course point labels may paraphrase the book.
  if (terms.length === 1 && !pointNames.some(name => query.includes(name) && name.includes(terms[0]))) return false;
  return passages.some(source => projectPassageScore(terms, source) >= 0.6);
}

function excerpt(text: string, query: string, max = 700): string {
  const paragraphs = text.split(/\n+/).filter(Boolean);
  const ranked = paragraphs.map((content, index) => ({ content, index, score: projectEvidenceRelevance(query, "", content) }))
    .sort((a, b) => b.score - a.score || a.index - b.index);
  if (text.length <= max) return text;
  const start = ranked[0]?.index ?? 0;
  return clean(paragraphs.slice(Math.max(0, start - 1)).join("\n"), max);
}

export function projectTextbookSelections(content: Partial<CourseContent>): CourseTextbookSelection[] {
  return (content.textbookSelections ?? content.courseEvidence?.selections ?? [])
    .filter(selection => Boolean(selection.revisionId))
    .map(selection => ({ ...selection, sectionIds: [...new Set(selection.sectionIds ?? [])] }))
    .sort((a, b) => Number(b.primary) - Number(a.primary));
}
export function projectSourceInScope(source: Pick<CourseEvidenceSource, "revisionId" | "sectionId">, selections: CourseTextbookSelection[]): boolean {
  return selections.some(selection => selection.revisionId === source.revisionId
    && (!selection.sectionIds.length || Boolean(source.sectionId && selection.sectionIds.includes(source.sectionId))));
}

export function adoptedProjectSources(content: Partial<CourseContent>, query: string, pointIds: string[], unitIds: string[]): ProjectSupportSource[] {
  const selections = projectTextbookSelections(content);
  const evidence = knowledgeTutorEvidence(content, pointIds, unitIds);
  const sources = new Map<string, ProjectSupportSource>();
  const add = (source: CourseEvidenceSource, body: string) => {
    if (!projectSourceInScope(source, selections) || !body.trim()) return;
    const id = `textbook:${source.revisionId}:${source.sourceBlockId || createHash("sha256").update(body).digest("hex").slice(0, 16)}`;
    if (!sources.has(id)) sources.set(id, { id, type: "textbook", title: source.textbookTitle,
      locator: source.sectionPath.join(" / "), excerpt: excerpt(body, query, 500),
      revisionId: source.revisionId, sourceBlockId: source.sourceBlockId, sectionId: source.sectionId });
  };
  for (const item of evidence.items) {
    for (const block of item.completeSourceBlocks ?? []) {
      if (!block.source && block.sourceBlockId !== item.source.sourceBlockId
        && selections.some(selection => selection.revisionId === item.source.revisionId && selection.sectionIds.length)) continue;
      add(block.source ?? { ...item.source, sourceBlockId: block.sourceBlockId }, block.content);
    }
    if (item.source.quote) add(item.source, item.source.quote);
    else if (content.courseEvidence?.items.find(value => value.id === item.id)?.kind === "source-block") add(item.source, item.content);
  }
  return [...sources.values()].sort((a, b) => projectEvidenceRelevance(query, b.title, b.excerpt)
    - projectEvidenceRelevance(query, a.title, a.excerpt)).slice(0, 3);
}

/** Complete review and weight comparisons require the entire effective rubric. */
export function wantsCompleteProjectRubric(query: string): boolean {
  const evaluation = /评价|量规|评分|标准|维度|rubric|criteria|criterion|evaluation/iu.test(query);
  return evaluation && (/全部|所有|完整|全面|逐项|逐条|每一项|每个|权重|占比|比重|\b(?:all|every|complete|full|weight)\b/iu.test(query)
    || /(?:评价标准|评分标准|量规).{0,6}(?:是什么|有哪些|包含哪些)/u.test(query));
}

/** Bound ordinary evidence to about 2,000 tokens, including citation metadata.
 * An explicitly requested complete rubric is retained alongside that budget. */
export function boundedProjectSources(sources: ProjectSupportSource[], options: { completeRubric?: boolean } = {}): ProjectSupportSource[] {
  const unique = [...new Map(sources.map(item => [item.id, item])).values()];
  const completeRubrics = options.completeRubric ? unique.filter(source => source.type === "rubric") : [];
  const ordinarySources = options.completeRubric ? unique.filter(source => source.type !== "rubric") : unique;
  let remaining = 2_000;
  const result: ProjectSupportSource[] = [];
  const estimate = (text: string) => Math.ceil([...text].reduce((sum, character) => sum + (character.charCodeAt(0) > 127 ? 1.5 : 0.3), 0));
  for (const source of ordinarySources.slice(0, 8)) {
    const overhead = estimate(JSON.stringify({ ...source, excerpt: "" }));
    const maxChars = Math.floor((remaining - overhead) / 1.5);
    if (maxChars < 80) break;
    const bounded = { ...source, excerpt: clean(source.excerpt, Math.min(maxChars, 700)) };
    const used = estimate(JSON.stringify(bounded));
    if (!bounded.excerpt || used > remaining) continue;
    result.push(bounded); remaining -= used;
  }
  return [...completeRubrics, ...result];
}

export type ProjectCourseContext = {
  content: Partial<CourseContent>;
  sources: ProjectSupportSource[];
  lectureNotes: string;
  progress?: StudentAiProgress;
};

export type ProjectEvidenceKinds = { textbook: boolean; lecture: boolean; rubric: boolean };

/** Called after route authentication; resolve the instance's frozen publication,
 * not the teacher's editable course or an arbitrary classroom supplied by a client. */
export async function resolveProjectCourseContext(input: {
  course: Course; studentId: string; query: string; includeEvidence: boolean; completeRubric?: boolean; evidenceKinds?: ProjectEvidenceKinds; signal?: AbortSignal;
}): Promise<ProjectCourseContext> {
  input.signal?.throwIfAborted();
  const instance = await prisma.classroomInstance.findFirst({
    where: { id: input.course.id, participations: { some: { enrollment: { userId: input.studentId } } } },
    select: { runtimeConfig: true, templateVersion: { select: { id: true, status: true } } },
  });
  input.signal?.throwIfAborted();
  if (!instance || !["PUBLISHED", "SUPERSEDED"].includes(instance.templateVersion.status.toUpperCase())) {
    return { content: {}, sources: [], lectureNotes: "" };
  }
  const design = await readClassroomDesign(prisma, instance.templateVersion);
  input.signal?.throwIfAborted();
  if (!design) return { content: {}, sources: [], lectureNotes: "" };
  const content = design.content;
  const mainId = design.aiLearningClassroomId || content._openmaicClassroomId;
  const savedProgress = input.course.aiLearningProgress?.[input.studentId];
  const progress = mainId && savedProgress?.classroomId === mainId && savedProgress.studentId === input.studentId ? savedProgress : undefined;
  if (!input.includeEvidence) return { content, sources: [], lectureNotes: "", progress };
  const kinds = input.evidenceKinds ?? { textbook: true, lecture: true, rubric: true };
  const completeRubric = input.completeRubric ?? wantsCompleteProjectRubric(input.query);
  const pointIds = (content.knowledgePoints ?? []).filter(point => input.query.includes(point.name)
    || projectEvidenceRelevance(input.query, point.name, point.description ?? "") >= 4).map(point => point.id);
  const resources: Array<{ id: string; completed: boolean; expectedRevision?: number }> = [];
  if (kinds.lecture && mainId && isValidClassroomId(mainId)) resources.push({ id: mainId, completed: false,
    expectedRevision: content.teachingRevisionState?.classroomRevision ?? content.teacherReviewVersion?.classroomRevision });
  const plan = content.adaptiveLearningPlan;
  if (kinds.lecture && plan?.enabled && plan.status === "teacher-confirmed" && progress?.adaptiveLearning?.enabled !== false) {
    const branches: Array<{ id: string; completed: boolean; score: number }> = [];
    for (const branch of plan.branches) {
      const id = branch.preparedResource?.classroomId;
      const run = progress?.adaptiveLearning?.branchRuns.find(value => value.branchOutlineId === branch.id && value.classroomId === id
        && ["ready", "completed"].includes(value.status));
      if (id && isValidClassroomId(id) && branch.enabled !== false && branch.status === "teacher-confirmed"
        && branch.preparedResource?.status === "ready" && run) branches.push({ id, completed: run.status === "completed",
          score: projectEvidenceRelevance(input.query, clean(branch.title), [...(branch.keyPoints ?? []), branch.objective ?? ""].join("\n"))
            + ((branch.anchorKnowledgePointIds ?? []).some(pointId => pointIds.includes(pointId)) ? 10 : 0) });
    }
    resources.push(...branches.filter(branch => branch.score > 0).sort((a, b) => b.score - a.score).slice(0, 2));
  }
  const outlines = new Map((content._openmaicSceneOutlines ?? []).map(outline => [outline.id, outline]));
  const candidates = ((await optionalLectureRead(Promise.all(resources.map(async resource => {
    const index = await readLectureIndex(resource.id).catch(() => null);
    input.signal?.throwIfAborted();
    if (!index || (resource.expectedRevision !== undefined && index.revision !== resource.expectedRevision)) return [];
    return index.pages.map(page => {
      const outline = resource.id === mainId ? outlines.get(page.outlineId) : undefined;
      const knowledgePointIds = page.knowledgePointIds.length ? page.knowledgePointIds : outline?.knowledgePointIds ?? [];
      return { ...page, knowledgePointIds, teachingUnitIds: page.teachingUnitIds.length ? page.teachingUnitIds : outline?.teachingUnitIds ?? [],
      classroomId: resource.id, fingerprint: index.fingerprint,
      completed: resource.completed || Boolean(progress?.completionModelVersion === 2
        && (progress.completedScenes.includes(page.sceneId) || progress.completedOutlineIds?.includes(page.outlineId))),
      score: projectEvidenceRelevance(input.query, page.title, page.text)
        + (knowledgePointIds.some(id => pointIds.includes(id)) ? 10 : 0) };
    });
  })), input.signal)) ?? []).flat().filter(page => page.score > 0).sort((a, b) => b.score - a.score).slice(0, 2);
  const relatedPointIds = [...new Set([...pointIds, ...candidates.flatMap(page => page.knowledgePointIds)])];
  const unitIds = [...new Set(candidates.flatMap(page => page.teachingUnitIds))];
  const adopted = kinds.textbook ? adoptedProjectSources(content, input.query, relatedPointIds, unitIds) : [];
  const lectures: ProjectSupportSource[] = candidates.map(page => ({
    id: `lecture:${page.classroomId}:${page.sceneId}:${page.fingerprint.slice(0, 12)}`, type: "lecture",
    title: page.title, locator: "本课知识讲授", excerpt: excerpt(page.text, input.query, 350),
    classroomId: page.classroomId, sceneId: page.sceneId, fingerprint: page.fingerprint, templateVersionId: instance.templateVersion.id,
  }));
  const rubrics = kinds.rubric ? effectiveRubricSources(design, instance.runtimeConfig, instance.templateVersion.id, input.query, completeRubric) : [];
  const candidatesByType = [adopted, lectures, rubrics];
  const balanced = [0, 1, 2].flatMap(index => candidatesByType.flatMap(values => values[index] ? [values[index]] : []));
  const sources = boundedProjectSources(balanced, { completeRubric });
  return { content, progress, sources,
    lectureNotes: candidates.flatMap((page, index) => sources.some(source => source.id === lectures[index].id)
      ? [`${lectures[index].id}：${page.completed ? "有本人的页面完成记录，但不能据此声称已经掌握" : "仅能确认本课提供该页，不能声称学生已经学过"}`] : []).join("\n") };
}

function effectiveRubricSources(
  design: NonNullable<Awaited<ReturnType<typeof readClassroomDesign>>>, runtimeConfig: unknown,
  templateVersionId: string, query: string, completeRubric: boolean,
): ProjectSupportSource[] {
  const content = design.content;
  // The v2 workspace uses pblConfig, including its published/default fallback.
  // Legacy classrooms expose authored requirements only; applying the v2
  // default there would invent a grading contract students were never shown.
  let rubricVersion: string | number;
  let rubricDimensions: Array<{ id: string; name: string; description: string; weight?: number }>;
  if (evaluationContractVersion(runtimeConfig) === 2) {
    const rubric = pblConfig(runtimeConfig, { schemaVersion: 2, kind: "pbl-course", design });
    rubricVersion = rubric.version;
    rubricDimensions = rubric.rubric;
  } else {
    const stageRubric = content.stagePlan?.evaluationRubric;
    const criteria = clean(content.stagePlan?.evaluationCriteria, Number.MAX_SAFE_INTEGER);
    const overall = clean(content.evaluationPlan?.overallRubric, Number.MAX_SAFE_INTEGER);
    const authoredDimensions = stageRubric?.dimensions.length ? stageRubric.dimensions : content.evaluationPlan?.dimensions ?? [];
    rubricVersion = `legacy-${stageRubric?.version ?? content.evaluationPlan?.rubricVersion ?? 0}`;
    rubricDimensions = [
      ...(criteria ? [{ id: "criteria", name: "课程评价要求", description: criteria }] : []),
      ...authoredDimensions.map(dimension => ({ id: dimension.id, name: dimension.name, description: dimension.description ?? "",
        ...(Number.isFinite(dimension.weight) ? { weight: dimension.weight } : {}) })),
      ...((!criteria || completeRubric) && overall && overall !== criteria ? [{ id: "overall", name: "课程评价要求", description: overall }] : []),
    ];
  }
  const rubricRequest = /评价|量规|评分|标准|达标|提交|检查|不足|符合|要求/u.test(query);
  const dimensions = rubricDimensions.map((dimension, index) => ({ dimension, index,
    score: projectEvidenceRelevance(query, dimension.name, dimension.description) }))
    .filter(item => rubricRequest || item.score > 0).sort((a, b) => b.score - a.score || a.index - b.index).slice(0, 2);
  const weightText = (weight?: number) => typeof weight === "number" && Number.isFinite(weight) ? ` · 权重 ${weight}%` : "";
  return completeRubric && rubricDimensions.length ? [{
    id: `rubric:${templateVersionId}:${rubricVersion}:complete`, type: "rubric",
    title: "本场课程完整评价标准", locator: "本场生效的全部评价维度与要求",
    excerpt: rubricDimensions.map(dimension => `${dimension.name}${weightText(dimension.weight)}\n${dimension.description || dimension.name}`).join("\n\n"),
    templateVersionId,
    fingerprint: createHash("sha256").update(JSON.stringify({ version: rubricVersion, dimensions: rubricDimensions })).digest("hex"),
  }] : dimensions.map(({ dimension }) => ({
    id: `rubric:${templateVersionId}:${rubricVersion}:${dimension.id}`, type: "rubric",
    title: dimension.name, locator: `本场课程评价标准${weightText(dimension.weight)}`,
    excerpt: excerpt(dimension.description || dimension.name, query, 700),
    templateVersionId,
    fingerprint: createHash("sha256").update(JSON.stringify({ version: rubricVersion, dimension })).digest("hex"),
  }));
}
