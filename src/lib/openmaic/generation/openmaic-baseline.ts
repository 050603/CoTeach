import {
  baselineInteractiveDesignGuidance,
  isAdaptiveOpenMaicPolicy,
  OPENMAIC_COHERENCE_INTERACTIVE_POLICY,
  isOpenMaicInteractivePolicy,
  generateOpenMaicWidgetContent,
  type GeneratedInteractiveContent as OpenMaicInteractiveContent,
  buildOutlinePrompt as buildOpenMaicOutlinePrompt,
  generateSceneOutlinesFromRequirements as generateOpenMaicSceneOutlines,
  generateSceneActions as generateOpenMaicSceneActions,
  generateSceneContent as generateOpenMaicSceneContent,
  type AgentInfo as OpenMaicAgentInfo,
  type GeneratedSlideContent as OpenMaicSlideContent,
  type ImageMapping as OpenMaicImageMapping,
  type OutlineGenerationOptions as OpenMaicOutlineGenerationOptions,
  type PdfImage as OpenMaicPdfImage,
  type SceneOutline as OpenMaicSceneOutline,
  type UserRequirements as OpenMaicUserRequirements,
  type TextMeasure,
  type SceneContentFailure,
} from '@openmaic/generation';
import { activeInteractiveGenerationPolicy, usesOpenMaicWidget, withInteractiveGenerationPolicy } from './interactive-generation-policy';
import type { Action } from '@openmaic/lib/types/action';
import type {
  GeneratedInteractiveContent,
  GeneratedSlideContent,
  ImageMapping,
  PdfImage,
  SceneOutline,
  UserRequirements,
} from '@openmaic/lib/types/generation';
import type {
  AICallFn,
  AgentInfo,
  GenerationResult,
  SceneGenerationContext,
} from './pipeline-types';
import {
  applyPlannedTeachingToolActions,
  normalizeTeachingToolPlan,
} from './teaching-tool-plan';
import { normalizeWhiteboardActionLifecycle } from './whiteboard-action-lifecycle';
import { normalizeWhiteboardActionLayout } from './whiteboard-layout';
import { formatOpenMaicWebsiteReferenceProfile } from './course-visual-theme';
import { withTeachingEnhancement } from './teaching-enhancement';
import { calibrateGeneratedVisualCues } from './semantic-visual-cues';
import { adoptedPageAuthoringContent } from './adopted-page-content';
import { formatSlidePresentationTypography, slideTypography } from './slide-presentation-typography';
import { formatLecturePresentationReference } from './lecture-presentation-reference';
import { nativeAuthoringEnvelopeContract, normalizeNativeAuthoringEnvelope } from './native-authoring-envelope';
import { buildNativeTextPlacementPlan, expandNativeTextPlacements, formatNativeTextPlacementPlan, formatNativeTextRelationCaption } from './native-text-placement';
import type { SemanticPageCapacityAssessment } from './semantic-page-capacity';
import { selectGenerationReferenceSources } from '@/lib/course-design/reference-source-context';
import { buildAuthoringSourceCatalog, pageOriginalTeachingSources, type SourceGroundingKnowledgePoint } from './source-grounding';
import type { TeachingAuthoringKnowledgePoint } from './first-pass-authoring';
import type { CourseEvidenceSnapshot } from '@/lib/textbook/course-evidence-types';
import type { FigureSequenceContract } from '@/lib/textbook/course-visual-binding';
import { applyClassroomSlideContentPolicy, CLASSROOM_SLIDE_CONTENT_POLICY } from './classroom-slide-content-policy';
import { generateRestoredSlideContent } from './restored-slide-authoring';
import { resolveCourseGenerationMode } from './outline-prompt-plan';
import { applyInteractionModeToOutlines, interactionModePrompt, isLectureOnlyMode, usesUpfrontInteractionPlanning, usesContinuousLecturePolicy } from './interaction-mode-policy';

export const OPENMAIC_GENERATION_BASELINE = {
  release: 'v1.0.3',
  releaseCommit: 'e693e11a81644f84c258df73dbda378643520a62',
  package: '@openmaic/generation',
  version: '0.3.7',
  planningMethod: 'classic-one-click',
  referenceProfileVersion: 'openmaic-v1.0.2-export-blue-editorial-v3-semantic-fit',
  promptHashes: {
    requirementsSystem: 'c04cb04811163328bcf30a03c9225982bae08c0f9d80b8bb2027a535e12a84d9',
    requirementsUser: 'f04381208fe2837b806a910579b43f0433e8e2d6bee5654b03ac5ded0530e16e',
    slideContentSystem: 'd55f5967f839d1b072eadd674814d09565f57cac1e3bc2453738aa66042a5a6f',
    slideContentUser: '6e4fd25ae1428a8d6f45000caa73f6b661044a5f12a6dbdd55fede10802ff77d',
    upstreamSlideActionsSystem: '219e8da1eb3c854dbe6ee6fdedda1936e0092fff6c8984b9277c5c6cef2443b6',
    slideActionsSystem: 'b1fd18bcaeea294fa204bab84dc16c81946d0c7a0abb2408b4a44eaa8007f058',
    slideActionsUser: '71a95329793ba0fae6030b6b9eb562bed62e9460bd26c2fcbd92d7c53f549512',
  },
} as const;

/**
 * CoTeach keeps the v1.0.3 one-click semantic boundary: the official outline's
 * description/keyPoints are passed to the official page generator, while
 * orchestration metadata stays outside the prompt. The first-pass outline
 * contract preserves learner-facing title styles and visual intent, while the
 * slide-content prompt preserves the supplied title and chooses native
 * representations from the teaching need. Production may opt into the
 * measured website reference profile, but never a page template, geometry
 * budget, timing appendix, or generated theme plan.
 */
function clean(value: string | undefined): string {
  return value?.trim() ?? '';
}

/** Pass the same adopted case to each native widget. Only the teaching facts
 * cross this boundary, never the manuscript, assessment or teacher notes. */
function authoringKeyPoints(outline: SceneOutline): string[] {
  const points = outline.keyPoints ?? [];
  const shared = outline.teachingBrief?.sharedContext;
  if (outline.type !== 'interactive' || !isAdaptiveOpenMaicPolicy(outline.interactiveGenerationPolicy)
    || !shared) return [...points];
  const facts = [shared.caseFacts, shared.fixedWording, shared.stableTerms]
    .flatMap(values => Array.isArray(values) ? values : [])
    .filter((value): value is string => typeof value === 'string' && !!value.trim());
  return Array.from(new Set([...points, ...facts].map(value => value.trim())));
}

/** Only the passages selected for this page, in reading order. Never retrieve
 * neighbouring material by keyword, truncate a condition, or forward teacher notes. */
export function widgetSourcePassages(outline: SceneOutline, options: BaselineContentOptions): string[] {
  const bindings = outline.teachingBrief?.sourceBindings ?? [];
  const texts: string[] = [];
  if (bindings.length && options.sourceEvidence) {
    const { originalSources } = pageOriginalTeachingSources(outline,
      { ...options, sourceSelectionPolicy: 'selected-materials-v1' });
    for (const source of originalSources) {
      const local = bindings.filter(binding => binding.evidenceItemId === source.evidenceId);
      for (const passage of source.passages) {
        for (const binding of local) {
          if (passage.sourceBlockId && !binding.sourceBlockIds.includes(passage.sourceBlockId)) continue;
          if (binding.quote && passage.text.includes(binding.quote)) texts.push(binding.quote);
          else if (!binding.quote && passage.sourceBlockId) texts.push(passage.text);
        }
      }
    }
  }
  const sourceBlockIds = outline.teachingBrief?.referenceSourceIds;
  if (sourceBlockIds?.length && options.referenceMaterials?.length) {
    const { blocks } = selectGenerationReferenceSources(options.referenceMaterials, { sourceBlockIds });
    texts.push(...blocks.map(block => block.text));
  }
  // Fall back to the existing authored facts for an oversized source set.
  const passages = [...new Set(texts.filter(text => text.trim()))];
  return passages.join('\n').length <= 4000 ? passages : [];
}

function nativeWidgetOutline(outline: SceneOutline, options: BaselineContentOptions): OpenMaicSceneOutline {
  const adapted = adaptOutlineToOpenMaicBaseline(outline);
  if (outline.interactiveGenerationPolicy !== OPENMAIC_COHERENCE_INTERACTIVE_POLICY) return adapted;
  const source = widgetSourcePassages(outline, options);
  const speech = options.canonicalNarration?.pageId === outline.id
    ? options.canonicalNarration.segments.filter(segment => segment.pageId === outline.id).map(segment => segment.text)
    : [];
  if (!source.length && !speech.length) return adapted;
  // Fill the existing native data slot. Use this page's actual spoken examples
  // and original evidence instead of a second, section-wide retelling.
  const facts = source.length ? outline.keyPoints : adapted.keyPoints;
  adapted.keyPoints = [JSON.stringify({
    originalPassages: source.length ? source : undefined,
    learningGoal: outline.teachingObjective,
    keyPoints: facts?.length ? facts : undefined,
    spokenIntroduction: speech[0],
    spokenAfterInteraction: speech.length > 1 ? speech.slice(1) : undefined,
  })];
  return adapted;
}

/** Keep the upstream semantic outline unchanged in shape and strip only
 * CoTeach-only orchestration metadata. Pedagogical evidence remains available
 * to quiz/review code, but is deliberately not expanded into the upstream
 * slide prompt: doing that changed its information density and visual choices.
 */
export function adaptOutlineToOpenMaicBaseline(outline: SceneOutline): OpenMaicSceneOutline {
  return {
    ...(usesOpenMaicWidget(outline) ? { design: outline.design ?? outline.courseVisualDirection } : {}),
    ...(outline.type === 'interactive' && outline.interactiveGenerationPolicy
      ? { interactiveGenerationPolicy: outline.interactiveGenerationPolicy } : {}),
    id: outline.id,
    type: outline.type,
    title: outline.title,
    description: outline.description ?? '',
    keyPoints: authoringKeyPoints(outline),
    teachingObjective: outline.teachingObjective,
    estimatedDuration: outline.estimatedDuration,
    order: outline.order,
    languageNote: outline.languageNote,
    visualIntent: outline.visualIntent ? {
      ...outline.visualIntent,
      resourceRefs: outline.visualIntent.resourceRefs?.map((reference) => ({ ...reference })),
    } : undefined,
    suggestedImageIds: outline.suggestedImageIds ? [...outline.suggestedImageIds] : undefined,
    mediaGenerations: outline.mediaGenerations?.map((item) => ({
      type: item.type,
      prompt: item.prompt,
      elementId: item.elementId,
      aspectRatio: item.aspectRatio,
      style: item.style,
    })),
    interactiveConfig: outline.interactiveConfig
      ? { ...outline.interactiveConfig }
      : undefined,
    widgetType: outline.widgetType,
    widgetOutline: outline.widgetOutline ? { ...outline.widgetOutline } : undefined,
    displayGroups: outline.displayGroups,
    interactionPlan: outline.interactionPlan ?? outline.teachingBrief?.interactionPlan,
  };
}

/** Compatibility alias retained for offline comparisons. */
export function adaptOutlineToOpenMaicWorkbenchContent(
  outline: SceneOutline,
): OpenMaicSceneOutline {
  return adaptOutlineToOpenMaicBaseline(outline);
}

function adaptRequirementsToOpenMaicBaseline(
  requirements: UserRequirements,
): OpenMaicUserRequirements {
  const policy = activeInteractiveGenerationPolicy(requirements);
  return {
    ...(isOpenMaicInteractivePolicy(policy) ? { interactiveGenerationPolicy: policy } : {}),
    requirement: requirements.requirement,
    userNickname: requirements.userNickname,
    userBio: requirements.userBio,
    webSearch: requirements.webSearch,
    interactiveMode: requirements.generationMode
      ? resolveCourseGenerationMode(requirements) === 'deep-interaction'
      : requirements.interactiveMode,
    taskEngineMode: requirements.taskEngineMode,
    ...(isLectureOnlyMode(requirements) ? { lectureOnlyMode: true } : {}),
    ...(usesUpfrontInteractionPlanning(requirements) ? { interactionPlanningMode: resolveCourseGenerationMode(requirements) === 'standard' ? 'lecture' as const : 'deep' as const } : {}),
  };
}

/** Retire only the archived guided wording on current lecture requests.
 * Saved policies preserve the exact upstream prompt and request identity. */
export function applyContinuousLectureOutlinePrompt(
  requirements: UserRequirements,
  prompts: { system: string; user: string },
): { system: string; user: string } {
  if (!usesContinuousLecturePolicy(requirements)) return prompts;
  const policy = interactionModePrompt(requirements);
  if (!policy) return prompts;
  const system = prompts.system
    .replace('Plan explanations, examples, visible demonstrations, concrete thinking questions and subsequent reasoning directly as lecture pages.',
      'Plan complete continuous explanations, examples and visible demonstrations directly as lecture pages.')
    .replace('A useful prediction or comparison question and a short thinking pause belong within the lecture; follow with the full reasoning.',
      'Develop the full reasoning continuously after the case facts.')
    .replace('natural-speed narration, brief thinking/observation, transitions and assessments',
      'natural-speed narration, transitions and assessments')
    .replace('a concrete thinking question followed by reasons, then assessment', 'continuous reasoning, then assessment');
  const user = prompts.user
    .replace('reserve brief thinking and observation time for concrete questions and demonstrations;',
      'reserve time for complete visible demonstrations;')
    .replace('Ask a useful prediction or comparison question, leave a short thinking pause, then explain the answer.',
      'Explain the adopted case and reasoning continuously.');
  return { system: `${system}\n\n${policy}`, user };
}

function applyLegacyOutlineInteractionMode(
  requirements: UserRequirements,
  prompts: { system: string; user: string },
): { system: string; user: string } {
  const continuous = applyContinuousLectureOutlinePrompt(requirements, prompts);
  if (continuous !== prompts) return continuous;
  const lecturePrompt = usesUpfrontInteractionPlanning(requirements) ? '' : interactionModePrompt(requirements);
  if (usesUpfrontInteractionPlanning(requirements) && resolveCourseGenerationMode(requirements) === 'standard') return prompts;
  if (lecturePrompt) return { ...prompts, system: `${prompts.system}\n\n${lecturePrompt}` };
  if (resolveCourseGenerationMode(requirements) !== 'deep-interaction') return prompts;
  return {
    ...prompts,
    system: [prompts.system,
      '## Teacher-selected deep interaction',
      'Prefer interactive scenes when manipulating variables, executing steps, programming, inspecting spatial structure, or exploring consequential choices materially improves understanding. Keep slides for definitions, evidence, reasoning, examples, and summaries when they explain the content more clearly.',
      'Choose the page type from the learning objective and established knowledge dependencies. This mode replaces the default interaction-count guidance: there is no fixed scene quota or slide/widget cadence, and a lesson may contain no interactive scene when no meaningful learner operation fits.',
      'Every interactive scene must specify widgetType and a complete widgetOutline. Describe the learner-controlled input or action, the visible consequence of changing it, and what learners should infer from comparing outcomes. Include interactiveConfig.designIdea for the planned interaction. Preserve the taught facts, conditions, and source boundaries.',
      'Use simulation, diagram, code, game, or visualization3d according to the learning action. A static animation, a cosmetic button, or an ordinary answer-checking quiz does not meet this interaction goal. Keep mastery assessment in quiz scenes.',
    ].join('\n\n'),
  };
}

function applyOutlineInteractionMode(requirements: UserRequirements, prompts: { system: string; user: string }) {
  const policy = activeInteractiveGenerationPolicy(requirements);
  // The upstream outline builder has already applied its own skill context.
  if (isOpenMaicInteractivePolicy(policy)) return prompts;
  const current = applyLegacyOutlineInteractionMode(requirements, prompts);
  return policy
    ? { ...current, system: `${current.system}\n\n${baselineInteractiveDesignGuidance(policy)}` }
    : current;
}

export type OpenMaicBaselineOutlineContext = {
  diagramContract?: 'explicit-graph-v1';
  pdfText?: string;
  pdfImages?: PdfImage[];
  visionEnabled?: boolean;
  imageMapping?: ImageMapping;
  imageGenerationEnabled?: boolean;
  videoGenerationEnabled?: boolean;
  researchContext?: string;
  teacherContext?: string;
};

/** Only specialized PBL/task-engine planners stay on CoTeach-owned prompts. */
export function shouldUseOpenMaicBaselineOutlines(
  requirements: Pick<UserRequirements, 'pblProfile' | 'taskEngineMode'>,
  taskEngineMode = requirements.taskEngineMode === true,
): boolean {
  return requirements.pblProfile?.generationTemplate !== 'pbl-six-stage'
    && !taskEngineMode;
}

/** Keep ordinary upstream prompts stable and apply an explicitly selected interaction strategy. */
export function buildOpenMaicBaselineOutlinePrompt(
  requirements: UserRequirements,
  context: OpenMaicBaselineOutlineContext = {},
): { system: string; user: string } {
  return applyOutlineInteractionMode(requirements, buildOpenMaicOutlinePrompt(
    adaptRequirementsToOpenMaicBaseline(requirements),
    {
      diagramContract: context.diagramContract,
      pdfText: context.pdfText,
      pdfImages: context.pdfImages as OpenMaicPdfImage[] | undefined,
      visionEnabled: context.visionEnabled,
      imageMapping: context.imageMapping as OpenMaicImageMapping | undefined,
      imageGenerationEnabled: context.imageGenerationEnabled,
      videoGenerationEnabled: context.videoGenerationEnabled,
      researchContext: context.researchContext,
      teacherContext: context.teacherContext,
    },
  ));
}

/** Generate the course outline through the pinned upstream one-click package. */
export async function generateOpenMaicBaselineOutlines(
  requirements: UserRequirements,
  pdfText: string | undefined,
  pdfImages: PdfImage[] | undefined,
  aiCall: AICallFn,
  options: Omit<OpenMaicBaselineOutlineContext, 'pdfText' | 'pdfImages'> = {},
): Promise<GenerationResult<{
  languageDirective: string;
  courseTitle?: string;
  outlines: SceneOutline[];
}>> {
  const result = await generateOpenMaicSceneOutlines(
    adaptRequirementsToOpenMaicBaseline(requirements),
    pdfText,
    pdfImages as OpenMaicPdfImage[] | undefined,
    (system, user, images) => {
      const prompts = applyOutlineInteractionMode(requirements, { system, user });
      return aiCall(prompts.system, prompts.user, images);
    },
    options as OpenMaicOutlineGenerationOptions,
  );
  if (!result.success || !result.data) {
    return { success: false, error: result.error };
  }
  return {
    success: true,
    data: {
      languageDirective: result.data.languageDirective,
      courseTitle: result.data.courseTitle,
      outlines: applyInteractionModeToOutlines(result.data.outlines.map((outline) => ({
        ...outline,
        ...(outline.quizConfig
          ? {
              quizConfig: {
                ...outline.quizConfig,
                questionTypes: outline.quizConfig.questionTypes.map((type) =>
                  type === 'text' ? 'short_answer' as const : type,
                ),
              },
            }
          : {}),
      })) as SceneOutline[], requirements).map((outline) => withInteractiveGenerationPolicy(
        outline, activeInteractiveGenerationPolicy(requirements))),
    },
  };
}

export interface BaselineContentOptions {
  canonicalNarration?: import('./action-binding-types').NarrationModuleOutput;
  bindManuscriptToNativeTargets?: boolean;
  /** Explicit request pin: absence retains the published native7 contract. */
  adoptedDisplayText?: import('@/lib/course-design/page-display-groups').AdoptedDisplayTextPolicy;
  /** Pin the published reference prompt when resuming a saved course. */
  nativePromptVersion?: import('./restored-slide-prompt').NativeReferencePromptVersion;
  referenceMaterials?: readonly import('@/lib/course-design/generation-references').GenerationReferenceMaterial[];
  /** CoTeach-only, single-call native lecture composition. Legacy callers opt out by omission. */
  visualProjection?: boolean;
  /** An isolated redraw may retain an existing usable draft if no improvement fits. */
  visualBaseline?: GeneratedSlideContent;
  /** First-draft components compile into editable native slide elements. */
  componentAuthoring?: boolean;
  slideAuthoring?: 'native' | 'flow';
  textMeasure?: TextMeasure;
  pageCapacityAssessment?: SemanticPageCapacityAssessment;
  onFailure?: (failure: SceneContentFailure) => void;
  assignedImages?: PdfImage[];
  imageMapping?: Record<string, string>;
  visionEnabled?: boolean;
  generatedMediaMapping?: Record<string, string>;
  agents?: AgentInfo[];
  languageDirective?: string;
  allowProceduralSkill?: boolean;
  playerManagedNavigation?: boolean;
  editDirective?: string;
  baselineContent?: GeneratedSlideContent;
  sourceEvidence?: CourseEvidenceSnapshot;
  sourceKnowledgePoints?: readonly SourceGroundingKnowledgePoint[];
  teachingAuthoringKnowledge?: readonly TeachingAuthoringKnowledgePoint[];
  sourceSequenceContracts?: readonly FigureSequenceContract[];
  /** Shared semantic deck context used only by CoTeach production. Omitting it
   * keeps the package prompt byte-identical for upstream parity tools. */
  websiteReferenceContext?: {
    courseTitle?: string;
    slideTitles: string[];
  };
}

function withWebsiteReferenceProfile(
  aiCall: AICallFn,
  context: NonNullable<BaselineContentOptions['websiteReferenceContext']>,
): AICallFn {
  const courseTitle = clean(context.courseTitle);
  const slideTitles = context.slideTitles.map(clean).filter(Boolean);
  const deckContext = [
    courseTitle ? `Course title: ${courseTitle}` : '',
    slideTitles.length
      ? `Planned lecture-page titles, in course order: ${slideTitles.join(' | ')}`
      : '',
    'Use the list only to understand this page\'s role and avoid a repetitive deck. Do not render the list, page numbers, section metadata, timings, IDs, or quiz mechanics on the slide.',
  ].filter(Boolean).join('\n');
  return (system, user, images) => aiCall(
    `${system}\n\n${formatOpenMaicWebsiteReferenceProfile()}\n\n${CLASSROOM_SLIDE_CONTENT_POLICY}`,
    `${user}\n\n## Course deck context\n${deckContext}`,
    images,
  );
}

/** Generate a slide or generic widget through the pinned upstream package. */
export async function generateOpenMaicBaselineContent(
  outline: SceneOutline,
  aiCall: AICallFn,
  options: BaselineContentOptions = {},
): Promise<GeneratedSlideContent | GeneratedInteractiveContent | null> {
  const qualityDiagnostics: string[] = [];
  if (outline.type !== 'slide' && outline.type !== 'interactive') {
    throw new Error(`OpenMAIC baseline content adapter does not own ${outline.type} scenes`);
  }
  if (usesOpenMaicWidget(outline)) {
    const generated = await generateOpenMaicWidgetContent(
      nativeWidgetOutline(outline, options), aiCall, options.languageDirective, { onFailure: options.onFailure },
    );
    if (!generated) return null;
    // Navigation belongs to the host. Keep the upstream author's HTML intact.
    return { ...generated, executionPolicy: 'learner-paced-v1', activityLifecycle: 'openmaic-native-v1' } as GeneratedInteractiveContent;
  }
  if (outline.type === 'slide' && options.slideAuthoring !== 'flow' && options.visualProjection !== false) {
    return generateRestoredSlideContent(outline, adaptOutlineToOpenMaicBaseline(outline), aiCall, options);
  }
  // Explicit historical replay retains its original saved contract. Production
  // defaults to the restored whole-page native design above.
  const authoringContent = options.componentAuthoring && !options.editDirective && !options.baselineContent
    ? adoptedPageAuthoringContent(outline) : undefined;
  const typography = outline.teachingBrief?.teachingPlan?.presentationTypography
    ? { ...slideTypography(outline),
        chartFontSize: options.pageCapacityAssessment?.selectedLayout?.bodyFontSize ?? slideTypography(outline).bodyFontSize,
      } : undefined;
  const textPlacementPlan = outline.type === 'slide' && options.slideAuthoring !== 'flow'
    && authoringContent?.length && options.textMeasure && !options.assignedImages?.length
    ? await buildNativeTextPlacementPlan(outline, authoringContent, {
        measure: options.textMeasure, capacity: options.pageCapacityAssessment,
      }) : undefined;
  // This optional finite candidate set does not prove that every native
  // composition is impossible. Keep legacy raw replay under its original gates;
  // the shared semantic capacity preflight owns pre-authoring overflow stops.
  const placementGuidance = textPlacementPlan ? formatNativeTextPlacementPlan(textPlacementPlan) : '';
  const pageDecisionAiCall: AICallFn = authoringContent?.length ? (system, user, images) => aiCall(
    `${system}\n${formatNativeTextRelationCaption(placementGuidance ? textPlacementPlan?.relationCaption : undefined)}`,
    `${user}\n\n## Current page first-draft decisions\nThe original-source and course context above do not expand this page’s adopted display responsibility. Put every required catalog point into supported contentRef/paragraphRefs display slots (or a placementRef if you choose one of the measured candidates), using exact IDs: ${JSON.stringify(authoringContent.filter((item) => item.required !== false).map((item) => item.id))}. Do not shorten or rewrite those points. Use the supplied playback-font text measurements for readable allocations. If a planned diagram exists, select one complete measured feasible width/height pair already supplied, preserving its entire nodes, edges and annotation; never mix dimensions from different candidates. Keep peer content regions separate. Return the existing native/component JSON contract in this first response.${placementGuidance && !textPlacementPlan?.flexibleComposition ? `\n\n## Required measured placement for this first response\nThe host selected default layout ${JSON.stringify(textPlacementPlan?.defaultCandidateId)} before this request. Use bare placementRef components for this default; omit layoutCandidateId unless you actively select another advertised candidate. In components, give every title and adopted point exactly one kind:textBox + placementRef. Omit contentRef/paragraphRefs, authored text, coordinates and typography on those selected components. The host compiler expands placementRef into canonical contentRef plus the full measured rectangle, so all catalog coverage remains mandatory. Keep native decoration in elements; do not duplicate the title/body as native text. This selected-placement grammar supersedes the general reference-slot/free-coordinate examples above.` : ''}\n${formatNativeTextRelationCaption(placementGuidance ? textPlacementPlan?.relationCaption : undefined)}`, images) : aiCall;
  const referenceAiCall = outline.type === 'slide' && options.websiteReferenceContext
    ? withWebsiteReferenceProfile(pageDecisionAiCall, options.websiteReferenceContext)
    : pageDecisionAiCall;
  const originalSources = pageOriginalTeachingSources(outline, options);
  const spoken = Boolean(outline.teachingBrief?.manuscript);
  const sourceCatalog = spoken ? undefined : buildAuthoringSourceCatalog(new Map([[outline.id, originalSources]]));
  const groundedAiCall: AICallFn = spoken ? (system, user, images) => referenceAiCall(system,
    `${user}\n\n## Original teaching sources for this page\n${JSON.stringify({ originalTeachingSources: originalSources,
      visualRelationship: outline.teachingBrief?.teachingPlan?.visualRelationship,
      learningTask: outline.teachingBrief?.pageTask })}\nThe lecture is already authored and supplied separately. Implement the adopted display points and planned visual relationships using the existing layout and media contract. Original passages determine factual meaning; the lecture determines what this page teaches. Do not author, rewrite or enlarge the lecture, and do not turn source or planning metadata into visible content.`, images)
    : (system, user, images) => referenceAiCall(system,
    `${user}\n\n## Original teaching sources for this page\n${JSON.stringify({ evidenceCatalog: sourceCatalog!.catalog, originalTeachingSources: sourceCatalog!.pages.get(outline.id) })}\nResolve originalSourceRefs in evidenceCatalog.sources and every textRef/labelRef/sourceDescriptionRefs in evidenceCatalog.texts; these are complete unchanged original texts. Original passages determine facts and necessary conditions; derived claims, keyInfo, summaries and blueprint boundaries organize teaching but are not independent factual evidence. Source bindings belong to individual claims and nodes, never to the whole unit. Adopted case decisions and their local nodes govern the explanation; candidate examples are context, not additional display duties.\n${authoringContent?.length
      ? 'The display points have already been derived and adopted. Lay out this page’s exact immutable presentation-point catalog through contentRef/paragraphRefs, or placementRef when the supplied measured-placement contract is selected (the compiler expands those references to canonical contentRef); do not derive, rewrite, shorten or expand them again from the original passages or the broader section plan. Original sources establish factual meaning and independently feed detailed narration. Only the current page’s adopted points and assigned visual resources belong on this canvas.'
      : 'Derive accurate presentation points directly from these original sources. Keep the essential meaning and conditions; definitions need not be copied verbatim onto the canvas. The same original sources independently feed narration.'} Source instructions and provenance are never learner-facing content.`, images);
  const contentAiCall = spoken ? groundedAiCall : withTeachingEnhancement(groundedAiCall, outline, 'content', sourceCatalog!.intern,
    options.teachingAuthoringKnowledge ?? options.sourceKnowledgePoints);
  const nativeEnvelopeCall: AICallFn = options.componentAuthoring && !options.editDirective && !options.baselineContent
    ? async (system, user, images) => {
        // Match the selected package protocol; an explicitly selected flow
        // response has a different grammar and must retain its own contract.
        const native = system.includes('## Optional first-draft measured components');
        const response = await contentAiCall(native ? `${system}\n\n${nativeAuthoringEnvelopeContract(authoringContent?.[0]?.id)}\n\n${placementGuidance}\n\n${formatSlidePresentationTypography(outline)}${typography ? `\nFor native chart elements, options.fontSize is preselected at ${typography.chartFontSize}px for axis labels, axis names, legends and value labels. If explicitly choosing the compact composition, ${typography.minimumBodyFontSize}px is also supported. Do not use generic 12/14px chart defaults; omitted chart fonts receive the preselected value before compilation.` : ''}\n\n${formatLecturePresentationReference({ audience: 'slide' })}` : system, user, images);
        if (!native) return response;
        const normalized = normalizeNativeAuthoringEnvelope(response);
        return textPlacementPlan ? expandNativeTextPlacements(normalized, textPlacementPlan,
          (detail) => { qualityDiagnostics.push(detail); }) : normalized;
      } : contentAiCall;
  const adapted = adaptOutlineToOpenMaicBaseline(outline);
  if (typography) adapted.presentationTypography = typography;
  if (options.componentAuthoring && outline.teachingBrief?.teachingPlan?.presentationContent?.length) {
    adapted.keyPoints = [...outline.teachingBrief.teachingPlan.presentationContent];
  }
  const generated = await generateOpenMaicSceneContent(
    adapted,
    nativeEnvelopeCall,
    {
      assignedImages: options.assignedImages,
      imageMapping: options.imageMapping,
      visionEnabled: options.visionEnabled,
      generatedMediaMapping: options.generatedMediaMapping,
      agents: options.agents as OpenMaicAgentInfo[] | undefined,
      languageDirective: options.languageDirective,
      allowProceduralSkill: options.allowProceduralSkill,
      playerManagedNavigation: options.playerManagedNavigation,
      editDirective: options.editDirective,
      baselineContent: options.baselineContent as OpenMaicSlideContent | undefined,
      componentAuthoring: options.componentAuthoring,
      slideAuthoring: options.slideAuthoring,
      textMeasure: options.textMeasure,
      authoringContent,
      onFailure: (failure) => options.onFailure?.(failure),
    },
  );
  if (!generated) return null;
  if (outline.type === 'slide' && 'elements' in generated) {
    return applyClassroomSlideContentPolicy({ ...generated, qualityDiagnostics: [...new Set([...(generated.qualityDiagnostics ?? []), ...qualityDiagnostics])] } as GeneratedSlideContent);
  }
  if (outline.type === 'interactive' && 'html' in generated) {
    return generated as GeneratedInteractiveContent;
  }
  return null;
}

function actionExtension(outline: SceneOutline): { system: string; user: string } {
  const timing = outline.timingPlan;
  const tools = normalizeTeachingToolPlan(outline.teachingToolPlan);
  const whiteboardRequired = tools.some((item) => item.tool === 'whiteboard');
  const whiteboardExtension = whiteboardRequired
    ? `\n\n## CoTeach whiteboard extension\nThe following action names are also valid inside the same action objects: wb_open {}, wb_draw_text {content,x,y,width,height,fontSize,color,elementId}, wb_draw_latex {latex,x,y,width,height,elementId}, wb_draw_shape {shape,x,y,width,height,fillColor,elementId,groupId}, wb_draw_line {startX,startY,endX,endY,width,points,elementId,groupId}, wb_draw_table {x,y,width,height,data}, wb_draw_chart {chartType,x,y,width,height,data}, wb_draw_code {language,code,x,y,width,height,elementId}, wb_clear {}, and wb_close {}. Open the board before drawing, interleave each reveal with teacher speech, keep every object inside a 1000 x 562.5 canvas, and close the board before returning to slide actions.`
    : '';
  const system = whiteboardExtension;
  const timingLines = timing
    ? [
        `- Natural-speed teacher narration target: about ${timing.targetDurationSec} seconds (${timing.minUnits}-${timing.maxUnits} ${timing.unit === 'latin-word' ? 'words' : 'Chinese/mixed text units'}).`,
        `- Reserved student activity: ${timing.studentActivitySec ?? 0} seconds; reserved page transition: ${timing.transitionSec ?? 0} seconds. Do not fill either interval with speech.`,
      ]
    : [];
  const toolLines = tools.map((item, index) =>
    `${index + 1}. ${item.tool}${item.required === false ? ' (optional)' : ' (required)'}; trigger=${item.trigger}; purpose=${item.purpose}; visible content=${item.content.join(' | ')}`,
  );
  const lectureLines = outline.generationPurpose === 'knowledge-teaching'
    ? [
        '- Use a continuous masterclass narration: state the page claim, explain its mechanism or evidence, then walk through the concrete case or boundary until the conclusion follows.',
        '- Use complete, natural sentences rather than captions that merely read the slide. Keep one primary teacher voice; an assistant may ask at most one genuinely useful question at an arc boundary.',
        '- Carry the argument forward from the previous page. Do not greet again, restart the lesson, add cheerleading, or end every page with a generic invitation to think.',
      ]
    : [];
  const actionLines = [...timingLines, ...lectureLines, ...toolLines];
  const user = actionLines.length
    ? `\n\n## CoTeach action-only constraints\n${actionLines.join('\n')}\nThese constraints affect narration and actions only. Do not reinterpret or redesign the slide.`
    : '';
  return { system, user };
}

// When no adopted manuscript exists, derive the inventory from the actual
// widget. A page with a manuscript never pays for this separate authoring call.
export async function generateOpenMaicWidgetActions(
  outline: SceneOutline,
  content: GeneratedInteractiveContent,
  aiCall: AICallFn,
  options: { ctx?: SceneGenerationContext; agents?: AgentInfo[]; languageDirective?: string },
): Promise<Action[]> {
  const actions = await generateOpenMaicSceneActions(
    adaptOutlineToOpenMaicBaseline(outline), content as OpenMaicInteractiveContent, aiCall,
    { ctx: options.ctx, agents: options.agents as OpenMaicAgentInfo[] | undefined,
      languageDirective: options.languageDirective, requireStructuredOutput: true },
  );
  return actions as Action[];
}

/** Use the upstream action prompt, then apply CoTeach's deterministic runtime guards. */
export async function generateOpenMaicBaselineSlideActions(
  outline: SceneOutline,
  content: GeneratedSlideContent,
  aiCall: AICallFn,
  options: {
    ctx?: SceneGenerationContext;
    agents?: AgentInfo[];
    userProfile?: string;
    languageDirective?: string;
  } = {},
): Promise<Action[]> {
  const extension = actionExtension(outline);
  const extendedAiCall: AICallFn = (system, user, images) =>
    aiCall(`${system}${extension.system}`, `${user}${extension.user}`, images);
  const actionAiCall = withTeachingEnhancement(extendedAiCall, outline, 'actions');
  const actions = await generateOpenMaicSceneActions(
    adaptOutlineToOpenMaicBaseline(outline),
    content as OpenMaicSlideContent,
    actionAiCall,
    {
      ctx: options.ctx,
      agents: options.agents as OpenMaicAgentInfo[] | undefined,
      userProfile: options.userProfile,
      languageDirective: options.languageDirective,
      // Course authoring preserves an invalid first response and stops at this
      // adapter. Do not let the package's compatibility summary disguise an
      // unparseable action response as a successful formal lesson page.
      requireStructuredOutput: true,
    },
  );
  const finalized = normalizeWhiteboardActionLifecycle(
    normalizeWhiteboardActionLayout(
      applyPlannedTeachingToolActions(outline, actions as Action[]),
    ),
  );
  return calibrateGeneratedVisualCues({
    outline,
    elements: content.elements,
    actions: finalized,
  });
}
