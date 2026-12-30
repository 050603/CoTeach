import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { defaultGenerationSchedulingConfig, generationSchedulingConstraints } from '@/lib/course-generation/scheduling-config';
import { GenerationSchedulingPanel } from './generation-scheduling-panel';
beforeEach(()=>{vi.restoreAllMocks();});
afterEach(()=>{vi.useRealTimers();});
it('keeps scheduling controls hidden from ordinary teachers',async()=>{
  const fetcher=vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({user:{role:'teacher'}}));
  render(<GenerationSchedulingPanel/>);await waitFor(()=>expect(fetcher).toHaveBeenCalledOnce());
  expect(screen.queryByRole('heading',{name:'课程生成调度'})).not.toBeInTheDocument();
});
it('loads administrator capacity and saves with compare-and-swap revision',async()=>{
  const config=defaultGenerationSchedulingConfig();
  const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(url,init)=>{
    if(String(url)==='/api/auth/me')return Response.json({user:{role:'admin'}});
    if(init?.method==='PUT')return Response.json({settings:{...config,mode:'fixed',revision:1}});
    return Response.json({settings:config,capacity:[],constraints:generationSchedulingConstraints({})});
  });
  render(<GenerationSchedulingPanel/>);await screen.findByRole('heading',{name:'课程生成调度'});
  fireEvent.change(screen.getByLabelText('课程生成派发方式'),{target:{value:'fixed'}});
  const reserved=screen.getByRole('spinbutton',{name:'核心任务预留'});
  expect(reserved).toHaveValue(1);expect(reserved).toHaveAttribute('min','0');expect(reserved).toHaveAttribute('max','4');
  expect(reserved).toHaveAccessibleDescription(expect.stringContaining('正文、讲稿和检测'));
  fireEvent.change(reserved,{target:{value:'2'}});
  fireEvent.click(screen.getByRole('button',{name:'保存调度配置'}));
  await screen.findByText('已保存，10 秒内用于新的资源派发。');
  const put=fetcher.mock.calls.find(([,init])=>init?.method==='PUT');
  expect(JSON.parse(String(put?.[1]?.body))).toMatchObject({expectedRevision:0,settings:{mode:'fixed',llmCoreReserved:2,pools:{llm:{initial:4,max:4}}}});
});
it('exposes account-group controls and preserves stale-edit conflicts',async()=>{
  vi.spyOn(globalThis,'fetch').mockImplementation(async(url,init)=>{
    if(String(url)==='/api/auth/me')return Response.json({user:{role:'admin'}});
    if(init?.method==='PUT')return Response.json({message:'调度配置已被其他管理员更新，请重新载入'},{status:409});
    return Response.json({settings:defaultGenerationSchedulingConfig(),capacity:[],constraints:generationSchedulingConstraints({})});
  });
  render(<GenerationSchedulingPanel/>);await screen.findByRole('heading',{name:'课程生成调度'});
  fireEvent.change(screen.getByRole('spinbutton',{name:'核心任务预留'}),{target:{value:'0'}});
  fireEvent.click(screen.getByRole('button',{name:'添加共享账号'}));expect(screen.getByLabelText('共享账号标识')).toHaveValue('account-1');
  fireEvent.change(screen.getByLabelText('服务商标识（逗号分隔）'),{target:{value:'vendor,alias'}});
  fireEvent.click(screen.getByRole('button',{name:'保存调度配置'}));await screen.findByText('调度配置已被其他管理员更新，请重新载入');
  expect(screen.getByLabelText('服务商标识（逗号分隔）')).toHaveValue('vendor,alias');
  expect(screen.getByRole('spinbutton',{name:'核心任务预留'})).toHaveValue(0);
});
it('updates the core reservation input limit when the model limit changes without discarding the edit',async()=>{
  vi.spyOn(globalThis,'fetch').mockImplementation(async url=>String(url)==='/api/auth/me'
    ?Response.json({user:{role:'admin'}}):Response.json({settings:defaultGenerationSchedulingConfig(),capacity:[],constraints:generationSchedulingConstraints({})}));
  render(<GenerationSchedulingPanel/>);await screen.findByRole('heading',{name:'课程生成调度'});
  const reserved=screen.getByRole('spinbutton',{name:'核心任务预留'});
  fireEvent.change(reserved,{target:{value:'3'}});
  fireEvent.change(screen.getByLabelText('模型最大并发'),{target:{value:'2'}});
  expect(reserved).toHaveAttribute('max','2');expect(reserved).toHaveValue(3);
});
it('shows core and animation dispatch counts only for instances with the new snapshot field',async()=>{
  const config=defaultGenerationSchedulingConfig();
  const pools=Object.fromEntries(Object.entries(config.pools).map(([kind,pool])=>[kind,{active:0,queued:0,limit:pool.initial,reason:'initial'}]));
  const capacity=[{processId:22,revision:1,pools,llmDispatch:{coreReserved:1,effectiveCoreReserved:1,activeCore:2,activeAnimation:1,queuedCore:3,queuedAnimation:4}},
    {processId:23,revision:0,pools}];
  vi.spyOn(globalThis,'fetch').mockImplementation(async url=>String(url)==='/api/auth/me'
    ?Response.json({user:{role:'admin'}}):Response.json({settings:config,capacity,constraints:generationSchedulingConstraints({})}));
  render(<GenerationSchedulingPanel/>);
  expect(await screen.findByText('核心在途 2 · 等待 3；动画在途 1 · 等待 4；实际预留 1')).toBeInTheDocument();
  const legacy=screen.getByText('运行实例 23 · 配置版本 0').parentElement!;
  expect(within(legacy).queryByText(/核心在途/)).not.toBeInTheDocument();
});
it('keeps the committed revision and shows pending activation instead of reporting a failed save',async()=>{
  const config=defaultGenerationSchedulingConfig(),message='配置已保存，供应商账号绑定待激活；系统会安全重试';
  const fetcher=vi.spyOn(globalThis,'fetch').mockImplementation(async(url,init)=>{
    if(String(url)==='/api/auth/me')return Response.json({user:{role:'admin'}});
    if(init?.method==='PUT')return Response.json({settings:{...config,revision:1},activation:{state:'pending',message}});
    return Response.json({settings:config,capacity:[],constraints:generationSchedulingConstraints({})});
  });
  render(<GenerationSchedulingPanel/>);await screen.findByRole('heading',{name:'课程生成调度'});
  fireEvent.click(screen.getByRole('button',{name:'保存调度配置'}));await screen.findByText(message);
  fireEvent.click(screen.getByRole('button',{name:'保存调度配置'}));
  await waitFor(()=>expect(fetcher.mock.calls.filter(([,init])=>init?.method==='PUT')).toHaveLength(2));
  const put=fetcher.mock.calls.filter(([,init])=>init?.method==='PUT')[1];
  expect(JSON.parse(String(put?.[1]?.body)).expectedRevision).toBe(1);
  expect(screen.queryByText('已保存，10 秒内用于新的资源派发。')).not.toBeInTheDocument();
});

it('separates editable dispatch limits from deployment ceilings and explains the animation allowance', async () => {
  const settings = defaultGenerationSchedulingConfig();
  settings.pools.llm = { min: 1, initial: 24, max: 24 };
  settings.llmCoreReserved = 4;
  const constraints = generationSchedulingConstraints({ COURSE_GENERATION_LLM_VERIFIED_MAX_CONCURRENCY: '24' });
  vi.spyOn(globalThis, 'fetch').mockImplementation(async url => String(url) === '/api/auth/me'
    ? Response.json({ user: { role: 'admin' } }) : Response.json({ settings, constraints, capacity: [] }));
  render(<GenerationSchedulingPanel />);

  await screen.findByRole('heading', { name: '课程生成调度' });
  expect(screen.getByRole('columnheader', { name: '调度最大' })).toBeInTheDocument();
  expect(screen.getByRole('columnheader', { name: '部署硬上限' })).toBeInTheDocument();
  const initial = screen.getByRole('spinbutton', { name: '模型初始并发' });
  const maximum = screen.getByRole('spinbutton', { name: '模型最大并发' });
  expect(initial).toHaveValue(24);
  expect(initial).toHaveAttribute('max', '24');
  expect(maximum).toHaveAttribute('max', '24');
  expect(within(maximum.closest('tr')!).getByText('24', { exact: true })).toBeInTheDocument();
  expect(screen.getByText(/动画.*20/)).toBeInTheDocument();
  expect(screen.getAllByText(/环境变量/).length).toBeGreaterThan(0);
});

it('preserves an over-ceiling edit and prevents saving instead of silently clamping it', async () => {
  const settings = defaultGenerationSchedulingConfig();
  settings.pools.llm = { min: 1, initial: 24, max: 24 };
  settings.llmCoreReserved = 4;
  const constraints = generationSchedulingConstraints({ COURSE_GENERATION_LLM_VERIFIED_MAX_CONCURRENCY: '24' });
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => String(url) === '/api/auth/me'
    ? Response.json({ user: { role: 'admin' } }) : Response.json({ settings, constraints, capacity: [] }));
  render(<GenerationSchedulingPanel />);
  await screen.findByRole('heading', { name: '课程生成调度' });

  const maximum = screen.getByRole('spinbutton', { name: '模型最大并发' });
  fireEvent.change(maximum, { target: { value: '25' } });
  expect(maximum).toHaveValue(25);
  expect(screen.getByRole('button', { name: '保存调度配置' })).toBeDisabled();
  expect(screen.getAllByText(/部署.*24|24.*部署/).length).toBeGreaterThan(0);
  fireEvent.click(screen.getByRole('button', { name: '保存调度配置' }));
  expect(fetcher.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false);
});

it('uses the smallest deployment ceiling reported by a current running instance', async () => {
  const settings = defaultGenerationSchedulingConfig();
  settings.pools.llm = { min: 1, initial: 24, max: 24 };
  settings.llmCoreReserved = 4;
  const constraints = generationSchedulingConstraints({ COURSE_GENERATION_LLM_VERIFIED_MAX_CONCURRENCY: '24' });
  const pools = Object.fromEntries(Object.entries(settings.pools).map(([kind, pool]) => [kind, {
    active: 0, queued: 0, limit: pool.initial, max: pool.max, reason: 'initial',
    pausedUntil: 0, completed: 0, serviceP95Ms: 0,
  }]));
  const capacity = [{
    schemaVersion: 1, processId: 42, instanceId: 'generation-worker', timestamp: Date.now(),
    revision: settings.revision, mode: settings.mode, pools,
    deploymentCaps: { ...constraints.deploymentCaps, llm: 12 },
  }];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async url => String(url) === '/api/auth/me'
    ? Response.json({ user: { role: 'admin' } }) : Response.json({ settings, constraints, capacity }));
  render(<GenerationSchedulingPanel />);
  await screen.findByRole('heading', { name: '课程生成调度' });

  expect(screen.getByRole('spinbutton', { name: '模型最大并发' })).toHaveAttribute('max', '12');
  expect(screen.getByRole('spinbutton', { name: '模型初始并发' })).toHaveAttribute('max', '12');
  expect(screen.getByRole('spinbutton', { name: '模型最大并发' })).toHaveValue(24);
  expect(screen.getByRole('button', { name: '保存调度配置' })).toBeDisabled();
});

it('saves pressure percentages as ratios and observation windows in milliseconds', async () => {
  const settings = defaultGenerationSchedulingConfig();
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (String(url) === '/api/auth/me') return Response.json({ user: { role: 'admin' } });
    if (init?.method === 'PUT') return Response.json({ settings: { ...settings, revision: 1 } });
    return Response.json({ settings, constraints: generationSchedulingConstraints({}), capacity: [] });
  });
  render(<GenerationSchedulingPanel />);
  await screen.findByRole('heading', { name: '课程生成调度' });

  const overload = screen.getByRole('spinbutton', { name: 'CPU 高负载持续（秒）' });
  const healthy = screen.getByRole('spinbutton', { name: '健康观察窗口（秒）' });
  const cpu = screen.getByRole('spinbutton', { name: 'CPU 使用率（%）' });
  const memory = screen.getByRole('spinbutton', { name: '最少可用内存（%）' });
  expect(overload).toHaveValue(30);
  expect(healthy).toHaveValue(60);
  expect(cpu).toHaveValue(80);
  expect(memory).toHaveValue(20);
  fireEvent.change(overload, { target: { value: '40' } });
  fireEvent.change(healthy, { target: { value: '120' } });
  fireEvent.change(cpu, { target: { value: '85' } });
  fireEvent.change(memory, { target: { value: '25' } });
  fireEvent.click(screen.getByRole('button', { name: '保存调度配置' }));
  await screen.findByText('已保存，10 秒内用于新的资源派发。');
  const put = fetcher.mock.calls.find(([, init]) => init?.method === 'PUT');
  expect(JSON.parse(String(put?.[1]?.body))).toMatchObject({
    settings: { pressure: { cpu: 0.85, memoryAvailable: 0.25, overloadMs: 40_000, healthyMs: 120_000 } },
  });
});

it('replaces unsaved edits only when an administrator explicitly reloads after a revision conflict', async () => {
  const settings = defaultGenerationSchedulingConfig();
  const latest = { ...settings, revision: 2, llmCoreReserved: 2 };
  let reads = 0;
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (String(url) === '/api/auth/me') return Response.json({ user: { role: 'admin' } });
    if (init?.method === 'PUT') return Response.json({ message: '调度配置已被其他管理员更新，请重新载入' }, { status: 409 });
    return Response.json({ settings: reads++ === 0 ? settings : latest, constraints: generationSchedulingConstraints({}), capacity: [] });
  });
  render(<GenerationSchedulingPanel />);
  await screen.findByRole('heading', { name: '课程生成调度' });
  fireEvent.change(screen.getByRole('spinbutton', { name: '核心任务预留' }), { target: { value: '0' } });
  fireEvent.click(screen.getByRole('button', { name: '保存调度配置' }));
  await screen.findByText('调度配置已被其他管理员更新，请重新载入');
  expect(screen.getByRole('spinbutton', { name: '核心任务预留' })).toHaveValue(0);

  fireEvent.click(screen.getByRole('button', { name: '重新载入服务器配置' }));
  await waitFor(() => expect(screen.getByRole('spinbutton', { name: '核心任务预留' })).toHaveValue(2));
  fireEvent.click(screen.getByRole('button', { name: '保存调度配置' }));
  await waitFor(() => expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT')).toHaveLength(2));
  const put = fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT')[1];
  expect(JSON.parse(String(put?.[1]?.body))).toMatchObject({ expectedRevision: 2, settings: { llmCoreReserved: 2 } });
});

it('refreshes deployment constraints without overwriting the administrator draft', async () => {
  vi.useFakeTimers();
  const settings = defaultGenerationSchedulingConfig();
  settings.pools.llm = { min: 1, initial: 24, max: 24 };
  settings.llmCoreReserved = 4;
  let reads = 0;
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    if (String(url) === '/api/auth/me') return Response.json({ user: { role: 'admin' } });
    const first = reads++ === 0;
    return Response.json({
      settings: first ? settings : { ...settings, revision: 3, llmCoreReserved: 8 },
      constraints: generationSchedulingConstraints({ COURSE_GENERATION_LLM_VERIFIED_MAX_CONCURRENCY: first ? '24' : '12' }),
      capacity: [],
    });
  });
  await act(async () => { render(<GenerationSchedulingPanel />); });
  expect(screen.getByRole('heading', { name: '课程生成调度' })).toBeInTheDocument();
  fireEvent.change(screen.getByRole('spinbutton', { name: '核心任务预留' }), { target: { value: '3' } });
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(screen.getByRole('spinbutton', { name: '核心任务预留' })).toHaveValue(3);
  expect(screen.getByRole('spinbutton', { name: '模型初始并发' })).toHaveValue(24);
  expect(screen.getByRole('spinbutton', { name: '模型最大并发' })).toHaveValue(24);
  expect(screen.getByRole('spinbutton', { name: '模型最大并发' })).toHaveAttribute('max', '12');
  expect(screen.getByRole('button', { name: '保存调度配置' })).toBeDisabled();
  const get = fetcher.mock.calls.filter(([url]) => String(url) === '/api/admin/generation-scheduling');
  expect(get).toHaveLength(2);
});

it('keeps the committed revision when an older polling response arrives after a save', async () => {
  vi.useFakeTimers();
  const settings = defaultGenerationSchedulingConfig();
  const constraints = generationSchedulingConstraints({});
  let reads = 0;
  let writes = 0;
  let resolvePoll!: (response: Response) => void;
  const pendingPoll = new Promise<Response>(resolve => { resolvePoll = resolve; });
  const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (String(url) === '/api/auth/me') return Response.json({ user: { role: 'admin' } });
    if (init?.method === 'PUT') return Response.json({ settings: { ...settings, revision: ++writes } });
    if (reads++ === 0) return Response.json({ settings, constraints, capacity: [] });
    return pendingPoll;
  });
  await act(async () => { render(<GenerationSchedulingPanel />); });
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
  expect(reads).toBe(2);

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存调度配置' })); });
  expect(screen.getByText('已保存，10 秒内用于新的资源派发。')).toBeInTheDocument();
  await act(async () => { resolvePoll(Response.json({ settings, constraints, capacity: [] })); });
  expect(screen.getByRole('button', { name: '保存调度配置' })).toBeEnabled();
  expect(screen.queryByRole('button', { name: '重新载入服务器配置' })).not.toBeInTheDocument();

  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '保存调度配置' })); });
  const puts = fetcher.mock.calls.filter(([, init]) => init?.method === 'PUT');
  expect(puts).toHaveLength(2);
  expect(JSON.parse(String(puts[1]?.[1]?.body))).toMatchObject({ expectedRevision: 1, settings: { revision: 1 } });
});

it('serializes refreshes and discards a hidden-tab response after the tab becomes visible again', async () => {
  vi.useFakeTimers();
  const settings = defaultGenerationSchedulingConfig();
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const response = (cap: number) => Response.json({ settings,
    constraints: generationSchedulingConstraints({ COURSE_GENERATION_LLM_VERIFIED_MAX_CONCURRENCY: String(cap) }) });
  let resolve!: (value: Response) => void;
  const pending = new Promise<Response>(done => { resolve = done; });
  const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ user: { role: 'admin' } }))
    .mockResolvedValueOnce(response(4)).mockReturnValueOnce(pending).mockResolvedValueOnce(response(8));
  await act(async () => { render(<GenerationSchedulingPanel />); });
  await act(async () => { await vi.advanceTimersByTimeAsync(21_000); });
  expect(fetcher).toHaveBeenCalledTimes(3);
  visibility.mockReturnValue('hidden');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); await vi.advanceTimersByTimeAsync(30_000); });
  expect(fetcher).toHaveBeenCalledTimes(3);
  visibility.mockReturnValue('visible');
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  await act(async () => { resolve(response(2)); });
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(screen.getByRole('spinbutton', { name: '模型最大并发' })).toHaveAttribute('max', '8');
});
