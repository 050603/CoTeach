import { TEACHING_ANIMATION_ACTION_LIBRARY, type AnimationBinding, type AnimationLayer, type AnimationNodeState, type AnimationPose, type TeachingAnimationAction, type TeachingAnimationBeat, type TeachingAnimationResource } from './types';
import { safeAnimationVector } from './vector';
export { safeAnimationVector } from './vector';
import { sampleTeachingAnimationFrame, teachingAnimationSampleProgresses } from './frame';
import { compileTeachingAnimationHtmlScene } from './html-scene';
import { parseTeachingAnimationVisualDesign } from './visual-design';

const record = (v: unknown): Record<string, unknown> | undefined => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;
const string = (v: unknown, max = 4000): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= max;
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const fontWeight = (v: unknown) => finite(v) ? v : typeof v === 'string' && /^[1-9]00$/.test(v) ? Number(v) : undefined;
const color = (v: string) => /^(?:none|transparent|currentColor|#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})|(?:rgb|rgba)\([\d\s.,%]+\)|url\(#[A-Za-z][\w.-]*\))$/i.test(v);

/** Recover only an omitted discriminator with one unambiguous payload. This
 * is shared by execution and repair fact preservation; neither may guess an
 * unsupported kind or choose between conflicting text and artwork. */
export function inferAnimationLayerKind(value: unknown): AnimationLayer['kind'] | undefined {
  const layer = record(value);
  if (!layer) return;
  const kind = layer.kind === undefined
    ? layer.text !== undefined && layer.svg === undefined ? 'text' : layer.svg !== undefined && layer.text === undefined ? 'vector' : undefined
    : layer.kind;
  return kind === 'text' || kind === 'vector' ? kind : undefined;
}

/** Same deterministic identity on the server and in the browser; not a secret
 * or cryptographic signature. Both speech identity and exact saved text matter. */
export function animationManuscriptFingerprint(segments: readonly { id: string; text: string }[]): string {
  const input = JSON.stringify(segments.filter(({ text }) => text !== '').map(({ id, text }) => ({ id, text })));
  let a = 2166136261; let b = 3339675911;
  for (let i = 0; i < input.length; i++) {
    a = Math.imul(a ^ input.charCodeAt(i), 16777619);
    b = Math.imul(b ^ input.charCodeAt(i), 2246822519);
  }
  return `animation-manuscript-v1:${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}`;
}


const binding = (value: unknown): AnimationBinding | undefined => {
  const raw = record(value); const anchor = record(raw?.speechAnchor);
  if (!string(raw?.speechId, 300) || !string(anchor?.quote) || anchor.occurrence !== undefined
    && (!Number.isInteger(anchor.occurrence) || Number(anchor.occurrence) < 0)) return;
  return { speechId: raw.speechId, speechAnchor: { quote: anchor.quote, occurrence: Number(anchor.occurrence ?? 0) } };
};
function poses(value: unknown, layers: AnimationLayer[]): AnimationPose[] | undefined {
  if (!Array.isArray(value) || value.length > 80) return;
  const result: AnimationPose[] = []; const seen = new Set<string>();
  for (const v of value) {
    const p = record(v); const layer = layers.find((l) => l.id === p?.layerId);
    if (!layer || seen.has(layer.id) || !finite(p?.x) || !finite(p.y) || Math.abs(p.x) > 5000 || Math.abs(p.y) > 5000) return;
    for (const key of ['opacity', 'scale', 'rotate', 'draw']) if (p[key] !== undefined && !finite(p[key])) return;
    if (p.opacity !== undefined && (Number(p.opacity) < 0 || Number(p.opacity) > 1)
      || p.draw !== undefined && (Number(p.draw) < 0 || Number(p.draw) > 1)
      || p.scale !== undefined && (Number(p.scale) <= 0 || Number(p.scale) > 10)
      || p.rotate !== undefined && Math.abs(Number(p.rotate)) > 3600) return;
    seen.add(layer.id);
    result.push({ layerId: layer.id, x: p.x, y: p.y,
      ...(p.opacity !== undefined ? { opacity: Number(p.opacity) } : {}),
      ...(p.scale !== undefined ? { scale: Number(p.scale) } : {}),
      ...(p.rotate !== undefined ? { rotate: Number(p.rotate) } : {}),
      ...(p.draw !== undefined ? { draw: Number(p.draw) } : {}) });
  }
  return result;
}

export function parseTeachingAnimationResource(value: unknown, narration?: readonly { id: string; text: string }[]): TeachingAnimationResource | undefined {
  const raw = record(value);
  if (!raw || raw.kind !== 'teaching-animation' || raw.version !== 1 && raw.version !== 2 || raw.width !== 1280 || raw.height !== 720
    || !string(raw.id, 300) || !string(raw.title, 300) || !string(raw.question, 500) || !string(raw.rationale)
    || !string(raw.visualIdea) || !string(raw.manuscriptFingerprint, 200)
    || !Array.isArray(raw.sourceBasis) || !raw.sourceBasis.length || !raw.sourceBasis.every((v) => string(v))
    || raw.version === 1 && (!Array.isArray(raw.layers) || !raw.layers.length || raw.layers.length > 80)
    || !Array.isArray(raw.beats) || !raw.beats.length || raw.beats.length > (raw.version === 2 ? 40 : 20)
    || raw.planId !== undefined && !string(raw.planId, 300)) return;
  if (narration && raw.manuscriptFingerprint !== animationManuscriptFingerprint(narration)) return;
  const exit = binding(raw.exit); if (!exit) return;
  if (raw.version === 2) {
    if (raw.actionPolicy !== undefined && raw.actionPolicy !== 'authored-v1') return;
    const authored = raw.actionPolicy === 'authored-v1';
    // A mixed-generation output must not silently lose its legacy artwork or
    // motion. Empty compatibility fields are written by this parser itself.
    if (raw.layers !== undefined && (!Array.isArray(raw.layers) || raw.layers.length)) return;
    const scene = compileTeachingAnimationHtmlScene(raw.scene); if (!scene) return;
    const nodeIds = new Set(scene.nodeIds); const paths = new Set(scene.pathIds);
    const parseStates = (value: unknown): AnimationNodeState[] | undefined => {
      if (!Array.isArray(value) || value.length > 160) return;
      const ids = new Set<string>(); const result: AnimationNodeState[] = [];
      for (const entry of value) {
        const state = record(entry); if (!state || !string(state.nodeId, 100) || !nodeIds.has(state.nodeId) || ids.has(state.nodeId)) return;
        if (authored && Object.keys(state).some((key) => !['nodeId', 'visible'].includes(key))) return;
        if (state.visible !== undefined && typeof state.visible !== 'boolean' || state.emphasis !== undefined && typeof state.emphasis !== 'boolean'
          || state.draw !== undefined && (!finite(state.draw) || state.draw < 0 || state.draw > 1)) return;
        if (state.fromNodeId !== undefined && (!string(state.fromNodeId, 100) || !nodeIds.has(state.fromNodeId)
          || state.fromNodeId === state.nodeId || scene.nodeSvgScopes[state.nodeId] !== undefined)
          || state.rotate !== undefined && (!finite(state.rotate) || Math.abs(state.rotate) > 3600 || scene.nodeSvgScopes[state.nodeId] === undefined)) return;
        const rotateOrigin = state.rotateOrigin === undefined ? undefined : record(state.rotateOrigin);
        if (state.rotateOrigin !== undefined && (!rotateOrigin || !finite(rotateOrigin.x) || !finite(rotateOrigin.y)
          || Math.abs(rotateOrigin.x) > 100_000 || Math.abs(rotateOrigin.y) > 100_000 || scene.nodeSvgScopes[state.nodeId] === undefined)) return;
        let trace: AnimationNodeState['trace'];
        if (state.trace !== undefined) {
          const rawTrace = record(state.trace);
          if (!rawTrace || !string(rawTrace.pathId, 100) || !paths.has(rawTrace.pathId)
            || rawTrace.from !== undefined && (!finite(rawTrace.from) || rawTrace.from < 0 || rawTrace.from > 1)
            || rawTrace.to !== undefined && (!finite(rawTrace.to) || rawTrace.to < 0 || rawTrace.to > 1)
            || !scene.facts.some((fact) => fact.nodeId === state.nodeId && ['circle', 'g'].includes(fact.tag))
            || scene.nodeSvgScopes[state.nodeId] !== scene.pathSvgScopes[rawTrace.pathId]) return;
          trace = { pathId: rawTrace.pathId, ...(rawTrace.from !== undefined ? { from: rawTrace.from as number } : {}), ...(rawTrace.to !== undefined ? { to: rawTrace.to as number } : {}) };
        }
        ids.add(state.nodeId); result.push({ nodeId: state.nodeId,
          ...(state.visible !== undefined ? { visible: state.visible as boolean } : {}), ...(state.emphasis !== undefined ? { emphasis: state.emphasis as boolean } : {}),
          ...(state.draw !== undefined ? { draw: state.draw as number } : {}), ...(trace ? { trace } : {}) });
        if (state.fromNodeId !== undefined) result.at(-1)!.fromNodeId = state.fromNodeId as string;
        if (state.rotate !== undefined) result.at(-1)!.rotate = state.rotate as number;
        if (rotateOrigin) result.at(-1)!.rotateOrigin = { x: rotateOrigin.x as number, y: rotateOrigin.y as number };
      }
      return result;
    };
    const beats: TeachingAnimationBeat[] = []; const ids = new Set<string>();
    for (const entry of raw.beats) {
      const b = record(entry); const anchor = binding(entry); const states = parseStates(b?.states);
      if (!b || !anchor || !states || !string(b.id, 200) || ids.has(b.id) || !string(b.goal, 500) || !string(b.explanation)
        || !finite(b.durationMs) || b.durationMs < 200 || b.durationMs > 20_000
        || b.poses !== undefined && (!Array.isArray(b.poses) || b.poses.length)) return;
      const end = b.endSpeechAnchor === undefined ? undefined : binding({ speechId: anchor.speechId, speechAnchor: b.endSpeechAnchor });
      if (b.endSpeechAnchor !== undefined && !end) return;
      const keyframes: NonNullable<TeachingAnimationBeat['keyframes']> = [];
      if (b.keyframes !== undefined) {
        if (!Array.isArray(b.keyframes) || b.keyframes.length > 12) return;
        let prior = -1;
        for (const entry of b.keyframes) {
          const key = record(entry); const states = parseStates(key?.states);
          if (!key || !states || !finite(key.at) || key.at < 0 || key.at >= 1 || key.at <= prior
            || key.poses !== undefined && (!Array.isArray(key.poses) || key.poses.length)) return;
          prior = key.at; keyframes.push({ at: key.at, poses: [], states });
        }
      }
      if (authored && keyframes.length && keyframes[0].at !== 0) return;
      let actions: TeachingAnimationAction[] | undefined;
      if (b.actions !== undefined) {
        if (!authored || !Array.isArray(b.actions) || b.actions.length > 160) return;
        actions = [];
        const channels = new Set<string>();
        for (const entry of b.actions) {
          const a = record(entry);
          if (!a || !string(a.nodeId, 100) || !nodeIds.has(a.nodeId) || !string(a.reason, 1000)
            || !TEACHING_ANIMATION_ACTION_LIBRARY.some(({ effect }) => effect === a.effect)
            || !finite(a.at) || a.at < 0 || a.at >= 1 || !finite(a.durationMs)
            || (a.effect === 'appear' ? a.durationMs !== 0 : a.durationMs < 60 || a.durationMs > 2000)) return;
          const extras = a.effect === 'fade' ? ['direction'] : a.effect === 'move' ? ['fromNodeId'] : a.effect === 'rotate' ? ['from', 'to', 'origin']
            : a.effect === 'trace' ? ['pathId', 'from', 'to'] : a.effect === 'draw' ? ['from', 'to'] : [];
          if (Object.keys(a).some((key) => !['nodeId', 'effect', 'reason', 'at', 'durationMs', ...extras].includes(key))) return;
          const channel = `${a.nodeId}:${['appear', 'fade', 'pop'].includes(String(a.effect)) ? 'entrance' : a.effect}`;
          // One owner per channel per event: normalized starts and media
          // durations cannot be proven non-overlapping before TTS alignment.
          if (channels.has(channel)) return; channels.add(channel);
          const composition = [...keyframes].reverse().find((key) => key.at <= Number(a.at))?.states ?? states;
          if (!composition.some((state) => state.nodeId === a.nodeId && state.visible !== false)) return;
          if (a.effect === 'fade' && (a.direction !== undefined && a.direction !== 'in' && a.direction !== 'out'
            || a.direction === 'out' && (!keyframes.length || states.some((state) => state.nodeId === a.nodeId && state.visible !== false)))) return;
          if (Object.entries(scene.nodeDescendants).some(([parent, descendants]) => descendants.includes(a.nodeId as string)
            && !composition.some((state) => state.nodeId === parent && state.visible !== false))) return;
          if (a.effect === 'move' && (!string(a.fromNodeId, 100) || a.fromNodeId === a.nodeId || !nodeIds.has(a.fromNodeId)
            || scene.nodeSvgScopes[a.nodeId] !== undefined || scene.nodeSvgScopes[a.fromNodeId] !== undefined
            || !composition.some((state) => state.nodeId === a.fromNodeId && state.visible !== false))) return;
          if (a.effect === 'draw' && !scene.drawableNodeIds.includes(a.nodeId)) return;
          if (a.effect === 'draw' || a.effect === 'trace') for (const key of ['from', 'to'])
            if (a[key] !== undefined && (!finite(a[key]) || Number(a[key]) < 0 || Number(a[key]) > 1)) return;
          if (a.effect === 'rotate') {
            if (scene.nodeSvgScopes[a.nodeId] === undefined || !finite(a.from) || !finite(a.to) || Math.abs(a.from) > 3600 || Math.abs(a.to) > 3600) return;
            if (a.origin !== undefined) {
              const origin = record(a.origin);
              if (!origin || Object.keys(origin).some((key) => !['x', 'y'].includes(key)) || !finite(origin.x) || !finite(origin.y)
                || Math.abs(origin.x) > 100_000 || Math.abs(origin.y) > 100_000) return;
            }
          }
          if (a.effect === 'trace' && (!string(a.pathId, 100) || !paths.has(a.pathId)
            || !scene.facts.some((fact) => fact.nodeId === a.nodeId && ['circle', 'g'].includes(fact.tag))
            || scene.nodeSvgScopes[a.nodeId] !== scene.pathSvgScopes[a.pathId])) return;
          actions.push(a as TeachingAnimationAction);
        }
      }
      ids.add(b.id); beats.push({ ...anchor, id: b.id, goal: b.goal, explanation: b.explanation, durationMs: b.durationMs, poses: [], states,
        ...(end ? { endSpeechAnchor: end.speechAnchor } : {}), ...(keyframes.length ? { keyframes } : {}), ...(actions ? { actions } : {}) });
    }
    return { kind: 'teaching-animation', version: 2, id: raw.id, title: raw.title, question: raw.question, rationale: raw.rationale,
      sourceBasis: raw.sourceBasis as string[], visualIdea: raw.visualIdea, manuscriptFingerprint: raw.manuscriptFingerprint,
      width: 1280, height: 720, layers: [], scene: { html: scene.html, css: scene.css }, beats, exit,
      ...(authored ? { actionPolicy: 'authored-v1' as const } : {}),
      ...(parseTeachingAnimationVisualDesign(raw.visualDesign) ? { visualDesign: parseTeachingAnimationVisualDesign(raw.visualDesign)! } : {}),
      ...(raw.planId ? { planId: raw.planId as string } : {}) };
  }
  if (raw.actionPolicy !== undefined || raw.beats.some((beat) => record(beat)?.actions !== undefined)) return;
  const layers: AnimationLayer[] = []; const ids = new Set<string>();
  for (const v of raw.layers as unknown[]) {
    const l = record(v);
    if (!l || !string(l.id, 100) || ids.has(l.id) || !string(l.label, 500)
      || !finite(l.width) || !finite(l.height) || l.width <= 0 || l.height <= 0 || l.width > 2560 || l.height > 1440) return;
    const base = { id: l.id, width: l.width, height: l.height, label: l.label };
    const kind = inferAnimationLayerKind(l);
    if (kind === 'vector') {
      const svg = safeAnimationVector(l.svg); if (!svg) return;
      layers.push({ ...base, kind: 'vector', svg });
    } else if (kind === 'text' && string(l.text, 1200) && finite(l.fontSize) && l.fontSize >= 16 && l.fontSize <= 100
      && (l.color === undefined || typeof l.color === 'string' && color(l.color) && !l.color.startsWith('url'))
      && (l.weight === undefined || fontWeight(l.weight) !== undefined && fontWeight(l.weight)! >= 100 && fontWeight(l.weight)! <= 900)
      && (l.align === undefined || ['left', 'center', 'right'].includes(String(l.align)))) {
      layers.push({ ...base, kind: 'text', text: l.text, fontSize: l.fontSize,
        ...(l.color ? { color: l.color as string } : {}), ...(l.weight !== undefined ? { weight: fontWeight(l.weight)! } : {}),
        ...(l.align ? { align: l.align as 'left' | 'center' | 'right' } : {}) });
    } else return;
    ids.add(l.id);
  }
  const beats: TeachingAnimationBeat[] = []; const beatIds = new Set<string>();
  for (const v of raw.beats) {
    const b = record(v); const anchor = binding(v); const final = poses(b?.poses, layers);
    if (!b || !anchor || !string(b.id, 200) || beatIds.has(b.id) || !string(b.goal, 500) || !string(b.explanation)
      || !finite(b.durationMs) || b.durationMs < 200 || b.durationMs > 20_000 || !final) return;
    const keyframes: NonNullable<TeachingAnimationBeat['keyframes']> = [];
    if (b.keyframes !== undefined) {
      if (!Array.isArray(b.keyframes) || b.keyframes.length > 12) return;
      let prior = -1;
      for (const v of b.keyframes) {
        const k = record(v); const ps = poses(k?.poses, layers);
        if (!k || !finite(k.at) || k.at < 0 || k.at >= 1 || k.at <= prior || !ps) return;
        prior = k.at; keyframes.push({ at: k.at, poses: ps });
      }
    }
    beatIds.add(b.id); beats.push({ ...anchor, id: b.id, goal: b.goal, explanation: b.explanation,
      durationMs: b.durationMs, poses: final, ...(keyframes.length ? { keyframes } : {}) });
  }
  return { kind: 'teaching-animation', version: 1, id: raw.id, title: raw.title, question: raw.question,
    rationale: raw.rationale, sourceBasis: raw.sourceBasis as string[], visualIdea: raw.visualIdea,
    manuscriptFingerprint: raw.manuscriptFingerprint, width: 1280, height: 720, layers, beats, exit,
    ...(raw.planId ? { planId: raw.planId as string } : {}) };
}

/** Layout diagnostics are retained separately from executable parsing. A quality
 * issue must not erase a usable original resource or pretend it passed. */
export function auditTeachingAnimationResource(resource: TeachingAnimationResource): string[] {
  if (resource.version === 2) {
    const scene = compileTeachingAnimationHtmlScene(resource.scene);
    if (!scene) return ['HTML教学场景无法执行'];
    const shown = new Set(resource.beats.flatMap((beat) => [beat.states ?? [], ...(beat.keyframes ?? []).map((key) => key.states ?? [])]
      .flatMap((states) => states.filter((state) => state.visible !== false).map((state) => state.nodeId))));
    return scene.nodeIds.filter((id) => !shown.has(id)).map((id) => `教学节点“${id}”从未进入教学画面`);
  }
  const issues = new Set<string>();
  const shown = new Set<string>();
  for (const layer of resource.layers) if (layer.kind === 'text') {
    if (layer.fontSize < 26) issues.add(`文字“${layer.label}”小于26px，须重新构图`);
    let lineWidth = 0; let lines = 1;
    for (const c of layer.text) {
      if (c === '\n') { lines++; lineWidth = 0; continue; }
      const advance = /[^\u0000-\u00ff]/.test(c) ? layer.fontSize : layer.fontSize * 0.62;
      if (lineWidth + advance > layer.width && lineWidth) { lines++; lineWidth = 0; }
      lineWidth += advance;
    }
    const estimatedHeight = Math.ceil(lines * layer.fontSize * 1.35);
    if (estimatedHeight > layer.height + 1) issues.add(`文字“${layer.label}”的行高空间不足（估算${estimatedHeight}px，文本框${layer.height}px），需检查实际字形及相邻内容`);
  }
  for (let index = 0; index < resource.beats.length; index++) {
    for (const progress of teachingAnimationSampleProgresses(resource.beats[index])) {
      const visible = sampleTeachingAnimationFrame(resource, index, progress).filter(({ pose }) => pose.opacity > 0.1);
      visible.forEach(({ layer }) => shown.add(layer.id));
      const texts = visible.filter(({ layer }) => layer.kind === 'text');
      for (const { layer, pose } of visible) {
        if (layer.kind === 'text' && (Math.abs(pose.scale - 1) > 0.001 || Math.abs(pose.rotate) > 0.001))
          issues.add(`第${index + 1}幕文字“${layer.label}”发生缩放或旋转，影响稳定阅读`);
        const angle = pose.rotate * Math.PI / 180;
        const corners = [[0, 0], [layer.width, 0], [0, layer.height], [layer.width, layer.height]].map(([x, y]) => {
          const dx = x - layer.width / 2, dy = y - layer.height / 2;
          return { x: pose.x + (layer.width / 2 + dx * Math.cos(angle) - dy * Math.sin(angle)) * pose.scale,
            y: pose.y + (layer.height / 2 + dx * Math.sin(angle) + dy * Math.cos(angle)) * pose.scale };
        });
        if (corners.some((corner) => corner.x < -1 || corner.y < -1 || corner.x > 1281 || corner.y > 721))
          issues.add(`第${index + 1}幕“${layer.label}”超出动画画面`);
      }
      for (let a = 0; a < texts.length; a++) for (let b = a + 1; b < texts.length; b++) {
        const left = texts[a], right = texts[b];
        if (Math.min(left.pose.x + left.layer.width, right.pose.x + right.layer.width) - Math.max(left.pose.x, right.pose.x) > 2
          && Math.min(left.pose.y + left.layer.height, right.pose.y + right.layer.height) - Math.max(left.pose.y, right.pose.y) > 2)
          issues.add(`第${index + 1}幕文字“${left.layer.label}”与“${right.layer.label}”重叠`);
      }
    }
  }
  for (const layer of resource.layers) if (!shown.has(layer.id)) issues.add(`图层“${layer.label}”从未进入教学画面`);
  return [...issues];
}
