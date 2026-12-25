import type { SceneOutline } from '@/lib/openmaic/types/generation';
import { SLIDE_VISUAL_LAYOUT_VERSION, SLIDE_VISUAL_AUTHORING_VERSION, slideVisualOperation, usesSlideVisualProjection } from '@/lib/openmaic/generation/slide-visual-projection';
import { NATIVE_LECTURE_AUTHORING_VERSION, usesNativeLectureAuthoring } from '@/lib/openmaic/generation/slide-native-authoring';
import { RESTORED_SLIDE_OPERATION, usesRestoredSlideAuthoring } from '@/lib/openmaic/generation/restored-slide-authoring';
import { fingerprintGenerationValue, fingerprintSceneOutline } from './page-checkpoints';
import { fingerprintStageAuthoringInput, type PreviousStageAuthoringPrompt } from './authoring-checkpoints';
import { previousUnmeasuredDiagramPrompt, previousMeasuredDiagramPrefixPrompts, isPreviousMeasuredDiagramPrompt, restorePublishedMeasuredDiagramPrompt, RELATIONSHIP_LAYOUT_VERSION, validateDiagramPlan } from '@openmaic/generation';
import { prepareRestoredSlidePrompt, referenceSlidePromptVersion, type NativeReferencePromptVersion } from '@/lib/openmaic/generation/restored-slide-prompt';
import type { AdoptedDisplayTextPolicy } from '@/lib/course-design/page-display-groups';

/** The PPT policy is independent of curriculum, narration and quiz contracts. */
export const SLIDE_VISUAL_STRATEGY_VERSION = 'openmaic-native-4615a98d-v1';

/** Rendering can be recompiled without changing the immutable paid request. */
export function relationshipLayoutContentFingerprint(outline: SceneOutline, authoringFingerprint: string): string {
  return outline.visualIntent?.diagram ? fingerprintGenerationValue({ authoringFingerprint,
    relationshipLayoutVersion: RELATIONSHIP_LAYOUT_VERSION }) : authoringFingerprint;
}

/** Only the unfinished PPT content stage changes identity. Narration and
 * completed page checkpoints keep their original source/request contracts. */
export function slideVisualContentFingerprint(outline: SceneOutline, pageInputFingerprint: string,
  adoptedDisplayText?: AdoptedDisplayTextPolicy, nativePromptVersion?: NativeReferencePromptVersion): string {
  const displayGroups = outline.displayGroups ?? outline.teachingBrief?.teachingPlan?.displayGroups;
  let diagramOnlyReference = false;
  if (adoptedDisplayText === 'references-v1' && (nativePromptVersion === undefined || nativePromptVersion === 'v13')
    && displayGroups?.length === 0 && outline.visualIntent?.diagram) {
    try {
      validateDiagramPlan(outline.visualIntent.diagram, outline.id);
      diagramOnlyReference = true;
    } catch { /* An invalid or absent graph cannot adopt the native13 empty catalog. */ }
  }
  return usesRestoredSlideAuthoring(outline)
    ? fingerprintGenerationValue({ pageInputFingerprint, slideVisualStrategyVersion: SLIDE_VISUAL_STRATEGY_VERSION,
      ...(adoptedDisplayText === 'references-v1'
        && (displayGroups?.length || diagramOnlyReference)
        ? { adoptedDisplayText, nativePromptVersion: referenceSlidePromptVersion(nativePromptVersion) } : {}) })
    : pageInputFingerprint;
}

/** Read completed PPT stages saved before authoring gained its own version.
 * This is never a compatibility key for an unfinished raw model response. */
export function legacySlideVisualContentFingerprint(outline: SceneOutline, pageInputFingerprint: string): string {
  return usesSlideVisualProjection(outline)
    ? fingerprintGenerationValue({ pageInputFingerprint, slideVisualLayoutVersion: SLIDE_VISUAL_LAYOUT_VERSION })
    : pageInputFingerprint;
}

/** Audited completed drafts remain reusable after the authoring input changes.
 * Their raw model responses must still match the current exact request. */
export function previousSlideVisualContentFingerprints(outline: SceneOutline, pageInputFingerprint: string): string[] {
  const nativePrevious = usesNativeLectureAuthoring(outline) ? [
    NATIVE_LECTURE_AUTHORING_VERSION,
    'native-lecture-composition-v4-source-fact-sets-and-measured-paragraphs',
    'native-lecture-composition-v1',
  ].map((nativeLectureAuthoringVersion) => fingerprintGenerationValue({
    pageInputFingerprint, nativeLectureAuthoringVersion,
  })) : [];
  if (!usesSlideVisualProjection(outline)) return nativePrevious;
  return [SLIDE_VISUAL_AUTHORING_VERSION, 'ppt-visual-authoring-v10-sentence-and-process-design',
    'ppt-visual-authoring-v5-unique-bound-goals-and-facts-only-cases',
    'ppt-visual-authoring-v4-complete-case-elements-and-canonical-basis',
    'ppt-visual-authoring-v3-owned-explanation-and-claim-correspondences',
    'ppt-visual-authoring-v2-mapping-and-optional-emphasis'].map((slideVisualAuthoringVersion) =>
    fingerprintGenerationValue({ pageInputFingerprint, slideVisualLayoutVersion: SLIDE_VISUAL_LAYOUT_VERSION,
      slideVisualAuthoringVersion })).concat([
    legacySlideVisualContentFingerprint(outline, pageInputFingerprint), ...nativePrevious]);
}

export function slideVisualRequestFingerprint(contentInputFingerprint: string, system: string, prompt: string,
  images?: readonly { id: string; src: string }[]): string {
  return fingerprintGenerationValue({ contentInputFingerprint, operation: slideVisualOperation(system),
    // A single visual response belongs to its exact adopted source catalog.
    // It must never replay a legacy native response or a different page prompt.
    request: fingerprintGenerationValue({ system, prompt,
      ...(images?.length ? { images: images.map((image) => fingerprintGenerationValue(image)) } : {}) }) });
}

// The whole-page author omits this optional line if font measurement fails.
// Reconstruct only that exact original request. Never discard the source
// catalog, protected units, attachments or authored page responsibilities.
function withoutOptionalTextMeasurements(prompt: string): string | undefined {
  const lines = prompt.split('\n');
  const label = 'Optional source text measurement examples: ';
  const index = lines.findIndex(line => line.startsWith(label));
  if (index < 1 || !lines[index - 1]!.startsWith('Optional source provenance catalog (not immutable display slots): ')
    || lines.some((line, i) => i !== index && line.startsWith(label))) return;
  try {
    const values = JSON.parse(lines[index]!.slice(label.length));
    if (!Array.isArray(values) || !values.length || !values.every(value =>
      typeof value?.contentRef === 'string' && Object.keys(value).length === 4
      && [value.width, value.height, value.fontSize].every(n => Number.isFinite(n) && n > 0))) return;
  } catch { return; }
  lines.splice(index, 1);
  return lines.join('\n');
}

/** Reconstruct exact published historical contracts after an unmeasurable
 * branch becomes supported or later feasible choices extend a valid prefix.
 * The raw loader still verifies the complete original request/source/model;
 * its response is recompiled and audited before becoming usable content. */
export function previousSlideVisualRequestFingerprints(outline: SceneOutline, contentInputFingerprint: string,
  system: string, prompt: string, images?: readonly { id: string; src: string }[]): string[] {
  if (!usesRestoredSlideAuthoring(outline) || !system.includes(`## ${RESTORED_SLIDE_OPERATION}`)) return [];
  const previous = previousUnmeasuredDiagramPrompt(outline, prompt);
  const unmeasuredText = withoutOptionalTextMeasurements(prompt);
  return [...(unmeasuredText ? [unmeasuredText] : []), ...(previous === null ? [] : [previous]), ...previousMeasuredDiagramPrefixPrompts(outline, prompt)]
    .map(savedPrompt => slideVisualRequestFingerprint(contentInputFingerprint, system, savedPrompt, images));
}

/** Original metadata is a candidate, never authority to invent a new request.
 * Recompute its complete old identity using the current source and images and
 * require the saved response key to match before allowing an exact-key read. */
export function previousStoredSlideVisualRequestFingerprints(outline: SceneOutline, contentInputFingerprint: string,
  modelFingerprint: string, system: string, prompt: string, previous: readonly PreviousStageAuthoringPrompt[],
  images?: readonly { id: string; src: string }[]): string[] {
  if (!usesRestoredSlideAuthoring(outline) || !system.includes(`## ${RESTORED_SLIDE_OPERATION}`)) return [];
  const fingerprints = new Set<string>();
  const prepared = prepareRestoredSlidePrompt(system, prompt);
  for (const saved of previous.slice(0, 16)) {
    if (saved.pageKey !== outline.id || saved.stage !== 'content' || saved.modelFingerprint !== modelFingerprint
      || saved.outlineFingerprint !== fingerprintSceneOutline(outline) || saved.complete !== true
      || (saved.source !== 'scene-content' && saved.source !== `slide-visual-${slideVisualOperation(system)}`) || saved.system !== prepared.system
      || !isPreviousMeasuredDiagramPrompt(outline, prepared.prompt, saved.prompt)) continue;
    // Adapter observations contain the actually sent prepared prompt, while
    // historical request keys were computed before that deterministic step.
    const originalPrompt = restorePublishedMeasuredDiagramPrompt(outline, prompt, saved.prompt);
    if (!originalPrompt) continue;
    const originalPrepared = prepareRestoredSlidePrompt(system, originalPrompt);
    if (originalPrepared.system !== saved.system || originalPrepared.prompt !== saved.prompt) continue;
    const request = slideVisualRequestFingerprint(contentInputFingerprint, system, originalPrompt, images);
    if (fingerprintStageAuthoringInput(outline, 'content', request) === saved.inputFingerprint) fingerprints.add(request);
  }
  return [...fingerprints];
}
