/**
 * Generation Types - Two-Stage Content Generation System
 *
 * Stage 1: User requirements + documents → Scene Outlines (per-page)
 * Stage 2: Scene Outlines → Full Scenes (slide/quiz/interactive/pbl with actions)
 */

import type { ActionType, SpeechAnchor } from './action';
import type { MediaGenerationRequest } from '@openmaic/lib/media/types';
import type { TtsTimingPlan } from '@openmaic/lib/audio/tts-timing';
import type { WhiteboardDiagram } from '@openmaic/lib/whiteboard/diagram';
import type { WhiteboardReasoning, WhiteboardTeachingIntent } from '@openmaic/lib/whiteboard/reasoning';
import type { WhiteboardDemonstration, DemonstrationOperation } from '@openmaic/lib/whiteboard/demonstration';

// ==================== PDF Image Types ====================

/**
 * Image extracted from PDF with metadata
 */
export interface PdfImage {
  id: string; // e.g., "img_1", "img_2"
  src: string; // base64 data URL (empty when stored in IndexedDB)
  pageNumber: number; // Page number in PDF
  description?: string; // Optional description for AI context
  storageId?: string; // Reference to IndexedDB (session_xxx_img_1)
  width?: number; // Image width (px or normalized)
  height?: number; // Image height (px or normalized)
  /** Evidence relationship used by course-level visual planning. */
  textbookRelation?: 'direct' | 'candidate';
  relationReason?: string;
  knowledgePointIds?: string[];
  evidenceItemIds?: string[];
  sourceTitle?: string;
  /** A required source image must be placed on its bound teaching page. */
  required?: boolean;
}

/**
 * Image mapping for post-processing: image_id → base64 URL
 */
export type ImageMapping = Record<string, string>;

// ==================== Stage 1 Input ====================

export interface UploadedDocument {
  id: string;
  name: string; // Original filename
  type: 'pdf' | 'docx' | 'pptx' | 'txt' | 'md' | 'image' | 'other';
  size: number; // Bytes
  uploadedAt: Date;
  contentSummary?: string; // Placeholder for parsing
  extractedTopics?: string[]; // Placeholder for parsing
  pageCount?: number;
  storageRef?: string;
}

/**
 * Simplified user requirements for course generation
 * All details (topic, duration, style, etc.) should be included in the requirement text
 */
export interface UserRequirements {
  demoInteractionPolicy?: 'single-best-page-v1';
  /** Fixed only for newly submitted interactive courses; absence preserves saved prompts. */
  interactiveGenerationPolicy?: import('@openmaic/generation').InteractiveGenerationPolicy;
  /** Durable jobs retain their adopted generation contract when resuming. */
  generationPolicyVersion?: import('../generation/course-generation-policy').CourseGenerationPolicyVersion;
  /** False disables generated boards and animations; omission preserves saved behavior. */
  enableInteractiveWhiteboard?: boolean;
  /** Pinned on fresh jobs; absence preserves pre-existing authoring behavior. */
  whiteboardTeachingPolicy?: 'reasoning-board-v1';
  /** Pinned only for fresh tasks; legacy course/checkpoint semantics remain unchanged. */
  whiteboardDemonstrationPolicy?: 'demonstration-board-v1';
  teachingAnimationPolicy?: import('../teaching-animation/policy').TeachingAnimationPolicy;
  /** New requests pin their routing/authoring strategy; saved requests keep their contract. */
  teachingAnimationAuthoringVersion?: import('../teaching-animation/policy').TeachingAnimationAuthoringVersion;
  /** Private source evidence used only during authoring, never a runtime instruction. */
  teachingSourceContext?: string;
  requirement: string; // Single free-form text for all user input
  userNickname?: string; // Student nickname for personalization
  userBio?: string; // Student background for personalization
  /**
   * Course-planning strategy shared by streaming, background, legacy, and new-system generation.
   * Current standard mode excludes student-operation pages; saved policies keep their adopted behavior.
   * deep-interaction mode asks the planner for an interactive-first lesson.
   */
  generationMode?: CourseGenerationMode;
  /** @deprecated Compatibility alias for imported OpenMAIC requests. */
  interactiveMode?: boolean;
  /** Shared learner-readiness and knowledge-boundary contract for every generation stage. */
  teachingConstraints?: import('@openmaic/lib/pedagogy/teaching-constraints').TeachingConstraints;
  webSearch?: boolean; // Enable web search for richer context
  taskEngineMode?: boolean; // Enable vocational task-engine generation path
  /** Structured profile for the personal-project PBL classroom template. */
  pblProfile?: import("@/lib/pbl-course-config").PblCourseConfig;
  /** Structured ordinary-activity teacher support requirements. */
  pblTeachingActivities?: PblTeachingActivityRequirement[];
  /** Full first-level activity catalog, including student AI-learning activities. */
  pblActivityCatalog?: PblActivityCatalogEntry[];
  /** Confirmed knowledge catalog used to keep second-level coverage deterministic. */
  knowledgePoints?: Array<{ id: string; name?: string; level?: string }>;
  /** Natural-speed TTS facts available before semantic page planning. */
  ttsTimingContext?: {
    providerId: string;
    modelId: string;
    voiceId: string;
    cjkCharsPerMinute: number;
    latinWordsPerMinute: number;
    calibrated: boolean;
  };
}

export type CourseGenerationMode = 'standard' | 'deep-interaction';
export type AssessmentMode = 'adaptive' | 'constructed-response';

// ==================== Stage 1 Output: Scene Outlines (Simplified) ====================

/**
 * Widget outline configuration for interactive scenes
 * Unified for both normal and ultra modes
 */
export interface WidgetOutline {
  /** Preserve the adopted task's executor-specific questions, feedback and conditions. */
  [configurationKey: string]: unknown;
  // Common field
  concept?: string;
  designIdea?: string;

  // Type-specific fields
  keyVariables?: Array<string | import('@openmaic/generation').WidgetVariable>; // simulation
  diagramType?: 'flowchart' | 'mindmap' | 'hierarchy' | 'system'; // diagram
  language?: 'python' | 'javascript' | 'typescript' | 'java' | 'cpp'; // code
  gameType?: 'quiz' | 'puzzle' | 'strategy' | 'card' | 'action'; // game
  scoring?: Record<string, unknown>;
  visualizationType?: 'molecular' | 'solar' | 'anatomy' | 'geometry' | 'physics' | 'custom'; // visualization3d
  objects?: string[]; // visualization3d
  interactions?: string[]; // visualization3d
  procedureType?: 'repair' | 'assembly' | 'inspection' | 'operation' | 'custom'; // procedural-skill
  task?: string; // procedural-skill - task to perform
  tools?: string[]; // procedural-skill - tools or materials involved
  steps?: string[]; // procedural-skill - ordered procedure steps
  successCriteria?: string[]; // procedural-skill - checks for completion
  errorConsequences?: string[]; // procedural-skill - consequences for unsafe or incorrect actions
  challenge?: string; // game - description of what player does
  responseInputs?: Array<{ id: string; targetId: string; answerForm: string; prompt: string }>;
  playerControls?: string[]; // game - what player controls
  nodeCount?: number; // diagram - approximate node count
  nodes?: Array<{
    id: string;
    label: string;
    parentId?: string;
    icon?: string;
    details?: string;
  }>; // diagram - authoritative nodes when supplied by the planner
  challengeType?: string; // code - type of coding challenge
}

export type SceneResourceType =
  | 'ppt'
  | 'interactive-demo'
  | 'code-interactive'
  | 'script'
  | 'worksheet'
  | 'rubric'
  | 'project-brief';

/** The kind of second-level resource detail generated under a first-level activity. */
export type PblDetailKind =
  | 'teacher-introduction'
  | 'knowledge-explanation'
  | 'interactive-practice'
  | 'project-scaffold'
  | 'project-practice'
  | 'showcase-coaching'
  | 'reflection-transfer'
  | 'other';

/** Whether a detail may receive generated narration. Teacher resources never do. */
export type PblTtsPolicy = 'none' | 'target-duration';

export type PblTeachingActivityRequirement = {
  activityId: string;
  stageKey: string;
  title: string;
  durationMin: number;
  teachingGoal: string;
  teacherRole: string;
  platformRole: string;
  aiRole: string;
  studentActivity: string;
  openMaicUse: 'none' | 'student-ai-learning';
  resourceTypes: SceneResourceType[];
  requirement: string;
};

export type TeachingToolKind =
  | 'whiteboard'
  | 'spotlight'
  | 'laser-pointer'
  | 'interactive-widget';

/**
 * Page-level teaching-tool intent produced during lesson planning.
 *
 * This is deliberately semantic rather than coordinate based: teachers can
 * review when/why a tool will appear before generation, while the action
 * generator remains responsible for turning the intent into executable
 * whiteboard, canvas, or widget actions.
 */
export type TeachingToolPlanItem = {
  id?: string;
  tool: TeachingToolKind;
  /** Spoken-content cue that should immediately precede the tool action. */
  trigger: string;
  /** Learning benefit provided by the tool on this page. */
  purpose: string;
  /** Exact notes, labels, formulae, steps, or relationships to make visible. */
  content: string[];
  /** Confirmed plans are contractual; generation may not silently omit them. */
  required?: boolean;
  /** Internal structural diagnostics retained when normalization cannot safely
   * compile a declared board; they never count as successful tool evidence. */
  whiteboardValidationIssues?: string[];
  /** Exact progressive board contract compiled against the saved manuscript. */
  whiteboard?: {
    title: string;
    teaching?: WhiteboardTeachingIntent;
    reasoning?: WhiteboardReasoning;
    diagram?: WhiteboardDiagram;
    demonstration?: WhiteboardDemonstration;
    steps: Array<{
      title?: string;
      content?: string;
      reveal?: string[];
      emphasize?: string[];
      operations?: DemonstrationOperation[];
      speechId: string;
      speechAnchor: SpeechAnchor;
    }>;
    exit: { speechId: string; speechAnchor: SpeechAnchor };
  };
};

/** First-level activity catalog used to validate second-level parent links. */
export type PblActivityCatalogEntry = {
  activityId: string;
  stageKey: string;
  title: string;
  durationMin: number;
  knowledgePointIds: string[];
};

/**
 * Exact course-wide tokens selected once by the page planner.
 *
 * Page composition remains owned by OpenMAIC. These tokens only prevent the
 * independent generate_scene calls from inventing a different background,
 * palette, and typography for every slide.
 */
export type CourseVisualTheme = {
  schemaVersion: 1;
  name: string;
  background: string;
  surface: string;
  primary: string;
  secondary: string;
  accent: string;
  text: string;
  mutedText: string;
  motif: string;
  editorialStyle: string;
};

export type VisualRepresentation =
  | 'text'
  | 'source-image'
  | 'generated-image'
  | 'native-diagram'
  | 'native-chart'
  | 'table'
  | 'video'
  | 'mixed';

export type VisualResourceReference = {
  resourceId: string;
  kind: 'source-image' | 'generated-image' | 'generated-video';
  required: boolean;
  /** Internal selection rationale; never an authored learner-visible claim. */
  reason: string;
  /** Actual visible features or relationship learners need to observe. */
  observationGoal?: string;
};

export type SceneVisualIntent = {
  observationGoal: string;
  representation: VisualRepresentation;
  resourceRefs?: VisualResourceReference[];
  diagram?: import("@openmaic/generation").DiagramPlan;
  rationale?: string;
};

/**
 * Simplified scene outline
 * Gives AI more freedom, only requiring intent description and key points
 */
export interface SceneOutline {
  /** Interactive-only implementation contract; never inferred from a saved page. */
  interactiveGenerationPolicy?: import('@openmaic/generation').InteractiveGenerationPolicy;
  teachingBrief?: import("@/lib/course-quality-review/types").TeachingBrief;
  /** Adopted before authoring the quiz; absent on historical page contracts. */
  assessmentPlan?: import('@/lib/pbl-time-estimation').PblAssessmentPlan;
  /**
   * One concise course-level art direction chosen during page planning.
   *
   * This is CoTeach orchestration metadata, not learner-facing copy. The thin
   * OpenMAIC adapter carries it into slide content and media generation only;
   * action/narration generation deliberately never sees it.
   */
  courseVisualDirection?: string;
  /** Machine-checkable companion to courseVisualDirection. */
  courseVisualTheme?: CourseVisualTheme;
  /** Adopted visual decision produced by the active outline planner. */
  visualIntent?: SceneVisualIntent;
  visualPlan?: import("@openmaic/lib/generation/slide-visual-plan").SlideVisualPlan;
  spatialBudget?: import("@openmaic/lib/generation/slide-spatial-types").SlideSpatialBudget;
  /** Original confirmed page when spatial preparation splits it. */
  spatialParentId?: string;
  /** Confirmed page IDs whose teaching units are carried by this page. */
  sourcePageIds?: string[];
  /** Shared revision for a measured redistribution within one lecture section. */
  sectionPlanVersion?: string;
  /** Provenance for explicitly enumerated source claims distributed across
   * execution pages. Parts must reproduce the full source text in order;
   * this metadata never substitutes for actually visible teaching content. */
  semanticSourceClaims?: Array<{ id: string; sourcePageId: string; text: string; parts: string[] }>;
  /** Parent scope is evidence; each split page only renders its own region content. */
  spatialSourceContext?: { description: string; teachingObjective?: string; coreMessage: string };
  id: string;
  type: 'slide' | 'quiz' | 'interactive' | 'pbl';
  /** Teacher-private compilation findings, never student-facing lesson copy. */
  qualityDiagnostics?: string[];
  title: string;
  description: string; // 1-2 sentences describing the purpose
  keyPoints: string[];
  /** When present, owns visible wording; keyPoints is its compatibility projection. */
  displayGroups?: import('@openmaic/generation').PageDisplayGroup[];
  /** Concrete material facts projected from the same spoken analysis; preserve exact display text. */
  teachingMaterialDisplayGroups?: import('@openmaic/generation').PageDisplayGroup[];
  interactionPlan?: import('@openmaic/generation').InteractiveTeachingPlan;
  teachingObjective?: string;
  estimatedDuration?: number; // seconds
  order: number;
  /** Explicit PBL phase metadata; never infer this from array position. */
  stageKey?: string;
  stageLabel?: string;
  audience?: "student" | "teacher";
  generationPurpose?:
    | "knowledge-teaching"
    | "teacher-resource"
    | "facilitation-scaffold"
    | "companion-guidance";
  companionIds?: string[];
  companionPrompt?: string;
  /** Teaching-outline activity represented by this scene, when applicable. */
  activityId?: string;
  /** First-level activity that owns this second-level detail. */
  parentActivityId?: string;
  /** Stable lecture section used by the section manifest and learning evidence. */
  lectureSectionId?: string;
  lectureSectionTitle?: string;
  /** Semantic role of the detail inside its parent activity. */
  detailKind?: PblDetailKind;
  /** Explicit references to the confirmed course knowledge-point IDs. */
  knowledgePointIds?: string[];
  /** Stable blueprint units taught or assessed by this scene. */
  teachingUnitIds?: string[];
  assessmentPlacement?: "lecture-end";
  assessmentUnitIds?: string[];
  assessmentUnitMap?: Array<{ unitId: string; knowledgePointIds: string[] }>;
  /** Ordered, atomic checks compiled from the teaching blueprint. */
  assessmentTargets?: Array<{
    unitId: string;
    knowledgePointId: string;
    unitTitle: string;
    learningOutcome: string;
  }>;
  /** Target narration/content duration for this detail, in seconds. */
  targetDurationSec?: number;
  /**
   * Blueprint-owned activity decomposition. The classroom timing adapter must
   * preserve these totals instead of inferring a second, conflicting split.
   */
  plannedTiming?: {
    narrationSec: number;
    learnerActivitySec: number;
    transitionSec: number;
    role: 'teaching' | 'assessment';
    completionPolicy?: 'explicit-completion';
  };
  /** 1-based page segment position when one detail is expanded into multiple pages. */
  segmentIndex?: number;
  /** Total page segments generated for the same parent detail. */
  segmentCount?: number;
  /** Short semantic cue used to keep sibling pages complementary. */
  segmentRole?: string;
  /** Stable group key shared by page segments derived from one detail. */
  segmentGroupId?: string;
  /** Explicit TTS policy; target-duration is only used for student knowledge scenes. */
  ttsPolicy?: PblTtsPolicy;
  /** Model-specific narration budget used by generation and playback verification. */
  timingPlan?: TtsTimingPlan;
  /** Overall teaching-stage acceptance; page/paragraph allocations remain advisory. */
  teachingStageTiming?: import("@openmaic/lib/server/teaching-stage-timing-plan").TeachingStageTimingBudget;
  /** Embedded resources continue a parent lesson and never own greetings/farewells. */
  narrationMode?: 'standalone-course' | 'embedded-segment';
  /** Teacher-reviewable intent for whiteboard/canvas/widget use on this page. */
  teachingToolPlan?: TeachingToolPlanItem[];
  /** Requested output form; the generator must preserve it for PBL scenes. */
  resourceTypes?: SceneResourceType[];
  outcomePart?: 'artifact' | 'presentation' | 'reflection';
  languageNote?: string; // LLM-inferred language note for this scene
  // Suggested image IDs (from PDF-extracted images)
  suggestedImageIds?: string[]; // e.g., ["img_1", "img_3"]
  // AI-generated media requests (when PDF images are insufficient)
  mediaGenerations?: MediaGenerationRequest[]; // e.g., [{ type: 'image', prompt: '...', elementId: 'gen_img_1' }]
  // Quiz-specific config
  quizConfig?: {
    /** Optional generation bounds. Older outlines without bounds keep an exact count. */
    questionCountRange?: { min: number; max: number };
    /** Actual question count after scene generation; absent in a review-stage outline. */
    generatedQuestionCount?: number;
    /** Allocated only after authoring; contributes to the course's 100 points. */
    allocatedPoints?: number;
    /** Require per-item authoring evidence in new section assessments. */
    qualityContract?: 'grounded-v1';
    questionCount: number;
    difficulty: 'easy' | 'medium' | 'hard';
    questionTypes: ('single' | 'multiple' | 'matching' | 'short_answer' | 'true_false' | 'fill_blank' | 'scenario_task')[];
    /** Exact ordered formats compiled from the reviewed assessment intents. */
    questionTypePlan?: ('single' | 'multiple' | 'matching' | 'short_answer' | 'true_false' | 'fill_blank' | 'scenario_task')[];
    coveragePolicy?: 'each-target' | 'section-synthesis';
    /** Minimum explanation-style responses required by the adopted understanding standard. */
    minShortAnswerQuestions?: number;
    /** Maximum explanation-style responses. `fill_blank` is not counted. */
    maxShortAnswerQuestions?: number;
  };
  /**
   * @deprecated Use widgetType + widgetOutline instead
   * Legacy interactive config - kept for backward compatibility only
   */
  interactiveConfig?: {
    conceptName: string;
    conceptOverview: string;
    designIdea: string;
    subject?: string;
  };
  // PBL-specific config
  pblConfig?: {
    projectTopic: string;
    projectDescription: string;
    targetSkills: string[];
    issueCount?: number;
    /** Opt into role-play scenario planning on top of the standard PBL v2 structure. */
    scenarioRoleplay?: boolean;
    /** Optional scenario brief used only when scenarioRoleplay is true. */
    scenarioBrief?: string;
  };
  // Widget fields (required for type === 'interactive' in unified mode)
  widgetType?: WidgetType;
  widgetOutline?: WidgetOutline;
}

// ==================== Stage 3 Output: Generated Content ====================

import type { PPTElement, SlideBackground, SlideTheme, SlidePresentationProjection } from '@openmaic/dsl';
import type { QuizQuestion } from './stage';

/** Optional native response coordinates, verified against the adopted canvas before binding speech. */
export type ManuscriptPptCueTarget = {
  cueIndex: number;
  elementId: string;
  visibleQuote: string;
  rowIndex?: number;
  columnIndex?: number;
};

/**
 * AI-generated slide content
 */
export interface GeneratedSlideContent {
  relationshipPresentation?: import('@openmaic/dsl').RelationshipPresentation;
  displayItems?: import('@openmaic/dsl').SlidePresentationItem[];
  contentBindings?: import('@openmaic/dsl').SlideContentBinding[];
  manuscriptCueTargets?: ManuscriptPptCueTarget[];
  presentationProjection?: SlidePresentationProjection;
  /** Teacher-private quality findings; usable slide elements remain renderable. */
  qualityDiagnostics?: string[];
  /** Compiler-owned pagination metadata; stripped before scene assembly. */
  continuationPages?: GeneratedSlideContent[];
  sourceGroupIds?: string[];
  teachingText?: string[];
  paginationVersion?: 'balanced-v1';
  occupiedHeight?: number;
  layoutDecision?: 'original' | 'optimized' | 'paginated';
  layoutMeasurement?: {
    strategyVersion?: 'adaptive-v2';
    bodyCapacity: number;
    occupiedHeight: number;
    contentLoad: number;
    pageIndex: number;
    pageCount: number;
    sourceGroupIds: string[];
    groups?: Array<{ sourceGroupId: string; occupiedHeight: number; contentLoad: number }>;
  };
  elements: PPTElement[];
  background?: SlideBackground;
  theme?: SlideTheme;
  remark?: string;
}

/**
 * AI-generated quiz content
 */
export interface GeneratedQuizContent {
  questions: QuizQuestion[];
  /** Authoring evidence diagnostics, never an assertion of semantic quality. */
  qualityDiagnostics?: string[];
  /** Authored with the questions; the assembler owns learner-controlled gates. */
  phaseNarration?: Array<{ type: 'text'; phase: 'intro' | 'review-guidance' | 'handoff'; content: string }>;
}

// ==================== PBL Generation Types ====================

import type { PBLProjectConfig } from '@openmaic/lib/pbl/types';
import type { PBLProjectV2 } from '@openmaic/lib/pbl/v2/types';

/**
 * AI-generated PBL content.
 *
 * PBL v2 generation returns a legacy-compatible `projectConfig` plus the full
 * v2 payload so existing storage/rendering paths can migrate incrementally.
 */
export interface GeneratedPBLContent {
  projectConfig: PBLProjectConfig;
  projectV2?: PBLProjectV2;
}

// ==================== Interactive Generation Types ====================

import type { WidgetConfig, WidgetType } from './widgets';

/**
 * Scientific model output from scientific modeling stage
 */
export interface ScientificModel {
  core_formulas: string[];
  mechanism: string[];
  constraints: string[];
  forbidden_errors: string[];
}

/**
 * AI-generated interactive content
 */
export interface GeneratedInteractiveContent {
  html: string;
  executionPolicy?: 'learner-paced-v1';
  activityLifecycle?: import('./stage').InteractiveActivityLifecycle;
  /** Last spoken cue before exploration. Present only on newly grounded designs. */
  explorationCueId?: string;
  /** Guided-operation objects that must be visible when the iframe reports ready. */
  initialVisibleTargetIds?: string[];
  scientificModel?: ScientificModel;
  widgetType?: WidgetType;
  widgetConfig?: WidgetConfig;
}

// ==================== Legacy Types (for compatibility) ====================

export interface SuggestedSlideElement {
  type: 'text' | 'image' | 'shape' | 'chart' | 'latex' | 'line';
  purpose: 'title' | 'subtitle' | 'content' | 'example' | 'diagram' | 'formula' | 'highlight';
  contentHint: string;
  position?: 'top' | 'center' | 'bottom' | 'left' | 'right';
  chartType?: 'bar' | 'line' | 'pie' | 'radar';
  textOutline?: string[];
}

export interface SuggestedQuizQuestion {
  type: 'single' | 'multiple' | 'short_answer';
  questionOutline: string;
  suggestedOptions?: string[];
  targetConceptId?: string;
  difficulty: 'easy' | 'medium' | 'hard';
}

export interface SuggestedAction {
  type: ActionType;
  description: string;
  timing?: 'start' | 'middle' | 'end' | 'after-content';
}

// ==================== Generation Session ====================

export interface GenerationProgress {
  currentStage: 1 | 2 | 3;
  overallProgress: number; // 0-100
  stageProgress: number; // 0-100
  statusMessage: string;
  scenesGenerated: number;
  totalScenes: number;
  errors?: string[];
}

export interface GenerationSession {
  id: string;
  requirements: UserRequirements;
  sceneOutlines?: SceneOutline[];
  progress: GenerationProgress;
  startedAt: Date;
  completedAt?: Date;
  generatedStageId?: string;
}
