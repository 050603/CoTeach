import type { AnimationLayer, AnimationPose, TeachingAnimationBeat, TeachingAnimationResource } from './types';

export type AnimationFrameLayer = { layer: AnimationLayer; pose: Required<AnimationPose> };
const pose = (p: AnimationPose): Required<AnimationPose> => ({ opacity: 1, scale: 1, rotate: 0, draw: 1, ...p });
const clamp = (n: number) => Math.max(0, Math.min(1, n));

function crossingInterval(start: number, end: number, lower: number, upper: number): [number, number] | undefined {
  if (start === end) return start > lower && start < upper ? [0, 1] : undefined;
  const a = (lower - start) / (end - start), b = (upper - start) / (end - start);
  const first = Math.max(0, Math.min(a, b)), last = Math.min(1, Math.max(a, b));
  return last > first ? [first, last] : undefined;
}

/** Keep a new word/result legible while retained text moves into place. Only
 * stage entrances whose authored end boxes are already disjoint; an invalid
 * end layout must remain visible and diagnosed, rather than losing a fact. */
function textEntranceClearance(layers: AnimationLayer[], from: Map<string, Required<AnimationPose>>, to: Map<string, Required<AnimationPose>>): Map<string, number> {
  const result = new Map<string, number>();
  const texts = layers.filter((layer) => layer.kind === 'text');
  for (const incoming of texts) {
    const a = from.get(incoming.id), b = to.get(incoming.id);
    if (!b || b.opacity <= 0 || b.scale !== 1 || b.rotate !== 0
      || a && (a.opacity > 0 || a.x !== b.x || a.y !== b.y || a.scale !== 1 || a.rotate !== 0)) continue;
    let clearance = 0;
    for (const retained of texts) {
      const start = from.get(retained.id), end = to.get(retained.id);
      if (retained.id === incoming.id || !start || !end || start.opacity <= 0 || end.opacity <= 0
        || start.scale !== 1 || end.scale !== 1 || start.rotate !== 0 || end.rotate !== 0) continue;
      const lowerX = b.x - retained.width, upperX = b.x + incoming.width;
      const lowerY = b.y - retained.height, upperY = b.y + incoming.height;
      if (end.x > lowerX && end.x < upperX && end.y > lowerY && end.y < upperY) continue;
      const horizontal = crossingInterval(start.x, end.x, lowerX, upperX);
      const vertical = crossingInterval(start.y, end.y, lowerY, upperY);
      if (horizontal && vertical && Math.min(horizontal[1], vertical[1]) > Math.max(horizontal[0], vertical[0]))
        clearance = Math.max(clearance, Math.min(horizontal[1], vertical[1]));
    }
    if (clearance > 0) result.set(incoming.id, clearance);
  }
  return result;
}

/** Inspect every authored waypoint exactly and subdivide each motion segment.
 * A short detour must not fall between a whole-beat audit's fixed samples. The
 * stable camera and quality audit use the same set of actual player frames. */
export function teachingAnimationSampleProgresses(beat: TeachingAnimationBeat, eventDurationMs = beat.durationMs): number[] {
  const boundaries = [0, ...(beat.keyframes ?? []).map(({ at }) => at), ...(beat.actions ?? []).flatMap((action) =>
    [action.at, Math.min(1, action.at + action.durationMs / eventDurationMs)]), 1].sort((a, b) => a - b);
  const samples = new Set(boundaries);
  for (let index = 1; index < boundaries.length; index++) {
    const start = boundaries[index - 1], end = boundaries[index];
    if (end <= start) continue;
    for (let part = 1; part < 24; part++) samples.add(start + (end - start) * part / 24);
  }
  return [...samples].sort((a, b) => a - b);
}

/** Absolute, side-effect-free frame evaluation. It also handles reverse seeks:
 * no CSS animation, previous DOM, timers or accumulated transforms are needed. */
export function sampleTeachingAnimationFrame(resource: TeachingAnimationResource, beatIndex: number, progress: number): AnimationFrameLayer[] {
  if (resource.version === 2) return [];
  const index = Math.max(0, Math.min(resource.beats.length - 1, beatIndex));
  const beat = resource.beats[index];
  if (!beat) return [];
  const prior = resource.beats[index - 1]?.poses ?? [];
  const points = [{ at: 0, poses: prior }, ...(beat.keyframes ?? []), { at: 1, poses: beat.poses }]
    .sort((a, b) => a.at - b.at);
  const t = clamp(progress);
  const left = [...points].reverse().find((p) => p.at <= t) ?? points[0];
  const right = points.find((p) => p.at > t) ?? left;
  const ratio = right.at === left.at ? 1 : clamp((t - left.at) / (right.at - left.at));
  const smooth = (value: number) => value * value * (3 - 2 * value);
  const from = new Map(left.poses.map((p) => [p.layerId, pose(p)]));
  const to = new Map(right.poses.map((p) => [p.layerId, pose(p)]));
  const exitingText = new Set(resource.layers.filter((layer) => layer.kind === 'text'
    && (from.get(layer.id)?.opacity ?? 0) > 0 && (to.get(layer.id)?.opacity ?? 0) === 0).map((layer) => layer.id));
  // A caption already omitted by the authored next composition leaves before
  // physical motion begins. This preserves every keyframe and all retained
  // teaching text, while preventing a rotating object from crossing ghost text.
  const exitFraction = 0.22;
  const ease = smooth(exitingText.size ? clamp((ratio - exitFraction) / (1 - exitFraction)) : ratio);
  const entrances = textEntranceClearance(resource.layers, from, to);
  return resource.layers.flatMap((layer) => {
    const a = from.get(layer.id); const b = to.get(layer.id);
    if (!a && !b) return [];
    const start = a ?? { ...b!, opacity: 0, draw: layer.kind === 'vector' ? 0 : b!.draw };
    const end = b ?? { ...a!, opacity: 0 };
    const lerp = (key: 'x' | 'y' | 'opacity' | 'scale' | 'rotate' | 'draw') => start[key] + (end[key] - start[key]) * ease;
    const clearance = entrances.get(layer.id);
    const current = { layerId: layer.id, x: lerp('x'), y: lerp('y'),
      opacity: exitingText.has(layer.id) ? start.opacity * (1 - smooth(clamp(ratio / exitFraction)))
        : clearance === 1 ? 0
          : clearance !== undefined ? end.opacity * smooth(clamp((ease - clearance) / (1 - clearance))) : lerp('opacity'),
      scale: lerp('scale'), rotate: lerp('rotate'), draw: lerp('draw') };
    return current.opacity > 0.001 ? [{ layer, pose: current }] : [];
  });
}

/** One stable camera for the whole resource. Trim only unused outer canvas,
 * retaining all authored states and motion paths so framing cannot jump or
 * conceal an inconvenient frame. It never changes a layer or shrinks text. */
export function teachingAnimationViewport(resource: TeachingAnimationResource): { x: number; y: number; width: number; height: number } {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (let beat = 0; beat < resource.beats.length; beat++) for (const progress of teachingAnimationSampleProgresses(resource.beats[beat])) {
    for (const { layer, pose } of sampleTeachingAnimationFrame(resource, beat, progress)) {
      if (pose.opacity < 0.02) continue;
      const angle = pose.rotate * Math.PI / 180;
      for (const [x, y] of [[0, 0], [layer.width, 0], [0, layer.height], [layer.width, layer.height]]) {
        const dx = x - layer.width / 2, dy = y - layer.height / 2;
        const px = pose.x + (layer.width / 2 + dx * Math.cos(angle) - dy * Math.sin(angle)) * pose.scale;
        const py = pose.y + (layer.height / 2 + dx * Math.sin(angle) + dy * Math.cos(angle)) * pose.scale;
        left = Math.min(left, px); right = Math.max(right, px); top = Math.min(top, py); bottom = Math.max(bottom, py);
      }
    }
  }
  if (!Number.isFinite(left) || left < 0 || top < 0 || right > 1280 || bottom > 720) return { x: 0, y: 0, width: 1280, height: 720 };
  const padding = 36;
  const x = Math.max(0, left - padding), y = Math.max(0, top - padding);
  return { x, y, width: Math.min(1280, right + padding) - x, height: Math.min(720, bottom + padding) - y };
}
