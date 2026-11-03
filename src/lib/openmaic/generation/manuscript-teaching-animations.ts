import type { Action, SpeechAnchor } from '../types/action';
import type { SceneOutline } from '../types/generation';
import type { NarrationModuleOutput } from './action-binding-types';
import type { ActionBindingIssue } from './action-bindings';
import type { AnimationBinding, TeachingAnimationResource } from '../teaching-animation/types';
import { animationManuscriptFingerprint, auditTeachingAnimationResource, inferAnimationLayerKind, parseTeachingAnimationResource } from '../teaching-animation/resource';
import { findSpeechCueAnchorRange } from './speech-cue-boundaries';
import { compileTeachingAnimationHtmlScene, diagnoseTeachingAnimationHtmlScene } from '../teaching-animation/html-scene';
import { TEACHING_ANIMATION_ACTION_LIBRARY } from '../teaching-animation/types';
import type { TeachingAnimationPolicy } from '../teaching-animation/policy';
import { teachingAnimationPlanningDecision } from './teaching-tool-plan';
import { auditTeachingAnimationVisualDesign, parseTeachingAnimationVisualDesign } from '../teaching-animation/visual-design';
import { teachingAnimationExitAtPhraseEnd } from '../teaching-animation/timeline';

type Position = { segment: number; character: number };
export const TEACHING_ANIMATION_AUTHORING_RULES = [
  'INDEPENDENT_TEACHING_ANIMATION_V1: Create an original instructional animation resource for a specific important or difficult point, using the actual adopted sources, actual PPT and exact saved narration. The former whiteboard is only the display surface. This resource is independent of board elements, diagrams and wb actions. Invent the visual staging and topic-specific vector illustrations needed for this explanation; do not fit the content into preset columns, zones, icon libraries or label-card templates. Return only JSON: {pageId,cues,teachingAnimations:[...]}. Never return whiteboards, speech, actions or a replacement manuscript. An agenda, ordinary list or adequate PPT recap needs no animation: use teachingAnimations:[] and remain on the PPT.',
  'Decide what students need to SEE changing: compare the actual distinguishing features, expose a mechanism, change a concrete example, juxtapose a counterexample, pair corresponding terms, trace a real branch or loop, withdraw temporary assistance while retaining the checking criterion, or rebuild a scene to explain a new perspective. Moving title cards, shrinking generic icons, revealing paragraphs or restyling a classification table does not demonstrate the mechanism. Keep one coherent visual idea per resource. Illustrations may be schematic, but no new factual claims, invented quantitative evidence, missing premises or fabricated causal links. For a leaf/flower explanation, draw the relevant contours, veins or petals ONLY to the extent actually discussed, and change/comparatively highlight the features that support the taught distinction. For supervised/unsupervised classification, show the taught labeled/unlabeled examples and how their organization changes, rather than moving labels between generic boxes. These are examples of visual specificity, not required templates or permission to introduce untaught facts.',
  'Design the resource as a sequence of purpose-built animated shots, not an animated worksheet or slide deck. Each beat should use the whole available field of view for its current observation: introduce a large readable subject, isolate or magnify the relevant feature, visibly perform the operation, then recompose to explain the result. Stage names belong to the current shot or explanation; never reserve permanent empty columns under multiple stage headings. Do not place every subject inside a small rounded card or move an unchanged tiny illustration between labeled boxes. Use continuous transforms when object identity matters, and cut/recompose a shot when the teaching perspective changes. Supporting text stays near the feature it explains, with authored safe paths and enough room throughout motion. For a spatial or quantitative derivation, the ACTUAL geometry, sizes, correspondences and final fit must demonstrate the claimed operation; a token or title cannot stand in for a shape being rotated, combined, separated or measured. Check the first, intermediate and final composition as carefully as a finished illustration. This is a general visual-design rule, not a mandatory shot count, graphic template or permission to add unsupported facts.',
  'Author the DEPENDENCIES of visible events, not merely simultaneous end states. At EVERY intermediate frame a dependent result must wait until its prerequisite actually holds: a path/contact must be connected before showing a resulting flow or active device; a guard must select a branch before its body executes; a new object must exist before a reference points to it. When the prerequisite ceases, withdraw its dependent result before or at that change, not with a long fade through an impossible state. Use complete keyframes to stage these events inside one beat, retaining every taught object and the exact final state. A correct final picture does not excuse an incorrect transition. Follow only dependencies taught by the supplied source; do not invent physics or execute all pose changes at once.',
  'Choreograph typography and annotations separately from the subject motion. Keep equations aligned around a stable relation when useful. If retained symbols or labels must move, clear their destination before revealing a new result; use intermediate compositions to let old captions leave, move the retained objects safely, then bring in the new text. Check glyph ink as well as boxes throughout the transition. Enclosing brackets, circles and correction marks need room for their stroke width and readable glyphs: leave safe clearance around the intended target and from neighboring symbols, enlarging the spacing/composition when necessary. A deliberate strike through its stated wrong target is allowed; crossing an unrelated operator, obscuring a required condition or touching adjacent glyphs is not. Do not solve a collision by shrinking or removing teaching text.',
  'Each resource is {planId?,title,question,rationale,sourceBasis:[exact adopted source passages],visualIdea,layers,beats,exit}. Use the exact supplied planId when fulfilling an existing whiteboard teaching intent; this new resource fulfills its content and purpose, not its old whiteboard geometry. The host supplies id/kind/version, manuscriptFingerprint and the 1280x720 canvas. visualIdea explains how the self-created scene and its changes address the learning difficulty. All title/question/rationale/sourceBasis and beat explanations must remain faithful to the actual evidence and saved teaching scope. Do not write a second voiceover. Narration IDs, text, punctuation and order are immutable.',
  'layers is an array of stable drawing objects. Every layer is {id,kind,label,width,height,...}; explicitly include kind on EVERY layer. A vector layer uses kind:"vector", svg: a passive SVG FRAGMENT authored in its own local width/height coordinates. Create original subject-specific artwork with g/path/rect/circle/ellipse/line/polyline/polygon and optional defs/linearGradient/radialGradient/stop/clipPath. Use explicit numeric attributes, hex colors, stroke-linecap/linejoin and optional simple transforms. No outer svg wrapper, text, script, CSS/style, foreignObject, image, use, links, external assets or SVG animation. label describes exactly what the graphic represents. A text layer uses kind:"text", text, fontSize>=26, optional color, numeric weight (e.g. 700, never a quoted CSS string), align:"left"|"center"|"right". All visible teaching text belongs in separate text layers, never hidden inside vector paths. Use brief complete source-grounded labels, not paragraph cards. Primary conditions, current operations, formulas and changing values should normally use 32px or larger; 26px is for secondary context, not a way to fit many simultaneous explanations. The resource also plays inside a smaller classroom viewport: make the current mechanism and necessary conditions large by recomposing the shot rather than filling the whole canvas with small labels. The host uses line-height 1.35. Reserve at least fontSize*1.35+8 pixels of height per line and enough width for every character; Chinese characters occupy roughly fontSize pixels each. Font sizes and layer dimensions must fit the full text at its authored size; never shrink or rotate text. Art can scale when educationally meaningful. Create your own composition and visual hierarchy rather than a grid of repeated cards.',
  'beats is [{id,goal,explanation,durationMs,speechId,speechAnchor:{quote,occurrence},poses,keyframes?}]. goal names the meaningful teaching change, explanation is internal teaching evidence explaining why the change follows from the supplied sources and saved speech; it is NOT displayed to students and must not substitute for visible conditions or conclusions. Put any context students must see into the actual scene layers. A pose is {layerId,x,y,opacity?,scale?,rotate?,draw?}; x/y is the translation of the local layer origin on the 1280x720 canvas. Transform semantics are translate(x,y) scale(scale) rotate(rotate,width/2,height/2): rotation is in degrees about the original local center, then uniform scaling, then translation. Keep the same underlying artwork for the same physical object throughout motion; do not pre-rotate a duplicate path and rotate it again. opacity and draw range 0..1. Each beat poses array is the COMPLETE final composition of all currently visible layers; omitted layers disappear, future objects stay absent. Later beats may move, enlarge vector details, reveal comparison evidence, remove obsolete assistance and freely recompose the scene. Retain necessary taught conditions and results when needed, but do not mechanically accumulate a list. Text stays scale:1/rotate:0 and readable. No overlapping text, clipping or labels colliding during transitions. Plan both start and final poses with sufficient room; do not move text through unrelated labels. Optional keyframes:[{at,poses}] with increasing 0<=at<1 are COMPLETE intermediate compositions for a genuine motion path or staged change; do not use them to reveal future answers early. All layers must eventually appear; a future layer may not appear in an earlier keyframe.',
  'Bind each beat to a short EXACT phrase in its own saved speech segment, with zero-based occurrence. Distinct changes have strictly later anchors. durationMs is the desired transition duration, between 200 and 20000; the player fits it inside the actual available speech interval and freezes on pause. Choose a complete visible teaching change, not one animation for every sentence. First establish problem/context; only show the conclusion once its explanation is reached. exit:{speechId,speechAnchor} is a later exact saved phrase AFTER the final explanation, returning to PPT. No PPT spotlight/laser cue or legacy whiteboard in the animation interval. Keep actual branches, order, boundaries and complete conditions. State source limitations honestly; layout checks cannot establish factual or teaching correctness.',
  'SPEECH_SYNCHRONIZED_EVENTS: A beat represents ONE teaching event at its own exact saved spoken phrase. Intermediate keyframes describe only the physical motion or causal staging of that SAME event; they are not a second timeline for later spoken operations. Never pack a complete loop iteration, worked calculation or multi-step procedure into a short beat and fast-forward all its later results before their narration. For example, checking a loop condition, reading an element, choosing a branch, updating a sum, incrementing an index, following the return edge and exiting each need their corresponding later spoken anchor and separate beat when the speech explains them separately. The same principle applies to successive equation transformations and successive reference/code changes. Preserve the actual execution order even if a spoken sentence briefly previews a later observation: anchor the performed change where its prerequisite and explanation are reached. If more than 20 beats are needed, use complete sequential resources with necessary givens and intermediate results carried forward; do not compress away synchronization or omit taught operations.',
  'When a moving execution point, flow or tracer represents following a drawn relation, its actual trajectory must stay on that same SVG connector. Include the real polyline corners or adequate curve waypoints as intermediate keyframes; do not interpolate diagonally from one endpoint to another across blank space, skip an elbow, jump across an unrelated node or invent a shortcut to the next operation. These waypoints describe the physical path of ONE already-selected relation, so they belong inside that event; following a later branch or performing a later operation still needs its own speech-anchored beat. Check each turn against the actual authored connector geometry, not merely the textual claim that the point follows a loop.',
  'Keep stable object identities and reuse the same artwork across iterations of a procedure. Update the current values, selected path and justified remaining range; do not duplicate the entire diagram for each iteration or accumulate obsolete state tables over the live mechanism. Retain any previous result needed for the next inference. A resource supports at most 80 layers, 20 beats and 12 intermediate keyframes per beat. If the full taught explanation needs more, divide it into complete sequential teaching phases as separate non-overlapping resources, restoring the necessary known conditions and intermediate results in each phase. Never drop a real branch, loop return, condition or conclusion to fit these limits. Return compact complete JSON, without repeating vector artwork in poses.',
  'PPT cues remain available outside animation intervals: {speechId,type:"spotlight"|"laser",target:{elementId,selector?,targetElementIds?},speechAnchor:{quote,occurrence},endSpeechAnchor?,waypoints?}. Use real element IDs and exact anchors. Return cues:[] when unnecessary. Models may not create or modify PPT elements. Do not consume ordinary PPT explanations into animations merely to fill a quota. A requested teaching intent must be met by a corresponding planId resource, or be diagnosed if the immutable speech/evidence does not support it.',
];
/** The v1 rules remain unchanged for saved requests and their fingerprints. */
export const TEACHING_HTML_ANIMATION_AUTHORING_RULES = [
  'INDEPENDENT_TEACHING_HTML_ANIMATION_V2: Create an original source-grounded instructional animation resource with an HTML/CSS scene. The former whiteboard is only the presentation surface. Return only JSON: {pageId,cues,teachingAnimations:[...]}. Never return speech, actions, whiteboards or a replacement manuscript. Use [] for an agenda, objectives, ordinary list or adequate PPT recap. Actual sources, actual PPT and exact saved narration jointly determine whether a difficult point needs a visible mechanism or derivation, what must change, and why.',
  ...TEACHING_ANIMATION_AUTHORING_RULES.slice(1, 5),
  'SOURCE_GROUNDED_ERROR_SCOPE: An error demonstration or counterexample is itself a factual teaching claim. Preserve the actual supplied source and immutable narration exactly with respect to the object being operated on, operator, scope/selected subexpression, parentheses and necessary conditions. One addend, an entire parenthesized sum, one branch and a complete object are different scopes: never replace or enlarge the stated erroneous operation to make an animation. If the evidence provides only a verbal caution, accurately quote that caution and focus the precise part it names; do not invent a new incorrect equation, altered example or additional claim about equivalence. An illustration must not assert a mathematically valid operation is invalid merely because a nearby but differently scoped operation was prohibited. Preserve the original valid derivation and its actual justification; striking through or marking an invented assertion does not establish its truth.',
  'Each resource is {planId?,title,question,rationale,sourceBasis:[exact adopted source passages],visualIdea,scene:{html,css},beats,exit}. The host supplies id/kind/version:2/manuscriptFingerprint and compatibility dimensions. HTML is the primary scene, SVG is only a local drawing component. The subject should determine its composition: an aligned mathematical transformation, live code and actual object values, a spatial mechanism or a real branching process. Do not render a fixed worksheet of cards or columns, a list of prose, or convert old coordinates into an HTML wrapper. Compose for the current teaching event with generous readable space; retain only the context required to follow it. Primary conditions/current operation/values should normally be 32px or larger, secondary content at least 24px. Use layout, progressive visibility and complete phases instead of shrinking, clipping or deleting taught content.',
  'scene.html is a safe HTML FRAGMENT using div/section/p/h1-h4/ul/li/strong/em/span/pre/code/table/thead/tbody/tr/td/th and passive local SVG. Every teaching object, formula, code line, state/value, conclusion and graphic that can be revealed independently has a stable unique data-node="id". Ancestor visibility controls descendants: if a child is shown, all its data-node ancestors must also be present in the complete states composition. Keep purely structural wrappers without data-node; no factual teaching text outside a data-node. Omitted nodes are hidden by the host until explicitly reached, including future code/results in HTML. Node IDs are semantic identities, not coordinates. Never put a future answer into an already visible heading, static prose or a complete code-output block. Use successive state nodes for changing values so their first visibility follows the actual operation.',
  'HTML attributes are limited to class/data-node/data-math and safe SVG attributes. A formula uses <span data-node="equation" data-math="escaped TeX"></span>; the host renders professional KaTeX HTML/MathML. Preserve mathematical conditions, signs, relation direction and units. Code uses pre/code with actual code text and optional span data-node for individual execution lines, tokens or variable values. Use semantic data-node spans for the current operation and current variables rather than converting code to a picture. Do not invent an object address: taught conceptual identities may be labeled as such. HTML text and attribute values must be escaped correctly inside JSON and HTML.',
  'scene.css uses safe class selectors (.subject), tag selectors (pre), tag/class combinations (pre.code-box), multiple classes (.a.b), or [data-node=\"id\"] selectors, optional descendant/child combinators and comma-separated rules; @container (max-width: Npx) / (min-width: Npx) queries the actual available scene content width, which can be much narrower than the browser window because of classroom controls and surrounding UI. Author responsive reflow against that container, not the full viewport; legacy @media width queries remain viewport queries and are supported for compatibility, but must not be used to infer the available teaching-stage width. No universal *, pseudo-classes, pseudo-elements, nth-child or attribute selectors other than the exact quoted data-node form. Use normal flow, flex or grid and safe font-size/line-height/spacing/width/min-width/max-width/height/colors/borders/background properties, including justify-items/justify-self/place-items/place-content/place-self. Font-size must be an explicit 24..256px number; line-height may be a unitless number from 1 through 2. Use larger formula sizes only when the actual responsive composition has room; never shrink below 24px. Design a responsive content layout that fits its container at 1920x1080,1366x768,1280x720 without shrinking teaching text below 24px. CSS must not include absolute/fixed positioning, transforms, animations/transitions, viewport coordinates, external URLs, imports or scripts. overflow:hidden and other clipping are not allowed: recompose or divide a complete teaching phase instead of concealing overloaded content. Do not use style attributes, JavaScript, iframe, foreignObject, image links, SVG text/use or SVG animation. No external assets or network. For local geometry, SVG permits viewBox and passive g/path/rect/circle/ellipse/line/polyline/polygon/defs/gradient/clipPath; local path id values identify a real connector for tracing. All visible labels stay in readable HTML, not hidden vector paths.',
  'Mutually exclusive states of the SAME value, equation line or code result must share the same normal-flow grid cell (for example a common grid parent and grid-area:1 / 1 on its alternative nodes), rather than reserving a separate document row for every future value. The host keeps hidden nodes in layout to avoid jumps; arrange alternatives as one location sized for the largest complete alternative. Use successive node IDs to distinguish their facts, and show only the current one in states. Put code execution focus, a current variable value or an equivalent formula where the learner is already following it. Do not preallocate a growing history of every past/future loop value or compress the text to make that history fit.',
  'beats is [{id,goal,explanation,durationMs,speechId,speechAnchor:{quote,occurrence},endSpeechAnchor?:{quote,occurrence},states,keyframes?}]. states is the COMPLETE currently visible composition [{nodeId,visible?:boolean,emphasis?:boolean,draw?:0..1,fromNodeId?:string,rotate?:number,rotateOrigin?:{x:number,y:number},trace?:{pathId,from?:0..1,to?:0..1}}]; omitted data-node objects are hidden, visible defaults true, emphasis highlights the current change. No layers, poses, x/y coordinates or arbitrary property animations. fromNodeId optionally makes this incoming HTML node originate at the measured actual source node, then travel into its own normal-flow destination. Use this for an actually taught copy, correspondence or term transformation, with both semantic identities grounded in the source: for a copied array, animate corresponding numeric items from the existing array while retaining the original; for a formula transformation, match the actual term being transformed. The source node must already be visible and actually represent this item; never move an unrelated title or invent a data-flow relationship. rotate optionally rotates a real local SVG object in degrees. rotateOrigin:{x,y} specifies its actual local SVG pivot; omit it only when rotating around the measured bounding-box center is physically appropriate. A hinged switch or lever must set rotateOrigin to its actual fixed contact/pivot coordinates so the attached endpoint stays connected as the SAME arm turns to meet the other contact; center-rotating a lever and detaching its hinge is not a valid mechanism. Keep the actual contact coordinates and geometry consistent at every intermediate frame. Do not rotate teaching HTML text. Preserve the geometry and physical identity, and stage connected-contact prerequisite before dependent flow/lighting in a later event or same-event keyframe. Use these capabilities only when they explain the actual mechanism, not a motion quota. Draw reveals local SVG strokes, retaining their actual fill opacity. A trace state attaches to an SVG circle/g in the SAME local SVG as its actual pathId: host follows that real path using path geometry, including all bends; from/to range 0..1. Never invent a straight shortcut across whitespace, skip the false branch or jump diagonally across a loop return. For the SAME moving physical object preserve its node ID; do not replace a mechanism with a moving caption.',
  'EQUIVALENCE_INVARIANT: During a valid mathematical derivation, every visible equation must be true at EVERY intermediate state under the taught conditions. Never update only one side while retaining an equals sign and the unchanged other side: avoiding a future answer does not justify displaying a false equality. When saved speech explains the two sides separately, keep the original full equation intact and show clearly scoped side calculations or operation annotations separately; replace the full equation only after BOTH sides of the new equivalent equation are established. Keep the exact saved narration and reveal each result only when justified; do not rewrite speech, invent arithmetic or use a visual cross-fade that momentarily combines mismatched equation states.',
  'SAFE_SEMANTIC_TRANSFER: For fromNodeId copies or value transfers, reserve a safe transit area for the complete measured motion path so moving teaching text never crosses other already taught text. When necessary, transfer items at separate actual saved spoken events or use an explicit source-to-target comparison; retain the original array and necessary context, never hide the source, delete teaching content or shrink fonts to make a collision appear solved.',
  'SPEECH_SYNCHRONIZED_ATOMIC_EVENTS: For every speechAnchor, endSpeechAnchor and exit speechAnchor, occurrence is ZERO-BASED: the first or unique exact match is occurrence:0, the second is 1. Count matches within that exact speechId, not across segments; never use occurrence:1 for a unique quote. Every beat is ONE actually narrated teaching event, anchored at the exact SHORT saved phrase where its premise, execution or justified result is reached, not at the start of a whole paragraph or loop iteration. endSpeechAnchor, when supplied, is the later exact ending phrase of this SAME event in this speech segment, after its spoken explanation and before the next beat. The native audio clock controls progress across this event interval; durationMs (200..20000) is a desired motion pacing hint, not permission to finish the whole event before its explanation. If the narration checks a guard, reads a value, selects a branch, adds a value, states the resulting sum, increments i, follows a return edge and later exits, bind each separately taught event to its own strictly later short spoken phrase. If saved speech briefly previews a current value before explaining its loop guard, treat that preview as observation/context, not as executing the read before the guard. Keep the execution tracer on the actual code path and advance only once the guard is established; do not rewrite the immutable speech to reorder it. In particular, the negative branch skips addition, not the loop; i++ and the return edge still occur. Never reveal sum=2, sum=5, a return value or a final answer before the speech actually performs/establishes it. Explain why each operation is valid in the internal explanation without writing another voiceover.',
  'Optional keyframes:[{at,states}] with increasing 0<=at<1 are COMPLETE intermediate states only for the physical motion or prerequisite staging of this same event. They are NOT a timeline for subsequent spoken operations. A path becomes connected before its dependent flow/device becomes active; when connection breaks remove dependent activity before the break. Do not pack multi-operation calculations, an entire loop iteration, future conditions or future answers into one short beat by hiding them in keyframes. A correct final picture does not excuse an impossible intermediate state. Every declared teaching node must eventually be reached; preserve necessary conditions and intermediate results, not a growing history table over the current mechanism.',
  'Each resource supports at most 40 beats and 12 intermediate keyframes per beat. If a complete explanation needs more, divide it into complete sequential phases as separate non-overlapping resources and carry the necessary problem, known conditions and intermediate results into each. Do not drop a branch, loop return, state update or conclusion to fit a limit. exit:{speechId,speechAnchor} binds a strictly later exact phrase AFTER the final event and its conclusion have been explained, then returns to the actual PPT. Saved speech IDs/text/punctuation/order are immutable. Preserve planId for an existing teaching intent, sources and all factual scope. Quality checks are diagnostics, not proof of mathematical or educational correctness.',
  TEACHING_ANIMATION_AUTHORING_RULES.at(-1)!,
];
/** Saved v1/v2 requests retain their exact prompts. Only the v3 pin selects
 * authored effects; the library metadata below is shared with its parser. */
export const TEACHING_AUTHORED_ANIMATION_AUTHORING_RULES = [
  'INDEPENDENT_TEACHING_AUTHORED_ANIMATION_V3: First choose the teaching expression, then select scene elements, optional actions and exact saved-speech timing for that purpose. Return only JSON {pageId,cues,teachingAnimations:[...]}, never new speech, wb actions or whiteboards. An animation is optional, and no action is a valid default. Use teachingAnimations:[] for agendas, objectives, ordinary lists, adequate PPT explanations and recaps. Respect pageTeachingPlan including its natural-language purpose and scope: an existing instruction to remain on PPT or not reopen an animation is authoritative even when teachingIntent is absent. If planningDecision is ppt, preserve that existing teaching plan and return no animations; do not reopen the board because a summary mentions a process. If unplanned, decide from actual adopted sources, actual PPT and the immutable manuscript whether a specific difficult point benefits from an additional scene, subject to that existing pageTeachingPlan. Preserve an existing whiteboard planId and its complete teaching intent when one is planned.',
  'CONTENT_FIRST_ACTION_SELECTION: Decide what students need to see, why and when before choosing an effect. Ordinary readable text, aligned formulas, code or a schematic object may simply appear at its own spoken event. There is no action quota, motion score, required copy, substitution, anthropomorphic prop or mandatory physical reenactment. Do not move every word, animate every beat or turn a verbal explanation into an unrelated mechanism. When brief token/word/piece entrances help follow the actual explanation, author those semantic data-node units yourself and choose their individual actions/timing; the host never splits text mechanically by character. A simple natural reveal is preferable when motion adds no teaching value. Movement, drawing, arrows and checks must express an actual taught object, relationship, operation or distinction, never decoration.',
  'CLEAR_TEACHING_COMPOSITION: Use generous whitespace, a clear question or current focus, restrained emphasis and consistent colors. Let subject-specific objects, contours, relation lines, aligned formulas or readable code carry the reasoning; labels support the actual feature. Avoid a large border around every word, repeated nested panels, thick all-page highlight boxes and a permanent grid of bulky cards. Use a boundary or panel only when the grouping has teaching meaning. Do not copy a fixed promotional-film composition, subject icon or three-column template. Aesthetic quality is clarity and coherent composition, not the number of moving objects.',
  ...TEACHING_HTML_ANIMATION_AUTHORING_RULES.filter((rule) => !rule.startsWith('INDEPENDENT_TEACHING_HTML_ANIMATION_V2:')
    && !TEACHING_ANIMATION_AUTHORING_RULES.slice(1, 5).includes(rule)
    && !rule.startsWith('beats is ')
    && !rule.startsWith('Optional keyframes:')),
  'AUTHORED_ACTIONS_CONTRACT: Every v3 resource uses actionPolicy:"authored-v1" with the existing version:2 HTML scene. beats retain id,goal,explanation,durationMs,speechId,speechAnchor,endSpeechAnchor?,states,keyframes? and may omit actions entirely. states and keyframes.states are COMPLETE visibility compositions containing only {nodeId,visible?}; omitted objects are hidden and visible defaults true. No legacy emphasis/draw/fromNodeId/rotate/rotateOrigin/trace in states. Optional keyframes:[{at,states}] must begin with an explicit at:0 complete initial composition and change the complete visible composition discretely at that same-event threshold; they do not create implicit fades or movement and cannot contain a later spoken operation. Omitted actions means newly visible nodes appear naturally at the beginning of this event. The host performs no unrequested transition.',
  `SHARED_TEACHING_ACTION_LIBRARY: The executable library is ${JSON.stringify(TEACHING_ANIMATION_ACTION_LIBRARY)}. Optional beat.actions is an array of {nodeId,effect,reason,at,durationMs,...effectParameters}. Every action needs a concrete source-grounded teaching reason, exact existing nodeId, 0<=at<1 relative to this actual spoken event, durationMs:0 for appear and 60..2000ms for every other effect. The time interval follows the real audio clock; a 300ms entrance stays brief during a long explanation, pauses with audio and restores deterministically on seek. The effect starts at its authored at, never at an unrelated sentence. Multiple nodes can be assigned independent short actions only when their semantic order is already in the same spoken event; subsequent taught operations need separate exact-speech beats, not a cascade of future answers. Within one beat a node may have at most one action per channel: appear/fade/pop share the entrance channel, each other effect has its own channel. Combine move+pop or draw+highlight only when useful; do not schedule repeated same-channel actions. Use only the shared effect schema, no JavaScript, CSS animations or generic property keyframes.`,
  'AUTHORED_ACTION_RELATIONSHIPS: move requires fromNodeId naming the actual already visible HTML source object; preserve both teaching identities and use its measured path into the target, with a safe transit region that does not cross unrelated text. This is optional, not a required way to reveal text. rotate uses finite from/to angles and optional origin:{x,y} for a real SVG object; use the actual hinge/contact when appropriate. trace requires pathId of the actual relation in the same SVG as its circle/g and optional from/to in0..1; preserve real branches and return paths. draw uses optional from/to in0..1 on actual SVG strokes, including a real relationship arrow or a check supported by the narration. fade/pop are brief entrances when useful. fade optionally uses direction:"in"|"out" (default "in"); an authored fade-out must provide an at:0 complete initial keyframe with its node visible when the action starts, and omit that node or mark visible:false in final beat.states. After its short action window it stays hidden. Choose an exit only when the teaching purpose calls for withdrawing that temporary object, while retaining necessary evidence/conditions/results; immediate natural withdrawal is also legal and no sample is required to fade out. highlight draws attention to a specific taught point without a new factual claim. Do not rotate HTML text, move a title instead of its actual referent or animate a result before its premise holds. An already authored semantic action must survive local repair with the same node identity, effect, source/path relationship and reason; repair may improve timing, duration or geometric route, not silently replace a meaningful move with a jump.',
];

/** A visual explanation and its optional motion are separate authoring
 * decisions. No topic examples, prescribed composition or effect quotas. */
export const TEACHING_DESIGNED_ANIMATION_AUTHORING_RULES = [
  'INDEPENDENT_TEACHING_DESIGNED_ANIMATION_V4: Design an original visual explanation of the supplied teaching problem, then encode it as an HTML/SVG scene with speech-anchored library actions. Return only JSON {pageId,cues,teachingAnimations:[...]}. The actual original evidence, full immutable narration and existing teaching plan determine the scope BEFORE you invent the resource question. Preserve all taught objects, conditions, distinctions and reasoning needed for that scope. Existing planningDecision:ppt remains authoritative. An agenda, objective list, ordinary enumeration or adequate recap stays on PPT. For an unplanned page, open a scene only when seeing evidence, a relationship or a state change helps resolve a genuine difficulty. Natural appearance is the default MOTION choice; it is not permission to replace visual explanation with a second slide of prose.',
  'VISUAL_EVIDENCE_FIRST: First decide what observation lets the learner reach the taught inference. Make that observation visible: an object with its relevant distinguishing features, a truthful spatial or causal relationship, actual mathematical correspondences, code with real changing data, or an explicit comparison of evidence. Labels name evidence; labels alone do not show an object\'s shape, a feature, a spatial change or how a relationship works. A box bearing the name of a mechanism is not a demonstration of that mechanism. Purely verbal distinctions may use carefully contrasted words when that is the actual evidence; formulas and code can themselves be the principal subjects. Choose the representation for this reasoning, without a subject-to-template rule or a minimum number of illustrations, arrows, actions or shots. Do not invent physical props for an abstract idea, numerical measurements for a qualitative relation, or causal links absent from the source.',
  'WHOLE_PAGE_SCOPE: Account for the full saved explanation, not just a convenient later paragraph. A source-grounded concrete example must remain part of the teaching explanation. Leave a spoken part on PPT only when the actual visible PPT evidence adequately carries it; a bullet merely naming an example does not show its discussed features. Do not narrow the resource question to avoid the supplied example or omit a difficult operation. Where PPT already supplies adequate visual evidence, keep it and avoid redundant re-illustration. For every saved segment used by this resource either give its relevant beat/moment or record the specific actual PPT elements and the pedagogical reason in pptComplements. Sequential resources may collectively cover the page. Do not rewrite, extend or spatially script the saved narration.',
  'ILLUSTRATION_CRAFT: Treat the scene as a coherent teaching illustration. Give the principal evidence enough visible area and clear silhouettes or structure. Author accurate, economical local vector contours and actual relation strokes when drawing carries the explanation. Use consistent line weight, rounded joins where appropriate, a restrained role-based palette and light fills that preserve contrast. Keep annotation text short, readable and close to the evidence it explains; it should not occupy the entire scene while the subject becomes a tiny icon. Use open composition, intentional whitespace and stable subject identities. A boundary or card should group a real teaching object or distinction, not decorate every phrase. Do not reserve a permanent empty panel for each stage or accumulate future prose. Let the current evidence and necessary retained context determine the layout; recompose complete teaching phases when necessary without losing conditions or results. Inspect first, intermediate and final compositions, not only the finished state.',
  'PURPOSEFUL_REVEAL: Choose an action only after its object and teaching purpose exist. Ordinary labels may appear naturally when spoken. When the learner needs to follow the construction of a contour, relation or proof mark, draw that actual SVG stroke from its intended origin; meaningful direction and continuity matter. When the lesson changes an object, operate on its true geometry or data and preserve identity, prerequisites and consequences at every intermediate state. A temporary support may disappear once its purpose ends while necessary evidence remains. Short entrances or emphasis may help focus a newly discussed object, but multiple moving words do not compensate for absent evidence. Do not give every item the same entrance merely for consistency. Match each event to the exact saved phrase where its evidence becomes justified, retain it for its explanation, then return to PPT after the conclusion.',
  'VISUAL_DESIGN_CONTRACT: Write visualDesign BEFORE scene in each resource: {version:"visual-evidence-v1",objective,subjects:[{id,label,kind:"illustration"|"relation"|"formula"|"code"|"data"|"text",nodeIds:[actual data-node IDs],sourceQuote:exact adopted passage}],moments:[{beatId,subjectIds:[design subject IDs],observe:what the learner can actually see,infer:what that observation justifies}],pptComplements:[{speechId,elementIds:[actual PPT IDs],reason}]}. Keep it concise: it is not a second manuscript. Each subject must be realized by its actual scene nodes and used by a moment. An illustration maps to actual SVG geometry rather than a prose panel, a relation to its actual linked objects or data, a formula to data-math, code to actual pre/code content. Every beat has one moment referencing its evidence. Every referenced subject must be visible during that event; future evidence remains absent until justified. Declare genuine purely textual evidence as text rather than pretending a title is artwork. pptComplements may be empty when the scene covers the page. The host checks mapping and coverage, not artistic or mathematical truth: perform those judgments yourself before returning the first draft.',
  'ADOPTED_SOURCE_PROVENANCE: sourceBasis and every subject.sourceQuote must copy an EXACT contiguous passage from adoptedSourcePassages. These passages are the original adopted evidence. segments is the saved voiceover to bind timing, not a second authoritative source: do not quote a spoken elaboration as if it were an adopted passage. actualSlide is presentation context, also not replacement source evidence. Match the strength of the source: use a simplified schematic for unspecified visual details; never present newly invented quantities, observed measurements or empirical characteristics as supplied facts. A qualitative relationship stays qualitative without invented values, axes or measured outcomes. The original source, not a plausible illustration or narrator elaboration, determines what may be claimed.',
  ...TEACHING_AUTHORED_ANIMATION_AUTHORING_RULES.filter((rule) => !rule.startsWith('INDEPENDENT_TEACHING_AUTHORED_ANIMATION_V3:')
    && !rule.startsWith('CONTENT_FIRST_ACTION_SELECTION:') && !rule.startsWith('CLEAR_TEACHING_COMPOSITION:'))
    .map((rule) => rule.replace('Every v3 resource', 'Every v4 resource')),
];
export type TeachingAnimationAuthoringPolicy = boolean | TeachingAnimationPolicy;
export type TeachingAnimationInterval = { resource: TeachingAnimationResource; start: Position; end: Position };
const record = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined;
export const compareAnimationPositions = (left: Position, right: Position) => left.segment - right.segment || left.character - right.character;

export function animationBindingPosition(value: { speechId?: string; speechAnchor?: SpeechAnchor }, narration: NarrationModuleOutput): Position | undefined {
  const segment = narration.segments.findIndex((candidate) => candidate.id === value.speechId);
  const range = segment >= 0 && value.speechAnchor
    ? findSpeechCueAnchorRange(narration.segments[segment].text, value.speechAnchor) : undefined;
  return range ? { segment, character: range.start } : undefined;
}

/** Run independently of scene parsing so a CSS failure cannot hide unusable
 * speech references from the single bounded repair request. No guessing or
 * normalization of an explicit occurrence is permitted. */
function diagnoseRawHtmlAnimationBindings(raw: Record<string, unknown>, narration: NarrationModuleOutput): Array<{ key: string; message: string }> {
  const result: Array<{ key: string; message: string }> = [];
  const check = (key: string, label: string, speechId: unknown, value: unknown) => {
    const anchor = record(value);
    const quote = typeof anchor?.quote === 'string' ? anchor.quote.trim() : undefined;
    const occurrence = anchor?.occurrence === undefined ? 0 : anchor.occurrence;
    const segment = narration.segments.find((candidate) => candidate.id === speechId);
    let matches = 0; let cursor = 0;
    if (segment && quote) while (cursor <= segment.text.length) {
      const position = segment.text.indexOf(quote, cursor);
      if (position < 0) break;
      matches += 1; cursor = position + quote.length;
    }
    if (segment && quote && Number.isInteger(occurrence) && Number(occurrence) >= 0 && Number(occurrence) < matches) return;
    const available = matches ? matches === 1 ? '0' : `0–${matches - 1}` : '无';
    result.push({ key, message: `${label}未绑定到已保存讲稿的准确短语：speechId=${JSON.stringify(speechId ?? null)}，quote=${JSON.stringify(anchor?.quote ?? null)}，occurrence=${JSON.stringify(occurrence)}；${segment ? `该讲稿中精确匹配${matches}次，可用 occurrence=${available}` : `语音片段不存在，可用 speechId=${narration.segments.map((segment) => segment.id).join('、')}`}；occurrence 从0开始，首次或唯一匹配使用0，已保留原讲稿` });
  };
  if (Array.isArray(raw.beats)) for (const [index, value] of raw.beats.entries()) {
    const beat = record(value);
    if (!beat) continue;
    const label = `节拍“${typeof beat.goal === 'string' ? beat.goal : index + 1}”`;
    check(`beat-${index}:start`, `${label}起点`, beat.speechId, beat.speechAnchor);
    if (beat.endSpeechAnchor !== undefined) check(`beat-${index}:end`, `${label}终点`, beat.speechId, beat.endSpeechAnchor);
  }
  const exit = record(raw.exit);
  check('exit', '返回PPT锚点', exit?.speechId, exit?.speechAnchor);
  return result;
}

/** Explain envelope failures at the field that needs repair. Execution still
 * uses the resource parser; these diagnostics do not supply teaching facts. */
function diagnoseDesignedAnimationEnvelope(raw: Record<string, unknown>): Array<{ key: string; message: string }> {
  const issues: Array<{ key: string; message: string }> = [];
  const validText = (value: unknown, max = 4000) => typeof value === 'string' && Boolean(value.trim()) && value.length <= max;
  for (const [key, max] of [['title', 300], ['question', 500], ['rationale', 4000], ['visualIdea', 4000]] as const) {
    if (!validText(raw[key], max)) issues.push({ key, message: !Object.hasOwn(raw, key)
      ? `缺少必需字段“${key}”`
      : `字段“${key}”必须为非空且不超过${max}字符的字符串` });
  }
  if (!Array.isArray(raw.sourceBasis) || !raw.sourceBasis.length || !raw.sourceBasis.every((value) => validText(value)))
    issues.push({ key: 'sourceBasis', message: '字段“sourceBasis”必须为非空的原始来源引文数组，每项为非空且不超过4000字符的字符串' });
  if (!Array.isArray(raw.beats) || !raw.beats.length || raw.beats.length > 40)
    issues.push({ key: 'beats', message: '字段“beats”必须为包含1至40个完整教学事件的数组' });
  if (!record(raw.scene)) issues.push({ key: 'scene', message: '字段“scene”必须包含教学场景的html和css字符串' });
  const exit = record(raw.exit);
  if (!exit || !validText(exit.speechId, 300) || !record(exit.speechAnchor))
    issues.push({ key: 'exit', message: '字段“exit”必须包含原讲稿speechId及精确speechAnchor，不能在结论讲解前返回PPT' });
  return issues;
}

/** The saved manuscript owns identity and every spoken character. The model
 * authors an independent scene and its changes, never speech or wb commands. */
export function compileManuscriptTeachingAnimations(input: {
  outline: SceneOutline;
  narration: NarrationModuleOutput;
  teachingAnimations: unknown;
  teachingAnimationPolicy?: TeachingAnimationAuthoringPolicy;
}): { teachingAnimations: TeachingAnimationResource[]; intervals: TeachingAnimationInterval[]; issues: ActionBindingIssue[] } {
  const issues: ActionBindingIssue[] = [];
  const diagnose = (id: string, message: string) => issues.push({ id, severity: 'warning', code: 'missing-required-cue', message });
  const resources: TeachingAnimationResource[] = [];
  if (input.teachingAnimations === undefined) return { teachingAnimations: resources, intervals: [], issues };
  if (!Array.isArray(input.teachingAnimations)) {
    diagnose(`${input.outline.id}:teaching-animations`, '教学动画资源不是数组，已保留原讲稿');
    return { teachingAnimations: resources, intervals: [], issues };
  }
  const intervals: TeachingAnimationInterval[] = [];
  for (const [index, value] of input.teachingAnimations.entries()) {
    const raw = record(value);
    const id = `${input.outline.id}:teaching-animation-${String(index + 1).padStart(4, '0')}`;
    const designed = input.teachingAnimationPolicy === 'teaching-animation-v4';
    const authored = designed || input.teachingAnimationPolicy === 'teaching-animation-v3';
    const version = input.teachingAnimationPolicy === 'teaching-animation-v2' || authored ? 2 : 1;
    // The task owns the v4 execution strategy. A missing marker is envelope
    // metadata, never permission to reinterpret explicit/legacy state motion.
    const actionPolicy = designed && raw?.actionPolicy === undefined ? 'authored-v1' : raw?.actionPolicy;
    if (authored && actionPolicy !== 'authored-v1') {
      diagnose(`${id}:action-policy`, '教学动作编排v3缺少明确的 authored-v1 动作策略，已保留原讲稿');
      continue;
    }
    if (input.teachingAnimationPolicy === 'teaching-animation-v2' && raw?.actionPolicy !== undefined) {
      diagnose(`${id}:action-policy`, '已固定的教学动画v2不采用新版动作策略，已保留原讲稿');
      continue;
    }
    if (authored && teachingAnimationPlanningDecision(input.outline) === 'ppt') {
      diagnose(`${id}:unplanned`, '本页已有教学计划未安排白板推演，额外动画未采用，已保留PPT与原讲稿');
      continue;
    }
    if (version === 2 && raw) for (const issue of diagnoseRawHtmlAnimationBindings(raw, input.narration))
      diagnose(`${id}:raw-${issue.key}`, `教学动画“${typeof raw.title === 'string' ? raw.title : index + 1}”：${issue.message}`);
    // This duplicate internal description already exists in a valid design.
    // Only an omitted v4 field can reuse it; explicit invalid values and old
    // pinned resources keep their real diagnostics and authoring semantics.
    const inheritedDesign = designed && raw && !Object.hasOwn(raw, 'visualIdea')
      ? parseTeachingAnimationVisualDesign(raw.visualDesign) : undefined;
    const candidate = raw && { ...raw, ...(designed ? { actionPolicy } : {}),
      ...(inheritedDesign ? { visualIdea: inheritedDesign.objective } : {}), kind: 'teaching-animation', version, id, width: 1280, height: 720,
      manuscriptFingerprint: animationManuscriptFingerprint(input.narration.segments) };
    const resource = parseTeachingAnimationResource(candidate);
    if (!resource) {
      const envelopeIssues = designed && candidate ? diagnoseDesignedAnimationEnvelope(candidate) : [];
      for (const issue of envelopeIssues)
        diagnose(`${id}:field-${issue.key}`, `教学动画“${typeof raw?.title === 'string' ? raw.title : index + 1}”：${issue.message}，已保留原讲稿`);
      if (version === 2 && raw) for (const [diagnosticIndex, message] of diagnoseTeachingAnimationHtmlScene(raw.scene).entries())
        diagnose(`${id}:scene-${diagnosticIndex}`, `教学动画“${typeof raw.title === 'string' ? raw.title : index + 1}”：${message}`);
      if (!envelopeIssues.length) diagnose(`${id}:invalid`, `教学动画“${typeof raw?.title === 'string' ? raw.title : index + 1}”的场景、内容对象或时间节拍结构无法执行，已保留原讲稿`);
      continue;
    }
    for (const [issueIndex, message] of auditTeachingAnimationResource(resource).entries()) diagnose(`${id}:layout-${issueIndex}`, `教学动画“${resource.title}”：${message}`);
    if (designed) for (const [issueIndex, message] of auditTeachingAnimationVisualDesign(resource).entries())
      diagnose(`${id}:visual-design-${issueIndex}`, `教学动画“${resource.title}”：${message}`);
    if (resource.version === 1) {
      const visibleLayers = new Set(resource.beats.flatMap((beat) => [beat.poses, ...(beat.keyframes ?? []).map((keyframe) => keyframe.poses)]
        .flatMap((poses) => poses.filter((pose) => (pose.opacity ?? 1) > 0 && (pose.draw ?? 1) > 0).map((pose) => pose.layerId))));
      for (const layer of resource.layers) if (!visibleLayers.has(layer.id)) diagnose(`${id}:layer-${layer.id}`, `教学动画“${resource.title}”的“${layer.label}”没有有效展示节拍，原对象与讲稿已保留`);
    }
    const start = animationBindingPosition(resource.beats[0], input.narration);
    let end = animationBindingPosition(resource.exit, input.narration);
    if (end && teachingAnimationExitAtPhraseEnd(resource, input.narration.segments)) {
      const range = findSpeechCueAnchorRange(input.narration.segments[end.segment].text, resource.exit.speechAnchor);
      if (range) end = { ...end, character: range.end };
    }
    let previous: Position | undefined;
    let executable = true;
    for (const beat of resource.beats) {
      const position = animationBindingPosition(beat, input.narration);
      if (!position) { executable = false; diagnose(`${id}:beat-${beat.id}`, `教学动画“${resource.title}”的“${beat.goal}”未绑定到已保存讲稿的准确短语`); }
      else {
        if (previous && compareAnimationPositions(position, previous) <= 0) { executable = false; diagnose(`${id}:beat-${beat.id}:order`, `教学动画“${resource.title}”的画面变化与讲稿先后顺序不一致`); }
        if (end && compareAnimationPositions(position, end) >= 0) { executable = false; diagnose(`${id}:beat-${beat.id}:exit`, `教学动画“${resource.title}”的画面变化位于返回 PPT 之后`); }
        previous = position;
      }
    }
    if (resource.version === 2) for (const [beatIndex, beat] of resource.beats.entries()) {
      if (!beat.endSpeechAnchor) continue;
      const segmentIndex = input.narration.segments.findIndex((segment) => segment.id === beat.speechId);
      const range = segmentIndex >= 0 ? findSpeechCueAnchorRange(input.narration.segments[segmentIndex].text, beat.endSpeechAnchor) : undefined;
      const position = animationBindingPosition(beat, input.narration);
      const finish = range ? { segment: segmentIndex, character: range.end } : undefined;
      const boundary = resource.beats[beatIndex + 1]
        ? animationBindingPosition(resource.beats[beatIndex + 1], input.narration) : end;
      if (!finish || !position || compareAnimationPositions(finish, position) <= 0
        || boundary && compareAnimationPositions(finish, boundary) > 0) {
        executable = false;
        diagnose(`${id}:beat-${beat.id}:end`, `教学动画“${resource.title}”的“${beat.goal}”结束短语无效、未晚于起点或越过下一教学事件，已保留原讲稿`);
      }
    }
    const last = resource.beats.at(-1)!;
    const lastPosition = animationBindingPosition(last, input.narration);
    const lastRange = lastPosition && findSpeechCueAnchorRange(input.narration.segments[lastPosition.segment].text, last.speechAnchor);
    if (!end || !start || compareAnimationPositions(start, end) >= 0) diagnose(`${id}:exit`, `教学动画“${resource.title}”缺少在讲解之后返回 PPT 的有效锚点`);
    else if (lastPosition?.segment === end.segment && lastRange && lastRange.end > end.character) {
      diagnose(`${id}:exit-overlap`, `教学动画“${resource.title}”返回 PPT 的时间与最后一段解释重叠`);
      if (resource.version === 2) executable = false;
    }
    // Keep first-draft resources and real diagnostics together. Invalid binding
    // prevents runtime activation and must not remove healthy PPT guidance.
    resources.push(resource);
    if (executable && start && end && compareAnimationPositions(start, end) < 0) intervals.push({ resource, start, end });
  }
  intervals.sort((left, right) => compareAnimationPositions(left.start, right.start));
  const accepted: TeachingAnimationInterval[] = [];
  for (const interval of intervals) {
    if (accepted.length && compareAnimationPositions(interval.start, accepted.at(-1)!.end) < 0) {
      diagnose(`${interval.resource.id}:overlap`, `教学动画“${interval.resource.title}”与上一资源的讲解时段重叠`);
    } else accepted.push(interval);
  }
  return { teachingAnimations: resources, intervals: accepted, issues };
}

/** Check the whole guided range: a PPT cue starting before an animation may
 * still trace a later relationship while the PPT is no longer visible. */
export function animationCoveringCue(action: Action, intervals: TeachingAnimationInterval[], narration: NarrationModuleOutput): TeachingAnimationResource | undefined {
  if (action.type !== 'spotlight' && action.type !== 'laser') return;
  const start = animationBindingPosition(action, narration);
  if (!start) return;
  const ends: AnimationBinding[] = [];
  if (action.endSpeechAnchor && action.speechId) ends.push({ speechId: action.type === 'spotlight' ? action.endSpeechId ?? action.speechId : action.speechId,
    speechAnchor: action.endSpeechAnchor });
  if (action.type === 'laser' && action.speechId) for (const waypoint of action.waypoints ?? []) {
    if (waypoint.speechAnchor) ends.push({ speechId: action.speechId, speechAnchor: waypoint.speechAnchor });
  }
  const end = ends.map((binding) => animationBindingPosition(binding, narration)).filter((position): position is Position => Boolean(position))
    .reduce((latest, position) => compareAnimationPositions(position, latest) > 0 ? position : latest, start);
  return intervals.find((interval) => compareAnimationPositions(start, interval.end) < 0
    && compareAnimationPositions(end, interval.start) >= 0)?.resource;
}

/** A repair may correct artwork/layout and binding, but cannot trade away a
 * teaching beat, source passage, readable fact or its explanatory purpose. */
export function preservesTeachingAnimationFacts(before: unknown, after: unknown): boolean {
  const original = record(before); const candidate = record(after);
  if (!original || !candidate || original.planId !== candidate.planId || original.title !== candidate.title) return false;
  if (!preservesTeachingAnimationVisualBindings(original, candidate)) return false;
  for (const field of ['question', 'rationale', 'sourceBasis'] as const) if (JSON.stringify(original[field]) !== JSON.stringify(candidate[field])) return false;
  if (original.scene !== undefined || candidate.scene !== undefined) return preservesTeachingHtmlAnimationFacts(original, candidate);
  if (!Array.isArray(original.layers) || !Array.isArray(candidate.layers) || !Array.isArray(original.beats) || !Array.isArray(candidate.beats)) return false;
  for (const value of original.layers) {
    const layer = record(value);
    const next = candidate.layers.map(record).find((item) => item?.id === layer?.id);
    const kind = inferAnimationLayerKind(layer);
    if (!layer || !next || !kind || kind !== inferAnimationLayerKind(next) || layer.label !== next.label
      || kind === 'text' && (layer.text !== next.text || typeof next.fontSize !== 'number'
        || typeof layer.fontSize === 'number' && next.fontSize < layer.fontSize)) return false;
  }
  for (const value of original.beats) {
    const beat = record(value);
    const next = candidate.beats.map(record).find((item) => item?.id === beat?.id);
    if (!beat || !next || beat.goal !== next.goal || beat.explanation !== next.explanation) return false;
    // Visible facts already reached in a beat must remain there; geometry can
    // change, but moving a result to an earlier beat is not a layout repair.
    const poses = (value: unknown) => (Array.isArray(value) ? value : []).map(record).filter((pose) => pose && (typeof pose.opacity !== 'number' || pose.opacity > 0));
    const expected = poses(beat.poses).map((pose) => pose!.layerId);
    const retained = poses(next.poses).map((pose) => pose!.layerId);
    if (expected.some((key) => !retained.includes(key)) || retained.some((key) => !expected.includes(key))) return false;
  }
  const firstVisibility = (beats: unknown[]) => {
    const visible = new Map<unknown, number>();
    for (const [index, value] of beats.entries()) {
      const beat = record(value);
      const frames = [beat?.poses, ...(Array.isArray(beat?.keyframes) ? beat.keyframes.map((frame) => record(frame)?.poses) : [])];
      for (const frame of frames) for (const value of Array.isArray(frame) ? frame : []) {
        const pose = record(value);
        if (pose && (typeof pose.opacity !== 'number' || pose.opacity > 0) && !visible.has(pose.layerId)) visible.set(pose.layerId, index);
      }
    }
    return visible;
  };
  const originalVisibility = firstVisibility(original.beats);
  const candidateVisibility = firstVisibility(candidate.beats);
  for (const [key, index] of originalVisibility) {
    const next = candidateVisibility.get(key);
    if (next === undefined || next < index) return false;
  }
  return true;
}

/** Design descriptions are internal explanation, not rendered facts. A repair
 * may clarify them or correct a nonexistent node reference while preserving
 * every real subject, source quotation, teaching event and original binding. */
function preservesTeachingAnimationVisualBindings(original: Record<string, unknown>, candidate: Record<string, unknown>): boolean {
  const before = parseTeachingAnimationVisualDesign(original.visualDesign);
  if (!before) return true;
  const after = parseTeachingAnimationVisualDesign(candidate.visualDesign);
  if (!after) return false;
  const originalScene = record(original.scene), nextScene = record(candidate.scene);
  const initial = originalScene && compileTeachingAnimationHtmlScene({ ...originalScene, css: '' }, undefined, { allowUnownedPassiveSvg: true, allowUnownedTeachingText: true });
  const revised = nextScene && compileTeachingAnimationHtmlScene({ ...nextScene, css: '' });
  if (!initial || !revised) return false;
  const originalNodes = new Set(initial.nodeIds), nextNodes = new Set(revised.nodeIds);
  for (const subject of after.subjects) if (subject.nodeIds.some((id) => !nextNodes.has(id)
    || !originalNodes.has(id) && !revised.nodeDescendants[id]?.some((child) => originalNodes.has(child))
      && !initial.unownedTeachingText.includes(revised.nodeOwnText[id]?.trim()))) return false;
  for (const subject of before.subjects) {
    const next = after.subjects.find((item) => item.id === subject.id);
    if (!next || next.kind !== subject.kind || next.label !== subject.label || next.sourceQuote !== subject.sourceQuote
      || subject.nodeIds.some((id) => originalNodes.has(id) && !next.nodeIds.includes(id))) return false;
  }
  for (const moment of before.moments) {
    const next = after.moments.find((item) => item.beatId === moment.beatId);
    if (!next || moment.subjectIds.some((id) => !next.subjectIds.includes(id))) return false;
  }
  for (const complement of before.pptComplements) {
    const retained = new Set(after.pptComplements.filter((item) => item.speechId === complement.speechId).flatMap((item) => item.elementIds));
    if (complement.elementIds.some((id) => !retained.has(id))) return false;
  }
  return true;
}

/** HTML layout can change, but stable semantic nodes retain the exact visible
 * prose, formula and code. Check content independently of bad first-draft CSS
 * so a local layout repair can still fix that CSS without losing its facts. */
function preservesTeachingHtmlAnimationFacts(original: Record<string, unknown>, candidate: Record<string, unknown>): boolean {
  const before = record(original.scene); const after = record(candidate.scene);
  if (!before || !after || !Array.isArray(original.beats) || !Array.isArray(candidate.beats)
    || original.actionPolicy !== undefined && original.actionPolicy !== candidate.actionPolicy) return false;
  if (original.actionPolicy === undefined && candidate.actionPolicy === 'authored-v1') {
    // Adding an omitted strategy marker can repair otherwise authored input;
    // converting legacy implicit motion to no motion is not such a repair.
    for (const value of original.beats) {
      const beat = record(value);
      const frames = [beat?.states, ...(Array.isArray(beat?.keyframes) ? beat.keyframes.map((frame) => record(frame)?.states) : [])];
      if (frames.some((frame) => (Array.isArray(frame) ? frame : []).some((state) =>
        Object.keys(record(state) ?? {}).some((key) => key !== 'nodeId' && key !== 'visible')))) return false;
    }
  }
  // Only the original fact read tolerates unowned passive SVG/text leaves. The
  // repaired scene must execute under the strict ownership contract.
  const originalScene = compileTeachingAnimationHtmlScene({ ...before, css: '' }, undefined, { allowUnownedPassiveSvg: true, allowUnownedTeachingText: true });
  const nextScene = compileTeachingAnimationHtmlScene({ ...after, css: '' });
  if (!originalScene || !nextScene) return false;
  const originalFacts = originalScene.facts, nextFacts = nextScene.facts;
  if (!originalFacts.every((fact) => nextFacts.some((next) =>
    next.nodeId === fact.nodeId && next.tag === fact.tag && next.text === fact.text && next.math === fact.math))) return false;
  const originalIds = new Set(originalFacts.map((fact) => fact.nodeId));
  const addedContainers = new Set<string>();
  const remainingText = [...originalScene.unownedTeachingText];
  for (const fact of nextFacts) if (!originalIds.has(fact.nodeId)) {
    const ownText = nextScene.nodeOwnText[fact.nodeId]?.trim();
    if (ownText && fact.math === undefined) {
      // Adding a reveal owner to an exact pre-existing text leaf does not
      // invent a teaching fact. Match multiplicity as well as content: the
      // repair cannot delete, duplicate or paraphrase the uncontrolled text.
      const index = remainingText.indexOf(ownText);
      if (index < 0) return false;
      remainingText.splice(index, 1); addedContainers.add(fact.nodeId); continue;
    }
    // Ownership metadata may wrap existing teaching objects, not add a new
    // fact, equation, code fragment or unrelated drawing to pass diagnostics.
    if (!['svg', 'g', 'div', 'section'].includes(fact.tag) || fact.math !== undefined
      || nextScene.nodeOwnText[fact.nodeId]?.trim()
      || !nextScene.nodeDescendants[fact.nodeId]?.some((id) => originalIds.has(id))) return false;
    addedContainers.add(fact.nodeId);
  }
  if (remainingText.length) return false;
  // Preserve previously unowned visible subjects, including repeated contact
  // circles. Geometry may change for a layout/path repair; type, stable id and
  // presentation attributes cannot be deleted or hidden to make it pass.
  const subjectSignature = (shape: string) => shape.replace(/\s(?:x|y|x1|x2|y1|y2|cx|cy|r|rx|ry|width|height|d|points|transform)="[^"]*"/g, '');
  const originalSubjects = originalScene.svgShapes.map(subjectSignature), availableSubjects = nextScene.svgShapes.map(subjectSignature);
  for (const signature of new Set(originalScene.unownedSvgShapes.map(subjectSignature))) {
    // An existing owned twin cannot stand in for a deleted unowned contact.
    const required = originalSubjects.filter((shape) => shape === signature).length;
    if (availableSubjects.filter((shape) => shape === signature).length < required) return false;
  }
  const fonts = (value: unknown) => {
    const result = new Map<string, number>();
    if (typeof value !== 'string') return result;
    for (const rule of value.matchAll(/([^{}]+)\{([^{}]*)\}/g)) for (const font of rule[2].matchAll(/(?:^|;)\s*font-size\s*:\s*(\d+(?:\.\d+)?)px\s*(?:;|$)/g))
      result.set(rule[1].trim().replace(/\s+/g, ' '), Number(font[1]));
    return result;
  };
  const oldFonts = fonts(before.css), newFonts = fonts(after.css);
  for (const [selector, size] of oldFonts) if ((newFonts.get(selector) ?? 0) < size) return false;
  // New classes/selectors may not become a back door for a smaller font.
  const largestOriginal = Math.max(24, ...oldFonts.values());
  for (const [selector, size] of newFonts) if (!oldFonts.has(selector) && size < largestOriginal) return false;
  const classes = (value: unknown) => {
    const result = new Map<string, string[]>();
    if (typeof value !== 'string') return result;
    for (const tag of value.matchAll(/<[A-Za-z][^>]*>/g)) {
      const id = /\bdata-node\s*=\s*["']([^"']+)["']/.exec(tag[0]);
      const names = /\bclass\s*=\s*["']([^"']+)["']/.exec(tag[0]);
      if (id) result.set(id[1], names?.[1].split(/\s+/).filter(Boolean) ?? []);
    }
    return result;
  };
  const oldClasses = classes(before.html), newClasses = classes(after.html);
  for (const [id, names] of oldClasses) if (names.some((name) => !newClasses.get(id)?.includes(name))) return false;
  const visible = (value: unknown) => (Array.isArray(value) ? value : []).map(record)
    .filter((state) => state && state.visible !== false).map((state) => state!.nodeId);
  const firstVisibility = (beats: unknown[]) => {
    const result = new Map<unknown, number>();
    for (const [index, value] of beats.entries()) {
      const beat = record(value);
      for (const id of visible(beat?.states).concat(...(Array.isArray(beat?.keyframes)
        ? beat.keyframes.map((frame) => visible(record(frame)?.states)) : []))) if (!result.has(id)) result.set(id, index);
    }
    return result;
  };
  for (const value of original.beats) {
    const beat = record(value); const next = candidate.beats.map(record).find((item) => item?.id === beat?.id);
    if (!beat || !next || beat.goal !== next.goal || beat.explanation !== next.explanation) return false;
    // Same visible facts cannot excuse deleting a taught motion and jumping
    // to its final state. Layout repair may retime or reroute the same action.
    const actions = (value: unknown) => (Array.isArray(value) ? value : []).map(record).map((action) => JSON.stringify({
      nodeId: action?.nodeId, effect: action?.effect, reason: action?.reason,
      fromNodeId: action?.fromNodeId, pathId: action?.pathId,
      ...(action?.effect === 'fade' ? { direction: action.direction ?? 'in' } : {}),
    })).sort();
    if (JSON.stringify(actions(beat.actions)) !== JSON.stringify(actions(next.actions))) return false;
    const expected = visible(beat.states), retained = visible(next.states).filter((id) => !addedContainers.has(String(id)));
    if (expected.some((id) => !retained.includes(id)) || retained.some((id) => !expected.includes(id))) return false;
  }
  for (const value of candidate.beats) {
    const beat = record(value);
    const frames = [beat?.states, ...(Array.isArray(beat?.keyframes) ? beat.keyframes.map((frame) => record(frame)?.states) : [])];
    for (const frame of frames) {
      const shown = new Set(visible(frame));
      // Adding a hidden ancestor must not make an already reached child vanish.
      for (const container of addedContainers) if (!shown.has(container)
        && nextScene.nodeDescendants[container].some((id) => shown.has(id))) return false;
    }
  }
  const originalVisibility = firstVisibility(original.beats), candidateVisibility = firstVisibility(candidate.beats);
  for (const [id, index] of originalVisibility) if ((candidateVisibility.get(id) ?? -1) < index) return false;
  return true;
}

/** A saved absence is explicit ([]), while missing/corrupt resources are not a
 * valid checkpoint for a task pinned to this new resource contract. */
export function restoreTeachingAnimationResources(value: unknown, actions: readonly Action[], policy?: TeachingAnimationAuthoringPolicy): TeachingAnimationResource[] | undefined {
  if (!Array.isArray(value)) return;
  const narration = actions.filter((action): action is Extract<Action, { type: 'speech' }> => action.type === 'speech');
  const resources: TeachingAnimationResource[] = [];
  for (const raw of value) {
    const resource = parseTeachingAnimationResource(raw, narration);
    if (!resource || policy && resource.version !== (policy === 'teaching-animation-v2' || policy === 'teaching-animation-v3' || policy === 'teaching-animation-v4' ? 2 : 1)
      || (policy === 'teaching-animation-v3' || policy === 'teaching-animation-v4') && resource.actionPolicy !== 'authored-v1'
      || policy === 'teaching-animation-v2' && resource.actionPolicy !== undefined) return;
    resources.push(resource);
  }
  return resources;
}
