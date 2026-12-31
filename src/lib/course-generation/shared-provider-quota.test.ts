// @vitest-environment node
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from 'redis';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { defaultGenerationSchedulingConfig } from './scheduling-config';
import { runWithGenerationExecution } from './execution-context';
import { runWithCourseGenerationLlmContext } from './llm-concurrency';
import { runWithGenerationPerformance, type GenerationPerformanceSnapshot } from './performance';
const mocks=vi.hoisted(()=>({client:undefined as unknown,config:undefined as ReturnType<typeof defaultGenerationSchedulingConfig>|undefined}));
vi.mock('@/lib/redis/client',()=>({getRedisClient:async()=>mocks.client}));
vi.mock('./scheduling-settings',()=>({getGenerationSchedulingSettings:async()=>mocks.config??defaultGenerationSchedulingConfig()}));
vi.mock('./provider-quota-bootstrap', () => ({
  PROVIDER_QUOTA_EPOCH_KEY: 'openpbl:provider-quota:v1:epoch',
  boundedQuotaEval: (client: { eval: (script: string, options: unknown) => Promise<unknown> }, script: string, options: unknown) => client.eval(script, options),
  ensureProviderQuotaEpoch: async () => {
    const client = mocks.client as { eval?: (script: string, options: unknown) => Promise<unknown> } | undefined;
    await client?.eval?.("redis.call('SET', KEYS[1], ARGV[1], 'NX'); return 1", { keys: ['openpbl:provider-quota:v1:epoch'], arguments: ['fixture-epoch'] });
    return 'fixture-epoch';
  },
}));
import { ACQUIRE_PROVIDER_QUOTA_SCRIPT, RELEASE_PROVIDER_QUOTA_SCRIPT, BACKOFF_PROVIDER_QUOTA_SCRIPT,
  beginProviderQuotaBindingMigration, finishProviderQuotaBindingMigration, activatePersistedProviderQuotaBindingMigration, schedulingAccountBindingFingerprint,
  publishCurrentProviderResult, readSharedProviderQuotaSnapshots, readUnownedProviderQuotaAdmissions, recordCurrentProviderUsage, releaseProviderQuotaReceipt,
  withScheduledProviderCall, type ProviderQuotaLeaseReceipt } from './shared-provider-quota';
const hasRedis=spawnSync('redis-server',['--version'],{stdio:'ignore'}).status===0;
const gate=()=>{let release!:()=>void;return{promise:new Promise<void>(done=>{release=done;}),release:()=>release()};};

describe.skipIf(!hasRedis)('isolated real Redis shared account quotas',()=>{
  let server:ChildProcess;let directory:string;let client:ReturnType<typeof createClient>;
  beforeAll(async()=>{
    directory=await mkdtemp(join(tmpdir(),'openpbl-quota-test-'));const socket=join(directory,'redis.sock');
    server=spawn('redis-server',['--port','0','--unixsocket',socket,'--save','','--appendonly','no'],{stdio:['ignore','pipe','pipe']});
    await new Promise<void>((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(new Error('isolated Redis start timed out')),5_000);
      server.once('error',error=>{clearTimeout(timeout);reject(error);});
      server.stdout?.on('data',chunk=>{if(/ready to accept connections/i.test(String(chunk))){clearTimeout(timeout);resolve();}});
    });
    client=createClient({socket:{path:socket,tls:false}});client.on('error',()=>{});await client.connect();mocks.client=client;
  });
  afterEach(async()=>{vi.unstubAllEnvs();mocks.client=client;await client.flushDb();});
  afterAll(async()=>{await client?.quit();if(server){await new Promise<void>(resolve=>{server.once('exit',()=>resolve());server.kill('SIGTERM');});}if(directory)await rm(directory,{recursive:true,force:true});});
  const keys=(prefix:string,model:string)=>[`${prefix}:active`,`${prefix}:${model}:active`,`${prefix}:requests`,`${prefix}:tokens`,`${prefix}:${model}:requests`,`${prefix}:${model}:tokens`,`${prefix}:cooldown`,`${prefix}:capacity`,`${prefix}:completed`,`${prefix}:durations`];
  const acquire=(id:string,model:string,limit=4,subLimit=4,rpm=0,tpm=0,tokens=0)=>client.eval(ACQUIRE_PROVIDER_QUOTA_SCRIPT,{keys:keys('test:{account}',model),arguments:[id,String(limit),String(subLimit),String(rpm),String(tpm),'0','0',String(tokens)]});
  const mixedKeys=(model:string)=>[...keys('mixed:{account}',model),'mixed:epoch','mixed:accounts','mixed:metadata','mixed:waiters','mixed:binding-gate','mixed:binding',
    ...['llm','image','video','tts'].map(kind=>`mixed:{account}:kind:${kind}:active`)];
  const mixedAcquire=async(id:string,kind:'llm'|'tts',options:{account?:number;model?:number;revision?:number;kindLimit?:number}={})=>{
    await client.set('mixed:epoch','epoch',{NX:true});
    return client.eval(ACQUIRE_PROVIDER_QUOTA_SCRIPT,{keys:mixedKeys(kind),arguments:[id,String(options.account??6),String(options.model??6),'0','0','0','0','0','0','epoch','account',`${kind}-alias`,'','llm','binding',kind,String(options.kindLimit??(kind==='tts'?2:6)),String(options.revision??1)]});
  };
  const mixedRelease=(id:string,model:string)=>{
    const all=mixedKeys(model);
    return client.eval(RELEASE_PROVIDER_QUOTA_SCRIPT,{keys:[all[0]!,all[1]!,all[8]!,all[9]!,...all.slice(16)],arguments:[id,'1']});
  };
  const teacherHash=(teacher:string)=>createHash('sha256').update(teacher).digest('hex');
  const priorityKeys=(model:string)=>{
    const all=mixedKeys(model);all[13]='mixed:{account}:waiters';
    return [...all,'mixed:{account}:llm-core:active',`mixed:{account}:${model}:llm-core:active`,
      'mixed:{account}:waiter-metadata','mixed:{account}:waiter-arrival','mixed:{account}:active-teachers',
      'mixed:{account}:teacher-turn','mixed:{account}:dispatch-sequence'];
  };
  type PriorityOptions={ticket?:number;pagePriority?:number;account?:number;model?:number;revision?:number;kind?:'llm'|'image'|'tts';kindLimit?:number;reserve?:number;
    class?:'core'|'animation'|'other';modelId?:string;teacher?:string;rpm?:number;tpm?:number;modelRpm?:number;modelTpm?:number;tokens?:number};
  const priorityAcquire=async(id:string,options:PriorityOptions={},caller=client)=>{
    const kind=options.kind??'llm';const model=options.modelId??kind;
    await caller.set('mixed:epoch','epoch',{NX:true});
    return caller.eval(ACQUIRE_PROVIDER_QUOTA_SCRIPT,{keys:priorityKeys(model),arguments:[id,String(options.account??6),String(options.model??6),
      String(options.rpm??0),String(options.tpm??0),String(options.modelRpm??0),String(options.modelTpm??0),String(options.tokens??0),
      '0','epoch','account',`${kind}-alias`,'',kind,'binding',kind,String(options.kindLimit??6),String(options.revision??1),
      options.class??(kind==='llm'?'core':'other'),String(options.reserve??1),teacherHash(options.teacher??id),
      ...(options.ticket ? ['0','0','0','0','0','0',priorityKeys(model)[1]!,String(options.ticket),model,String(options.pagePriority ?? 2)] : [])]});
  };
  const priorityRelease=(id:string,model='llm')=>{
    const all=priorityKeys(model);
    return client.eval(RELEASE_PROVIDER_QUOTA_SCRIPT,{keys:[all[0]!,all[1]!,all[8]!,all[9]!,...all.slice(16,22),all[24]!,all[13]!,all[22]!,all[23]!,all[25]!,all[26]!],arguments:[id,'1']});
  };
  it('returns the next available model permit to the earliest runnable course', async () => {
    const opts = { account: 1, model: 1, reserve: 0 };
    expect(await priorityAcquire('executing', { ...opts, ticket: 2 })).toEqual([1, 0]);
    expect((await priorityAcquire('next-course', { ...opts, ticket: 3 }) as number[])[0]).toBe(0);
    expect((await priorityAcquire('returning-course', { ...opts, ticket: 1 }) as number[])[0]).toBe(0);
    await priorityRelease('executing');
    expect((await priorityAcquire('next-course', { ...opts, ticket: 3 }) as number[])[0]).toBe(0);
    expect(await priorityAcquire('returning-course', { ...opts, ticket: 1 })).toEqual([1, 0]);
  });
  it.each([1, 2])('rotates teachers with durable tickets while preserving per-teacher order at capacity %i', async limit => {
    const peer = client.duplicate();
    await peer.connect();
    const submit = (id: string, teacher: string, ticket: number, pagePriority = 2) =>
      priorityAcquire(id, { teacher, ticket, pagePriority, account: limit, model: limit, reserve: 0 }, teacher === 'a' ? client : peer);
    const waiting = [0, 250, expect.any(Number)];
    try {
      for (let i = 0; i < limit; i++) expect(await submit(`active-${i}`, 'a', 1)).toEqual([1, 0]);
      expect(await submit('later-a', 'a', 2)).toEqual(waiting);
      expect(await submit('ordinary-a', 'a', 1)).toEqual(waiting);
      expect(await submit('critical-a', 'a', 1, 0)).toEqual(waiting);
      expect(await submit('c', 'c', 4)).toEqual(waiting);
      expect(await submit('b', 'b', 3)).toEqual(waiting);
      await priorityRelease('active-0');
      expect(await submit('critical-a', 'a', 1, 0)).toEqual(waiting);
      expect(await submit('b', 'b', 3)).toEqual([1, 0]);
      await priorityRelease('b');
      expect(await submit('c', 'c', 4)).toEqual([1, 0]);
      await priorityRelease('c');
      expect(await submit('later-a', 'a', 2)).toEqual(waiting);
      expect(await submit('ordinary-a', 'a', 1)).toEqual(waiting);
      expect(await submit('critical-a', 'a', 1, 0)).toEqual([1, 0]);
      await priorityRelease('critical-a');
      expect(await submit('ordinary-a', 'a', 1)).toEqual([1, 0]);
      await priorityRelease('ordinary-a');
      expect(await submit('later-a', 'a', 2)).toEqual([1, 0]);
      await priorityRelease('later-a');
      if (limit === 2) await priorityRelease('active-1');
      expect(await client.zCard('mixed:{account}:active')).toBe(0);
      expect(await client.zCard('mixed:{account}:waiters')).toBe(0);
    } finally { await peer.quit(); }
  });
  it('admits twenty animation owners plus four core requests under a 24-slot account across independent callers', async () => {
    const peer = client.duplicate(); await peer.connect();
    const options = { account: 24, model: 24, kindLimit: 24, reserve: 4 };
    try {
      const animations = await Promise.all(Array.from({ length: 20 }, (_, index) =>
        priorityAcquire(`animation-${index}`, { ...options, class: 'animation', teacher: `teacher-${index}` }, index % 2 ? peer : client)));
      expect(animations).toEqual(Array.from({ length: 20 }, () => [1, 0]));
      expect(await priorityAcquire('animation-overflow', { ...options, class: 'animation' }, peer)).toEqual([0, 250, 20]);
      for (let index = 0; index < 4; index++) expect(await priorityAcquire(`core-${index}`, { ...options, teacher: `teacher-${index}` }, peer)).toEqual([1, 0]);
      expect(await client.zCard('mixed:{account}:active')).toBe(24);
      expect(await client.zCard('mixed:{account}:llm-core:active')).toBe(4);
      const before = await client.zRangeWithScores('mixed:{account}:active', 0, -1);
      expect(await priorityAcquire('core-overflow', options)).toEqual([0, 250, 24]);
      expect(await priorityAcquire('after-lowering', { ...options, account: 12, model: 12, kindLimit: 12, revision: 2 })).toEqual([0, 250, 24]);
      expect(await client.zRangeWithScores('mixed:{account}:active', 0, -1)).toEqual(before);
      await Promise.all([...Array.from({ length: 20 }, (_, index) => `animation-${index}`), ...Array.from({ length: 4 }, (_, index) => `core-${index}`)].map(id => priorityRelease(id)));
      expect(await client.zCard('mixed:{account}:active')).toBe(0);
    } finally { await peer.quit(); }
  });
  it('keeps a core slot despite two old unknown calls and animation saturation, without expiring either unknown',async()=>{
    for(const id of ['unknown-one','unknown-two'])for(const key of [priorityKeys('llm')[0]!,priorityKeys('llm')[1]!])await client.zAdd(key,{score:0,value:id});
    for(const id of ['animation-one','animation-two','animation-three'])expect(await priorityAcquire(id,{class:'animation'})).toEqual([1,0]);
    expect(await priorityAcquire('animation-four',{class:'animation'})).toEqual([0, 250, expect.any(Number)]);
    expect(await priorityAcquire('core-ready')).toEqual([1,0]);
    expect(await client.zCard('mixed:{account}:active')).toBe(6);
    expect(await client.zCard('mixed:{account}:llm-core:active')).toBe(1);
    expect(await client.zScore('mixed:{account}:active','unknown-one')).toBe(0);
    expect(await client.zScore('mixed:{account}:active','unknown-two')).toBe(0);
    expect(await client.pTTL('mixed:{account}:active')).toBe(-1);
    await priorityRelease('core-ready');
    expect(await priorityAcquire('animation-four',{class:'animation'})).toEqual([0, 250, expect.any(Number)]);
  });
  it('reserves model capacity independently and does not charge known core work to the animation subquota',async()=>{
    for(const id of ['animation-one','animation-two','animation-three'])expect(await priorityAcquire(id,{account:8,model:4,class:'animation'})).toEqual([1,0]);
    expect(await priorityAcquire('animation-four',{account:8,model:4,class:'animation'})).toEqual([0, 250, expect.any(Number)]);
    expect(await priorityAcquire('core-ready',{account:8,model:4})).toEqual([1,0]);
    await priorityRelease('animation-one');
    expect(await priorityAcquire('animation-four',{account:8,model:4,class:'animation'})).toEqual([1,0]);
    expect(await client.zCard('mixed:{account}:llm:active')).toBe(4);
    expect(await client.zCard('mixed:{account}:llm:llm-core:active')).toBe(1);
  });
  it('protects a shared account core slot from media while allowing explicit media-only pools to waive it',async()=>{
    for(const id of ['image-one','image-two','image-three'])expect(await priorityAcquire(id,{account:4,kind:'image'})).toEqual([1,0]);
    expect(await priorityAcquire('image-four',{account:4,kind:'image'})).toEqual([0, 250, expect.any(Number)]);
    expect(await priorityAcquire('core-ready',{account:4})).toEqual([1,0]);
    await priorityRelease('core-ready');
    expect(await priorityAcquire('image-four',{account:4,kind:'image',reserve:0})).toEqual([1,0]);
  });
  it('keeps a one-slot pool executable and never cancels in-flight work when limits are lowered',async()=>{
    expect(await priorityAcquire('single-animation',{account:1,model:1,class:'animation',reserve:3})).toEqual([1,0]);
    expect(await client.zCard('mixed:{account}:active')).toBe(1);await priorityRelease('single-animation');
    for(const id of ['one','two','three'])expect(await priorityAcquire(id,{account:6,revision:2,class:'animation'})).toEqual([1,0]);
    expect(await priorityAcquire('lowered',{account:2,model:2,revision:3})).toEqual([0, 250, expect.any(Number)]);
    expect(await client.zCard('mixed:{account}:active')).toBe(3);
    expect(await client.zCard('mixed:{account}:llm-core:active')).toBe(0);
    for(const id of ['one','two','three'])expect(await client.zScore('mixed:{account}:active',id)).not.toBeNull();
  });
  it('selects teachers with fewer shared in-flight calls across independent Redis callers',async()=>{
    const peer=client.duplicate();await peer.connect();
    try {
      expect(await priorityAcquire('a-one',{account:3,teacher:'teacher-a'})).toEqual([1,0]);
      expect(await priorityAcquire('a-two',{account:3,teacher:'teacher-a'})).toEqual([1,0]);
      expect(await priorityAcquire('d-one',{account:3,teacher:'teacher-d'},peer)).toEqual([1,0]);
      expect(await priorityAcquire('a-three',{account:3,teacher:'teacher-a'})).toEqual([0, 250, expect.any(Number)]);
      expect(await priorityAcquire('b-one',{account:3,teacher:'teacher-b'},peer)).toEqual([0, 250, expect.any(Number)]);
      expect(await priorityAcquire('c-one',{account:3,teacher:'teacher-c'})).toEqual([0, 250, expect.any(Number)]);
      await priorityRelease('d-one');
      expect(await priorityAcquire('a-three',{account:3,teacher:'teacher-a'})).toEqual([0, 250, expect.any(Number)]);
      expect(await priorityAcquire('b-one',{account:3,teacher:'teacher-b'},peer)).toEqual([1,0]);
      await priorityRelease('a-one');
      expect(await priorityAcquire('a-three',{account:3,teacher:'teacher-a'})).toEqual([0, 250, expect.any(Number)]);
      expect(await priorityAcquire('c-one',{account:3,teacher:'teacher-c'})).toEqual([1,0]);
      await priorityRelease('a-two');
      expect(await priorityAcquire('a-three',{account:3,teacher:'teacher-a'})).toEqual([1,0]);
      const stored=JSON.stringify(await client.hGetAll('mixed:{account}:active-teachers'))+JSON.stringify(await client.hGetAll('mixed:{account}:waiter-metadata'));
      expect(stored).not.toContain('teacher-a');expect(stored).not.toContain('teacher-b');
      expect(await client.hGet('mixed:{account}:active-teachers','a-three')).toBe(teacherHash('teacher-a'));
    } finally {await peer.quit();}
  });
  it('rotates continuously waiting teachers instead of allowing a fast caller to starve them',async()=>{
    const options={account:1,model:1,reserve:0};
    expect(await priorityAcquire('a-one',{...options,teacher:'a'})).toEqual([1,0]);
    for(const [id,teacher]of [['a-two','a'],['b-one','b'],['c-one','c']])expect(await priorityAcquire(id!,{...options,teacher})).toEqual([0, 250, expect.any(Number)]);
    await priorityRelease('a-one');
    expect(await priorityAcquire('a-two',{...options,teacher:'a'})).toEqual([0, 250, expect.any(Number)]);
    expect(await priorityAcquire('b-one',{...options,teacher:'b'})).toEqual([1,0]);
    expect(await priorityAcquire('b-two',{...options,teacher:'b'})).toEqual([0, 250, expect.any(Number)]);await priorityRelease('b-one');
    expect(await priorityAcquire('a-two',{...options,teacher:'a'})).toEqual([0, 250, expect.any(Number)]);
    expect(await priorityAcquire('c-one',{...options,teacher:'c'})).toEqual([1,0]);await priorityRelease('c-one');
    expect(await priorityAcquire('b-two',{...options,teacher:'b'})).toEqual([0, 250, expect.any(Number)]);
    expect(await priorityAcquire('a-two',{...options,teacher:'a'})).toEqual([1,0]);
  });
  it('skips waiters blocked by model, kind, and animation sublimits instead of blocking an eligible teacher',async()=>{
    expect(await priorityAcquire('model-full',{model:1,modelId:'limited'})).toEqual([1,0]);
    expect(await priorityAcquire('blocked-model',{model:1,modelId:'limited',teacher:'blocked'})).toEqual([0, 250, expect.any(Number)]);
    expect(await priorityAcquire('other-model',{modelId:'free',teacher:'free'})).toEqual([1,0]);
    await client.flushDb();
    expect(await priorityAcquire('image-full',{kind:'image',kindLimit:1})).toEqual([1,0]);
    expect(await priorityAcquire('blocked-image',{kind:'image',kindLimit:1,teacher:'blocked'})).toEqual([0, 250, expect.any(Number)]);
    expect(await priorityAcquire('core-ready',{teacher:'free'})).toEqual([1,0]);
    await client.flushDb();
    for(const id of ['animation-one','animation-two','animation-three'])expect(await priorityAcquire(id,{account:4,class:'animation'})).toEqual([1,0]);
    expect(await priorityAcquire('blocked-animation',{account:4,class:'animation',teacher:'blocked'})).toEqual([0, 250, expect.any(Number)]);
    expect(await priorityAcquire('core-ready',{account:4,teacher:'free'})).toEqual([1,0]);
  });
  it('skips a waiter blocked by model RPM or account TPM while preserving both budgets',async()=>{
    expect(await priorityAcquire('rate-used',{modelId:'limited',modelRpm:1})).toEqual([1,0]);await priorityRelease('rate-used','limited');
    expect(await priorityAcquire('blocked-rate',{modelId:'limited',modelRpm:1,teacher:'blocked'})).toEqual([0, 250, expect.any(Number)]);
    expect(await priorityAcquire('free-rate',{modelId:'free',teacher:'free'})).toEqual([1,0]);
    await client.flushDb();
    expect(await priorityAcquire('tokens-used',{tpm:50,tokens:40})).toEqual([1,0]);await priorityRelease('tokens-used');
    expect(await priorityAcquire('blocked-tokens',{tpm:50,tokens:20,teacher:'blocked'})).toEqual([0, 250, expect.any(Number)]);
    expect(await priorityAcquire('small-tokens',{tpm:50,tokens:5,teacher:'free'})).toEqual([1,0]);
    expect(await client.zCard('mixed:{account}:requests')).toBe(2);
    expect(Object.values(await client.hGetAll('mixed:{account}:tokens')).reduce((sum,value)=>sum+Number(value),0)).toBe(45);
  });
  it('reclaims only expired waiter metadata and lets legacy receipts release every new class index',async()=>{
    expect(await priorityAcquire('core')).toEqual([1,0]);
    const account='a'.repeat(64),model='b'.repeat(64),id='old-receipt-new-index';const prefix=`openpbl:provider-quota:v1:{${account}}`;
    for(const key of [`${prefix}:active`,`${prefix}:${model}:active`,`${prefix}:llm-core:active`,`${prefix}:${model}:llm-core:active`])await client.zAdd(key,{score:0,value:id});
    await client.hSet(`${prefix}:active-teachers`,id,teacherHash('teacher'));
    await releaseProviderQuotaReceipt({schemaVersion:1,account,model,leaseId:id});
    expect(await client.zCard(`${prefix}:llm-core:active`)).toBe(0);expect(await client.zCard(`${prefix}:${model}:llm-core:active`)).toBe(0);
    expect(await client.hLen(`${prefix}:active-teachers`)).toBe(0);
    await priorityAcquire('stale-waiter',{account:1,model:1,teacher:'gone'});
    await client.zAdd('mixed:{account}:waiters',{score:0,value:'stale-waiter'});
    expect(await priorityAcquire('new-waiter',{account:1,model:1,teacher:'new'})).toEqual([0, 250, expect.any(Number)]);
    expect(await client.hGet('mixed:{account}:waiter-metadata','stale-waiter')).toBeNull();
    expect(await client.zScore('mixed:{account}:waiter-arrival','stale-waiter')).toBeNull();
    expect(await client.zScore('mixed:{account}:active','core')).not.toBeNull();
  });
  it('bounds inactive teacher history without removing turns of active or waiting teachers',async()=>{
    expect(await priorityAcquire('active',{teacher:'active-teacher'})).toEqual([1,0]);
    await priorityAcquire('waiting',{account:1,model:1,teacher:'waiting-teacher'});
    await client.zAdd('mixed:{account}:teacher-turn',Array.from({length:1100},(_,index)=>({score:index+1,value:teacherHash(`historical-${index}`)})));
    await client.zAdd('mixed:{account}:teacher-turn',{score:1,value:teacherHash('waiting-teacher')});
    expect(await priorityAcquire('waiting',{account:6,model:6,teacher:'waiting-teacher'})).toEqual([1,0]);
    expect(await client.zCard('mixed:{account}:teacher-turn')).toBe(1024);
    expect(await client.zScore('mixed:{account}:teacher-turn',teacherHash('active-teacher'))).not.toBeNull();
    expect(await client.zScore('mixed:{account}:teacher-turn',teacherHash('waiting-teacher'))).not.toBeNull();
    await priorityRelease('active');await priorityRelease('waiting');
    expect(await client.zCard('mixed:{account}:teacher-turn')).toBe(0);
    expect(await client.exists('mixed:{account}:dispatch-sequence')).toBe(0);
  });
  it('removes all cancelled waiter metadata before any ledger attempt or provider purchase',async()=>{
    const {refreshGenerationScheduling}=await import('./scheduling-controller');
    const config=defaultGenerationSchedulingConfig();config.revision=41;
    config.providerQuotas=[{id:'two-slot-account',providerIds:['cancel-vendor'],kinds:['llm'],verified:true,concurrency:2,models:{}}];
    mocks.config=config;await refreshGenerationScheduling(true);
    const held=gate();let saved!:ProviderQuotaLeaseReceipt;let started=0;
    const request={kind:'llm' as const,providerId:'cancel-vendor',modelId:'model'};
    const running=Array.from({length:2},(_,index)=>withScheduledProviderCall({...request,key:`teacher-held-${index}`,onLease:receipt=>{saved=receipt;}},async()=>{started++;await held.promise;}));
    const abort=new AbortController();const onLease=vi.fn();const onSettled=vi.fn();const purchase=vi.fn(async()=>42);
    try {
      await vi.waitFor(()=>expect(started).toBe(2));
      const prefix=`openpbl:provider-quota:v1:{${saved.account}}`;
      const queued=withScheduledProviderCall({...request,key:'teacher-cancelled',signal:abort.signal,onLease,onSettled},purchase);
      const rejected=expect(queued).rejects.toThrow('cancel queued request');
      await vi.waitFor(async()=>expect(await client.zCard(`${prefix}:waiters`)).toBe(1));
      expect(await client.hLen(`${prefix}:waiter-metadata`)).toBe(1);
      const metadata=JSON.stringify(await client.hGetAll(`${prefix}:waiter-metadata`));
      expect(metadata).not.toContain('teacher-cancelled');
      abort.abort(new Error('cancel queued request'));await rejected;
      expect(await client.zCard(`${prefix}:waiters`)).toBe(0);
      expect(await client.hLen(`${prefix}:waiter-metadata`)).toBe(0);
      expect(await client.zCard(`${prefix}:waiter-arrival`)).toBe(0);
      expect(await client.zCard(`${prefix}:requests`)).toBe(2);
      expect(await client.zCard(`${prefix}:active`)).toBe(2);
      expect(onLease).not.toHaveBeenCalled();expect(onSettled).not.toHaveBeenCalled();expect(purchase).not.toHaveBeenCalled();
    } finally {abort.abort();held.release();await Promise.all(running);mocks.config=undefined;await refreshGenerationScheduling(true);}
  });
  it('does not reserve LLM capacity in an explicitly media-only account group',async()=>{
    const {refreshGenerationScheduling}=await import('./scheduling-controller');
    const config=defaultGenerationSchedulingConfig();config.revision=42;
    config.providerQuotas=[{id:'tts-only',providerIds:['tts-only-vendor'],kinds:['tts'],verified:true,concurrency:2,models:{}}];
    mocks.config=config;await refreshGenerationScheduling(true);
    const held=gate();let started=0;const work=Array.from({length:2},(_,index)=>withScheduledProviderCall({kind:'tts',providerId:'tts-only-vendor',modelId:'voice',key:`teacher-${index}`},async()=>{started++;await held.promise;}));
    try {await vi.waitFor(()=>expect(started).toBe(2));}
    finally {held.release();await Promise.all(work);mocks.config=undefined;await refreshGenerationScheduling(true);}
  });
  it('coordinates a shared total of six with independent LLM and TTS kind limits and model sublimits',async()=>{
    await Promise.all(['one','two','three','four'].map(id=>mixedAcquire(id,'llm')));
    const tts=await Promise.all(['tts-one','tts-two','tts-three'].map(id=>mixedAcquire(id,'tts')));
    expect(tts.filter(value=>Array.isArray(value)&&value[0]===1)).toHaveLength(2);
    expect(await client.zCard('mixed:{account}:active')).toBe(6);expect(await client.hGet('mixed:{account}:capacity','target')).toBe('6');
    await mixedRelease('one','llm');expect(await mixedAcquire('tts-extra','tts')).toEqual([0,250]);
    await mixedRelease('two','llm');expect(await mixedAcquire('model-limited','llm',{model:2})).toEqual([0,250]);
    expect(await mixedAcquire('llm-extra','llm')).toEqual([1,0]);
    expect(await client.zCard('mixed:{account}:kind:tts:active')).toBe(2);
  });
  it('does not let even a blocked TTS probe poison the real shared account target',async()=>{
    await Promise.all(Array.from({length:6},(_,i)=>mixedAcquire(`llm-${i}`,'llm')));
    expect(await mixedAcquire('tts-waiting','tts')).toEqual([0,250]);
    expect(await client.hGet('mixed:{account}:capacity','target')).toBe('6');
    expect(await client.zCard('mixed:{account}:active')).toBe(6);
  });
  it('resolves one consistent manual account baseline for real LLM and TTS wrappers while keeping their separate local limits',async()=>{
    const {refreshGenerationScheduling}=await import('./scheduling-controller');
    const config=defaultGenerationSchedulingConfig();config.revision=1;config.pools.llm={min:1,initial:6,max:6};mocks.config=config;
    await refreshGenerationScheduling(true);
    const held=gate();const started:string[]=[];let saved!:ProviderQuotaLeaseReceipt;
    const work=[...Array.from({length:4},(_,i)=>({kind:'llm' as const,id:`llm-${i}`})),...Array.from({length:2},(_,i)=>({kind:'tts' as const,id:`tts-${i}`}))]
      .map(({kind,id})=>withScheduledProviderCall({kind,providerId:kind,accountKey:'same-real-gateway-account',modelId:kind,onLease:value=>{saved=value;}},async()=>{
        started.push(id);await held.promise;
      }));
    try {
      await vi.waitFor(()=>expect(started).toHaveLength(6));
      expect(await client.zCard(`openpbl:provider-quota:v1:{${saved.account}}:active`)).toBe(6);
      expect(await client.hGet(`openpbl:provider-quota:v1:{${saved.account}}:capacity`,'target')).toBe('6');
      expect(await client.zCard(`openpbl:provider-quota:v1:{${saved.account}}:kind:tts:active`)).toBe(2);
    } finally {
      held.release();await Promise.all(work);mocks.config=undefined;await refreshGenerationScheduling(true);
    }
  });
  it('repairs only a proven old operator-six clamp while preserving unknown occupancy and legacy release compatibility',async()=>{
    const prefix='mixed:{account}';
    await client.hSet(`${prefix}:capacity`,{target:'2',reason:'operator-trial-concurrency-6',changedAt:'123'});
    await client.zAdd(`${prefix}:active`,{score:0,value:'legacy-unknown'});
    await client.zAdd(`${prefix}:llm:active`,{score:0,value:'legacy-unknown'});
    expect(await mixedAcquire('tts-one','tts')).toEqual([1,0]);
    expect(await mixedAcquire('tts-two','tts')).toEqual([0,250]); // Unclassified unknown conservatively consumes one TTS slot.
    expect(await client.hGet(`${prefix}:capacity`,'target')).toBe('6');expect(await client.zScore(`${prefix}:active`,'legacy-unknown')).toBe(0);
    await mixedRelease('legacy-unknown','llm');expect(await mixedAcquire('tts-two','tts')).toEqual([1,0]);
    // Even a v1 receipt without kind can release a classified new receipt.
    const account='a'.repeat(64),model='b'.repeat(64),leaseId='kind-release';
    for(const key of [`openpbl:provider-quota:v1:{${account}}:active`,`openpbl:provider-quota:v1:{${account}}:${model}:active`,`openpbl:provider-quota:v1:{${account}}:kind:tts:active`])await client.zAdd(key,{score:0,value:leaseId});
    await releaseProviderQuotaReceipt({schemaVersion:1,account,model,leaseId});
    expect(await client.zCard(`openpbl:provider-quota:v1:{${account}}:kind:tts:active`)).toBe(0);
  });
  it('preserves account backoff, cooldown and in-flight calls through all resource probes and newer configuration versions',async()=>{
    await Promise.all(['one','two','three','four'].map(id=>mixedAcquire(id,'llm')));
    const all=mixedKeys('llm');
    await client.eval(BACKOFF_PROVIDER_QUOTA_SCRIPT,{keys:all.slice(6,8),arguments:['30000','429','6']});
    expect(await mixedAcquire('tts-blocked','tts',{revision:2})).not.toEqual([1,0]);
    expect(await client.hGet(all[7]!,'target')).toBe('3');expect(await client.zCard(all[0]!)).toBe(4);
    await client.del(all[6]!);expect(await mixedAcquire('llm-still-full','llm',{revision:3,account:8})).toEqual([0,250]);
    expect(await client.hGet(all[7]!,'target')).toBe('3');
    await mixedRelease('one','llm');await mixedRelease('two','llm');
    expect(await mixedAcquire('tts-progress','tts',{revision:3,account:8})).toEqual([1,0]);
    expect(await client.zCard(all[0]!)).toBe(3);
  });
  it('fences stale config writers without letting them lower a newer account baseline',async()=>{
    expect(await mixedAcquire('new','llm',{revision:2})).toEqual([1,0]);
    expect(await mixedAcquire('stale','tts',{account:2,revision:1})).toEqual([-4,250]);
    expect(await client.hGet('mixed:{account}:capacity','target')).toBe('6');
  });
  it('follows deliberate newer baseline changes without cancelling in-flight permits',async()=>{
    expect(await mixedAcquire('old','llm',{account:4,revision:1})).toEqual([1,0]);
    expect(await mixedAcquire('new','tts',{account:6,revision:2})).toEqual([1,0]);
    expect(await client.hGet('mixed:{account}:capacity','target')).toBe('6');
    await mixedAcquire('lowered','llm',{account:1,revision:3});
    expect(await client.hGet('mixed:{account}:capacity','target')).toBe('1');
    expect(await client.zCard('mixed:{account}:active')).toBe(2);
  });
  it('does not let stale kind index entries hide unclassified unknown permits',async()=>{
    await client.zAdd('mixed:{account}:active',{score:0,value:'unknown'});
    await client.zAdd('mixed:{account}:kind:llm:active',{score:0,value:'already-released'});
    expect(await mixedAcquire('tts-one','tts')).toEqual([1,0]);
    expect(await mixedAcquire('tts-two','tts')).toEqual([0,250]);
    expect(await client.zScore('mixed:{account}:active','unknown')).toBe(0);
  });
  it('never treats an unexplained low legacy target or a safety reduction as a proven operator repair',async()=>{
    await client.hSet('mixed:{account}:capacity',{target:'2',reason:'provider-429-backoff'});
    await mixedAcquire('safe','llm');expect(await client.hGet('mixed:{account}:capacity','target')).toBe('2');
    await client.hSet('mixed:{account}:capacity',{target:'1',reason:'system-pressure'});
    await mixedAcquire('pressure','tts',{revision:2});expect(await client.hGet('mixed:{account}:capacity','target')).toBe('1');
  });
  it('keeps an unexplained legacy low target instead of inferring permission to restore six',async()=>{
    await client.hSet('mixed:{account}:capacity',{target:'2'});
    await mixedAcquire('one','llm');expect(await client.hGet('mixed:{account}:capacity','target')).toBe('2');
  });
  it('atomically coordinates Web/worker callers, all models and aliases in the same account',async()=>{
    const results=await Promise.all(Array.from({length:20},(_,i)=>acquire(`request-${i}`,i%2?'alias-model-b':'model-a')));
    expect(results.filter(result=>Array.isArray(result)&&Number(result[0])===1)).toHaveLength(4);
    expect(await client.zCard('test:{account}:active')).toBe(4);
  });
  it('enforces a model sublimit and sliding request/token budgets before acquiring either permit',async()=>{
    expect(await acquire('one','model-a',4,1,3,100,40)).toEqual([1,0]);
    expect(await acquire('two','model-a',4,1,3,100,40)).toEqual([0,250]);
    expect(await acquire('three','model-b',4,4,3,100,61)).toEqual([0,250]);
    expect(await client.zCard('test:{account}:active')).toBe(1);
    await client.eval(RELEASE_PROVIDER_QUOTA_SCRIPT,{keys:keys('test:{account}','model-a').slice(0,2),arguments:['one']});
    expect(await acquire('four','model-a',4,1,1,100,40)).toEqual([0,250]);
    expect(await client.zCard('test:{account}:active')).toBe(0);
  });
  it('backs off only the throttled account and halves new dispatch without cancelling active calls',async()=>{
    await acquire('one','model',4,4);
    const accountKeys=keys('test:{account}','model');
    await client.eval(BACKOFF_PROVIDER_QUOTA_SCRIPT,{keys:accountKeys.slice(6,8),arguments:['30000','429','4']});
    expect(await client.hGet(accountKeys[7]!,'target')).toBe('2');
    const denied=await acquire('two','model');expect(Array.isArray(denied)&&Number(denied[0])).toBe(0);
    expect(await client.zCard(accountKeys[0]!)).toBe(1);
    const separate=keys('test:{other-account}','model');
    expect(await client.eval(ACQUIRE_PROVIDER_QUOTA_SCRIPT,{keys:separate,arguments:['separate','4','4','0','0','0','0','0','0']})).toEqual([1,0]);
  });
  it('uses verified health, completed samples and real backlog for additive increase and rolls back a throughput regression',async()=>{
    const accountKeys=keys('test:{account}','model');const now=Date.now();
    await client.hSet(accountKeys[7]!,{target:'2',healthySince:String(now-70000),changedAt:String(now-70000),backloggedAt:String(now)});
    for(let i=0;i<3;i++){await client.zAdd(accountKeys[8]!,{score:now-1000,value:`done-${i}`});await client.hSet(accountKeys[9]!,`done-${i}`,'100');}
    expect(await client.eval(ACQUIRE_PROVIDER_QUOTA_SCRIPT,{keys:accountKeys,arguments:['verified','4','4','0','0','0','0','0','1']})).toEqual([1,0]);
    expect(await client.hGet(accountKeys[7]!,'target')).toBe('3');
    await client.hSet(accountKeys[7]!,{probeAt:String(now-70000),probeCompleted:'5',probeService:'100',probePrevious:'2'});
    for(let i=0;i<3;i++)await client.hSet(accountKeys[9]!,`done-${i}`,'300');
    await client.eval(ACQUIRE_PROVIDER_QUOTA_SCRIPT,{keys:accountKeys,arguments:['regression','4','4','0','0','0','0','0','1']});
    expect(await client.hGet(accountKeys[7]!,'target')).toBe('2');expect(await client.hGet(accountKeys[7]!,'reason')).toBe('throughput-regressed');
  });
  it('fences dispatch when the Redis epoch disappears instead of treating empty state as capacity',async()=>{
    const accountKeys=[...keys('test:{account}','model'),'test:epoch'];await client.set('test:epoch','durable');
    const args=['first','4','4','0','0','0','0','0','0','durable'];
    expect(await client.eval(ACQUIRE_PROVIDER_QUOTA_SCRIPT,{keys:accountKeys,arguments:args})).toEqual([1,0]);
    await client.del('test:epoch');args[0]='second';
    expect(await client.eval(ACQUIRE_PROVIDER_QUOTA_SCRIPT,{keys:accountKeys,arguments:args})).toEqual([-1,0]);
    expect(await client.zCard(accountKeys[0]!)).toBe(1);
  });
  it('does not recycle unknown paid requests just because their worker disappeared',async()=>{
    await acquire('unknown','model',1,1);
    await client.zAdd('test:{account}:active',{score:0,value:'unknown'});
    expect(await acquire('new','different-model',1,1)).toEqual([0,250]);
    expect(await client.pTTL('test:{account}:active')).toBe(-1);
  });
  it('allows twenty fair callers to make progress under the shared four-slot cap',async()=>{
    let active=0;let peak=0;const finished:number[]=[];
    await Promise.all(Array.from({length:20},(_,i)=>withScheduledProviderCall({kind:'llm',providerId:'same-vendor',accountKey:'real-shared-account',modelId:'model',key:`teacher-${i}`},async()=>{
      active++;peak=Math.max(peak,active);await new Promise(resolve=>setTimeout(resolve,2));active--;finished.push(i);
    })));
    expect(finished).toHaveLength(20);expect(peak).toBe(4);
  });
  it.each([1, 2])('hands %i released permits past a full model to runnable teachers without polling', async count => {
    vi.stubEnv('COURSE_GENERATION_PROVIDER_SHORT_WINDOWS', JSON.stringify([
      { kind: 'llm', modelId: 'busy', windowMs: 1_000, maxInFlight: 1 },
    ]));
    const holdBusy = gate(), holdOther = gate(), holdReady = gate();
    const signal = new AbortController();
    const request = { kind: 'llm', providerId: 'handoff', maxConcurrency: count + 1, signal: signal.signal } as const;
    let account!: string;
    const held = withScheduledProviderCall({ ...request, modelId: 'busy', key: 'a',
      onLease: receipt => { account = receipt.account; } }, () => holdBusy.promise);
    const jobs = [held, ...Array.from({ length: count }, (_, i) =>
      withScheduledProviderCall({ ...request, modelId: 'other', key: `b${i}` }, () => holdOther.promise))];
    const blocked = vi.fn(async () => {}), ready = vi.fn(() => holdReady.promise);
    try {
      await vi.waitFor(async () => expect(await client.zCard(`openpbl:provider-quota:v1:{${account}}:active`)).toBe(count + 1));
      // Pause all fallback timers. Each awaited ping advances the real Redis
      // socket, so only a targeted release / handoff can start the next job.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const waiters = `openpbl:provider-quota:v1:{${account}}:waiters`;
      const until = async (condition: () => Promise<boolean>) => {
        for (let i = 0; i < 100; i++) {
          await client.ping();
          if (await condition()) return;
        }
        throw new Error('Expected a provider handoff without polling');
      };
      for (let i = 0; i < count; i++) jobs.push(withScheduledProviderCall({ ...request, modelId: 'busy', key: `c${i}` }, blocked));
      await until(async () => await client.zCard(waiters) === count);
      for (let i = 0; i < count; i++) jobs.push(withScheduledProviderCall({ ...request, modelId: 'ready', key: `d${i}` }, ready));
      await until(async () => await client.zCard(waiters) === count * 2);
      holdOther.release();
      await until(async () => ready.mock.calls.length === count);
      expect(ready).toHaveBeenCalledTimes(count);
      expect(blocked).not.toHaveBeenCalled();
      holdReady.release();
      holdBusy.release();
      await until(async () => blocked.mock.calls.length === count);
      await Promise.all(jobs);
      expect(blocked).toHaveBeenCalledTimes(count);
      expect(await client.zCard(waiters)).toBe(0);
    } finally {
      signal.abort();
      holdBusy.release(); holdOther.release(); holdReady.release();
      await Promise.allSettled(jobs);
      vi.useRealTimers();
    }
  });
  it('carries teacher ownership through the local queue and Redis for ticketed courses and cancellation', async () => {
    const { generationCapacitySnapshot } = await import('./scheduling-controller');
    const gates = Array.from({ length: generationCapacitySnapshot().pools.llm.limit }, gate);
    const started: string[] = [], owners: Array<string | null> = [];
    const submit = (teacherId: string, ticket: number, hold?: Promise<void>, signal?: AbortSignal) => {
      const courseId = `course-${ticket}`;
      return runWithCourseGenerationLlmContext(() => runWithGenerationExecution({
        jobId: courseId, executionId: courseId, courseId, queueTicketId: ticket,
      }, () => withScheduledProviderCall({
        kind: 'llm', providerId: 'isolated-ticketed', modelId: 'model', signal,
        onLease: async receipt => {
          owners.push(await client.hGet(`openpbl:provider-quota:v1:{${receipt.account}}:active-teachers`, receipt.leaseId));
        },
      }, async () => { started.push(teacherId); await hold; })), { teacherId, courseId });
    };
    const tasks = gates.map(slot => submit('a', 1, slot.promise));
    try {
      await vi.waitFor(() => expect(started).toHaveLength(gates.length));
      const cancel = new AbortController();
      const cancelled = submit('cancelled', 2, undefined, cancel.signal);
      tasks.push(submit('a', 3), submit('c', 5), submit('b', 4));
      await vi.waitFor(() => expect(generationCapacitySnapshot().pools.llm.queued).toBe(4));
      cancel.abort(new Error('cancelled while waiting'));
      await expect(cancelled).rejects.toThrow('cancelled while waiting');
      gates[0]!.release();
      await vi.waitFor(() => expect(started.slice(gates.length)).toEqual(['b', 'c', 'a']));
      expect(owners).toEqual(started.map(teacherHash));
    } finally { gates.forEach(slot => slot.release()); await Promise.all(tasks); }
    expect(generationCapacitySnapshot().pools.llm).toMatchObject({ active: 0, queued: 0 });
  });
  it('spaces speech starts across aliases sharing the same model and account', async () => {
    vi.stubEnv('COURSE_GENERATION_PROVIDER_SHORT_WINDOWS', JSON.stringify([
      { kind: 'tts', modelId: 'paced-voice', windowMs: 400, requests: 2 },
    ]));
    let received!: ProviderQuotaLeaseReceipt;
    await Promise.all(['first', 'second', 'third'].map(alias => withScheduledProviderCall({
      kind: 'tts', providerId: alias, accountKey: 'shared-voice-account', modelId: 'paced-voice', key: alias,
      onLease: receipt => { received = receipt; },
    }, async () => alias)));
    const starts = await client.zRangeWithScores(
      `openpbl:provider-quota:v1:{${received.account}}:${received.model}:requests`, 0, -1);
    expect(starts).toHaveLength(3);
    expect(starts[1]!.score - starts[0]!.score).toBeGreaterThanOrEqual(200);
    expect(starts[2]!.score - starts[1]!.score).toBeGreaterThanOrEqual(200);
  });
  it('settles host estimates from the paid response without changing the minute reservation', async () => {
    vi.stubEnv('COURSE_GENERATION_PROVIDER_SHORT_WINDOWS', JSON.stringify([
      { kind: 'llm', modelId: 'paced-model', windowMs: 6000, tokens: 100, outputTokensPerSecond: 2 },
    ]));
    let receipt!: ProviderQuotaLeaseReceipt;
    await withScheduledProviderCall({ kind: 'llm', providerId: 'paced', modelId: 'paced-model', estimatedTokens: 900,
      pacingInputTokens: 60, onLease: value => { receipt = value; } }, async () => {
      recordCurrentProviderUsage({ inputTokens: 47, outputTokens: 16 });
    });
    const prefix = `openpbl:provider-quota:v1:{${receipt.account}}:${receipt.model}`;
    expect(await client.hGet(`${prefix}:tokens`, receipt.leaseId)).toBe('900');
    expect(await client.hGet(`${prefix}:short-input`, receipt.leaseId)).toBe('47');
    expect(await client.hGet(`${prefix}:short-output`, receipt.leaseId)).toBe('16');
    const pending = vi.fn(async () => 'paced');
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), 80);
    try {
      const blocked = withScheduledProviderCall({ kind: 'llm', providerId: 'paced', modelId: 'paced-model',
        pacingInputTokens: 30, signal: abort.signal }, pending);
      void blocked.catch(() => undefined);
      await expect(withScheduledProviderCall({ kind: 'llm', providerId: 'paced', modelId: 'other-model' },
        async () => 'different model')).resolves.toBe('different model');
      await expect(blocked).rejects.toMatchObject({ name: 'AbortError' });
    } finally { clearTimeout(timer); }
    expect(pending).not.toHaveBeenCalled();
  });
  it.each(['long-stream', 'release-alias'])('shares live stream slots across configured names of the same wire model (%s)', async modelId => {
    vi.stubEnv('COURSE_GENERATION_PROVIDER_SHORT_WINDOWS', JSON.stringify([
      { kind: 'llm', modelId: 'long-stream', windowMs: 1000, maxInFlight: 1 },
    ]));
    const request = { kind: 'llm', providerId: 'paced', modelId: 'long-stream' } as const;
    const started = gate(), finish = gate();
    const first = withScheduledProviderCall(request, async () => { started.release(); await finish.promise; });
    await started.promise;
    const submit = vi.fn(async () => 'second');
    const second = withScheduledProviderCall({ ...request, modelId, wireModelId: 'long-stream' }, submit);
    try {
      await expect(withScheduledProviderCall({ ...request, modelId: 'independent' }, async () => 1)).resolves.toBe(1);
      expect(submit).not.toHaveBeenCalled();
    } finally { finish.release(); await first; }
    await expect(second).resolves.toBe('second');
  });

  it('lets an oversized estimate start on a drained model without truncating the request', async () => {
    vi.stubEnv('COURSE_GENERATION_PROVIDER_SHORT_WINDOWS', JSON.stringify([
      { kind: 'llm', modelId: 'large-input', windowMs: 1000, tokens: 100, outputTokensPerSecond: 2 },
    ]));
    await expect(withScheduledProviderCall({ kind: 'llm', providerId: 'paced', modelId: 'large-input',
      pacingInputTokens: 200 }, async () => 'complete response')).resolves.toBe('complete response');
  });
  it('drains toward an oversized waiter despite continuous small arrivals and an orphaned admission', async () => {
    vi.stubEnv('COURSE_GENERATION_PROVIDER_SHORT_WINDOWS', JSON.stringify([
      { kind: 'llm', modelId: 'large-input', windowMs: 700, tokens: 100, outputTokensPerSecond: 2 },
    ]));
    const request = { kind: 'llm', providerId: 'paced', modelId: 'large-input', pacingInputTokens: 12 } as const;
    const finishOrdinary = gate(), finishLarge = gate();
    const ordinaryStarted = gate(), largeStarted = vi.fn();
    let receipt!: ProviderQuotaLeaseReceipt;
    const first = withScheduledProviderCall({ ...request, key: 'ordinary', onLease: value => { receipt = value; } },
      async () => { ordinaryStarted.release(); await finishOrdinary.promise; });
    await ordinaryStarted.promise;
    const account = `openpbl:provider-quota:v1:{${receipt.account}}`;
    const active = `${account}:${receipt.model}:active`;
    for (const key of [`${account}:active`, active]) await client.zAdd(key, { value: 'old-orphan', score: 0 });
    const large = withScheduledProviderCall({ ...request, key: 'large', pacingInputTokens: 250 },
      async () => { largeStarted(); await finishLarge.promise; });
    void large.catch(() => {});
    const finish = new AbortController();
    const smallWork = vi.fn(async () => 'small');
    let small: Promise<string> | undefined;
    try {
      await vi.waitFor(async () => expect(await client.zCard(`${account}:waiters`)).toBe(1));
      small = withScheduledProviderCall({ ...request, key: 'ordinary', signal: finish.signal }, smallWork);
      void small.catch(() => {});
      await vi.waitFor(async () => expect(await client.zCard(`${account}:waiters`)).toBe(2));
      expect(smallWork).not.toHaveBeenCalled();
      finishOrdinary.release();
      await vi.waitFor(() => expect(largeStarted).toHaveBeenCalledOnce(), { timeout: 2500 });
      expect(smallWork).not.toHaveBeenCalled();
      expect(await client.zScore(active, 'old-orphan')).toBe(0);
      expect(await client.zCard(active)).toBe(2);
      finishLarge.release();
      await expect(small).resolves.toBe('small');
    } finally {
      finishOrdinary.release(); finishLarge.release(); finish.abort();
      await Promise.allSettled([first, large, small]);
    }
  });
  it('reclaims an expired pre-dispatch reservation and fences its delayed caller before any provider work', async () => {
    const resolvingLease = gate(), suspended = gate();
    let receipt!: ProviderQuotaLeaseReceipt;
    const provider = vi.fn(async () => undefined);
    const settled = vi.fn();
    const waiting = withScheduledProviderCall({ kind: 'llm', providerId: 'pending', onSettled: settled,
      onLease: async value => { receipt = value; suspended.release(); await resolvingLease.promise; } }, provider);
    void waiting.catch(() => {});
    await suspended.promise;
    const account = `openpbl:provider-quota:v1:{${receipt.account}}`;
    try {
      const local = `${account}:local-work`;
      const work = JSON.parse((await client.hGet(local, receipt.leaseId))!);
      await client.hSet(local, receipt.leaseId, JSON.stringify({ ...work, expiresAt: 0 }));
      await expect(readUnownedProviderQuotaAdmissions()).resolves.toEqual([]);
      expect(await client.zCard(`${account}:active`)).toBe(0);
      expect(await client.zCard(`${account}:${receipt.model}:active`)).toBe(0);
      expect(await client.zCard(`${account}:kind:llm:active`)).toBe(0);
      expect(await client.zCard(`${account}:requests`)).toBe(0);
      expect(await client.hLen(`${account}:${receipt.model}:tokens`)).toBe(0);
      resolvingLease.release();
      await expect(waiting).rejects.toMatchObject({
        code: 'PROVIDER_QUOTA_UNAVAILABLE', message: expect.stringContaining('发送前许可已失效'),
      });
      expect(provider).not.toHaveBeenCalled();
      expect(settled).toHaveBeenCalledWith(receipt, 'not-sent');
    } finally { resolvingLease.release(); await Promise.allSettled([waiting]); }
  });
  it('cleans expired queue metadata without buying an attempt or interrupting a live admitted request', async () => {
    vi.stubEnv('COURSE_GENERATION_PROVIDER_ADMISSION_TIMEOUT_MS', '650');
    const request = { kind: 'llm', providerId: 'queue-timeout', maxConcurrency: 1 } as const;
    const release = gate(), started = gate();
    let receipt!: ProviderQuotaLeaseReceipt;
    const first = withScheduledProviderCall({ ...request, onLease: value => { receipt = value; } },
      async () => { started.release(); await release.promise; return 'completed'; });
    await started.promise;
    const onLease = vi.fn(), startProvider = vi.fn(async () => undefined);
    try {
      await expect(withScheduledProviderCall({ ...request, onLease }, startProvider))
        .rejects.toMatchObject({ code: 'PROVIDER_ADMISSION_TIMEOUT' });
      expect(onLease).not.toHaveBeenCalled();
      expect(startProvider).not.toHaveBeenCalled();
      const account = `openpbl:provider-quota:v1:{${receipt.account}}`;
      expect(await client.zCard(`${account}:waiters`)).toBe(0);
      expect(await client.hLen(`${account}:waiter-metadata`)).toBe(0);
      expect(await client.zCard(`${account}:active`)).toBe(1);
      release.release();
      await expect(first).resolves.toBe('completed');
    } finally { release.release(); await Promise.allSettled([first]); }
  });
  it('does not claim the same account/model twice when wrappers and transport are nested',async()=>{
    const request={kind:'llm',providerId:'vendor',accountKey:'actual-account',modelId:'model'} as const;
    await withScheduledProviderCall(request,()=>withScheduledProviderCall(request,async()=>{
      const activeKeys=await client.keys('openpbl:provider-quota:v1:*:active');
      const counts=await Promise.all(activeKeys.map(key=>client.zCard(key)));
      // Account, model, kind and both core indexes describe the same permit.
      expect(counts).toEqual([1,1,1,1,1]);
    }));
  });
  it('retains unknown results for explicit ledger-backed recovery and safely releases complete responses',async()=>{
    let receipt!:ProviderQuotaLeaseReceipt;const settled=vi.fn();
    await expect(withScheduledProviderCall({kind:'llm',providerId:'unknown',modelId:'model',onLease:value=>{receipt=value;},onSettled:settled},async()=>{throw Object.assign(new Error('stream lost'),{code:'LLM_STREAM_TRUNCATED'});})).rejects.toThrow('stream lost');
    expect(settled).toHaveBeenCalledWith(receipt,'unknown');
    expect(await client.zCard(`openpbl:provider-quota:v1:{${receipt.account}}:active`)).toBe(1);
    await releaseProviderQuotaReceipt(receipt);
    expect(await client.zCard(`openpbl:provider-quota:v1:{${receipt.account}}:active`)).toBe(0);
    const operation=vi.fn(async()=>42);mocks.client=null;
    await expect(withScheduledProviderCall({kind:'llm',providerId:'outage'},operation)).rejects.toMatchObject({
      code:'PROVIDER_QUOTA_UNAVAILABLE',message:expect.stringContaining('连接额度服务'),
    });
    expect(operation).not.toHaveBeenCalled();
  });
  it('reconciles an acknowledged lost permit before retrying an unsent durable page', async () => {
    const acquireIds: string[] = [];
    const released: string[] = [];
    mocks.client = { eval: async (script: string, options: { arguments: string[] }) => {
      if (script === ACQUIRE_PROVIDER_QUOTA_SCRIPT) {
        acquireIds.push(options.arguments[0]);
        if (acquireIds.length === 1) throw Object.assign(new Error('response lost'), { code: 'REDIS_COMMAND_TIMEOUT' });
        expect(released).toContain(acquireIds[0]);
        return [1, 0];
      }
      if (script.endsWith(RELEASE_PROVIDER_QUOTA_SCRIPT)) released.push(options.arguments[0]);
      return 1;
    } };
    const operation = vi.fn(async () => 42);
    const settled = vi.fn();
    await expect(withScheduledProviderCall({ providerId: 'requeue', kind: 'llm', durableLedger: 'postgres', onSettled: settled }, operation)).resolves.toBe(42);
    expect(new Set(acquireIds).size).toBe(2);
    expect(operation).toHaveBeenCalledOnce();
    expect(settled.mock.calls.map(([, outcome]) => outcome)).toEqual(['not-sent', 'response']);
  });
  it('records the failed admission operation and public error code before any provider dispatch', async () => {
    const failure = Object.assign(new Error('internal endpoint details'), { code: 'REDIS_COMMAND_TIMEOUT' });
    mocks.client = { eval: async (script: string) => {
      if (script === ACQUIRE_PROVIDER_QUOTA_SCRIPT) throw failure;
      return 1;
    } };
    const provider = vi.fn();
    const settled = vi.fn();
    await expect(withScheduledProviderCall({ kind: 'llm', providerId: 'admission-timeout', onSettled: settled }, provider))
      .rejects.toMatchObject({ code: 'PROVIDER_QUOTA_UNAVAILABLE', cause: failure,
        message: '共享供应商额度暂不可用，尚未发送新的生成请求（领取派发名额，REDIS_COMMAND_TIMEOUT）' });
    expect(provider).not.toHaveBeenCalled();
    expect(settled).toHaveBeenCalledWith(expect.objectContaining({ kind: 'llm' }), 'not-sent');
  });
  it('drains cancelled durable calls whose transport or post-response work never exits on its own', async () => {
    const controller = new AbortController();
    const stalledTransport = gate(), afterPublication = gate();
    const enteredTransport = gate(), publishedResult = gate(), latePublisherExited = gate();
    const settleStalled = vi.fn(), settlePublished = vi.fn();
    const startLateTransport = vi.fn(async () => {});
    const reason = new DOMException('Course archived', 'AbortError');
    let lateTransportError: unknown;
    let stalledReceipt!: ProviderQuotaLeaseReceipt, publishedReceipt!: ProviderQuotaLeaseReceipt;
    const request = { kind: 'tts', durableLedger: 'postgres', signal: controller.signal } as const;
    const first = withScheduledProviderCall({ ...request, providerId: 'stalled-response', onSettled: settleStalled,
      onLease: value => { stalledReceipt = value; }, wasProviderInvoked: () => false }, async () => {
      enteredTransport.release();
      await stalledTransport.promise;
      await withScheduledProviderCall({ kind: 'tts', providerId: 'stalled-response' }, startLateTransport)
        .catch(error => { lateTransportError = error; });
      await publishCurrentProviderResult();
      latePublisherExited.release();
    });
    const second = withScheduledProviderCall({ ...request, providerId: 'stalled-download', onSettled: settlePublished,
      onLease: value => { publishedReceipt = value; } }, async () => {
      await publishCurrentProviderResult();
      publishedResult.release();
      await afterPublication.promise;
    });
    const stopped = Promise.allSettled([first, second]);
    const prefix = ({ account }: ProviderQuotaLeaseReceipt) => `openpbl:provider-quota:v1:{${account}}`;
    try {
      await Promise.all([enteredTransport.promise, publishedResult.promise]);
      expect(await client.hExists(`${prefix(stalledReceipt)}:local-work`, stalledReceipt.leaseId)).toBe(1);
      expect(await client.zCard(`${prefix(publishedReceipt)}:active`)).toBe(0);
      const started = performance.now();
      controller.abort(reason);
      expect(await stopped).toEqual([{ status: 'rejected', reason }, { status: 'rejected', reason }]);
      expect(performance.now() - started).toBeGreaterThanOrEqual(4_900);
      expect(settleStalled).toHaveBeenCalledExactlyOnceWith(stalledReceipt, 'unknown');
      expect(settlePublished).toHaveBeenCalledExactlyOnceWith(publishedReceipt, 'response');
      expect(await client.zCard(`${prefix(stalledReceipt)}:active`)).toBe(1);
      await expect(readUnownedProviderQuotaAdmissions()).resolves.toEqual([{ account: stalledReceipt.account, leaseId: stalledReceipt.leaseId }]);
    } finally {
      controller.abort(reason);
      stalledTransport.release();
      afterPublication.release();
      await stopped;
    }
    await latePublisherExited.promise;
    expect(startLateTransport).not.toHaveBeenCalled();
    expect(lateTransportError).toBe(reason);
    expect(settleStalled).toHaveBeenCalledOnce();
  }, 12_000);
  it.each([408, 502, 504])('retains durable concurrent occupancy after uncertain HTTP %s', async status => {
    const failure = Object.assign(new Error('The gateway did not confirm provider completion'), { statusCode: status });
    const settled = vi.fn();
    let receipt!: ProviderQuotaLeaseReceipt;
    await expect(withScheduledProviderCall({ kind: 'llm', providerId: 'gateway-timeout', durableLedger: 'postgres',
      onLease: value => { receipt = value; }, onSettled: settled }, async () => { throw failure; })).rejects.toBe(failure);
    expect(settled).toHaveBeenCalledExactlyOnceWith(receipt, 'unknown');
    expect(await client.zCard(`openpbl:provider-quota:v1:{${receipt.account}}:active`)).toBe(1);
  });
  it('keeps an affirmative provider finish observed during cancellation', async () => {
    const signal = new AbortController();
    const failure = Object.assign(new Error('Provider finish already observed'), { statusCode: 504, providerExecutionFinished: true });
    const settled = vi.fn();
    let receipt!: ProviderQuotaLeaseReceipt;
    await expect(withScheduledProviderCall({ kind: 'llm', providerId: 'confirmed-finish', durableLedger: 'postgres',
      onLease: value => { receipt = value; }, onSettled: settled, signal: signal.signal }, async () => {
      signal.abort();
      throw failure;
    })).rejects.toBe(failure);
    expect(settled).toHaveBeenCalledExactlyOnceWith(receipt, 'rejected');
    expect(await client.zCard(`openpbl:provider-quota:v1:{${receipt.account}}:active`)).toBe(0);
  });
  it('guards operator release by the exact epoch and active binding, without touching a newer request',async()=>{
    let receipt!:ProviderQuotaLeaseReceipt;
    await expect(withScheduledProviderCall({kind:'tts',providerId:'orphan-repair',modelId:'model',onLease:value=>{receipt=value;}},async()=>{
      throw new Error('unknown paid result');
    })).rejects.toThrow('unknown paid result');
    const prefix=`openpbl:provider-quota:v1:{${receipt.account}}`;
    const newer='a-newer-running-request';
    for(const key of [`${prefix}:active`,`${prefix}:${receipt.model}:active`,`${prefix}:kind:tts:active`])await client.zAdd(key,{score:Date.now(),value:newer});
    const bindingFingerprint=(await client.get('openpbl:provider-quota:v1:binding-version'))!;
    await expect(releaseProviderQuotaReceipt(receipt,{epoch:'wrong',bindingFingerprint})).rejects.toThrow('authority changed');
    expect(await client.zCard(`${prefix}:active`)).toBe(2);
    await client.set('openpbl:provider-quota:v1:binding-migration','moving');
    await expect(releaseProviderQuotaReceipt(receipt,{epoch:'fixture-epoch',bindingFingerprint})).rejects.toThrow('authority changed');
    await client.del('openpbl:provider-quota:v1:binding-migration');
    await releaseProviderQuotaReceipt(receipt,{epoch:'fixture-epoch',bindingFingerprint});
    await releaseProviderQuotaReceipt(receipt,{epoch:'fixture-epoch',bindingFingerprint});
    expect(await client.zRange(`${prefix}:active`,0,-1)).toEqual([newer]);
    expect(await client.zRange(`${prefix}:kind:tts:active`,0,-1)).toEqual([newer]);
  });
  it('reports real shared unknown permits to administrators and settles the DB callback before releasing',async()=>{
    let captured!:ProviderQuotaLeaseReceipt;
    await expect(withScheduledProviderCall({kind:'llm',providerId:'observable',modelId:'model',onLease:receipt=>{captured=receipt;}},async()=>{throw new Error('unknown');})).rejects.toThrow('unknown');
    expect(await readSharedProviderQuotaSnapshots()).toEqual([expect.objectContaining({providerId:'observable',active:1,queued:0,target:4})]);
    await releaseProviderQuotaReceipt(captured);
    await withScheduledProviderCall({kind:'llm',providerId:'observable',modelId:'model',onLease:receipt=>{captured=receipt;},onSettled:async(receipt,outcome)=>{
      expect(outcome).toBe('response');expect(await client.zCard(`openpbl:provider-quota:v1:{${receipt.account}}:active`)).toBe(1);
    }},async()=>42);
    expect((await readSharedProviderQuotaSnapshots())[0]?.active).toBe(0);
  });
  it('releases an explicitly finished provider call even if its output quality failed',async()=>{
    let saved!:ProviderQuotaLeaseReceipt;const settled=vi.fn();
    await expect(withScheduledProviderCall({kind:'llm',providerId:'finished',modelId:'model',onLease:value=>{saved=value;},onSettled:settled,outcomeIsKnown:()=>false},async()=>{
      throw Object.assign(new Error('output reached finite length'),{providerExecutionFinished:true});
    })).rejects.toThrow('finite length');
    expect(settled).toHaveBeenCalledWith(saved,'rejected');expect(await client.zCard(`openpbl:provider-quota:v1:{${saved.account}}:active`)).toBe(0);
  });
  it('releases a published immutable provider result before its download while preserving the pending output',async()=>{
    const download=gate();let downloading=false;const settled=vi.fn();
    const first=withScheduledProviderCall({kind:'video',providerId:'published',modelId:'model',onSettled:settled},async()=>{
      // This stands for the already awaited durable provider-result write.
      await publishCurrentProviderResult();downloading=true;await download.promise;return 'saved-bytes';
    });
    await vi.waitFor(()=>expect(downloading).toBe(true));
    expect((await readSharedProviderQuotaSnapshots()).find(row=>row.providerId==='published')?.active).toBe(0);
    await expect(withScheduledProviderCall({kind:'video',providerId:'published',modelId:'model'},async()=>42)).resolves.toBe(42);
    expect(settled).toHaveBeenCalledWith(expect.anything(),'response');download.release();await expect(first).resolves.toBe('saved-bytes');
  });
  it('retains a durable permit when terminal ledger persistence failed rather than recreating stale reserved capacity on bootstrap',async()=>{
    const diagnostics=vi.spyOn(console,'error').mockImplementation(()=>{});let saved!:ProviderQuotaLeaseReceipt;
    try {
      await expect(withScheduledProviderCall({kind:'llm',providerId:'settlement-failed',modelId:'model',durableLedger:'postgres',
        onLease:value=>{saved=value;},onSettled:async()=>{throw new Error('terminal CAS unavailable');}},async()=>42)).resolves.toBe(42);
      expect(await client.zCard(`openpbl:provider-quota:v1:{${saved.account}}:active`)).toBe(1);
      expect(diagnostics).toHaveBeenCalled();await releaseProviderQuotaReceipt(saved);
    } finally {diagnostics.mockRestore();}
  });
  it('records an authoring persistence failure as not-sent when no provider transport was invoked',async()=>{
    vi.stubEnv('COURSE_GENERATION_PROVIDER_SHORT_WINDOWS', JSON.stringify([
      { kind: 'llm', modelId: 'reserved', windowMs: 30_000, requests: 1, tokens: 10_000, outputTokensPerSecond: 5 },
    ]));
    let saved!:ProviderQuotaLeaseReceipt;const settled=vi.fn();
    const request = { kind: 'llm', providerId: 'not-sent', modelId: 'reserved', durableLedger: 'postgres',
      estimatedTokens: 1_000, pacingInputTokens: 500 } as const;
    await expect(withScheduledProviderCall({...request,
      wasProviderInvoked:()=>false,onLease:value=>{saved=value;},onSettled:settled},async()=>{throw new Error('request checkpoint unavailable');})).rejects.toThrow('checkpoint unavailable');
    expect(settled).toHaveBeenCalledWith(saved,'not-sent');
    expect(await client.zCard(`openpbl:provider-quota:v1:{${saved.account}}:active`)).toBe(0);
    const prefix = `openpbl:provider-quota:v1:{${saved.account}}`;
    for (const pool of [prefix, `${prefix}:${saved.model}`]) {
      expect(await client.zCard(`${pool}:requests`)).toBe(0);
      expect(await client.hLen(`${pool}:tokens`)).toBe(0);
    }
    expect(await client.hLen(`${prefix}:${saved.model}:short-input`)).toBe(0);
    // A dispatched rejection still spends the minute and short-window budgets.
    await expect(withScheduledProviderCall(request, async () => { throw Object.assign(new Error('rejected'), { status: 400 }); }))
      .rejects.toThrow('rejected');
    expect(await client.zCard(`${prefix}:requests`)).toBe(1);
    expect(await client.hVals(`${prefix}:${saved.model}:tokens`)).toEqual(['1000']);
    expect(await client.hVals(`${prefix}:${saved.model}:short-input`)).toEqual(['500']);
  });
  it('does not settle a published provider response twice when its later download fails',async()=>{
    const settled=vi.fn();
    await expect(withScheduledProviderCall({kind:'tts',providerId:'download-failed',modelId:'model',onSettled:settled},async()=>{
      await publishCurrentProviderResult();throw new Error('download unavailable');
    })).rejects.toThrow('download unavailable');
    expect(settled).toHaveBeenCalledTimes(1);expect(settled).toHaveBeenCalledWith(expect.anything(),'response');
    expect((await readSharedProviderQuotaSnapshots()).find(row=>row.providerId==='download-failed')?.active).toBe(0);
  });
  it('fences account binding changes while legacy unknown or queued calls exist',async()=>{
    const previous=schedulingAccountBindingFingerprint(defaultGenerationSchedulingConfig());
    const next='next-account-binding';
    // This older request predates the administrator registry, but still owns capacity.
    const legacy='openpbl:provider-quota:v1:{legacy-account}:active';
    await client.zAdd(legacy,{score:0,value:'unknown-request'});
    await expect(beginProviderQuotaBindingMigration(previous,next)).rejects.toMatchObject({code:'PROVIDER_QUOTA_BINDING_BUSY'});
    expect(await client.zCard(legacy)).toBe(1);await client.del(legacy);
    await client.sAdd('openpbl:provider-quota:v1:accounts','waiting-account');
    await client.zAdd('openpbl:provider-quota:v1:{waiting-account}:waiters',{score:Date.now(),value:'waiting-request'});
    await expect(beginProviderQuotaBindingMigration(previous,next)).rejects.toMatchObject({code:'PROVIDER_QUOTA_BINDING_BUSY'});
  });
  it('atomically activates an idle binding change and rejects dispatch with its stale namespace',async()=>{
    const previous=schedulingAccountBindingFingerprint(defaultGenerationSchedulingConfig()),next='new-binding';
    const migration=await beginProviderQuotaBindingMigration(previous,next);
    const quotaKeys=[...keys('test:{account}','model'),'test:epoch','test:accounts','test:metadata','test:waiters',
      'openpbl:provider-quota:v1:binding-migration','openpbl:provider-quota:v1:binding-version'];
    await client.set('test:epoch','fixture-epoch');
    const args=['request','4','4','0','0','0','0','0','0','fixture-epoch','account','vendor','','llm',previous];
    expect(await client.eval(ACQUIRE_PROVIDER_QUOTA_SCRIPT,{keys:quotaKeys,arguments:args})).toEqual([-2,250]);
    await finishProviderQuotaBindingMigration(migration,true);
    expect(await client.eval(ACQUIRE_PROVIDER_QUOTA_SCRIPT,{keys:quotaKeys,arguments:args})).toEqual([-3,0]);
    args[14]=next;
    expect(await client.eval(ACQUIRE_PROVIDER_QUOTA_SCRIPT,{keys:quotaKeys,arguments:args})).toEqual([1,0]);
  });
  it('reconciles a committed receipt after its original migration gate expired, then safely repeats a lost activation response',async()=>{
    const previous=schedulingAccountBindingFingerprint(defaultGenerationSchedulingConfig()),next='f'.repeat(64);
    const migration=await beginProviderQuotaBindingMigration(previous,next);
    await client.del('openpbl:provider-quota:v1:binding-migration'); // The 30s lease expired after the PG commit.
    await activatePersistedProviderQuotaBindingMigration({...migration,previous});
    expect(await client.get('openpbl:provider-quota:v1:binding-version')).toBe(next);
    // Redis applied activation, but its response or the final PG status write was lost.
    await client.zAdd('openpbl:provider-quota:v1:{new-account}:active',{score:Date.now(),value:'new-request'});
    await expect(activatePersistedProviderQuotaBindingMigration({...migration,previous})).resolves.toBeUndefined();
    expect(await client.zCard('openpbl:provider-quota:v1:{new-account}:active')).toBe(1);
  });
  it('preserves old identity after gate expiry until retained work and unrelated migration ownership are resolved',async()=>{
    const previous=schedulingAccountBindingFingerprint(defaultGenerationSchedulingConfig()),next='f'.repeat(64);
    const migration=await beginProviderQuotaBindingMigration(previous,next);
    await client.del('openpbl:provider-quota:v1:binding-migration');
    const active='openpbl:provider-quota:v1:{legacy}:active';await client.zAdd(active,{score:0,value:'unknown'});
    await expect(activatePersistedProviderQuotaBindingMigration({...migration,previous})).rejects.toMatchObject({code:'PROVIDER_QUOTA_BINDING_PENDING'});
    expect(await client.get('openpbl:provider-quota:v1:binding-version')).toBe(previous);expect(await client.zCard(active)).toBe(1);
    await client.del(active);
    await client.sAdd('openpbl:provider-quota:v1:accounts','queued-account');
    const waiters='openpbl:provider-quota:v1:{queued-account}:waiters';
    await client.zAdd(waiters,{score:Date.now(),value:'queued'});
    await expect(activatePersistedProviderQuotaBindingMigration({...migration,previous})).rejects.toMatchObject({code:'PROVIDER_QUOTA_BINDING_PENDING'});
    await client.del(waiters);await client.set('openpbl:provider-quota:v1:binding-migration','different-owner');
    await expect(activatePersistedProviderQuotaBindingMigration({...migration,previous})).rejects.toMatchObject({code:'PROVIDER_QUOTA_BINDING_PENDING'});
    await client.del('openpbl:provider-quota:v1:binding-migration');await client.set('openpbl:provider-quota:v1:binding-version','unrelated-binding');
    await expect(activatePersistedProviderQuotaBindingMigration({...migration,previous})).rejects.toMatchObject({code:'PROVIDER_QUOTA_BINDING_PENDING'});
  });
  it('does not hold model capacity while one account waits on retained unknown requests',async()=>{
    const request={kind:'llm',providerId:'blocked-account',modelId:'model'} as const;
    await Promise.allSettled(Array.from({length:4},()=>withScheduledProviderCall(request,async()=>{throw new Error('unknown paid result');})));
    const controller=new AbortController();const operation=vi.fn(async()=>{});
    const waiting=withScheduledProviderCall({...request,signal:controller.signal},operation);
    const rejected=expect(waiting).rejects.toMatchObject({name:'AbortError'});
    await expect(withScheduledProviderCall({kind:'llm',providerId:'separate-account',modelId:'model'},async()=>42)).resolves.toBe(42);
    expect(operation).not.toHaveBeenCalled();controller.abort();await rejected;
  });
  it('removes an aborted queued caller without creating a provider lease',async()=>{
    const request={kind:'llm',providerId:'cancel',accountKey:'cancel-account',modelId:'model'} as const;
    const held=gate();const running=Array.from({length:4},()=>withScheduledProviderCall(request,()=>held.promise));
    await vi.waitFor(async()=>{const activeKeys=await client.keys('openpbl:provider-quota:v1:*:active');expect(await client.zCard(activeKeys[0]!)).toBe(4);});
    const controller=new AbortController();const operation=vi.fn(async()=>{});
    const queued=withScheduledProviderCall({...request,signal:controller.signal},operation);
    controller.abort();await expect(queued).rejects.toMatchObject({name:'AbortError'});
    held.release();await Promise.all(running);expect(operation).not.toHaveBeenCalled();
  });
  it('counts the complete cancelled account cooldown once, without treating quota probes as service time',async()=>{
    let saved!:ProviderQuotaLeaseReceipt;
    const request={kind:'llm',providerId:'cooldown-timing',modelId:'model'} as const;
    await withScheduledProviderCall({...request,onLease:value=>{saved=value;}},async()=>42);
    await client.set(`openpbl:provider-quota:v1:{${saved.account}}:cooldown`,String(Date.now()+30_000));
    let snapshot!:GenerationPerformanceSnapshot;const abort=new AbortController(),operation=vi.fn(async()=>42);
    const timer=setTimeout(()=>abort.abort(),25);
    try {
      await expect(runWithGenerationPerformance(()=>withScheduledProviderCall({...request,signal:abort.signal},operation),{
        executionId:'queue-timing',queuedAt:Date.now(),onSnapshot:async value=>{snapshot=value;},
      })).rejects.toMatchObject({name:'AbortError'});
    } finally {clearTimeout(timer);}
    expect(operation).not.toHaveBeenCalled();expect(snapshot.phases['resource-queue']).toMatchObject({count:1});
    expect(snapshot.phases['resource-queue']!.totalMs).toBeGreaterThanOrEqual(10);expect(snapshot.phases.model).toBeUndefined();
  });
  it('dispatches 64 ready course calls through the worker and shared account while the 65th waits', async () => {
    vi.resetModules();
    vi.stubEnv('COURSE_GENERATION_LLM_VERIFIED_MAX_CONCURRENCY', '64');
    const scheduler = await import('./scheduling-controller');
    const provider = await import('./shared-provider-quota');
    const config = defaultGenerationSchedulingConfig();
    config.revision = 9;
    config.pools.llm = { min: 1, initial: 64, max: 64 };
    config.providerQuotas = [{ id: 'fixture', verified: true, providerIds: ['offline'], kinds: ['llm'],
      concurrency: 64, models: { flash: { concurrency: 64 } } }];
    mocks.config = config;
    await scheduler.refreshGenerationScheduling(true);
    const held = gate();
    let started = 0;
    const calls = Array.from({ length: 65 }, () => provider.withScheduledProviderCall(
      { providerId: 'offline', kind: 'llm', modelId: 'flash' }, async () => { started++; await held.promise; }));
    try {
      await vi.waitFor(() => expect(started).toBe(64), { timeout: 8_000 });
      expect(scheduler.generationCapacitySnapshot().pools.llm).toMatchObject({ limit: 64, active: 64, queued: 1 });
      expect((await provider.readSharedProviderQuotaSnapshots())[0]).toMatchObject({ active: 64, models: [{ name: 'flash', active: 64, limit: 64 }] });
    } finally {
      held.release(); await Promise.all(calls);
      mocks.config = undefined; await scheduler.stopGenerationScheduling();
    }
    expect(started).toBe(65);
  });

});
