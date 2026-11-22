import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { fingerprintGenerationValue } from '@/lib/course-generation/page-checkpoints';
import type { GeneratedSlideContent, SceneOutline } from '../types/generation';
import type { TeachingAnimationResource } from '../teaching-animation/types';
import { captureTeachingAnimationFinalFrame } from '../teaching-animation/browser-audit';
import { TEACHING_ANIMATION_AUDIT_RENDERER_VERSION } from '../teaching-animation/layout-receipt';
import { throwIfAborted } from '../generation/generation-retry';
import { CLASSROOMS_DIR, assertClassroomMutationOwnership, isValidClassroomId } from './classroom-storage';
import { writeClassroomMediaAtomically } from './classroom-media-checkpoint';

const version = 'animation-slide-poster-v1';
const inFlight = new Map<string, Promise<void>>();
function finalResource(resources: TeachingAnimationResource[]): TeachingAnimationResource | undefined {
  return resources.filter((candidate) => candidate.kind === 'teaching-animation').at(-1);
}
function posterFingerprint(resource: TeachingAnimationResource): string {
  return fingerprintGenerationValue([
    version, TEACHING_ANIMATION_AUDIT_RENDERER_VERSION, resource.width, resource.height, resource,
  ]);
}
/** A completed page must still project this exact resource, never an older
 * ordinary PPT or a final frame belonging to a superseded animation. */
export function isTeachingAnimationPosterSlide(content: Pick<GeneratedSlideContent, 'elements'>,
  resources: TeachingAnimationResource[]): boolean {
  const resource = finalResource(resources);
  if (!resource?.beats.length || content.elements.length !== 1) return false;
  const image = content.elements[0]; const fingerprint = posterFingerprint(resource);
  return image.type === 'image' && image.id === `animation-final-${fingerprint.slice(0, 20)}`
    && image.left === 0 && image.top === 0 && image.width === 1000 && image.height === 562.5
    && image.rotate === 0 && image.fixedRatio === true
    && (image.src.startsWith('data:image/png;base64,') && image.src.length > 22
      || new RegExp(`^/api/openmaic/classroom-media/[a-zA-Z0-9_-]+/media/animation-final-${fingerprint}\\.png$`).test(image.src));
}

async function hasPoster(filename: string, resource: TeachingAnimationResource): Promise<boolean> {
  let bytes: Buffer;
  try { bytes = await fs.readFile(filename); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
  try {
    const metadata = await sharp(bytes).metadata();
    return metadata.format === 'png' && metadata.width === resource.width && metadata.height === resource.height;
  } catch { return false; }
}
async function waitForCapture(pending: Promise<void>, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  let cancel: (() => void) | undefined;
  try {
    await Promise.race([pending.catch(() => undefined), new Promise<never>((_resolve, reject) => {
      cancel = () => reject(new DOMException('Aborted', 'AbortError'));
      signal?.addEventListener('abort', cancel, { once: true });
    })]);
  } finally { if (cancel) signal?.removeEventListener('abort', cancel); }
}
async function capturePoster(resource: TeachingAnimationResource, signal?: AbortSignal): Promise<Buffer> {
  const png = await captureTeachingAnimationFinalFrame(resource, { signal });
  const metadata = await sharp(png).metadata();
  if (metadata.format !== 'png' || metadata.width !== resource.width || metadata.height !== resource.height)
    throw new Error('互动白板最终画面文件无效');
  throwIfAborted(signal);
  return png;
}

/** Derive the static slide from the same resource used during teaching. The
 * image is a normal media reference so preview, copy and PPT export agree. */
export async function createTeachingAnimationPosterSlide(input: {
  outline: SceneOutline;
  resources: TeachingAnimationResource[];
  resourceClassroomId?: string;
  signal?: AbortSignal;
}): Promise<GeneratedSlideContent> {
  throwIfAborted(input.signal);
  const resource = finalResource(input.resources);
  if (!resource?.beats.length) throw new Error('互动白板页面缺少可用的教学动画，无法生成静态画面');
  const fingerprint = posterFingerprint(resource);
  let src: string;
  if (input.resourceClassroomId) {
    const classroomId = input.resourceClassroomId;
    if (!isValidClassroomId(classroomId)) throw new Error('Invalid classroom id while saving animation poster');
    const name = `animation-final-${fingerprint}.png`;
    const directory = path.join(CLASSROOMS_DIR, classroomId, 'media');
    const filename = path.join(directory, name);
    await assertClassroomMutationOwnership(classroomId);
    while (!await hasPoster(filename, resource)) {
      // Concurrent readers can reuse completed bytes. Each request retains its
      // own cancellation/ownership rather than sharing another caller's signal.
      throwIfAborted(input.signal);
      const running = inFlight.get(filename);
      if (running) { await waitForCapture(running, input.signal); continue; }
      const pending = (async () => {
        const png = await capturePoster(resource, input.signal);
        await assertClassroomMutationOwnership(classroomId);
        await fs.mkdir(directory, { recursive: true });
        await writeClassroomMediaAtomically(filename, png, false, input.signal);
      })();
      inFlight.set(filename, pending);
      try { await pending; }
      finally { if (inFlight.get(filename) === pending) inFlight.delete(filename); }
      break;
    }
    throwIfAborted(input.signal);
    await assertClassroomMutationOwnership(classroomId);
    src = `/api/openmaic/classroom-media/${classroomId}/media/${name}`;
  } else {
    const png = await capturePoster(resource, input.signal);
    src = `data:image/png;base64,${png.toString('base64')}`;
  }
  throwIfAborted(input.signal);
  return { elements: [{ id: `animation-final-${fingerprint.slice(0, 20)}`, type: 'image', src,
    left: 0, top: 0, width: 1000, height: 562.5, rotate: 0, fixedRatio: true }],
  };
}
