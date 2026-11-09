import { promises as fs } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { fileTypeFromBuffer } from 'file-type';
import { fetch as fetchRemote } from 'undici';
import type { PPTImageElement } from '@openmaic/dsl';
import type { GeneratedSlideContent } from '../types/generation';
import type { AICallFn } from './pipeline-types';
import { prisma } from '@/lib/db/client';
import { CLASSROOMS_DIR, isValidClassroomId } from '../server/classroom-storage';
import { createSsrfSafeDispatcher } from '../server/ssrf-guard';
import { passiveSourceSvg } from '@/lib/course-design/source-svg-resource';

const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
const MAX_PAGE_BYTES = 48 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 40_000_000;
const MAX_PREVIEW_SIDE = 1600;
const MEDIA_PREFIX = '/api/openmaic/classroom-media/';
const RASTER_FORMATS = new Set(['png', 'jpg', 'webp', 'gif', 'avif']);

export type ManuscriptImageAttachment = {
  elementId: string;
  /** Zero-based index into images; absent when the visible frame is unavailable. */
  imageIndex?: number;
  imageId?: string;
  imageRegionAvailable: boolean;
  coordinateSpace: 'visible-image-rectangle';
  geometry: { left: number; top: number; width: number; height: number };
  clipRange?: [[number, number], [number, number]];
  flipH: boolean;
  flipV: boolean;
  rotationDeg: number;
  visibleFrame: string;
  reason?: string;
};

export type ManuscriptImageContext = {
  images: NonNullable<Parameters<AICallFn>[2]>;
  attachments: ManuscriptImageAttachment[];
  diagnostics: string[];
};

async function readFileWithin(rootDirectory: string, parts: string[], signal: AbortSignal): Promise<Buffer> {
  signal.throwIfAborted();
  const root = await fs.realpath(rootDirectory);
  const target = await fs.realpath(path.join(root, ...parts));
  if (!target.startsWith(`${root}${path.sep}`)) throw new Error('图片超出允许的媒体存储范围');
  const file = await fs.open(target, 'r');
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size > MAX_IMAGE_BYTES) throw new Error('图片大小超过限制');
    const bytes = await file.readFile({ signal });
    const after = await file.stat();
    if (bytes.length > MAX_IMAGE_BYTES || before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
      throw new Error('图片已变化或超过读取限制');
    }
    return bytes;
  } finally { await file.close(); }
}

async function readRemoteImage(source: string, signal: AbortSignal): Promise<Buffer> {
  let current = source;
  for (let redirect = 0; redirect <= 3; redirect++) {
    signal.throwIfAborted();
    // The existing guard pins validated public DNS to the actual connection.
    const connection = await createSsrfSafeDispatcher(current);
    try {
      const response = await fetchRemote(current, { dispatcher: connection.dispatcher, redirect: 'manual',
        headers: { Accept: 'image/*', 'User-Agent': 'CoTeach-ManuscriptImage/1.0' }, signal });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location || redirect === 3) throw new Error('图片重定向无效');
        current = new URL(location, current).href;
        continue;
      }
      const mime = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase() ?? '';
      if (!response.ok || !mime.startsWith('image/')
        || Number(response.headers.get('content-length')) > MAX_IMAGE_BYTES) {
        await response.body?.cancel();
        throw new Error('图片响应不可用或超过大小限制');
      }
      if (!response.body) throw new Error('图片响应为空');
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (true) {
          signal.throwIfAborted();
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > MAX_IMAGE_BYTES) throw new Error('图片大小超过限制');
          chunks.push(value);
        }
        return Buffer.concat(chunks, total);
      } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
    } finally { await connection.close(); }
  }
  throw new Error('图片重定向次数过多');
}

async function readImage(source: string, signal: AbortSignal): Promise<Buffer> {
  if (/^data:/i.test(source)) {
    const inline = /^data:image\/[\w.+-]+((?:;[\w=.-]+)*),([\s\S]*)$/iu.exec(source);
    if (!inline) throw new Error('内嵌图片格式不受支持');
    const parameters = inline[1]!.toLowerCase().split(';').filter(Boolean);
    if (new Set(parameters).size !== parameters.length
      || parameters.some(value => !['base64', 'utf8', 'charset=utf-8', 'charset=us-ascii'].includes(value))) {
      throw new Error('内嵌图片编码不受支持');
    }
    const base64 = parameters.includes('base64');
    const encoded = inline[2]!;
    if (encoded.length > (base64 ? Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 4 : MAX_IMAGE_BYTES * 3)
      || base64 && (!/^[A-Za-z0-9+/]*={0,2}$/u.test(encoded) || parameters.at(-1) !== 'base64')) {
      throw new Error('内嵌图片编码或大小无效');
    }
    const bytes = base64 ? Buffer.from(encoded, 'base64') : Buffer.from(decodeURIComponent(encoded), 'utf8');
    if (bytes.length > MAX_IMAGE_BYTES) throw new Error('内嵌图片大小超过限制');
    return bytes;
  }
  const local = source.startsWith('/') && !source.startsWith('//');
  const url = new URL(source, 'http://manuscript-image.invalid');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('图片地址不受支持');
  if (local && url.pathname.startsWith(MEDIA_PREFIX)) {
    const parts = url.pathname.slice(MEDIA_PREFIX.length).split('/').map(decodeURIComponent);
    if (parts.length < 3 || !isValidClassroomId(parts[0]!)
      || parts.some(part => !/^[a-z\d_.:-]+$/iu.test(part) || part === '.' || part === '..')) {
      throw new Error('课堂图片路径无效');
    }
    return readFileWithin(path.join(CLASSROOMS_DIR, parts[0]!), parts.slice(1), signal);
  }
  if (local && /^\/api\/uploads\/[a-z\d-]+$/iu.test(url.pathname)) {
    const asset = await prisma.fileAsset.findFirst({ where: { id: url.pathname.slice('/api/uploads/'.length), deletedAt: null },
      select: { storageKey: true, size: true } });
    if (!asset || path.basename(asset.storageKey) !== asset.storageKey || asset.size > BigInt(MAX_IMAGE_BYTES)) {
      throw new Error('已保存图片不可用或大小超过限制');
    }
    const bytes = await readFileWithin(process.env.UPLOAD_DIR?.trim() || path.resolve('.openpbl-data', 'uploads'), [asset.storageKey], signal);
    if (BigInt(bytes.length) !== asset.size) throw new Error('图片大小与保存记录不一致');
    return bytes;
  }
  if (!/^https?:\/\//iu.test(source)) throw new Error('图片尚未生成或不属于已保存媒体');
  return readRemoteImage(source, signal);
}

function clipRange(element: PPTImageElement): [[number, number], [number, number]] {
  const range = element.clip?.range ?? [[0, 0], [100, 100]];
  if (!Array.isArray(range) || range.length !== 2 || range.some(point => !Array.isArray(point) || point.length !== 2)
    || range.flat().some(value => !Number.isFinite(value) || value < 0 || value > 100)
    || range[1][0] <= range[0][0] || range[1][1] <= range[0][1]) throw new Error('图片可见裁剪范围无效');
  return range;
}

async function visibleImage(bytes: Buffer, element: PPTImageElement) {
  if (bytes.subarray(0, 512).toString('utf8').trimStart().startsWith('<')) {
    // Do this before Sharp sees XML: an SVG must never fetch nested assets.
    const safe = passiveSourceSvg(bytes.toString('utf8'));
    if (!safe) throw new Error('图片 SVG 不符合被动静态边界');
    bytes = Buffer.from(safe.src.slice(safe.src.indexOf(',') + 1), 'base64');
  } else {
    const type = await fileTypeFromBuffer(bytes);
    if (!type || !RASTER_FORMATS.has(type.ext)) throw new Error('图片格式无法可靠显示');
  }
  const metadata = await sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS }).metadata();
  if (metadata.pages && metadata.pages > 1) throw new Error('动画图片没有固定的当前显示帧');
  const oriented = await sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS }).autoOrient().png().toBuffer({ resolveWithObject: true });
  const range = clipRange(element);
  const left = Math.floor(oriented.info.width * range[0][0] / 100);
  const top = Math.floor(oriented.info.height * range[0][1] / 100);
  const right = Math.ceil(oriented.info.width * range[1][0] / 100);
  const bottom = Math.ceil(oriented.info.height * range[1][1] / 100);
  const scale = Math.min(1, MAX_PREVIEW_SIDE / Math.max(element.width, element.height));
  const width = Math.max(1, Math.round(element.width * scale));
  const height = Math.max(1, Math.round(element.height * scale));
  let frame = await sharp(oriented.data).extract({ left, top, width: right - left, height: bottom - top })
    .resize(width, height, { fit: 'fill' }).png().toBuffer();
  const shape = element.clip?.shape || 'rect';
  if (!['rect', 'roundRect', 'ellipse'].includes(shape)) throw new Error('图片裁剪形状尚不能可靠还原');
  const radius = element.radius || (shape === 'roundRect' ? 10 : 0);
  if (shape === 'ellipse' || radius > 0) {
    const mask = shape === 'ellipse'
      ? `<ellipse cx="${width / 2}" cy="${height / 2}" rx="${width / 2}" ry="${height / 2}" fill="white"/>`
      : `<rect width="${width}" height="${height}" rx="${radius * scale}" ry="${radius * scale}" fill="white"/>`;
    frame = await sharp(frame).composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${mask}</svg>`), blend: 'dest-in' }]).png().toBuffer();
  }
  let transformed = sharp(frame);
  if (element.flipH) transformed = transformed.flop();
  if (element.flipV) transformed = transformed.flip();
  if (element.rotate) transformed = transformed.rotate(element.rotate, { background: '#00000000' });
  return transformed.png().toBuffer();
}

/** Supply the existing author request with the saved image's visible pixels.
 * This reads/rasterizes media only; it never edits the slide or calls a model.
 * A missing preview remains a whole-image target, never evidence for a guessed
 * image-region selector or a substitute text target. */
export async function prepareManuscriptImageContext(content: Pick<GeneratedSlideContent, 'elements'>,
  options: { signal?: AbortSignal } = {}): Promise<ManuscriptImageContext> {
  const result: ManuscriptImageContext = { images: [], attachments: [], diagnostics: [] };
  const signal = options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000);
  let totalBytes = 0;
  for (const element of content.elements) {
    if (element.type !== 'image') continue;
    const attachment: ManuscriptImageAttachment = { elementId: element.id, imageRegionAvailable: false,
      coordinateSpace: 'visible-image-rectangle', geometry: { left: element.left, top: element.top, width: element.width, height: element.height },
      ...(element.clip?.range ? { clipRange: element.clip.range } : {}), flipH: Boolean(element.flipH), flipV: Boolean(element.flipV),
      rotationDeg: element.rotate || 0,
      visibleFrame: '坐标相对实际裁剪并翻转后的可见图片矩形，x/y/width/height均为0至1；不相对未裁剪原图。' };
    result.attachments.push(attachment);
    try {
      if (content.elements.filter(candidate => candidate.id === element.id).length !== 1) throw new Error('图片元素身份重复');
      if (![element.left, element.top, element.width, element.height, element.rotate ?? 0].every(Number.isFinite)
        || element.width <= 0 || element.height <= 0) throw new Error('图片可见矩形无效');
      if (element.colorMask || element.softEdge && element.softEdge > 0
        || Object.values(element.filters ?? {}).some(Boolean)) throw new Error('图片滤镜或透明边缘尚不能可靠还原');
      const bytes = await readImage(element.src, signal);
      totalBytes += bytes.length;
      if (!bytes.length || totalBytes > MAX_PAGE_BYTES) throw new Error('本页图片为空或超过读取限制');
      const preview = await visibleImage(bytes, element);
      totalBytes += preview.length;
      if (totalBytes > MAX_PAGE_BYTES) throw new Error('本页图片预览超过大小限制');
      signal.throwIfAborted();
      attachment.imageIndex = result.images.length;
      attachment.imageId = `slide-image:${element.id}`;
      result.images.push({ id: attachment.imageId, src: `data:image/png;base64,${preview.toString('base64')}` });
      attachment.imageRegionAvailable = !element.rotate;
      if (element.rotate) {
        attachment.reason = '图片预览已按页面旋转；旋转外接矩形与局部坐标尚未建立可靠映射，仅可聚焦整图，不能声明图内位置。';
        result.diagnostics.push(`${element.id}：${attachment.reason}`);
      }
    } catch (error) {
      attachment.reason = error instanceof Error && error.name === 'AbortError' ? '图片读取已取消或超时'
        : '图片可见内容未能可靠读取或还原，仅可聚焦整图，不声明图内细节。';
      result.diagnostics.push(`${element.id}：${attachment.reason}`);
      if (options.signal?.aborted) throw options.signal.reason;
    }
  }
  return result;
}
