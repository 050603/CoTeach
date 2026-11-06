// @vitest-environment node
import { beforeEach, expect, it, vi } from 'vitest';
import { defaultGenerationSchedulingConfig, generationSchedulingConfigSchema } from './scheduling-config';
const mocks=vi.hoisted(()=>({row:null as {id:string;config:unknown}|null,migration:null as {id:string;config:unknown}|null,transactions:0,configured:true,
  beginMigration:vi.fn(),finishMigration:vi.fn(),activateMigration:vi.fn()}));
const credential={
  findFirst:vi.fn(async({where}:{where:{name?:string}})=>where.name==='course-generation-scheduling-binding-migration'?mocks.migration:mocks.row),
  update:vi.fn(async({where,data}:{where:{id:string};data:{config:unknown}})=>{
    if(where.id==='migration')mocks.migration={id:'migration',config:data.config};else mocks.row={id:'settings',config:data.config};
  }),
  create:vi.fn(async({data}:{data:{name:string;config:unknown}})=>{
    if(data.name==='course-generation-scheduling-binding-migration')mocks.migration={id:'migration',config:data.config};else mocks.row={id:'settings',config:data.config};
  }),
};
vi.mock('@/lib/db/client',()=>({isDatabaseConfigured:()=>mocks.configured,prisma:{providerCredential:credential}}));
vi.mock('@/lib/db/transaction-retry',()=>({runMutationTransaction:async(callback:(tx:unknown)=>Promise<unknown>)=>{mocks.transactions++;return callback({$queryRaw:vi.fn(),providerCredential:credential});}}));
vi.mock('./shared-provider-quota',async importOriginal=>({...await importOriginal<typeof import('./shared-provider-quota')>(),
  beginProviderQuotaBindingMigration:mocks.beginMigration,finishProviderQuotaBindingMigration:mocks.finishMigration,activatePersistedProviderQuotaBindingMigration:mocks.activateMigration}));
import { getGenerationSchedulingSettings, getGenerationSchedulingActivationStatus, saveGenerationSchedulingSettings } from './scheduling-settings';
beforeEach(()=>{mocks.row=null;mocks.migration=null;mocks.transactions=0;mocks.configured=true;vi.clearAllMocks();
  mocks.beginMigration.mockImplementation(async(_previous:string,next:string)=>({token:'migration',next}));mocks.finishMigration.mockResolvedValue(undefined);mocks.activateMigration.mockResolvedValue(undefined);});
it('uses a versioned ProviderCredential row without a schema migration',async()=>{
  expect((await getGenerationSchedulingSettings()).revision).toBe(0);
  const config=defaultGenerationSchedulingConfig();config.mode='fixed';
  expect(await saveGenerationSchedulingSettings(config,0)).toMatchObject({revision:1,mode:'fixed'});
  expect(credential.create).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({ownerId:null,provider:'scheduler',name:'course-generation-scheduling',secret:''})}));
  expect((await getGenerationSchedulingSettings()).revision).toBe(1);
});
it('loads a legacy row with one core permit reserved without writing or changing its revision',async()=>{
  const legacy: Record<string, unknown>={...defaultGenerationSchedulingConfig(),revision:7};
  delete legacy.llmCoreReserved;
  mocks.row={id:'settings',config:legacy};
  await expect(getGenerationSchedulingSettings()).resolves.toMatchObject({revision:7,llmCoreReserved:1});
  expect(credential.update).not.toHaveBeenCalled();expect(credential.create).not.toHaveBeenCalled();
  expect(mocks.row.config).not.toHaveProperty('llmCoreReserved');
});
it.each([0,1,4])('saves an explicit core reservation of %i without migrating account identities',async reserved=>{
  const config=defaultGenerationSchedulingConfig();config.llmCoreReserved=reserved;
  await expect(saveGenerationSchedulingSettings(config,0)).resolves.toMatchObject({revision:1,llmCoreReserved:reserved});
  expect((await getGenerationSchedulingSettings()).llmCoreReserved).toBe(reserved);
  expect(mocks.beginMigration).not.toHaveBeenCalled();
});
it('accepts a one-slot deployment with the default reservation for execution-time clamping',()=>{
  const config=defaultGenerationSchedulingConfig();config.pools.llm={min:1,initial:1,max:1};
  expect(generationSchedulingConfigSchema.parse(config).llmCoreReserved).toBe(1);
});
it.each([-1,1.5,5,64])('rejects an invalid core reservation of %s before persisting',async reserved=>{
  const config=defaultGenerationSchedulingConfig();config.llmCoreReserved=reserved;
  await expect(saveGenerationSchedulingSettings(config,0)).rejects.toThrow();
  expect(mocks.transactions).toBe(0);expect(credential.create).not.toHaveBeenCalled();
});
it('allows the documented maximum reservation with a matching pool limit',()=>{
  const config=defaultGenerationSchedulingConfig();config.pools.llm={min:1,initial:64,max:64};config.llmCoreReserved=63;
  expect(generationSchedulingConfigSchema.parse(config).llmCoreReserved).toBe(63);
});
it('rejects stale concurrent administrator writes before replacing settings',async()=>{
  const config=defaultGenerationSchedulingConfig();await saveGenerationSchedulingSettings(config,0);
  await expect(saveGenerationSchedulingSettings({...config,mode:'fixed'},0)).rejects.toMatchObject({name:'SchedulingRevisionConflict'});
  expect(credential.update).not.toHaveBeenCalled();expect((await getGenerationSchedulingSettings()).mode).toBe('automatic');
});
it('does not silently store local settings when the shared database is unavailable',async()=>{
  mocks.configured=false;await expect(saveGenerationSchedulingSettings(defaultGenerationSchedulingConfig(),0)).rejects.toThrow('需要数据库');
  expect(mocks.transactions).toBe(0);
});
it('only fences changes to account identities while ordinary rate and pressure edits stay live',async()=>{
  const config=defaultGenerationSchedulingConfig();
  config.providerQuotas=[{id:'shared-account',providerIds:['vendor'],kinds:['llm'],concurrency:4,requestsPerMinute:180,verified:true,models:{}}];
  await saveGenerationSchedulingSettings(config,0);
  expect(mocks.beginMigration).toHaveBeenCalledTimes(1);expect(mocks.activateMigration).toHaveBeenCalledWith(expect.objectContaining({token:'migration',state:'pending',next:expect.any(String)}));
  mocks.beginMigration.mockClear();mocks.finishMigration.mockClear();
  const revised=await getGenerationSchedulingSettings();revised.providerQuotas[0]!.requestsPerMinute=600;revised.pressure.cpu=.75;
  await expect(saveGenerationSchedulingSettings(revised,1)).resolves.toMatchObject({revision:2});
  expect(mocks.beginMigration).not.toHaveBeenCalled();expect(mocks.finishMigration).not.toHaveBeenCalled();
});
it('preserves the saved account binding when shared quota cannot prove it is idle',async()=>{
  const config=defaultGenerationSchedulingConfig();config.providerQuotas=[{id:'account',providerIds:['vendor'],kinds:['llm'],concurrency:4,verified:false,models:{}}];
  mocks.beginMigration.mockRejectedValue(Object.assign(new Error('retained unknown request'),{code:'PROVIDER_QUOTA_BINDING_BUSY'}));
  await expect(saveGenerationSchedulingSettings(config,0)).rejects.toMatchObject({code:'PROVIDER_QUOTA_BINDING_BUSY'});
  expect(credential.create).not.toHaveBeenCalled();expect(mocks.finishMigration).not.toHaveBeenCalled();
});

it('commits a durable pending receipt with settings and safely retries activation after a Redis outage',async()=>{
  const config=defaultGenerationSchedulingConfig();config.providerQuotas=[{id:'account',providerIds:['vendor'],kinds:['llm'],concurrency:4,verified:false,models:{}}];
  mocks.activateMigration.mockRejectedValue(new Error('Redis finish response lost'));
  await expect(saveGenerationSchedulingSettings(config,0)).resolves.toMatchObject({revision:1});
  expect(mocks.row?.config).toMatchObject({revision:1});expect(mocks.migration?.config).toMatchObject({state:'pending',revision:1});
  expect(await getGenerationSchedulingActivationStatus()).toMatchObject({state:'pending',message:expect.stringContaining('已保存')});
  mocks.activateMigration.mockResolvedValue(undefined);
  await expect(getGenerationSchedulingSettings()).resolves.toMatchObject({revision:1});
  expect(mocks.migration?.config).toMatchObject({state:'active'});expect(await getGenerationSchedulingActivationStatus()).toEqual({state:'active'});
  // Activation is independent of saving and does not buy a new revision/request.
  expect(mocks.beginMigration).toHaveBeenCalledTimes(1);expect((mocks.row?.config as {revision:number}).revision).toBe(1);
});
it('does not activate a receipt whose target differs from the committed config, or infer one when absent',async()=>{
  const config=defaultGenerationSchedulingConfig();config.providerQuotas=[{id:'account',providerIds:['vendor'],kinds:['llm'],concurrency:4,verified:false,models:{}}];
  mocks.activateMigration.mockRejectedValue(new Error('gate expired'));
  await saveGenerationSchedulingSettings(config,0);mocks.activateMigration.mockClear();mocks.activateMigration.mockResolvedValue(undefined);
  mocks.row={id:'settings',config:{...config,revision:2,providerQuotas:[]}};
  await getGenerationSchedulingSettings();expect(mocks.activateMigration).not.toHaveBeenCalled();expect(mocks.migration?.config).toMatchObject({state:'pending'});
  mocks.migration=null;await getGenerationSchedulingSettings();expect(mocks.activateMigration).not.toHaveBeenCalled();
});
