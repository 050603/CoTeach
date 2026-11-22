// @vitest-environment node
import { expect, it, vi } from 'vitest';
import type { ProviderQuotaLeaseReceipt } from './shared-provider-quota';
import { createProviderQuotaBootstrap, PROVIDER_QUOTA_EPOCH_KEY, readOnlyProviderQuotaEpoch, type ProviderQuotaEpochMarker } from './provider-quota-bootstrap';
import type { ProviderQuotaAdmissionRelease } from './provider-quota-admission';
const receipt={schemaVersion:1 as const,account:'a'.repeat(64),model:'b'.repeat(64),leaseId:'lease'};
function fixture(initial:ProviderQuotaEpochMarker|null=null,epoch?:string) {
  let marker=initial;let locked=Promise.resolve();let scans=0;let writes=0;
  const values=new Map<string,string>(epoch?[[PROVIDER_QUOTA_EPOCH_KEY,epoch]]:[]);const active=new Map<string,Set<string>>();
  const rows:Array<{id:string;receipt:ProviderQuotaLeaseReceipt;admissionRelease?:unknown}>=[{id:'row',receipt}];
  const redis={eval:vi.fn(async(script:string,options:{keys:string[];arguments:string[]})=>{
    if(script.includes("'GET'"))return values.get(options.keys[0]!)??null;
    if(script.includes("'SET'")){values.set(options.keys[0]!,options.arguments[0]!);return 1;}
    if(script.includes("'ZADD'")){for(let i=0;i<options.keys.length-1;i++){const key=options.keys[i]!;const set=active.get(key)??new Set();set.add(options.arguments[Math.floor(i/3)*2]!);active.set(key,set);}return 1;}
    throw new Error('unexpected fixture script');
  })};
  const store={async withLock<T>(work:(db:{marker:()=>Promise<ProviderQuotaEpochMarker|null>;save:(next:ProviderQuotaEpochMarker)=>Promise<void>;unsettled:(after:string|undefined,limit:number)=>Promise<typeof rows>})=>Promise<T>):Promise<T>{
    const previous=locked;let release!:()=>void;locked=new Promise<void>(resolve=>{release=resolve;});await previous;
    try{return await work({marker:async()=>marker?{...marker}:null,save:async next=>{marker={...next};writes++;},unsettled:async(after,limit)=>{
      scans++;
      const start = after === undefined ? 0 : rows.findIndex(row => row.id === after) + 1;
      return rows.slice(start, start + limit);
    }});}finally{release();}
  }};
  return {ensure:createProviderQuotaBootstrap({store,redis:async()=>redis,uuid:()=> 'new-epoch'}),values,active,rows,
    marker:()=>marker,scans:()=>scans,writes:()=>writes,redis,store};
}
it('initializes once across simultaneous callers and restores reserved/unknown receipts before publishing',async()=>{
  const state=fixture();expect(await Promise.all([state.ensure(true),state.ensure(true)])).toEqual(['new-epoch','new-epoch']);
  expect(state.scans()).toBe(1);expect(state.writes()).toBe(1);
  expect(state.values.get(PROVIDER_QUOTA_EPOCH_KEY)).toBe('new-epoch');
  expect(state.active.get(`openpbl:provider-quota:v1:{${receipt.account}}:active`)).toEqual(new Set(['lease']));
});
it('retains the durable epoch across a normal AOF restart without scanning old course checkpoints',async()=>{
  const state=fixture({schemaVersion:1,epoch:'durable',hasUntrackedCalls:false},'durable');
  expect(await state.ensure(true)).toBe('durable');expect(state.scans()).toBe(0);
});
it('reconstructs tracked in-flight receipts after Redis state loss without expiring paid calls',async()=>{
  const state=fixture({schemaVersion:1,epoch:'durable',hasUntrackedCalls:false});
  expect(await state.ensure(true)).toBe('durable');expect(state.scans()).toBe(1);
  expect(state.active.get(`openpbl:provider-quota:v1:{${receipt.account}}:${receipt.model}:active`)).toEqual(new Set(['lease']));
});
it('records untracked Web calls before dispatch and refuses recovery if their Redis evidence disappears',async()=>{
  const state=fixture();await state.ensure(false);expect(state.marker()?.hasUntrackedCalls).toBe(true);
  state.values.delete(PROVIDER_QUOTA_EPOCH_KEY);
  await expect(state.ensure(false,true)).rejects.toMatchObject({code:'PROVIDER_QUOTA_RECOVERY_REQUIRED',isRetryable:false});
  expect(state.values.has(PROVIDER_QUOTA_EPOCH_KEY)).toBe(false);
});
it('does not mistake a different database/Redis epoch for spare provider capacity',async()=>{
  const state=fixture({schemaVersion:1,epoch:'database-a',hasUntrackedCalls:false},'database-b');
  await expect(state.ensure(true)).rejects.toMatchObject({code:'PROVIDER_QUOTA_RECOVERY_REQUIRED'});
  expect(state.scans()).toBe(0);expect(state.values.get(PROVIDER_QUOTA_EPOCH_KEY)).toBe('database-b');
});
it('keeps completed settlements from being reinserted by recovering under the same store lock',async()=>{
  const state=fixture({schemaVersion:1,epoch:'durable',hasUntrackedCalls:false});state.rows.length=0;
  await state.ensure(true);expect(state.active.size).toBe(0);
});

it('allows a read-only harness only under an existing sticky untracked authority with the exact Redis epoch',async()=>{
  const state=fixture({schemaVersion:1,epoch:'authority',hasUntrackedCalls:true},'authority');
  expect(await readOnlyProviderQuotaEpoch(state.marker(),state.redis)).toBe('authority');expect(state.writes()).toBe(0);
  await expect(readOnlyProviderQuotaEpoch({schemaVersion:1,epoch:'authority',hasUntrackedCalls:false},state.redis)).rejects.toMatchObject({code:'PROVIDER_QUOTA_RECOVERY_REQUIRED'});
  state.values.delete(PROVIDER_QUOTA_EPOCH_KEY);
  await expect(readOnlyProviderQuotaEpoch(state.marker(),state.redis)).rejects.toMatchObject({code:'PROVIDER_QUOTA_RECOVERY_REQUIRED'});
});

it('restores known kind subquota occupancy while preserving legacy unclassified receipts',async()=>{
  const state=fixture({schemaVersion:1,epoch:'durable',hasUntrackedCalls:false});
  state.rows.push({id:'tts-row',receipt:{...receipt,leaseId:'tts-lease',kind:'tts'}});
  await state.ensure(true);
  expect(state.active.get(`openpbl:provider-quota:v1:{${receipt.account}}:active`)).toEqual(new Set(['lease','tts-lease']));
  expect(state.active.get(`openpbl:provider-quota:v1:{${receipt.account}}:kind:tts:active`)).toEqual(new Set(['tts-lease']));
});

it.each(['operator-confirmed-stopped', 'inactive-course-execution'] as const)('never resurrects an admission released by %s',async(kind)=>{
  const state=fixture({schemaVersion:1,epoch:'durable',hasUntrackedCalls:false});
  const certificate:ProviderQuotaAdmissionRelease={schemaVersion:1,disposition:'released-concurrency',receipt,
    confirmation:{kind,at:'2026-11-15T00:00:00Z',reason:'Exact admission released'},
    checkpoint:kind === 'inactive-course-execution' ? { id: 'row', jobId: 'job', executionId: 'execution', stateFingerprint: 'd'.repeat(64) } : null,
    authorityFingerprint:'c'.repeat(64)};
  state.rows[0]!.admissionRelease=certificate;
  state.rows.push({id:'still-unknown',receipt:{...receipt,leaseId:'still-unknown'}});
  state.rows.push({id:'wrong-proof',receipt:{...receipt,leaseId:'wrong-proof'},admissionRelease:certificate});
  await state.ensure(true);
  expect(state.active.get(`openpbl:provider-quota:v1:{${receipt.account}}:active`)).toEqual(new Set(['still-unknown','wrong-proof']));
  expect(state.rows[0]!.receipt).toEqual(receipt);
});

it('excludes already released history from the Redis rebuild limit', async () => {
  const state = fixture({ schemaVersion: 1, epoch: 'durable', hasUntrackedCalls: false });
  const history = Array.from({ length: 5_001 }, (_, index) => {
    const id = `row-${index}`;
    const old = { ...receipt, leaseId: `released-${index}` };
    const admissionRelease: ProviderQuotaAdmissionRelease = { schemaVersion: 1, disposition: 'released-concurrency', receipt: old,
      confirmation: { kind: 'inactive-course-execution', at: '2026-11-15T00:00:00Z', reason: 'Expired retired course execution' },
      checkpoint: { id, jobId: 'job', executionId: 'execution', stateFingerprint: 'd'.repeat(64) }, authorityFingerprint: 'c'.repeat(64) };
    return { id, receipt: old, admissionRelease };
  });
  state.rows.unshift(...history);
  await expect(state.ensure(true)).resolves.toBe('durable');
  expect(state.active.get(`openpbl:provider-quota:v1:{${receipt.account}}:active`)).toEqual(new Set(['lease']));
});
