import type { SpeechAnchor } from '../types/action';

export type AnimationBinding = { speechId: string; speechAnchor: SpeechAnchor };
export type AnimationPose = {
  layerId: string;
  x: number;
  y: number;
  opacity?: number;
  /** Vector artwork may scale; readable teaching text retains its authored size. */
  scale?: number;
  rotate?: number;
  /** Reveals the actual illustration strokes, independently of its position. */
  draw?: number;
};
export type AnimationLayer = {
  id: string;
  width: number;
  height: number;
  label: string;
} & ({
  kind: 'vector';
  /** Original, topic-specific SVG artwork; no scripts, text, links or external assets. */
  svg: string;
} | {
  kind: 'text';
  text: string;
  fontSize: number;
  color?: string;
  weight?: number;
  align?: 'left' | 'center' | 'right';
});
/** HTML nodes keep their normal document layout. These are media-clock states,
 * never executable model code or an independent CSS animation timeline. */
export type AnimationNodeState = {
  nodeId: string;
  visible?: boolean;
  emphasis?: boolean;
  draw?: number;
  /** Copy/correspondence from a real DOM node, without shrinking its text. */
  fromNodeId?: string;
  /** SVG-only rotation about the measured local geometry center. */
  rotate?: number;
  /** Optional real hinge/pivot in the SVG object's original local geometry. */
  rotateOrigin?: { x: number; y: number };
  /** Move an SVG circle/group along the actual path in the same SVG. */
  trace?: { pathId: string; from?: number; to?: number };
};
export type TeachingAnimationHtmlScene = { html: string; css: string };
/** The author commits to visible evidence before encoding its scene. This is
 * teaching provenance, not a prescribed illustration or animation template. */
export type TeachingAnimationVisualDesign = {
  version: 'visual-evidence-v1';
  objective: string;
  subjects: {
    id: string;
    label: string;
    kind: 'illustration' | 'relation' | 'formula' | 'code' | 'data' | 'text';
    nodeIds: string[];
    sourceQuote: string;
  }[];
  moments: { beatId: string; subjectIds: string[]; observe: string; infer: string }[];
  /** Evidence already carried by the actual PPT, outside this scene's scope. */
  pptComplements: { speechId: string; elementIds: string[]; reason: string }[];
};
/** One shared vocabulary for authoring and execution. Models choose a
 * primitive for a teaching reason; the host never assigns one by subject. */
export const TEACHING_ANIMATION_ACTION_LIBRARY = [
  { effect: 'appear', description: 'At the chosen moment show the object immediately, without motion.', parameters: 'durationMs:0' },
  { effect: 'fade', description: 'Briefly reveal a chosen object, or remove a temporary object for a teaching reason. Out requires an at:0 initial composition and an absent/hidden final state.', parameters: "direction?:'in'|'out' (default in),durationMs:60..2000" },
  { effect: 'pop', description: 'A short, small upward arrival for an explicitly authored token or object; final text size is unchanged.', parameters: 'durationMs:60..2000' },
  { effect: 'draw', description: 'Reveal actual SVG strokes, not HTML text or a simulated handwriting font.', parameters: 'from?:0..1,to?:0..1,durationMs:60..2000' },
  { effect: 'highlight', description: 'Introduce light emphasis and retain it through this beat; no outer frame.', parameters: 'durationMs:60..2000' },
  { effect: 'move', description: 'Move a real HTML object from another existing DOM node to its own layout position.', parameters: 'fromNodeId:string,durationMs:60..2000' },
  { effect: 'rotate', description: 'Rotate an SVG object about its real hinge or measured center.', parameters: 'from:number,to:number,origin?:{x:number,y:number},durationMs:60..2000' },
  { effect: 'trace', description: 'Move a circle or group along an existing path in the same SVG.', parameters: 'pathId:string,from?:0..1,to?:0..1,durationMs:60..2000' },
] as const;
type AnimationActionBase = { nodeId: string; reason: string; at: number; durationMs: number };
export type TeachingAnimationAction = AnimationActionBase & (
  | { effect: 'appear' | 'pop' | 'highlight' }
  | { effect: 'fade'; direction?: 'in' | 'out' }
  | { effect: 'draw'; from?: number; to?: number }
  | { effect: 'move'; fromNodeId: string }
  | { effect: 'rotate'; from: number; to: number; origin?: { x: number; y: number } }
  | { effect: 'trace'; pathId: string; from?: number; to?: number }
);
export type TeachingAnimationBeat = AnimationBinding & {
  id: string;
  /** v2: exact spoken end of this event, in the same immutable segment. */
  endSpeechAnchor?: import('../types/action').SpeechAnchor;
  /** What students should see changing, and why the change is valid. */
  goal: string;
  explanation: string;
  durationMs: number;
  /** Complete final composition, not additions to a fixed whiteboard layout. */
  poses: AnimationPose[];
  /** v2 complete visible state; poses remains empty for compatibility. */
  states?: AnimationNodeState[];
  /** Only explicit actions animate when actionPolicy is authored-v1. */
  actions?: TeachingAnimationAction[];
  /** Optional authored motion path / staged composition within this beat. */
  keyframes?: { at: number; poses: AnimationPose[]; states?: AnimationNodeState[] }[];
};

/** An independent generated instructional resource. The board is only its
 * presentation surface; this is never a PPTElement or a wb_* action. */
export type TeachingAnimationResource = {
  kind: 'teaching-animation';
  version: 1 | 2;
  id: string;
  /** Existing teaching intent fulfilled by this independent resource. */
  planId?: string;
  title: string;
  question: string;
  rationale: string;
  sourceBasis: string[];
  visualIdea: string;
  manuscriptFingerprint: string;
  width: 1280;
  height: 720;
  layers: AnimationLayer[];
  /** Present only for v2. All authored CSS is scoped inside a shadow root. */
  scene?: TeachingAnimationHtmlScene;
  /** Absent on previously generated resources, preserving their behavior. */
  actionPolicy?: 'authored-v1';
  /** New design policy only; old resources remain valid without a design. */
  visualDesign?: TeachingAnimationVisualDesign;
  beats: TeachingAnimationBeat[];
  exit: AnimationBinding;
};

export type TeachingAnimationCursor = {
  resource: TeachingAnimationResource;
  beatIndex: number;
  progress: number;
  /** Actual aligned event length. No playback-rate-adjusted wall clock. */
  eventDurationMs?: number;
};

/** Persisted independently of the playable page so a repair cannot erase it. */
export type TeachingAnimationGenerationState = {
  version: 'animation-recovery-v1';
  stage: 'first-draft' | 'complete';
  /** Absent on old drafts, preserving their original repair contract. */
  authoringPolicy?: import('./policy').TeachingAnimationPolicy;
  automaticRepair?: boolean;
  authoringContractRevision?: string;
  repairStatus: 'not-needed' | 'pending' | 'adopted' | 'retained' | 'deferred';
  resourceIds?: string[];
  repairFailureCode?: string;
};
export type TeachingAnimationBrowserAudit = {
  resourceId: string;
  status: 'checked' | 'unavailable';
  method: 'teaching-animation-player-chromium-v1' | 'teaching-animation-player-chromium-v2';
  issues: string[];
  /** Audit capability gaps remain visible but cannot be fixed by authoring. */
  diagnosticOnlyIssueIndexes?: number[];
  framesChecked: number;
  /** Issued only after the complete original sampling set succeeds. */
  receipt?: {
    version: 'animation-audit-receipt-v1';
    resourceFingerprint: string;
    rendererVersion: string;
    environmentFingerprint: string;
    viewportFingerprint: string;
    samplingFingerprint: string;
    complete: true;
  };
  svgPaint?: import('./svg-paint-evidence').TeachingAnimationSvgPaintEvidence;
  layoutMeasurements?: { playerReceipt: number; fresh: number };
  reason?: string;
};
