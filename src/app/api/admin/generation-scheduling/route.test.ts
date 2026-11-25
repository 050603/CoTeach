vi.mock('@/lib/course-generation/dispatch-activity', () => ({ readCourseDispatchActivity: async () => [] }));
// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defaultGenerationSchedulingConfig, generationSchedulingConstraints } from '@/lib/course-generation/scheduling-config';
const mocks=vi.hoisted(()=>({authenticate:vi.fn(),csrf:vi.fn(),get:vi.fn(),activation:vi.fn(),save:vi.fn(),snapshots:vi.fn(),refresh:vi.fn()}));
vi.mock('@/lib/auth/request-guards',()=>({authenticateRequest:mocks.authenticate,requireSameOrigin:mocks.csrf}));
vi.mock('@/lib/course-generation/scheduling-settings',()=>({getGenerationSchedulingSettings:mocks.get,getGenerationSchedulingActivationStatus:mocks.activation,saveGenerationSchedulingSettings:mocks.save,SchedulingRevisionConflict:class extends Error{},SchedulingBindingActivationPending:class extends Error{}}));
vi.mock('@/lib/course-generation/scheduling-controller',()=>({readGenerationCapacitySnapshots:mocks.snapshots,refreshGenerationScheduling:mocks.refresh}));
import { GET, PUT } from './route';
import { SchedulingRevisionConflict } from '@/lib/course-generation/scheduling-settings';
beforeEach(()=>{vi.clearAllMocks();mocks.authenticate.mockResolvedValue({claims:{role:'admin'}});mocks.csrf.mockReturnValue(null);mocks.get.mockResolvedValue(defaultGenerationSchedulingConfig());mocks.activation.mockResolvedValue({state:'active'});mocks.snapshots.mockResolvedValue([]);mocks.refresh.mockResolvedValue(undefined);});
afterEach(()=>{vi.unstubAllEnvs();});
const request=(body:unknown)=>new Request('http://localhost/api/admin/generation-scheduling',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
it('requires administrator authorization on reads and changes',async()=>{
  mocks.authenticate.mockImplementation(async()=>({response:Response.json({error:'FORBIDDEN'},{status:403})}));
  const read = await GET(new Request('http://localhost/')), change = await PUT(request({}));
  expect(read.status).toBe(403); expect(await read.json()).not.toHaveProperty('constraints');
  expect(change.status).toBe(403); expect(await change.json()).not.toHaveProperty('constraints');
  expect(mocks.authenticate).toHaveBeenCalledWith(expect.any(Request),'admin');expect(mocks.get).not.toHaveBeenCalled();expect(mocks.save).not.toHaveBeenCalled();
});
it('rejects cross-origin changes and malformed configuration',async()=>{
  mocks.csrf.mockReturnValue(Response.json({error:'CSRF'},{status:403}));expect((await PUT(request({}))).status).toBe(403);
  mocks.csrf.mockReturnValue(null);expect((await PUT(request({settings:{},expectedRevision:0}))).status).toBe(400);expect(mocks.save).not.toHaveBeenCalled();
});
it('reads shared capacity with private no-store caching',async()=>{
  const response=await GET(new Request('http://localhost/'));expect(response.headers.get('cache-control')).toBe('private, no-store');
  expect(await response.json()).toMatchObject({settings:{revision:0},capacity:[],constraints:generationSchedulingConstraints()});
});
it('reports current Web caps and separate worker caps even during a shared capacity outage',async()=>{
  vi.stubEnv('COURSE_GENERATION_LLM_VERIFIED_MAX_CONCURRENCY','24');
  mocks.snapshots.mockResolvedValue([{processId:900,deploymentCaps:{llm:12}}]);
  const read = await GET(new Request('http://localhost/'));
  expect(await read.json()).toMatchObject({constraints:{deploymentCaps:{llm:24},deploymentSources:{llm:'environment'}},capacity:[{processId:900,deploymentCaps:{llm:12}}]});
  mocks.snapshots.mockRejectedValue(new Error('Redis disconnected'));
  const outage = await GET(new Request('http://localhost/'));
  expect(outage.status).toBe(200);
  expect(await outage.json()).toMatchObject({capacity:[],constraints:{deploymentCaps:{llm:24}}});
});
it('returns conflict for stale saves and preserves successful database saves on refresh outage',async()=>{
  mocks.save.mockRejectedValue(new SchedulingRevisionConflict());expect((await PUT(request({settings:defaultGenerationSchedulingConfig(),expectedRevision:0}))).status).toBe(409);
  mocks.save.mockResolvedValue({...defaultGenerationSchedulingConfig(),revision:1});mocks.refresh.mockRejectedValue(new Error('runtime refreshing'));
  const response=await PUT(request({settings:defaultGenerationSchedulingConfig(),expectedRevision:0}));expect(response.status).toBe(200);expect(await response.json()).toMatchObject({settings:{revision:1},constraints:generationSchedulingConstraints()});
});

it('reports a committed pending activation on both save and read without pretending the save failed',async()=>{
  mocks.save.mockResolvedValue({...defaultGenerationSchedulingConfig(),revision:1});
  mocks.activation.mockResolvedValue({state:'pending',message:'配置已保存，供应商账号绑定待激活'});
  const response=await PUT(request({settings:defaultGenerationSchedulingConfig(),expectedRevision:0}));
  expect(response.status).toBe(200);expect(await response.json()).toMatchObject({settings:{revision:1},activation:{state:'pending',message:expect.stringContaining('已保存')}});
  const read=await GET(new Request('http://localhost/'));expect(await read.json()).toMatchObject({activation:{state:'pending'}});
});
it('keeps a committed save successful if reading its activation status temporarily fails',async()=>{
  mocks.save.mockResolvedValue({...defaultGenerationSchedulingConfig(),revision:1});mocks.activation.mockRejectedValue(new Error('DB disconnected after commit'));
  const response=await PUT(request({settings:defaultGenerationSchedulingConfig(),expectedRevision:0}));
  expect(response.status).toBe(200);expect(await response.json()).toMatchObject({settings:{revision:1},activation:{state:'pending',message:expect.stringContaining('无需重复保存')}});
});
