import { authenticateRequest } from '@/lib/auth/request-guards';
import { readApiMethodNotAllowed, readApiOptionsFor, withReadApiBoundary } from '@/lib/auth/read-api-boundary';
import { authorizeLegacyClassroomRead, canAccessLegacyCourse } from '@/lib/platform/access';
import { generatedMediaOwners } from '@/lib/platform/classroom-media-access';
import { prisma } from '@/lib/db/client';
import { isValidClassroomId } from '@openmaic/lib/server/classroom-storage';
import { readClassroomPreparation } from '@openmaic/lib/server/classroom-preparation';
import { withHttpMetrics } from '@/lib/observability/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

async function getPreparation(request: Request) {
  const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization, X-OpenPBL-Role' };
  const auth = await authenticateRequest(request, 'student');
  if ('response' in auth) return auth.response;
  const studentId = auth.claims.sub;
  if (auth.claims.role !== 'student' || !studentId) return Response.json({ success: false }, { status: 403, headers });
  const params = new URL(request.url).searchParams;
  const courseId = params.get('courseId');
  const requestedId = params.get('id');
  if (!courseId || !isValidClassroomId(courseId) || requestedId !== null && !isValidClassroomId(requestedId)) {
    return Response.json({ success: false }, { status: 400, headers });
  }
  try {
    // Read access includes live session/enrollment/offering/participation. This
    // endpoint never creates participation or bypasses pretest/entry gates.
    if (!await canAccessLegacyCourse(auth.claims, courseId, 'read')) {
      return Response.json({ success: false }, { status: 403, headers });
    }
    const [binding] = await prisma.$queryRaw<Array<{ classroomId: string | null; ownerId: string; status: string }>>`
      SELECT COALESCE(NULLIF(v.snapshot #>> '{design,aiLearningClassroomId}', ''),
        NULLIF(v.snapshot #>> '{design,content,_openmaicClassroomId}', '')) AS "classroomId",
        t."ownerId", ci.status FROM "ClassroomInstance" ci
      JOIN "ClassroomTemplateVersion" v ON v.id = ci."templateVersionId"
      JOIN "ClassroomTemplate" t ON t.id = v."templateId"
      WHERE ci.id = ${courseId}
    `;
    if (!binding?.classroomId || !isValidClassroomId(binding.classroomId)) return Response.json({ success: false }, { status: 404, headers });
    if (binding.status.toUpperCase() !== 'TEACHING') return Response.json({ success: false }, { status: 409, headers });
    if (requestedId && requestedId !== binding.classroomId) return Response.json({ success: false }, { status: 403, headers });
    const denied = await authorizeLegacyClassroomRead(request, binding.classroomId);
    if (denied) return denied;
    const manifest = await readClassroomPreparation({ studentId, courseId, classroomId: binding.classroomId,
      canReadOrigin: async sourceId => (await generatedMediaOwners(sourceId, prisma)).has(binding.ownerId) });
    return Response.json(manifest ? { success: true, manifest } : { success: false }, { status: manifest ? 200 : 404, headers });
  } catch {
    return Response.json({ success: false, message: '学习资料将按需加载' }, { status: 503, headers });
  }
}

export const GET = withReadApiBoundary(withHttpMetrics('GET', '/api/openmaic/classroom-preparation', getPreparation));
export const OPTIONS = readApiOptionsFor(['GET']);
export const POST = readApiMethodNotAllowed;
export const PUT = readApiMethodNotAllowed;
export const PATCH = readApiMethodNotAllowed;
export const DELETE = readApiMethodNotAllowed;
