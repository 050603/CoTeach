import { promises as fs } from 'fs';
import path from 'path';
import { type NextRequest } from 'next/server';
import { CLASSROOMS_DIR, isValidClassroomId } from '@openmaic/lib/server/classroom-storage';
import { normalizePlayableWav } from '@openmaic/lib/audio/wav-container';
import { authorizeClassroomMediaRead } from '@/lib/platform/classroom-media-access';
import { parseByteRange, streamFileBytes } from '@/lib/uploads/file-stream';
import { streamBufferBytes } from '@/lib/uploads/buffer-stream';
import { withHttpMetrics } from '@/lib/observability/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MIME_TYPES: Record<string, string> = {
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.mp4': 'video/mp4',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.png': 'image/png',
  '.wav': 'audio/wav',
  '.webm': 'audio/webm',
  '.webp': 'image/webp',
};

async function getClassroomMedia(
  _request: NextRequest,
  context: { params: Promise<{ classroomId: string; path: string[] }> },
) {
  const { classroomId, path: pathParts } = await context.params;
  if (!isValidClassroomId(classroomId) || !Array.isArray(pathParts) || pathParts.length === 0) {
    return new Response('Invalid classroom media path', { status: 400 });
  }

  const authorization = await authorizeClassroomMediaRead(_request, classroomId, pathParts);
  if (authorization) return authorization;

  const classroomDir = path.resolve(CLASSROOMS_DIR, classroomId);
  const filePath = path.resolve(classroomDir, ...pathParts);
  if (filePath !== classroomDir && !filePath.startsWith(`${classroomDir}${path.sep}`)) {
    return new Response('Invalid classroom media path', { status: 400 });
  }

  try {
    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const bytes = ext === '.wav' ? normalizePlayableWav(await fs.readFile(filePath, { signal: _request.signal })) : undefined;
    const totalSize = bytes?.byteLength ?? (await fs.stat(filePath)).size;
    // Byte positions refer to the playable representation. WAV normalization
    // can replace its header and unwrap an extra container, changing its size.
    const rangeHeader = _request.headers.get('range');
    const range = rangeHeader === null ? null : parseByteRange(rangeHeader, totalSize);
    const headers = {
      // Authorization is evaluated for every request. Do not let a shared
      // cache replay a student's classroom media to another account after
      // a membership is removed or the activity is locked.
      'Cache-Control': 'private, no-store',
      'Content-Type': contentType,
      'Accept-Ranges': 'bytes',
    };
    if (rangeHeader !== null && !range) {
      return new Response(null, {
        status: 416,
        headers: { ...headers, 'Content-Range': `bytes */${totalSize}`, 'Content-Length': '0' },
      });
    }
    const length = range ? range.end - range.start + 1 : totalSize;
    const body = bytes ? streamBufferBytes(bytes, { ...range, signal: _request.signal })
      : totalSize === 0 ? null : await streamFileBytes(filePath, { ...range, signal: _request.signal });

    return new Response(body, {
      status: range ? 206 : 200,
      headers: {
        ...headers,
        'Content-Length': String(length),
        ...(range ? { 'Content-Range': `bytes ${range.start}-${range.end}/${totalSize}` } : {}),
      },
    });
  } catch (error) {
    // readFile observes the request signal before response headers are sent.
    // A client disconnect is not a server failure; unrelated I/O errors retain
    // their real status even if the request also happened to be cancelled.
    const readError = error as NodeJS.ErrnoException;
    if (path.extname(filePath).toLowerCase() === '.wav' && _request.signal.aborted
      && (readError.name === 'AbortError' || readError.code === 'ABORT_ERR')) {
      return new Response(null, { status: 499, headers: { 'Cache-Control': 'private, no-store' } });
    }
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return new Response('Classroom media not found', { status: 404 });
    }
    return new Response('Failed to read classroom media', { status: 500 });
  }
}
export const GET = withHttpMetrics('GET', '/api/openmaic/classroom-media/:classroomId/:path', getClassroomMedia);
