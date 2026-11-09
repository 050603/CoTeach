// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
const mocks = vi.hoisted(() => ({ background: true, submit: vi.fn(), generate: vi.fn(), assets: vi.fn(), after: vi.fn() }));
vi.mock('next/server', async original => ({ ...await original<typeof import('next/server')>(), after: mocks.after }));
vi.mock('@/lib/course-generation/capability', () => ({ isBackgroundCourseGenerationEnabled: () => mocks.background }));
vi.mock('@/app/api/courses/[courseId]/generation/route', () => ({ POST: mocks.submit }));
vi.mock('@openmaic/lib/server/classroom-generation', () => ({ generateClassroom: mocks.generate }));
vi.mock('@openmaic/lib/server/classroom-asset-generation', () => ({ generateClassroomAssets: mocks.assets }));
vi.mock('@/lib/auth/session', () => ({ isAuthConfigured: () => false, readAuthFromRequest: vi.fn() }));
vi.mock('@/lib/runtime/lifecycle', () => ({ isShuttingDown: () => false }));
vi.mock('@/lib/openmaic-bridge/course-linker', () => ({ linkClassroomToCourse: vi.fn() }));
vi.mock('@/lib/openmaic-bridge/server-classroom-split', () => ({ splitGeneratedClassroom: vi.fn() }));
import { POST } from './route';
beforeEach(() => { vi.clearAllMocks(); mocks.background = true; vi.stubEnv('PUBLIC_BASE_URL', 'http://localhost');
  vi.stubEnv('COURSE_GENERATION_SINGLE_PASS_QUALITY_ACCEPTED', 'false'); });
afterEach(() => vi.unstubAllEnvs());
function request(body: unknown, signal?: AbortSignal) { return new NextRequest('http://localhost/api/openmaic/generate', {
  method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: 'session=preserved', 'x-model': 'operator:selected' }, body: JSON.stringify(body), signal,
}); }

describe('legacy course generation durable forwarding', () => {
  it.each([undefined, 'planned-first-pass-v1', 'planned-first-pass-v2', 'planned-ppt-routing-v1'] as const)(
    'forwards the exact course-bound authoring version %s to canonical auth/source/version checks before provider work', async (teachingAnimationAuthoringVersion) => {
    vi.stubEnv('COURSE_GENERATION_SINGLE_PASS_QUALITY_ACCEPTED', 'true');
    const expected = Response.json({ backgroundEnabled: true, job: { id: 'durable-job', status: 'queued' } }, { status: 202 });
    mocks.submit.mockResolvedValue(expected);
    const body = { courseId: 'course-1', requirement: '讲清完整知识', sceneOutlines: [{ id: 'p1', type: 'slide', title: '来源页面' }], expectedVersion: 7,
      ...(teachingAnimationAuthoringVersion ? { teachingAnimationAuthoringVersion } : {}) };
    expect(await POST(request(body))).toBe(expected); expect(mocks.submit).toHaveBeenCalledOnce();
    const [forwarded, context] = mocks.submit.mock.calls[0]!;
    expect(forwarded.url).toBe('http://localhost/api/courses/course-1/generation');
    expect(forwarded.headers.get('cookie')).toBe('session=preserved'); expect(forwarded.headers.get('x-model')).toBe('operator:selected');
    expect(await forwarded.json()).toEqual({ ...body, generationModelString: 'operator:selected' }); expect(await context.params).toEqual({ courseId: 'course-1' });
    expect(mocks.generate).not.toHaveBeenCalled(); expect(mocks.assets).not.toHaveBeenCalled(); expect(mocks.after).not.toHaveBeenCalled();
  });
  it.each([401, 403, 409])('preserves canonical rejection %s instead of falling back to paid SSE generation', async status => {
    const expected = Response.json({ error: status === 409 ? 'PREPARATION_SOURCE_CHANGED' : 'ACCESS_DENIED' }, { status });
    mocks.submit.mockResolvedValue(expected); expect(await POST(request({ courseId: 'course-1', requirement: '真实原文' }))).toBe(expected);
    expect(mocks.generate).not.toHaveBeenCalled(); expect(mocks.after).not.toHaveBeenCalled();
  });
  it('decouples the durable submission from a later client disconnect', async () => {
    const controller = new AbortController(); let forwardedSignal: AbortSignal | undefined;
    mocks.submit.mockImplementation(async (forwarded: NextRequest) => { forwardedSignal = forwarded.signal; controller.abort(); return Response.json({ job: { status: 'queued' } }, { status: 202 }); });
    const response = await POST(request({ courseId: 'course-1', requirement: '真实原文' }, controller.signal));
    expect(response.status).toBe(202); expect(controller.signal.aborted).toBe(true); expect(forwardedSignal?.aborted).toBe(false);
    expect(mocks.generate).not.toHaveBeenCalled();
  });
  it.each(['', 0, null])('rejects malformed course identity %s before provider work', async courseId => {
    const response = await POST(request({ courseId, requirement: '真实原文' }));
    expect(response.status).toBe(400); expect(mocks.submit).not.toHaveBeenCalled(); expect(mocks.generate).not.toHaveBeenCalled();
  });
  it.each([
    ['false', 'teaching-animation-v5', 'planned-ppt-routing-v1'],
    ['true', 'teaching-animation-v6', 'planned-first-pass-v2'],
  ])('retains standalone SSE with the server-gated authoring contract %s when no course is supplied', async (accepted, policy, authoringVersion) => {
    vi.stubEnv('COURSE_GENERATION_SINGLE_PASS_QUALITY_ACCEPTED', accepted);
    mocks.generate.mockRejectedValue(new Error('isolated-stop-before-model'));
    // This existing path requires a deployment origin, as before forwarding.
    const response = await POST(request({ requirement: '独立自适应微课' }));
    expect(mocks.submit).not.toHaveBeenCalled();
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    await response.text(); expect(mocks.generate).toHaveBeenCalledOnce();
    expect(mocks.generate.mock.lastCall?.[0]).toMatchObject({ teachingAnimationPolicy: policy,
      teachingAnimationAuthoringVersion: authoringVersion, imageGuidanceVersion: 'image-grounded-guidance-v1' });
  });
  it.each([undefined, false])('passes the standalone whiteboard selection %s to generation', async (enabled) => {
    mocks.generate.mockRejectedValue(new Error('isolated-stop-before-model'));
    const response = await POST(request({ requirement: '独立微课', enableInteractiveWhiteboard: enabled }));
    await response.text();
    expect(mocks.generate.mock.lastCall?.[0].enableInteractiveWhiteboard).toBe(enabled !== false);
  });
});
