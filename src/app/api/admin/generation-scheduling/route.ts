import { readCourseDispatchActivity } from '@/lib/course-generation/dispatch-activity';
import { authenticateRequest, requireSameOrigin } from '@/lib/auth/request-guards';
import { generationSchedulingConfigSchema, generationSchedulingConstraints } from '@/lib/course-generation/scheduling-config';
import { getGenerationSchedulingSettings, getGenerationSchedulingActivationStatus, saveGenerationSchedulingSettings,
  SchedulingRevisionConflict, SchedulingBindingActivationPending } from '@/lib/course-generation/scheduling-settings';
import { readGenerationCapacitySnapshots, refreshGenerationScheduling } from '@/lib/course-generation/scheduling-controller';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
export async function GET(request: Request) {
  const auth = await authenticateRequest(request, 'admin');
  if ('response' in auth) return auth.response;
  // Config remains editable during a quota-service outage; no dispatch fallback.
  const [settings, capacity, activity] = await Promise.all([
    getGenerationSchedulingSettings(), readGenerationCapacitySnapshots().catch(() => []), readCourseDispatchActivity().catch(() => null),
  ]);
  const activation = await getGenerationSchedulingActivationStatus();
  return Response.json({ settings, capacity, activity, activation, constraints: generationSchedulingConstraints() }, { headers });
}
export async function PUT(request: Request) {
  const csrf = requireSameOrigin(request); if (csrf) return csrf;
  const auth = await authenticateRequest(request, 'admin'); if ('response' in auth) return auth.response;
  const body = await request.json().catch(() => null);
  const parsed = generationSchedulingConfigSchema.safeParse(body?.settings);
  if (!parsed.success || !Number.isInteger(body?.expectedRevision) || body.expectedRevision < 0) {
    return Response.json({ error: 'INVALID_SCHEDULING_CONFIG', message: '请检查并发范围、供应商额度及压力阈值' }, { status: 400, headers });
  }
  try {
    const settings = await saveGenerationSchedulingSettings(parsed.data, body.expectedRevision);
    // Persisted configuration is authoritative. A failed runtime refresh cannot
    // turn a successful CAS into a reported failed save and a repeated update.
    await refreshGenerationScheduling(true).catch(() => {});
    const activation = await getGenerationSchedulingActivationStatus().catch(() => ({ state: 'pending',
      message: '配置已保存，额度激活状态暂无法确认；请稍后刷新，无需重复保存。' }));
    return Response.json({ settings, activation, constraints: generationSchedulingConstraints() }, { headers });
  } catch (error) {
    if (error instanceof SchedulingRevisionConflict) return Response.json({ error: 'SCHEDULING_REVISION_CONFLICT', message: error.message }, { status: 409, headers });
    if (error instanceof SchedulingBindingActivationPending) return Response.json({ error: error.code, message: error.message }, { status: 409, headers });
    return Response.json({ error: 'INVALID_SCHEDULING_CONFIG', message: error instanceof Error ? error.message : '无法保存调度配置' }, { status: 400, headers });
  }
}
