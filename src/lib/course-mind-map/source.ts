import { createHash } from 'node:crypto';
import type { Course } from '@/lib/session/types';
import type { Scene } from '@/lib/openmaic/types/stage';

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => [key, canonical(item)]));
  return value;
}

export function fingerprintMindMapValue(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}

/** Extract visible authoring content without importing layout, animation or media state. */
function visibleContent(value: unknown, key = ''): unknown {
  if (typeof value === 'string') {
    if (!['content', 'text', 'label', 'title', 'caption', 'alt', 'latex', 'code', 'formula', 'html', 'labels', 'legends'].includes(key)) return undefined;
    return value.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '')
      .replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  }
  if (Array.isArray(value)) {
    const content = value.map((item) => visibleContent(item, key)).filter((item) => item !== undefined);
    return content.length ? content : undefined;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).flatMap(([name, item]) => {
      // Native chart labels and numerical values are part of the teaching content.
      const projected = visibleContent(item, name);
      return projected === undefined ? [] : [[name, projected]];
    });
    return entries.length ? Object.fromEntries(entries) : undefined;
  }
  return typeof value === 'number' && key === 'data' ? value : undefined;
}

export function courseMindMapSource(course: Course, scenes: Scene[], legacy = false) {
  const scenePointIds = new Set(scenes.flatMap((scene) => scene.knowledgePointIds ?? []));
  const points = course.content.knowledgePoints.filter((point) => legacy || scenePointIds.has(point.id));
  const mappings = course.content.courseEvidence?.mappings ?? [];
  const evidenceIds = new Set(points.flatMap((point) => {
    // An explicitly empty adoption must not revive an older retrieval match.
    if (point.evidenceItemIds !== undefined) return point.evidenceItemIds;
    if (legacy) return [];
    const sourceIds = new Set([point.id, point.sourceId, ...(point.sourceKnowledgePointIds ?? [])]);
    return mappings.filter((mapping) => mapping.status !== 'none' && sourceIds.has(mapping.sourceKnowledgePointId))
      .flatMap((mapping) => mapping.evidenceItemIds);
  }));
  // Only used to recognize already saved v1 work, never to author a new map.
  if (legacy) for (const mapping of mappings) for (const id of mapping.evidenceItemIds) evidenceIds.add(id);
  return {
    policyVersion: 'course-concept-map-v1',
    course: { id: course.id, name: course.name, learningObjectives: course.learningObjectives },
    knowledgePoints: points,
    evidence: (course.content.courseEvidence?.items ?? [])
      .filter((item) => evidenceIds.has(item.id))
      .map(({ id, title, content, source, completeSourceBlocks, sourceSequences, figureSequences }) =>
        ({ id, title, content, source, completeSourceBlocks, sourceSequences, figureSequences })),
    scenes: scenes.map((scene) => ({
      id: scene.id, type: scene.type, order: scene.order,
      knowledgePointIds: scene.knowledgePointIds ?? [],
      // Assessment content is never used to reveal answers in the navigation map.
      ...(scene.type === 'quiz' ? {} : {
        title: scene.title,
        visibleContent: visibleContent(scene.content),
        speech: (scene.actions ?? []).filter((action) => action.type === 'speech')
          .map((action) => ({ id: action.id, text: action.text })),
      }),
    })),
  };
}

export function computeCourseMindMapSourceFingerprint(course: Course, scenes: Scene[]): string {
  return fingerprintMindMapValue(courseMindMapSource(course, scenes));
}

/** Exact historical source identity prevents policy upgrades from repaying
 * completed or interrupted requests. It does not authorize new broad requests. */
export function computeLegacyCourseMindMapSourceFingerprint(course: Course, scenes: Scene[]): string {
  return fingerprintMindMapValue(courseMindMapSource(course, scenes, true));
}

export function isCourseMindMapSourceFingerprintCurrent(fingerprint: string, course: Course, scenes: Scene[]): boolean {
  return fingerprint === computeCourseMindMapSourceFingerprint(course, scenes)
    || fingerprint === computeLegacyCourseMindMapSourceFingerprint(course, scenes);
}

export function computeCourseMindMapBindingFingerprint(scenes: Scene[]): string {
  return fingerprintMindMapValue(scenes.map((scene) => ({
    id: scene.id, type: scene.type, knowledgePointIds: scene.knowledgePointIds,
    speech: (scene.actions ?? []).filter((action) => action.type === 'speech').map((action) => ({
      id: action.id, text: action.text, audioId: action.audioId, audioUrl: action.audioUrl,
      audioInvalidated: action.audioInvalidated, alignment: action.speechAlignment,
    })),
  })));
}
