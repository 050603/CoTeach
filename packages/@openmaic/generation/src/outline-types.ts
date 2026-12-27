import type { WidgetType } from '@openmaic/dsl';
import type { InteractiveGenerationPolicy } from './interactive-generation-policy.js';

export type { WidgetType } from '@openmaic/dsl';

/** Image extracted from a source document with metadata used by outline prompts. */
export interface PdfImage {
  id: string;
  src: string;
  pageNumber: number;
  description?: string;
  storageId?: string;
  width?: number;
  height?: number;
  originalId?: string;
  sourceDocumentId?: string;
  sourceDocumentName?: string;
  sourceDocumentOrder?: number;
  visionPriority?: number;
  /** How strongly the textbook image is related to the knowledge being taught. */
  textbookRelation?: 'direct' | 'candidate';
  /** Knowledge points this image provides evidence for. */
  knowledgePointIds?: string[];
  /** Source-evidence records that selected this image. */
  evidenceItemIds?: string[];
  /** Human-readable source title shown to the planning model. */
  sourceTitle?: string;
  /** A direct source image that must be used on its first full teaching page. */
  required?: boolean;
  /** Why the image is related to the knowledge point. */
  relationReason?: string;
}

export type ImageMapping = Record<string, string>;

/** Free-form requirements accepted by outline generation. */
export interface UserRequirements {
  requirement: string;
  userNickname?: string;
  userBio?: string;
  webSearch?: boolean;
  interactiveMode?: boolean;
  interactiveGenerationPolicy?: InteractiveGenerationPolicy;
  /** Explicit caller capability; absent preserves the historical prompt. */
  lectureOnlyMode?: boolean;
  /** Current capability contract selected before outline authoring. */
  interactionPlanningMode?: 'lecture' | 'deep';
  taskEngineMode?: boolean;
}

/** A controllable variable may carry its actual bounds, units and defaults. */
export interface WidgetVariable {
  name?: string;
  label?: string;
  range?: unknown;
  min?: number;
  max?: number;
  unit?: string;
  [key: string]: unknown;
}

export interface WidgetOutline {
  /** Preserve the adopted task's executor-specific questions, feedback and conditions. */
  [configurationKey: string]: unknown;
  concept?: string;
  keyVariables?: Array<string | WidgetVariable> | Record<string, unknown>;
  /** Interaction and layout brief; preferred over the legacy interactiveConfig. */
  designIdea?: string;
  diagramType?: 'flowchart' | 'mindmap' | 'hierarchy' | 'system';
  language?: 'python' | 'javascript' | 'typescript' | 'java' | 'cpp';
  gameType?: 'quiz' | 'puzzle' | 'strategy' | 'card' | 'action';
  /** Only explicitly adopted game rules; no automatic scoring defaults. */
  scoring?: Record<string, unknown>;
  visualizationType?: 'molecular' | 'solar' | 'anatomy' | 'geometry' | 'physics' | 'custom';
  objects?: string[];
  interactions?: string[];
  procedureType?: 'repair' | 'assembly' | 'inspection' | 'operation' | 'custom';
  task?: string;
  tools?: string[];
  steps?: string[];
  successCriteria?: string[];
  errorConsequences?: string[];
  challenge?: string;
  /** Source-required learner evidence; this is the sole input declaration. */
  responseInputs?: Array<{
    id: string;
    targetId: string;
    /** The adopted task's allowed response form, without an invented rubric. */
    answerForm: string;
    prompt: string;
  }>;
  playerControls?: string[];
  nodeCount?: number;
  nodes?: Array<{
    id: string;
    label: string;
    parentId?: string;
    icon?: string;
    details?: string;
  }>;
  challengeType?: string;
}

export interface MediaGenerationRequest {
  type: 'image' | 'video';
  prompt: string;
  observationContext?: string;
  elementId: string;
  aspectRatio?: '16:9' | '4:3' | '1:1' | '9:16';
  style?: string;
}

export type VisualRepresentation =
  | 'text'
  | 'source-image'
  | 'generated-image'
  | 'native-diagram'
  | 'native-chart'
  | 'table'
  | 'video'
  | 'mixed';

export interface VisualResourceReference {
  /** Stable source or generated-media ID shared by planning, layout, and recovery. */
  resourceId: string;
  kind: 'source-image' | 'generated-image' | 'generated-video';
  /** Required resources must appear in the generated page; omission fails the page generation. */
  required: boolean;
  /** Pedagogical reason for spending or reusing this resource. */
  reason: string;
  /** The concrete feature or contrast learners should inspect in this resource. */
  observationGoal?: string;
}

/** A semantic relationship selected during instructional planning. Geometry is added at slide authoring time. */
export interface DiagramGraphGroup {
  id: string;
  label?: string;
  /** An unordered teaching category that can contain several disconnected
   * directed components. Membership never creates an edge between them. */
  nodeIds: string[];
}

export interface DiagramSequenceGroup {
  id: string;
  label?: string;
  /** An independent ordered chain. Every diagram node belongs to exactly one group. */
  nodeIds: string[];
}

export interface DiagramPlan {
  topology: 'sequence' | 'cycle' | 'branch' | 'graph';
  /** Explicit domain drawing, not an abstract card connector. This profile
   * preserves two adopted endpoint objects and their one directed segment. */
  rendering?: 'directed-segment';
  /** New pages are complete static diagrams unless teaching explicitly requires steps. */
  presentationMode?: 'static' | 'teaching-steps';
  /** Reading order; a cycle also closes from the last node to the first.
   * Branch/graph placement follows explicit connections while retaining these IDs and labels. */
  nodes: Array<{ id: string; label: string; mark?: 'point' | 'surface' }>;
  /** Directed relationships. Sequence/cycle adjacency may be inferred.
   * A branch requires explicit edges forming one weakly connected DAG; multiple sources may converge.
   * A graph requires all real edges explicitly, including branch exits and loop returns. No edges or shared root are inferred. */
  edges?: Array<{ from: string; to: string; label?: string }>;
  /** Explicit teaching categories for independent directed components.
   * Required for a disconnected graph; a category may contain multiple real
   * components under one label. Membership never implies order or an edge. */
  graphGroups?: DiagramGraphGroup[];
  /** Parallel ordered chains in one diagram. Never infer a transition between groups. */
  sequenceGroups?: DiagramSequenceGroup[];
  /** Explains the whole diagram; it is never a step or an edge. */
  annotation?: string;
}

/** Meaning and grouping, without prescribing a page template or geometry. */
export type PageDisplayGroup =
  | { kind: 'statement'; text: string }
  | { kind: 'labeled-rows'; rows: Array<{ label: string; content: string }> }
  | { kind: 'comparison'; subjects: string[]; rows: Array<{ dimension: string; values: string[] }> };

/** First-draft agreement shared by canonical speech, free HTML, and playback. */
export interface InteractiveTeachingPlan {
  version: 'guided-operation-v1';
  initialVisibleTargetIds: string[];
  stages: Array<{
    id: string;
    targetIds: string[];
    /** Canonical manuscript paragraph IDs; never another writable speech body. */
    segmentIds: string[];
    operation: string;
    feedback: string;
    completion: string;
    /** IDs from this page's widgetOutline.responseInputs, never copied input definitions. */
    responseEvidenceIds?: string[];
  }>;
  /** Classroom estimate, never an automatic completion deadline. */
  estimatedOperationSec: number;
}

export interface SceneVisualIntent {
  /** What learners should be able to observe directly on this page. */
  observationGoal: string;
  /** Native visual form chosen for the teaching need. */
  representation: VisualRepresentation;
  /** Stable resource bindings. Generated resources can be reused across scenes by ID. */
  resourceRefs?: VisualResourceReference[];
  /** Optional structure for a diagram made from editable native elements. */
  diagram?: DiagramPlan;
  /** Short rationale for why this representation is worth its cost. */
  rationale?: string;
}

/** A generation-ready description of one course scene. */
export interface SceneOutline {
  /** OpenMAIC per-scene design brief, used only by native widget authoring. */
  design?: string;
  id: string;
  type: 'slide' | 'quiz' | 'interactive' | 'pbl';
  title: string;
  description: string;
  keyPoints: string[];
  displayGroups?: PageDisplayGroup[];
  interactionPlan?: InteractiveTeachingPlan;
  /** Saved before generation; absent keeps the historical interactive method. */
  interactiveGenerationPolicy?: InteractiveGenerationPolicy;
  /** Adopted before authoring and shared by measurement and native compilation. */
  presentationTypography?: { bodyFontSize: number; minimumBodyFontSize: number; titleFontSize: number; minimumTitleFontSize: number; chartFontSize?: number };
  teachingObjective?: string;
  estimatedDuration?: number;
  order: number;
  languageNote?: string;
  visualIntent?: SceneVisualIntent;
  suggestedImageIds?: string[];
  mediaGenerations?: MediaGenerationRequest[];
  quizConfig?: {
    questionCount: number;
    difficulty: 'easy' | 'medium' | 'hard';
    questionTypes: ('single' | 'multiple' | 'text')[];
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
  pblConfig?: {
    projectTopic: string;
    projectDescription: string;
    targetSkills: string[];
    issueCount?: number;
    scenarioRoleplay?: boolean;
    scenarioBrief?: string;
  };
  widgetType?: WidgetType;
  widgetOutline?: WidgetOutline;
}
