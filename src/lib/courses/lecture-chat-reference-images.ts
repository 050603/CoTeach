import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { fetch as fetchRemote } from 'undici';
import type { PPTElement, Slide } from '@openmaic/dsl';
import type { Scene } from '@openmaic/lib/types/stage';
import { assertPlaybackSlideScene, renderPlaybackSlide } from '@openmaic/lib/export/render-playback-slide';
import { CLASSROOMS_DIR, isValidClassroomId } from '@openmaic/lib/server/classroom-storage';
import { createClassroomMediaCache } from '@openmaic/lib/server/classroom-media-cache';
import { createSsrfSafeDispatcher } from '@openmaic/lib/server/ssrf-guard';

const MEDIA_PREFIX = '/api/openmaic/classroom-media/';
const MAX_ASSET_BYTES = 25 * 1024 * 1024;
const MAX_PAGE_ASSET_BYTES = 48 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 40_000_000;
const DEADLINE_MS = 45_000;
const screenshots = createClassroomMediaCache({ maxBytes: 64 * 1024 * 1024, maxEntries: 32 });

type Asset = { source: string; kind: 'image' | 'video'; local?: {
  pathname: string;
  parts: string[];
  resolvedPath?: string;
  identity?: string;
}; upload?: { pathname: string; bytes?: Buffer; identity?: string };
  inline?: { mime: string; encoding: 'base64' | 'uri'; dataOffset: number } };
export type LectureChatReferenceImageOptions = {
  /** The caller must apply the existing media read authorization for this request.
   * An authorized scene alone cannot grant access to an inserted foreign URL. */
  authorizeMediaPath?: (pathname: string) => Promise<boolean>;
  /** Invoke the existing authenticated upload handler locally, forwarding only
   * the caller's cookie. No direct storage read can substitute for this gate. */
  readUploadAsset?: (pathname: string, signal: AbortSignal) => Promise<Response>;
};

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    if (signal.aborted) abort();
  });
}

function asset(source: string, kind: Asset['kind']): Asset {
  if (source.startsWith('data:')) {
    const comma = source.indexOf(',');
    if (comma < 0 || comma > 128) throw new Error('页面引用包含不支持的内嵌素材');
    const header = source.slice(0, comma);
    const base64 = new RegExp(`^data:${kind}/[\\w.+-]+;base64$`, 'i').test(header);
    const svgUri = kind === 'image' && /^data:image\/svg\+xml;charset=utf-8$/i.test(header);
    if (!base64 && !svgUri) throw new Error('页面引用包含不支持的内嵌素材');
    // A percent-encoded byte consumes at most three input characters. Bound
    // the source before URI decoding or allocating a decoded UTF-8 Buffer.
    const inputLimit = base64 ? Math.ceil(MAX_ASSET_BYTES * 4 / 3) + 4 : MAX_ASSET_BYTES * 3;
    if (source.length - comma - 1 > inputLimit) throw new Error('页面引用素材超过大小限制');
    if (base64 && !/^[a-z\d+/=\s]+$/i.test(source.slice(comma + 1))) throw new Error('页面引用包含不支持的内嵌素材');
    return { source, kind, inline: { mime: header.slice(5, header.indexOf(';')).toLowerCase(),
      encoding: base64 ? 'base64' : 'uri', dataOffset: comma + 1 } };
  }
  let url: URL;
  try { url = new URL(source, 'http://lecture-reference.invalid'); }
  catch { throw new Error('页面引用素材地址无效'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('页面引用素材地址不受支持');
  }
  if (url.pathname.startsWith(MEDIA_PREFIX)) {
    let parts: string[];
    try { parts = url.pathname.slice(MEDIA_PREFIX.length).split('/').map(decodeURIComponent); }
    catch { throw new Error('页面引用课堂素材路径无效'); }
    if (parts.length < 3 || !isValidClassroomId(parts[0]) || parts.some(part =>
      !/^[a-z\d_.:-]+$/i.test(part) || part === '.' || part === '..')) {
      throw new Error('页面引用课堂素材路径无效');
    }
    return { source, kind, local: { pathname: MEDIA_PREFIX + parts.map(encodeURIComponent).join('/'), parts } };
  }
  if (/^\/api\/uploads\/[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(url.pathname)) {
    if (kind !== 'image') throw new Error('页面引用暂不支持读取上传的视频素材');
    return { source, kind, upload: { pathname: url.pathname } };
  }
  if (!/^https?:\/\//i.test(source) || url.pathname.startsWith('/api/')) {
    throw new Error('页面引用素材不属于可访问的课堂存储');
  }
  return { source, kind };
}

function slideAssets(slide: Slide): Asset[] {
  const assets: Asset[] = [];
  if (slide.background?.type === 'image' && slide.background.image?.src) {
    assets.push(asset(slide.background.image.src, 'image'));
  }
  for (const element of slide.elements) {
    if (element.type === 'image') assets.push(asset(element.src, 'image'));
    if (element.type === 'shape' && element.pattern) assets.push(asset(element.pattern, 'image'));
    if (element.type === 'video') {
      if (element.poster) assets.push(asset(element.poster, 'image'));
      else if (element.src) assets.push(asset(element.src, 'video'));
    }
  }
  return [...new Map(assets.map(item => [item.source, item])).values()];
}

async function readBody(body: ReadableStream<Uint8Array> | null, signal: AbortSignal): Promise<Buffer> {
  if (!body) throw new Error('页面引用素材内容为空');
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await abortable(reader.read(), signal);
      if (done) break;
      size += value.byteLength;
      if (size > MAX_ASSET_BYTES) throw new Error('页面引用素材超过大小限制');
      chunks.push(value);
    }
    return Buffer.concat(chunks, size);
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function readUpload(pathname: string, read: NonNullable<LectureChatReferenceImageOptions['readUploadAsset']>,
  signal: AbortSignal): Promise<Buffer> {
  const response = await abortable(read(pathname, signal).then(result => {
    // The handler may finish its authorization after this consumer left.
    if (signal.aborted) void result.body?.cancel().catch(() => undefined);
    return result;
  }), signal);
  try {
    signal.throwIfAborted();
    if (!response.ok) throw new Error('无权读取页面引用的上传素材，或素材已不可用');
    const mime = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() ?? '';
    if (!/^image\/[\w.+-]+$/.test(mime) || Number(response.headers.get('content-length')) > MAX_ASSET_BYTES) {
      throw new Error('页面引用上传素材类型或大小不受支持');
    }
    return await readBody(response.body, signal);
  } finally { await response.body?.cancel().catch(() => undefined); }
}

async function readRemote(source: string, kind: Asset['kind'], signal: AbortSignal): Promise<{ bytes: Buffer; mime: string }> {
  let current = source;
  for (let hop = 0; hop <= 3; hop++) {
    // This pins the validated DNS result to the socket. Repeat for every redirect.
    const connection = await createSsrfSafeDispatcher(current);
    try {
      signal.throwIfAborted();
      const response = await fetchRemote(current, { dispatcher: connection.dispatcher, redirect: 'manual',
        headers: { Accept: `${kind}/*`, 'User-Agent': 'CoTeach-LectureReference/1.0' }, signal });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location || hop === 3) throw new Error('页面引用素材重定向无效');
        current = new URL(location, current).href;
        continue;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`页面引用素材下载失败（HTTP ${response.status}）`);
      }
      const mime = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() ?? '';
      if (!mime.startsWith(`${kind}/`) || Number(response.headers.get('content-length')) > MAX_ASSET_BYTES) {
        await response.body?.cancel();
        throw new Error('页面引用素材类型或大小不受支持');
      }
      return { bytes: await readBody(response.body as unknown as ReadableStream<Uint8Array>, signal), mime };
    } finally {
      await connection.close();
    }
  }
  throw new Error('页面引用素材重定向次数过多');
}

const fileIdentity = (stat: import('node:fs').BigIntStats) =>
  [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');

async function inspectLocalAsset(local: NonNullable<Asset['local']>): Promise<void> {
  // Run after exact-route authorization, including cache hits. Generated
  // images can replace the same filename without changing the slide JSON.
  const root = await fs.realpath(CLASSROOMS_DIR);
  const target = await fs.realpath(path.join(root, ...local.parts));
  const classroomRoot = path.join(root, local.parts[0]);
  if (!target.startsWith(`${classroomRoot}${path.sep}`)) throw new Error('页面引用素材超出课堂存储范围');
  const stat = await fs.stat(target, { bigint: true });
  if (!stat.isFile() || stat.size > BigInt(MAX_ASSET_BYTES)) throw new Error('页面引用素材类型或大小不受支持');
  local.resolvedPath = target;
  local.identity = fileIdentity(stat);
}

async function readAsset(item: Asset, signal: AbortSignal): Promise<{ bytes: Buffer; mime: string }> {
  if (item.upload) {
    if (!item.upload.bytes) throw new Error('页面引用上传素材尚未验证');
    return { bytes: item.upload.bytes, mime: 'image/png' };
  }
  if (item.local) {
    if (!item.local.resolvedPath || !item.local.identity) throw new Error('页面引用课堂素材尚未验证');
    const file = await fs.open(item.local.resolvedPath, 'r');
    try {
      if (fileIdentity(await file.stat({ bigint: true })) !== item.local.identity) throw new Error('页面引用素材已更新，请重试');
      const bytes = await file.readFile({ signal });
      if (bytes.length > MAX_ASSET_BYTES) throw new Error('页面引用素材超过大小限制');
      if (fileIdentity(await file.stat({ bigint: true })) !== item.local.identity) throw new Error('页面引用素材已更新，请重试');
      // Image content is decoded below rather than trusting a filename suffix.
      return { bytes, mime: item.kind === 'video' ? 'video/mp4' : 'image/png' };
    } finally { await file.close(); }
  }
  if (item.inline) {
    const payload = item.source.slice(item.inline.dataOffset);
    let bytes: Buffer;
    if (item.inline.encoding === 'base64') bytes = Buffer.from(payload, 'base64');
    else {
      let decoded: string;
      try { decoded = decodeURIComponent(payload); }
      catch { throw new Error('页面引用内嵌 SVG 的 UTF-8 编码无效'); }
      if (Buffer.byteLength(decoded, 'utf8') > MAX_ASSET_BYTES) throw new Error('页面引用素材超过大小限制');
      bytes = Buffer.from(decoded, 'utf8');
    }
    if (bytes.length > MAX_ASSET_BYTES) throw new Error('页面引用素材超过大小限制');
    return { bytes, mime: item.inline.mime };
  }
  return readRemote(item.source, item.kind, signal);
}

async function inlineAssets(scene: Scene & { type: 'slide' }, assets: Asset[], signal: AbortSignal): Promise<Scene> {
  const urls = new Map<string, string>();
  let total = 0;
  for (const item of assets) {
    signal.throwIfAborted();
    const { bytes, mime } = await readAsset(item, signal);
    total += bytes.length;
    if (!bytes.length || total > MAX_PAGE_ASSET_BYTES) throw new Error('页面引用素材为空或超过页面大小限制');
    // Decode and rasterize images, including SVG, before Chromium sees them.
    // This also bounds decompression and removes nested asset references.
    const rendered = item.kind === 'image'
      ? await sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS }).png().toBuffer() : bytes;
    total += Math.max(0, rendered.length - bytes.length);
    if (total > MAX_PAGE_ASSET_BYTES) throw new Error('页面引用素材超过页面大小限制');
    urls.set(item.source, `data:${item.kind === 'image' ? 'image/png' : mime};base64,${rendered.toString('base64')}`);
  }
  const canvas = scene.content.canvas;
  const background = canvas.background?.type === 'image' && canvas.background.image
    ? { ...canvas.background, image: { ...canvas.background.image, src: urls.get(canvas.background.image.src)! } }
    : canvas.background;
  const elements = canvas.elements.map(element => {
    if (element.type === 'image') return { ...element, src: urls.get(element.src)! };
    if (element.type === 'shape' && element.pattern) return { ...element, pattern: urls.get(element.pattern)! };
    if (element.type === 'video') return { ...element, autoplay: false,
      ...(element.poster ? { poster: urls.get(element.poster)! } : element.src ? { src: urls.get(element.src)! } : {}) };
    return element;
  });
  return { ...scene, actions: [], content: { ...scene.content, canvas: { ...canvas, background, elements } } };
}

function visual(element: PPTElement): boolean {
  return element.type === 'image' || element.type === 'chart' || (element.type === 'shape' && !!element.pattern);
}

function cropBounds(element: Exclude<PPTElement, { type: 'line' }>, width: number, height: number, scaleX: number, scaleY: number) {
  // Playback rotates about the element center. Crop the visible rotated
  // rectangle, preserving overlap/occlusion from the actual full-page pixels.
  const radians = (element.rotate || 0) * Math.PI / 180;
  const cosine = Math.abs(Math.cos(radians)) < 1e-12 ? 0 : Math.abs(Math.cos(radians));
  const sine = Math.abs(Math.sin(radians)) < 1e-12 ? 0 : Math.abs(Math.sin(radians));
  const spanX = element.width * cosine + element.height * sine;
  const spanY = element.width * sine + element.height * cosine;
  const centerX = element.left + element.width / 2;
  const centerY = element.top + element.height / 2;
  const left = Math.max(0, Math.floor((centerX - spanX / 2) * scaleX));
  const top = Math.max(0, Math.floor((centerY - spanY / 2) * scaleY));
  const right = Math.min(width, Math.ceil((centerX + spanX / 2) * scaleX));
  const bottom = Math.min(height, Math.ceil((centerY + spanY / 2) * scaleY));
  if (right <= left || bottom <= top) throw new Error('所引用的视觉元素不在当前页面可见范围内');
  return { left, top, width: right - left, height: bottom - top };
}

/** Real playback pixels only. The scene and fingerprint must come from the
 * caller's authorized current classroom; client-supplied scene data is invalid. */
export async function resolveLectureChatReferenceImages(
  scene: Scene,
  sceneFingerprint: string,
  referenceElementIds: string[],
  signal?: AbortSignal,
  options: LectureChatReferenceImageOptions = {},
): Promise<Array<{ label: string; image: Buffer }>> {
  assertPlaybackSlideScene(scene);
  if (!sceneFingerprint || !Array.isArray(referenceElementIds) || referenceElementIds.length > 8
    || new Set(referenceElementIds).size !== referenceElementIds.length) throw new Error('页面引用信息无效');
  const selected = referenceElementIds.map(id => {
    const matches = scene.content.canvas.elements.filter(element => element.id === id);
    if (matches.length !== 1) throw new Error('引用元素已变更，请重新选择');
    return matches[0];
  });
  if (!selected.some(visual)) return [];
  const requestSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(DEADLINE_MS)]) : AbortSignal.timeout(DEADLINE_MS);
  requestSignal.throwIfAborted();
  const assets = slideAssets(scene.content.canvas);
  // Authorization is per caller, including cache hits and inflight joins.
  const uploads = new Map<string, { bytes: Buffer; identity: string }>();
  let uploadBytes = 0;
  for (const item of assets) {
    if (item.local && !(await abortable(Promise.resolve(options.authorizeMediaPath?.(item.local.pathname) ?? false), requestSignal))) {
      throw new Error('无权读取页面引用的课堂素材');
    }
    if (item.local) await abortable(inspectLocalAsset(item.local), requestSignal);
    if (item.upload) {
      if (!options.readUploadAsset) throw new Error('无权读取页面引用的上传素材');
      let uploaded = uploads.get(item.upload.pathname);
      if (!uploaded) {
        const bytes = await readUpload(item.upload.pathname, options.readUploadAsset, requestSignal);
        uploadBytes += bytes.length;
        if (!bytes.length || uploadBytes > MAX_PAGE_ASSET_BYTES) throw new Error('页面引用上传素材为空或超过页面大小限制');
        uploaded = { bytes, identity: createHash('sha256').update(bytes).digest('hex') };
        uploads.set(item.upload.pathname, uploaded);
      }
      Object.assign(item.upload, uploaded);
    }
  }
  const localIdentities = assets.flatMap(item => item.local ? [[item.local.pathname, item.local.resolvedPath, item.local.identity]] : []);
  const uploadIdentities = [...uploads].map(([pathname, uploaded]) => [pathname, uploaded.identity]);
  // Public URLs may also replace their bytes. Revalidate these through the
  // guarded fetch at least once per minute instead of retaining them forever.
  const remoteEpoch = assets.some(item => !item.local && !item.upload && !item.source.startsWith('data:')) ? Math.floor(Date.now() / 60_000) : null;
  const key = createHash('sha256').update(JSON.stringify([sceneFingerprint, scene.id, scene.content.canvas, localIdentities, uploadIdentities, remoteEpoch])).digest('hex');
  const image = Buffer.from(await screenshots.read(key, async sharedSignal => {
    const captureSignal = AbortSignal.any([sharedSignal, AbortSignal.timeout(DEADLINE_MS)]);
    const prepared = await abortable(inlineAssets(scene, assets, captureSignal), captureSignal);
    const screenshot = await abortable(renderPlaybackSlide(prepared), captureSignal);
    captureSignal.throwIfAborted();
    return screenshot;
  }, requestSignal));
  const metadata = await sharp(image).metadata();
  const width = metadata.width;
  const height = metadata.height;
  if (!width || !height) throw new Error('页面引用图片生成失败');
  const canvasWidth = scene.content.canvas.viewportSize || 1000;
  const canvasHeight = canvasWidth * (scene.content.canvas.viewportRatio || 0.5625);
  const result = [{ label: '当前 PPT 页面（引用元素的位置与页面背景）', image }];
  for (const [index, element] of selected.entries()) {
    requestSignal.throwIfAborted();
    if (!visual(element) || element.type === 'line') continue;
    const crop = cropBounds(element, width, height, width / canvasWidth, height / canvasHeight);
    result.push({ label: `引用 ${index + 1}（${element.type === 'chart' ? '图表' : '图片'}）`,
      image: await sharp(image).extract(crop).png().toBuffer() });
  }
  return result;
}
