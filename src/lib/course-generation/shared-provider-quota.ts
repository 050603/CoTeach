import { observedModelCapacity } from './model-capacity-observations';
import { observeParkableAdmission } from './parked-admission';
import { currentGenerationExecution } from './execution-context';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { recordGenerationTiming, trackResourceWait } from './performance';
import { courseGenerationSchedulingKey } from './llm-concurrency';
import { boundedQuotaEval, ensureProviderQuotaEpoch, PROVIDER_QUOTA_EPOCH_KEY } from './provider-quota-bootstrap';
import type { ProviderResourceKind, ProviderQuotaGroup, GenerationSchedulingConfig } from './scheduling-config';
import { currentGenerationSchedulingConfig, generationCapacitySnapshot, refreshGenerationScheduling,
  reportGenerationResourceCompletion, withGenerationResource } from './scheduling-controller';
import { providerShortWindow } from './provider-short-windows';
import { providerAdmissionDeadline } from './provider-admission-wait';

export type ProviderQuotaRequest = {
  kind: ProviderResourceKind; providerId: string; modelId?: string; wireModelId?: string;
  /** Only immutable-manuscript animation authoring uses the animation lane. */
  llmClass?: 'core' | 'animation';
  /** Stable real account identity, e.g. base URL + API key. Hashed before storage. */
  accountKey?: string; maxConcurrency?: number; estimatedTokens?: number; signal?: AbortSignal; key?: string;
  /** Final prepared input estimate for host pacing. Hard minute limits retain
   * their independent full-context reservation. */
  pacingInputTokens?: number;
  /** Persist this receipt before sending, alongside the provider request ledger. */
  /** Set only by the real PostgreSQL generation-checkpoint ledger. */
  durableLedger?: 'postgres';
  onLease?: (receipt: ProviderQuotaLeaseReceipt) => Promise<void> | void;
  /** Only affirmative transport evidence may release a failed started call. */
  outcomeIsKnown?: (error: unknown) => boolean | undefined;
  /** Authoring admission may fail while persisting its request, before transport. */
  wasProviderInvoked?: () => boolean;
  onSettled?: (receipt: ProviderQuotaLeaseReceipt, outcome: 'response' | 'rejected' | 'unknown' | 'not-sent') => Promise<void> | void;
};
export type ProviderQuotaLeaseReceipt = { schemaVersion: 1; account: string; model: string; leaseId: string; epoch?: string; kind?: ProviderResourceKind };
type Quota = { concurrency: number; requestsPerMinute?: number; tokensPerMinute?: number };
type RedisQuotaClient = { eval: (script: string, options: { keys: string[]; arguments: string[] }) => Promise<unknown> };
export class SharedProviderQuotaUnavailable extends Error {
  readonly code = 'PROVIDER_QUOTA_UNAVAILABLE'; readonly isRetryable = true;
  constructor(readonly admissionStage: string, cause?: unknown) {
    const code = cause && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string'
      && /^[A-Z][A-Z0-9_]{1,48}$/u.test(cause.code) ? cause.code : undefined;
    super(`共享供应商额度暂不可用，尚未发送新的生成请求（${admissionStage}${code ? `，${code}` : ''}）`, { cause });
    this.name = 'SharedProviderQuotaUnavailable';
  }
}

const LOCAL_WORK_LEASE_MS = 45_000;
const CANCELLED_PROVIDER_DRAIN_MS = 5_000;
const REDIS_CLOCK = `
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
`;
// Only a fenced, unsent attempt may refund its rolling budgets. A provider
// refusal or an unknown outcome still counts, even after its permit is freed.
const REFUND_UNSENT = `
local function refundUnsent(accountActive, modelActive, id)
  local account = string.sub(accountActive, 1, -8)
  local model = string.sub(modelActive, 1, -8)
  redis.call('ZREM', account .. ':requests', id)
  redis.call('HDEL', account .. ':tokens', id)
  redis.call('ZREM', model .. ':requests', id)
  redis.call('HDEL', model .. ':tokens', id)
  redis.call('HDEL', model .. ':short-input', id)
end
`;
const READ_LOCAL_WORK = `
${REFUND_UNSENT}
local function readLocalWork(activeKey, localKey)
  local prefix = string.sub(activeKey, 1, -8)
  local models = {}
  local rows = redis.call('HGETALL', localKey)
  for i = 1, #rows, 2 do
    local id = rows[i]
    local work = cjson.decode(rows[i + 1])
    if not redis.call('ZSCORE', activeKey, id) or work.expiresAt <= now then
      redis.call('HDEL', localKey, id)
      if work.phase == 'pending' then
        -- A pending reservation cannot send without advancing this exact
        -- record first. A dead caller between Redis and the ledger is safe to release.
        refundUnsent(activeKey, work.model, id)
        redis.call('ZREM', activeKey, id)
        redis.call('ZREM', work.model, id)
        redis.call('ZREM', prefix .. ':kind:' .. work.kind .. ':active', id)
        redis.call('ZREM', prefix .. ':llm-core:active', id)
        redis.call('ZREM', string.sub(work.model, 1, -8) .. ':llm-core:active', id)
        redis.call('HDEL', prefix .. ':active-teachers', id)
      end
    else
      local pool = work.streamPool or work.model
      local model = models[pool] or {count=0, exclusive=false}
      model.count = model.count + 1; model.exclusive = model.exclusive or work.oversized
      models[pool] = model
    end
  end
  return models
end
`;

// Local pacing uses live owners. Hard capacity still includes unresolved paid
// receipts until settlement or exact, durable admission reconciliation.
export const ACQUIRE_PROVIDER_QUOTA_SCRIPT = `
if ARGV[10] and redis.call('GET', KEYS[11]) ~= ARGV[10] then return {-1, 0} end
if ARGV[15] then
  if redis.call('EXISTS', KEYS[15]) == 1 then return {-2, 250} end
  local binding = redis.call('GET', KEYS[16])
  if not binding then redis.call('SET', KEYS[16], ARGV[15], 'NX'); binding = redis.call('GET', KEYS[16]) end
  if binding ~= ARGV[15] then return {-3, 0} end
end
${REDIS_CLOCK}
${READ_LOCAL_WORK}
local liveModels = KEYS[31] and readLocalWork(KEYS[1], KEYS[31]) or {}
local id = ARGV[1]
local accountLimit = tonumber(ARGV[2])
local modelLimit = tonumber(ARGV[3])
local kindIndex = ARGV[16] and ({llm=17, image=18, video=19, tts=20})[ARGV[16]] or nil
local kindLimit = tonumber(ARGV[17] or '0')
local revision = tonumber(ARGV[18] or '0')
local storedRevision = tonumber(redis.call('HGET', KEYS[8], 'configurationRevision') or '0')
if ARGV[18] and storedRevision > revision then return {-4, 250} end
local tokens = tonumber(ARGV[8])
local fair = ARGV[19] ~= nil and KEYS[27] ~= nil
local requestClass = ARGV[19] or ''
local coreReserved = math.max(0, tonumber(ARGV[20] or '0'))
local teacher = ARGV[21]
local function removeWaiter(entry)
  redis.call('ZREM', KEYS[14], entry)
  if fair then redis.call('HDEL', KEYS[23], entry); redis.call('ZREM', KEYS[24], entry) end
end
if KEYS[12] then
  redis.call('SADD', KEYS[12], ARGV[11])
  for _, entry in ipairs(redis.call('ZRANGEBYSCORE', KEYS[14], '-inf', now - 5000)) do removeWaiter(entry) end
  if ARGV[30] and ARGV[16] == 'llm' then
    redis.call('HSET', KEYS[13], 'model:' .. KEYS[2], cjson.encode({name=ARGV[30], model=KEYS[2], limit=modelLimit,
      streamPool=ARGV[28], maxInFlight=tonumber(ARGV[27]) or 0, windowTokens=tonumber(ARGV[24]) or 0, windowMs=tonumber(ARGV[22]) or 0}))
  end
  redis.call('HSET', KEYS[13], 'providerId', ARGV[12], 'groupId', ARGV[13], 'kind', ARGV[14], 'seenAt', now)
end
local cooldown = tonumber(redis.call('GET', KEYS[7]) or '0')
local storedTarget = tonumber(redis.call('HGET', KEYS[8], 'target') or accountLimit)
local target = math.min(accountLimit, storedTarget)
local previousLimit = tonumber(redis.call('HGET', KEYS[8], 'configuredLimit') or '0')
local reason = redis.call('HGET', KEYS[8], 'reason') or ''
local protectedReduction = string.match(reason, '^provider%-') or reason == 'throughput-regressed' or reason == 'system-pressure'
if ARGV[18] then
  if previousLimit == 0 then
    -- Older kind probes silently overwrote target without recording a safety
    -- reduction. Only an explicit operator target is affirmative repair evidence.
    local operatorLimit = tonumber(string.match(reason, '^operator%-trial%-concurrency%-(%d+)$') or '0')
    if operatorLimit > storedTarget and not protectedReduction and cooldown <= now then
      target = math.min(accountLimit, operatorLimit)
      redis.call('HSET', KEYS[8], 'reason', 'legacy-kind-clamp-repaired', 'repairedFrom', storedTarget)
    end
  elseif accountLimit ~= previousLimit and storedTarget == previousLimit and not protectedReduction and cooldown <= now then
    -- A deliberate config baseline change may follow its previous baseline;
    -- it must never erase an independently reduced/cooling target.
    target = accountLimit
  end
  redis.call('HSET', KEYS[8], 'configuredLimit', accountLimit, 'configurationRevision', revision)
end
local changedAt = tonumber(redis.call('HGET', KEYS[8], 'changedAt') or now)
local healthySince = tonumber(redis.call('HGET', KEYS[8], 'healthySince') or '0')
local healthy = tonumber(ARGV[9] or '0') == 1
if healthy then
  if healthySince == 0 then healthySince = now end
else healthySince = 0 end
redis.call('HSET', KEYS[8], 'target', target, 'changedAt', changedAt, 'healthySince', healthySince)
local expiredCompletions = redis.call('ZRANGEBYSCORE', KEYS[9], '-inf', now - 60000)
for _, entry in ipairs(expiredCompletions) do redis.call('HDEL', KEYS[10], entry) end
redis.call('ZREMRANGEBYSCORE', KEYS[9], '-inf', now - 60000)
local count = redis.call('ZCARD', KEYS[9])
local durations = redis.call('HVALS', KEYS[10])
for i, value in ipairs(durations) do durations[i] = tonumber(value) end
table.sort(durations)
local serviceP95 = #durations > 0 and durations[math.ceil(#durations * 0.95)] or 0
local probeAt = tonumber(redis.call('HGET', KEYS[8], 'probeAt') or '0')
if probeAt > 0 and now - probeAt >= 60000 then
  local baseline = tonumber(redis.call('HGET', KEYS[8], 'probeCompleted') or '0')
  local baselineService = tonumber(redis.call('HGET', KEYS[8], 'probeService') or '0')
  if count <= baseline and serviceP95 > baselineService * 1.1 then
    target = math.min(accountLimit, tonumber(redis.call('HGET', KEYS[8], 'probePrevious') or target))
    changedAt = now; healthySince = now
    redis.call('HSET', KEYS[8], 'target', target, 'changedAt', changedAt, 'reason', 'throughput-regressed')
  end
  redis.call('HSET', KEYS[8], 'probeAt', 0)
end
local backloggedAt = tonumber(redis.call('HGET', KEYS[8], 'backloggedAt') or '0')
if healthy and cooldown <= now and healthySince > 0 and now - healthySince >= 60000
  and now - changedAt >= 60000 and count >= 3 and backloggedAt > now - 10000 and target < accountLimit then
  redis.call('HSET', KEYS[8], 'probeAt', now, 'probeCompleted', count, 'probeService', serviceP95, 'probePrevious', target)
  target = target + 1; changedAt = now; healthySince = now
  redis.call('HSET', KEYS[8], 'target', target, 'changedAt', changedAt, 'healthySince', healthySince, 'reason', 'healthy-backlog')
end
local kindCounts = {}
local function kindOccupancy(index)
  if not index then return 0 end
  if kindCounts[index] then return kindCounts[index] end
  local active = 0
  local classified = 0
  local seen = {}
  for i = 17, 20 do
    for _, entry in ipairs(redis.call('ZRANGE', KEYS[i], 0, -1)) do
      if redis.call('ZSCORE', KEYS[1], entry) then
        if not seen[entry] then classified = classified + 1; seen[entry] = true end
        if i == index then active = active + 1 end
      end
    end
  end
  -- Old/unknown receipts have no trustworthy kind. Charge them to every
  -- kind conservatively, while counting them once in the account aggregate.
  kindCounts[index] = active + math.max(0, redis.call('ZCARD', KEYS[1]) - classified)
  return kindCounts[index]
end
local trimmed = {}
local function trim(zset, counts, pacingInputs)
  if trimmed[zset] then return end
  local expired = redis.call('ZRANGEBYSCORE', zset, '-inf', now - 60000)
  for _, entry in ipairs(expired) do
    redis.call('HDEL', counts, entry)
    if pacingInputs then redis.call('HDEL', pacingInputs, entry) end
  end
  redis.call('ZREMRANGEBYSCORE', zset, '-inf', now - 60000)
  trimmed[zset] = true
end
trim(KEYS[3], KEYS[4]); trim(KEYS[5], KEYS[6], KEYS[28])
local requestCounts = {}; local tokenCounts = {}
local function permitted(zset, counts, rpm, tpm, requestedTokens)
  if rpm > 0 then
    if not requestCounts[zset] then requestCounts[zset] = redis.call('ZCARD', zset) end
    if requestCounts[zset] >= rpm then return false end
  end
  if tpm > 0 then
    if not tokenCounts[counts] then
      local used = 0
      for _, value in ipairs(redis.call('HVALS', counts)) do used = used + tonumber(value) end
      tokenCounts[counts] = used
    end
    if tokenCounts[counts] + requestedTokens > tpm then return false end
  end
  return true
end
local coreCounts = {}
local function matchingCore(activeKey, coreKey)
  if coreCounts[coreKey] then return coreCounts[coreKey] end
  local count = 0
  for _, entry in ipairs(redis.call('ZRANGE', coreKey, 0, -1)) do
    if redis.call('ZSCORE', activeKey, entry) then count = count + 1 end
  end
  coreCounts[coreKey] = count; return count
end
local function nonCoreLimit(limit, reserved)
  return limit - math.max(0, math.min(reserved, limit - 1))
end
local function oversized(candidate)
  return candidate.windowTokens > 0 and candidate.pacingInput + candidate.pacingOutput > candidate.windowTokens
end
local pacing = {}
local function paced(candidate)
  local live = liveModels[candidate.streamPool or candidate.model]
  if live and (live.exclusive or (candidate.maxInFlight or 0) > 0 and live.count >= candidate.maxInFlight) then return false end
  if not candidate.windowMs or candidate.windowMs == 0 then return true end
  local edge = '(' .. (now - candidate.windowMs)
  local snapshot = pacing[candidate.requests]
  if not snapshot then
    local starts = redis.call('ZRANGEBYSCORE', candidate.requests, edge, '+inf', 'WITHSCORES')
    snapshot = { starts = #starts / 2, latest = tonumber(starts[#starts] or '-1'), used = 0 }
    if candidate.windowTokens > 0 then
      for index = 1, #starts, 2 do
        local input = redis.call('HGET', candidate.pacingInputs, starts[index])
        if not input then
          input = redis.call('HGET', candidate.tokens, starts[index])
          if not input or tonumber(input) <= 0 then input = candidate.windowTokens end
        end
        snapshot.used = snapshot.used + tonumber(input)
      end
      local expired = redis.call('ZRANGEBYSCORE', candidate.pacingFinished, '-inf', now - candidate.windowMs)
      for _, entry in ipairs(expired) do redis.call('HDEL', candidate.pacingOutputs, entry) end
      redis.call('ZREMRANGEBYSCORE', candidate.pacingFinished, '-inf', now - candidate.windowMs)
      for _, charge in ipairs(redis.call('HVALS', candidate.pacingOutputs)) do
        snapshot.used = snapshot.used + tonumber(charge)
      end
    end
    pacing[candidate.requests] = snapshot
  end
  if candidate.windowRequests > 0 and (snapshot.starts >= candidate.windowRequests
    or (snapshot.latest >= 0 and now - snapshot.latest < math.ceil(candidate.windowMs / candidate.windowRequests))) then return false end
  if candidate.windowTokens == 0 then return true end
  local active = live and live.count or 0
  if oversized(candidate) then return active == 0 and snapshot.starts == 0 and snapshot.used == 0 end
  return snapshot.used + candidate.pacingInput + (active + 1) * candidate.pacingOutput <= candidate.windowTokens
end
local function withinQuota(candidate)
  local accountActive = redis.call('ZCARD', KEYS[1])
  local modelActive = redis.call('ZCARD', candidate.model)
  local index = ({llm=17, image=18, video=19, tts=20})[candidate.kind]
  if accountActive >= target or modelActive >= candidate.modelLimit or (index and kindOccupancy(index) >= candidate.kindLimit) then return false end
  if candidate.class ~= 'core' and candidate.reserve > 0
    and accountActive - matchingCore(KEYS[1], KEYS[21]) >= nonCoreLimit(target, candidate.reserve) then return false end
  if candidate.class == 'animation' and candidate.reserve > 0
    and modelActive - matchingCore(candidate.model, candidate.modelCore) >= nonCoreLimit(candidate.modelLimit, candidate.reserve) then return false end
  trim(candidate.requests, candidate.tokens, candidate.pacingInputs)
  return permitted(KEYS[3], KEYS[4], candidate.accountRpm, candidate.accountTpm, candidate.estimatedTokens)
    and permitted(candidate.requests, candidate.tokens, candidate.modelRpm, candidate.modelTpm, candidate.estimatedTokens)
end
local exclusive = false
if fair then
  local candidate = {ticket=tonumber(ARGV[29]), pagePriority=tonumber(ARGV[31]) or 2, teacher=teacher, class=requestClass, reserve=coreReserved, model=KEYS[2], streamPool=ARGV[28] or KEYS[2], modelCore=KEYS[22],
    modelLimit=modelLimit, kind=ARGV[16], kindLimit=kindLimit, requests=KEYS[5], tokens=KEYS[6],
    accountRpm=tonumber(ARGV[4]), accountTpm=tonumber(ARGV[5]), modelRpm=tonumber(ARGV[6]), modelTpm=tonumber(ARGV[7]),
    estimatedTokens=tokens, revision=revision, windowMs=tonumber(ARGV[22] or '0'),
    windowRequests=tonumber(ARGV[23] or '0'), windowTokens=tonumber(ARGV[24] or '0'),
    pacingInput=tonumber(ARGV[25] or '0'), pacingOutput=tonumber(ARGV[26] or '0'), maxInFlight=tonumber(ARGV[27] or '0'),
    pacingInputs=KEYS[28], pacingFinished=KEYS[29], pacingOutputs=KEYS[30]}
  redis.call('ZADD', KEYS[14], now, id)
  redis.call('ZADD', KEYS[24], 'NX', now, id)
  redis.call('HSET', KEYS[23], id, cjson.encode(candidate))
  redis.call('PEXPIRE', KEYS[23], 120000); redis.call('PEXPIRE', KEYS[24], 120000)
  local function waiting(delay, nextId)
    local sequence = tonumber(redis.call('GET', KEYS[27]) or '0')
    if ARGV[32] and nextId then return {0, delay, sequence, nextId} end
    return {0, delay, sequence}
  end
  if cooldown > now then return waiting(cooldown - now) end
  local eligible = withinQuota(candidate) and paced(candidate)
  if not eligible then
    redis.call('HSET', KEYS[8], 'backloggedAt', now)
    -- A released account slot may have woken a waiter whose model is
    -- still full. Find the runnable owner once, not on every blocked poll.
    if ARGV[32] ~= 'handoff' or redis.call('ZCARD', KEYS[1]) >= target then return waiting(250) end
  end
  local teacherActive = {}
  for _, entry in ipairs(redis.call('ZRANGE', KEYS[1], 0, -1)) do
    local owner = redis.call('HGET', KEYS[25], entry)
    if owner then teacherActive[owner] = (teacherActive[owner] or 0) + 1 end
  end
  local function precedes(a, b)
    -- A durable submission ticket orders equally served teachers and each
    -- teacher's courses. It does not buy another share of this account.
    if not b then return true end
    if a.active ~= b.active then return a.active < b.active end
    if a.turn ~= b.turn then return a.turn < b.turn end
    if a.ticket and b.ticket then
      if a.ticket ~= b.ticket then return a.ticket < b.ticket end
      if (a.pagePriority or 2) ~= (b.pagePriority or 2) then return (a.pagePriority or 2) < (b.pagePriority or 2) end
    end
    return a.arrival < b.arrival or (a.arrival == b.arrival and a.id < b.id)
  end
  local candidates = {}
  local draining = {}
  local waitingTeachers = {}
  for _, entry in ipairs(redis.call('ZRANGE', KEYS[24], 0, -1)) do
    local encoded = redis.call('HGET', KEYS[23], entry)
    if encoded and redis.call('ZSCORE', KEYS[14], entry) then
      local waiting = cjson.decode(encoded)
      waitingTeachers[waiting.teacher] = true
      if waiting.revision == revision and withinQuota(waiting) then
        waiting.id = entry
        waiting.active = teacherActive[waiting.teacher] or 0
        waiting.turn = tonumber(redis.call('ZSCORE', KEYS[26], waiting.teacher) or '0')
        waiting.arrival = tonumber(redis.call('ZSCORE', KEYS[24], entry))
        table.insert(candidates, waiting)
        -- Honor the next large request's fair turn even before its short
        -- window clears. Small requests on this model would otherwise starve it.
        local pool = waiting.streamPool or waiting.model
        if oversized(waiting) and precedes(waiting, draining[pool]) then draining[pool] = waiting end
      end
    end
  end
  local winner = nil
  for _, waiting in ipairs(candidates) do
    local nextLarge = draining[waiting.streamPool or waiting.model]
    if (not nextLarge or not precedes(nextLarge, waiting)) and precedes(waiting, winner) and paced(waiting) then
      winner = waiting
    end
  end
  if not eligible or not winner or winner.id ~= id then return waiting(250, winner and winner.id) end
  exclusive = oversized(candidate)
  redis.call('HSET', KEYS[25], id, teacher)
  redis.call('ZADD', KEYS[26], redis.call('INCR', KEYS[27]), teacher)
  -- A continuously busy account can retain unknown calls indefinitely. Bound
  -- historical turns without removing any active or currently waiting owner.
  local historySize = redis.call('ZCARD', KEYS[26])
  if historySize > 1024 then
    for _, owner in ipairs(redis.call('ZRANGE', KEYS[26], 0, -1)) do
      if not teacherActive[owner] and not waitingTeachers[owner] then
        redis.call('ZREM', KEYS[26], owner); historySize = historySize - 1
        if historySize <= 1024 then break end
      end
    end
  end
else
  if cooldown > now then if KEYS[14] then redis.call('ZADD', KEYS[14], now, id) end; return {0, cooldown - now} end
  if redis.call('ZCARD', KEYS[1]) >= target or redis.call('ZCARD', KEYS[2]) >= modelLimit or (kindIndex and kindOccupancy(kindIndex) >= kindLimit) then redis.call('HSET', KEYS[8], 'backloggedAt', now); if KEYS[14] then redis.call('ZADD', KEYS[14], now, id) end; return {0, 250} end
  if not permitted(KEYS[3], KEYS[4], tonumber(ARGV[4]), tonumber(ARGV[5]), tokens)
    or not permitted(KEYS[5], KEYS[6], tonumber(ARGV[6]), tonumber(ARGV[7]), tokens) then if KEYS[14] then redis.call('ZADD', KEYS[14], now, id) end; return {0, 250} end
end
if KEYS[14] then removeWaiter(id) end
redis.call('ZADD', KEYS[1], now, id); redis.call('ZADD', KEYS[2], now, id)
if kindIndex then redis.call('ZADD', KEYS[kindIndex], now, id) end
if fair and requestClass == 'core' then redis.call('ZADD', KEYS[21], now, id); redis.call('ZADD', KEYS[22], now, id) end
redis.call('ZADD', KEYS[3], now, id); redis.call('HSET', KEYS[4], id, tokens)
redis.call('ZADD', KEYS[5], now, id); redis.call('HSET', KEYS[6], id, tokens)
for i = 3, 6 do redis.call('PEXPIRE', KEYS[i], 120000) end
if KEYS[28] and tonumber(ARGV[24] or '0') > 0 then
  redis.call('HSET', KEYS[28], id, ARGV[25])
  redis.call('PEXPIRE', KEYS[28], 120000)
end
if KEYS[31] then
  redis.call('HSET', KEYS[31], id, cjson.encode({model=KEYS[2], streamPool=ARGV[28] or KEYS[2], kind=ARGV[16],
    phase='pending', oversized=exclusive, expiresAt=now + ${LOCAL_WORK_LEASE_MS}}))
end
-- Two simultaneous releases can both identify the same winner. Once that
-- permit is claimed, pass any remaining spare capacity to another probe.
if ARGV[32] == 'handoff' and redis.call('ZCARD', KEYS[1]) < target and redis.call('ZCARD', KEYS[14]) > 0 then
  return {1, 0, 1}
end
return {1, 0}
`;
const TOUCH_LOCAL_WORK_SCRIPT = `
${REDIS_CLOCK}
if redis.call('GET', KEYS[4]) ~= ARGV[2] or not redis.call('ZSCORE', KEYS[1], ARGV[1])
  or not redis.call('ZSCORE', KEYS[2], ARGV[1]) then return 0 end
local encoded = redis.call('HGET', KEYS[3], ARGV[1])
if not encoded then return 0 end
local work = cjson.decode(encoded)
if work.phase ~= ARGV[3] or work.expiresAt <= now then return 0 end
work.phase = 'running'; work.expiresAt = now + ${LOCAL_WORK_LEASE_MS}
redis.call('HSET', KEYS[3], ARGV[1], cjson.encode(work))
return 1
`;
export const RELEASE_PROVIDER_QUOTA_SCRIPT = `
redis.call('ZREM', KEYS[1], ARGV[1]); redis.call('ZREM', KEYS[2], ARGV[1])
for i = 5, math.min(#KEYS, 10) do redis.call('ZREM', KEYS[i], ARGV[1]) end
if KEYS[11] then redis.call('HDEL', KEYS[11], ARGV[1]) end
if KEYS[12] then
  redis.call('ZREM', KEYS[12], ARGV[1]); redis.call('HDEL', KEYS[13], ARGV[1]); redis.call('ZREM', KEYS[14], ARGV[1])
  if redis.call('ZCARD', KEYS[1]) == 0 and redis.call('ZCARD', KEYS[12]) == 0 then redis.call('DEL', KEYS[15], KEYS[16]) end
end
if KEYS[17] then redis.call('HDEL', KEYS[17], ARGV[1]) end
if #KEYS >= 4 and tonumber(ARGV[2] or '-1') >= 0 then
  local clock = redis.call('TIME')
  local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
  redis.call('ZADD', KEYS[3], now, ARGV[1]); redis.call('HSET', KEYS[4], ARGV[1], ARGV[2])
  redis.call('PEXPIRE', KEYS[3], 120000); redis.call('PEXPIRE', KEYS[4], 120000)
end
return 1
`;
const RELEASE_UNSENT_PROVIDER_QUOTA_SCRIPT = `
${REFUND_UNSENT}
refundUnsent(KEYS[1], KEYS[2], ARGV[1])
${RELEASE_PROVIDER_QUOTA_SCRIPT}`;
const RELEASE_PACED_PROVIDER_QUOTA_SCRIPT = `
local id = ARGV[1]
if redis.call('ZSCORE', KEYS[2], id) then
  local input = tonumber(ARGV[3])
  local output = tonumber(ARGV[4])
  local window = tonumber(ARGV[5])
  local allowance = tonumber(ARGV[6])
  local duration = tonumber(ARGV[7])
  if input >= 0 and redis.call('HEXISTS', KEYS[18], id) == 1 then
    redis.call('HSET', KEYS[18], id, input)
  end
  local charge = allowance
  if output >= 0 then
    charge = math.min(output, math.max(allowance, math.ceil(output * window / math.max(1, duration))))
  end
  if charge > 0 then
    local clock = redis.call('TIME')
    local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
    redis.call('ZADD', KEYS[19], now, id); redis.call('HSET', KEYS[20], id, charge)
    redis.call('PEXPIRE', KEYS[19], 120000); redis.call('PEXPIRE', KEYS[20], 120000)
  end
end
${RELEASE_PROVIDER_QUOTA_SCRIPT}`;
export const BACKOFF_PROVIDER_QUOTA_SCRIPT = `
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
local untilAt = now + tonumber(ARGV[1])
local previous = tonumber(redis.call('GET', KEYS[1]) or '0')
if previous > untilAt then untilAt = previous end
redis.call('SET', KEYS[1], tostring(untilAt), 'PX', math.max(1, untilAt - now))
local target = tonumber(redis.call('HGET', KEYS[2], 'target') or ARGV[3])
if tonumber(ARGV[2]) == 429 then target = math.max(1, math.floor(target / 2)) end
redis.call('HSET', KEYS[2], 'target', target, 'changedAt', now, 'healthySince', 0, 'probeAt', 0, 'reason', 'provider-' .. ARGV[2] .. '-backoff')
return 1
`;
export const PROVIDER_QUOTA_ACCOUNTS_KEY = 'openpbl:provider-quota:v1:accounts';
const BINDING_GATE_KEY = 'openpbl:provider-quota:v1:binding-migration';
const BINDING_VERSION_KEY = 'openpbl:provider-quota:v1:binding-version';
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const localWorkKey = (account: string) => `openpbl:provider-quota:v1:{${account}}:local-work`;
function keys(receipt: Pick<ProviderQuotaLeaseReceipt, 'account' | 'model'>) {
  const prefix = `openpbl:provider-quota:v1:{${receipt.account}}`;
  return [`${prefix}:active`, `${prefix}:${receipt.model}:active`, `${prefix}:requests`, `${prefix}:tokens`,
    `${prefix}:${receipt.model}:requests`, `${prefix}:${receipt.model}:tokens`, `${prefix}:cooldown`, `${prefix}:capacity`, `${prefix}:completed`, `${prefix}:durations`];
}
const PROVIDER_KINDS = ['llm', 'image', 'video', 'tts'] as const;
function kindKeys(account: string) { return PROVIDER_KINDS.map(kind => `openpbl:provider-quota:v1:{${account}}:kind:${kind}:active`); }
function priorityKeys(receipt: Pick<ProviderQuotaLeaseReceipt, 'account' | 'model'>) {
  const prefix = `openpbl:provider-quota:v1:{${receipt.account}}`;
  return [`${prefix}:llm-core:active`, `${prefix}:${receipt.model}:llm-core:active`, `${prefix}:waiter-metadata`,
    `${prefix}:waiter-arrival`, `${prefix}:active-teachers`, `${prefix}:teacher-turn`, `${prefix}:dispatch-sequence`];
}
function pacingKeys(receipt: Pick<ProviderQuotaLeaseReceipt, 'account' | 'model'>) {
  const prefix = `openpbl:provider-quota:v1:{${receipt.account}}:${receipt.model}`;
  return [`${prefix}:short-input`, `${prefix}:short-finished`, `${prefix}:short-output`];
}
function releaseKeys(receipt: ProviderQuotaLeaseReceipt) {
  const priority = priorityKeys(receipt);
  return [...keys(receipt).slice(0, 2), ...keys(receipt).slice(8, 10), ...kindKeys(receipt.account),
    ...priority.slice(0, 2), priority[4]!, `openpbl:provider-quota:v1:{${receipt.account}}:waiters`,
    priority[2]!, priority[3]!, priority[5]!, priority[6]!, localWorkKey(receipt.account)];
}
function resolveQuota(request: ProviderQuotaRequest) {
  const config = currentGenerationSchedulingConfig();
  const group = config.providerQuotas.find(value => value.providerIds.includes(request.providerId) && value.kinds.includes(request.kind));
  // Explicit aliases share a group even if they use different credential IDs.
  // Unbound aliases with identical real credentials also share one account key.
  const account = digest(group ? `group:${group.id}` : `account:${request.accountKey ?? request.providerId}`);
  // Account capacity is independent of the incoming resource kind. Without
  // an explicit vendor quota, the operator's largest configured provider pool
  // initial is the common manual baseline, never a guessed model/vendor quota.
  const fallback: Quota = { concurrency: Math.max(...PROVIDER_KINDS.map(kind => config.pools[kind].initial)) };
  const kindConcurrency = Math.min(group?.verified ? group.concurrency : config.pools[request.kind].initial,
    generationCapacitySnapshot().pools[request.kind].max, request.maxConcurrency ?? Number.POSITIVE_INFINITY);
  const accountQuota: Quota = group ? { ...group, concurrency: group.verified ? group.concurrency : Math.min(group.concurrency, fallback.concurrency) } : fallback;
  const modelQuota: Quota = (request.modelId ? group?.models[request.modelId] : undefined) ?? accountQuota;
  const tokens = request.estimatedTokens ?? 0;
  if ((accountQuota.tokensPerMinute || modelQuota.tokensPerMinute) && (!Number.isFinite(tokens) || tokens <= 0)) {
    throw new Error('配置了令牌额度的供应商调用必须提供完整请求令牌预算');
  }
  if ([accountQuota, modelQuota].some(quota => quota.tokensPerMinute && tokens > quota.tokensPerMinute)) {
    throw Object.assign(new Error('单次请求令牌预算超过供应商分钟额度，请核实供应商额度配置'), { code: 'PROVIDER_TOKEN_QUOTA_TOO_SMALL', isRetryable: false });
  }
  // Unbound aliases may share one credential with LLM traffic. Only an
  // explicitly media-only account group can affirmatively waive its reserve.
  const coreReserved = group && !group.kinds.includes('llm') ? 0 : config.llmCoreReserved ?? 1;
  const window = providerShortWindow(request.kind, request.wireModelId) ?? providerShortWindow(request.kind, request.modelId);
  const input = request.pacingInputTokens;
  const pacingInput = Number.isSafeInteger(input) && input! > 0 ? input! : (window?.tokens ?? 0) + 1;
  const pacingOutput = window ? Math.ceil((window.outputTokensPerSecond ?? 0) * window.windowMs / 1_000) : 0;
  return { account, accountQuota, modelQuota, kindConcurrency, coreReserved, revision: config.revision, tokens, group,
    window, pacingInput, pacingOutput };
}
let redisModule: Promise<typeof import("@/lib/redis/client")> | undefined;
async function getClient(): Promise<RedisQuotaClient> {
  try {
    const { getRedisClient } = await (redisModule ??= import('@/lib/redis/client'));
    const client = await getRedisClient(); if (!client) throw new Error('Redis unavailable');
    return client as RedisQuotaClient;
  } catch (error) { throw new SharedProviderQuotaUnavailable('连接额度服务', error); }
}
function abortReason(signal: AbortSignal) { return signal.reason ?? new DOMException('Aborted', 'AbortError'); }
function drainCancelledProvider(signal: AbortSignal, stopHeartbeat: () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort!: () => void;
  const deadline = new Promise<{ kind: 'abandoned'; error: unknown }>(resolve => {
    abort = () => {
      stopHeartbeat();
      timer = setTimeout(() => resolve({ kind: 'abandoned', error: abortReason(signal) }), CANCELLED_PROVIDER_DRAIN_MS);
      timer.unref?.();
    };
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  return { deadline, dispose() { clearTimeout(timer); signal.removeEventListener('abort', abort); } };
}
// These are hints, never grants. Wake just one local probe per release. Redis
// may redirect it to another eligible teacher / model. Timers cover remote
// releases, missed wakeups and window expiry without a pub/sub dependency.
const sleepingProbes = new Map<string, Map<string, () => void>>();
function wakeQuotaProbe(account: string, nextId?: string) {
  const waiters = sleepingProbes.get(account);
  const wake = nextId ? waiters?.get(nextId) : waiters?.values().next().value;
  wake?.();
}
function waitForRetry(ms: number, signal: AbortSignal, receipt?: ProviderQuotaLeaseReceipt) {
  signal.throwIfAborted();
  return new Promise<boolean>(resolve => {
    const waiters = receipt && (sleepingProbes.get(receipt.account) ?? new Map<string, () => void>());
    const done = (handoff: boolean) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      if (receipt && waiters) {
        waiters.delete(receipt.leaseId);
        if (!waiters.size) sleepingProbes.delete(receipt.account);
      }
      resolve(handoff);
    };
    const onAbort = () => done(false);
    const timer = setTimeout(() => done(false), ms);
    signal.addEventListener('abort', onAbort, { once: true });
    if (receipt && waiters) {
      waiters.set(receipt.leaseId, () => done(true));
      sleepingProbes.set(receipt.account, waiters);
    }
  });
}
function retryAfter(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return;
  const source = error as { retryAfterMs?: number; responseHeaders?: Headers | Record<string, string>; headers?: Headers | Record<string, string> };
  if (Number.isFinite(source.retryAfterMs) && source.retryAfterMs! >= 0) return source.retryAfterMs;
  const responseHeaders = source.responseHeaders ?? source.headers;
  const raw = responseHeaders instanceof Headers ? responseHeaders.get('retry-after') : responseHeaders?.['retry-after'];
  if (!raw) return;
  const seconds = Number(raw);
  return Number.isFinite(seconds) ? Math.max(0, seconds * 1_000) : Math.max(0, Date.parse(raw) - Date.now()) || undefined;
}
/** Explicit recovery hook; never call merely because a process lease expired. */
export async function releaseProviderQuotaReceipt(receipt: ProviderQuotaLeaseReceipt, authority?: {
  epoch: string; bindingFingerprint: string; requireUnowned?: boolean;
}) {
  const client = await getClient();
  const script = authority ? `
if redis.call('GET', KEYS[18]) ~= ARGV[3] or redis.call('GET', KEYS[19]) ~= ARGV[4]
  or redis.call('EXISTS', KEYS[20]) == 1 then return -1 end
if ARGV[5] == 'unowned' and redis.call('HEXISTS', KEYS[17], ARGV[1]) == 1 then return 0 end
${RELEASE_PROVIDER_QUOTA_SCRIPT}` : RELEASE_PROVIDER_QUOTA_SCRIPT;
  const result = await boundedQuotaEval(client, script, { keys: [...releaseKeys(receipt),
    ...(authority ? [PROVIDER_QUOTA_EPOCH_KEY, BINDING_VERSION_KEY, BINDING_GATE_KEY] : [])],
  arguments: [receipt.leaseId, '-1', ...(authority ? [authority.epoch, authority.bindingFingerprint, authority.requireUnowned ? 'unowned' : ''] : [])] });
  if (Number(result) !== 1) throw new Error('Provider quota authority changed; no admission was released');
}
type ProviderUsage = { inputTokens?: number; outputTokens?: number };
const held = new AsyncLocalStorage<{ identities: ReadonlySet<string>; request: ProviderQuotaRequest;
  publishResult: () => Promise<void>; recordUsage?: (usage: ProviderUsage) => void }>();
/** A lower transport layer must inherit this exact account/model identity from
 * its authoring wrapper so wrapping both layers never double-claims a quota. */
export function currentScheduledProviderRequest(): ProviderQuotaRequest | undefined { return held.getStore()?.request; }
/** Call only after the immutable provider result has been durably recorded. */
export async function publishCurrentProviderResult(): Promise<void> { await held.getStore()?.publishResult(); }
/** A transport with an authoritative finish receipt can refine its host estimate. */
export function recordCurrentProviderUsage(usage: ProviderUsage) { held.getStore()?.recordUsage?.(usage); }

function settledPacingTokens(count?: number): string {
  return Number.isSafeInteger(count) && count! >= 0 ? String(count) : '-1';
}

// Requests waiting for a local resource slot have not polled Redis yet.
const localAdmissionWaiters = new Map<string, Set<() => void>>();

export async function withScheduledProviderCall<T>(request: ProviderQuotaRequest, work: () => Promise<T>): Promise<T> {
  const admission = providerAdmissionDeadline(request.signal, request.durableLedger === 'postgres');
  const observation = request.durableLedger === 'postgres' ? observeParkableAdmission(request.kind, () => admission.park(request.kind)) : undefined;
  const queuedAt = performance.now(); let queueRecorded = false;
  const endWait = trackResourceWait(request.kind);
  const recordQueue = () => {
    endWait();
    if (!queueRecorded) {
      queueRecorded = true;
      const duration = Math.max(0, performance.now() - queuedAt);
      recordGenerationTiming('resource-queue', duration);
      recordGenerationTiming(`wait-${request.kind}`, duration);
    }
  };
  try {
  await refreshGenerationScheduling();
  let quota = resolveQuota(request);
  const model = digest(request.modelId ?? request.kind);
  let identity = `${quota.account}:${model}:${request.kind}`;
  // Inherited admission already owns the exact account/model permit.
  const inherited = held.getStore();
  if (inherited?.request.durableLedger === 'postgres') inherited.request.signal?.throwIfAborted();
  if (inherited?.identities.has(identity)) {
    queueRecorded = true;
    return work();
  }
  let epoch = await ensureProviderQuotaEpoch(request.durableLedger === 'postgres').catch(error => {
    if (error?.code === 'REDIS_COMMAND_TIMEOUT') throw new SharedProviderQuotaUnavailable('确认派发状态', error);
    throw error;
  });
  let receipt: ProviderQuotaLeaseReceipt = { schemaVersion: 1, account: quota.account, model, leaseId: randomUUID(), epoch, kind: request.kind };
  let unsentProbeRetries = 0;
  let handoff = false;
  // Subscribe before yielding the local slot. Never await this backoff while
  // holding it. Infrastructure retries must keep their own full delay.
  const defer = (delayMs: number, waiting?: ProviderQuotaLeaseReceipt) =>
    ({ admitted: false as const, resume: waitForRetry(delayMs, admission.signal, waiting) });
  const waitingAccounts = new Set<string>();
  let watching: Set<() => void> | undefined;
  let watchingKey: string | undefined;
  const teacher = digest(request.key ?? courseGenerationSchedulingKey() ?? 'unscoped');
  const requestClass = request.kind === 'llm' ? request.llmClass ?? 'core' : 'other';
  try {
  for (;;) {
    admission.signal.throwIfAborted();
    // Capture identity and its binding version together before queueing. A
    // refresh while queued cannot pair a new fingerprint with an old account.
    quota = resolveQuota(request); receipt.account = quota.account; identity = `${quota.account}:${model}:${request.kind}`;
    const { window, pacingInput, pacingOutput } = quota;
    const dispatchBinding = schedulingAccountBindingFingerprint(currentGenerationSchedulingConfig());
    const dispatchRevision = quota.revision;
    waitingAccounts.add(receipt.account);
    const dispatchKey = `${receipt.account}:${request.kind}`;
    if (request.durableLedger === 'postgres' && watchingKey !== dispatchKey) {
      watching?.delete(admission.noteDispatch);
      if (watchingKey && !watching?.size) localAdmissionWaiters.delete(watchingKey);
      watchingKey = dispatchKey;
      watching = localAdmissionWaiters.get(dispatchKey) ?? new Set();
      watching.add(admission.noteDispatch);
      localAdmissionWaiters.set(dispatchKey, watching);
    }
    const result = await withGenerationResource(request.kind, async (): Promise<ReturnType<typeof defer> | { admitted: true; value: T | Promise<T> }> => {
      const client = await getClient();
      let values: unknown;
      try {
        admission.signal.throwIfAborted();
        values = await boundedQuotaEval(client, ACQUIRE_PROVIDER_QUOTA_SCRIPT, { keys: [...keys(receipt), PROVIDER_QUOTA_EPOCH_KEY, PROVIDER_QUOTA_ACCOUNTS_KEY, `openpbl:provider-quota:v1:{${receipt.account}}:metadata`, `openpbl:provider-quota:v1:{${receipt.account}}:waiters`, BINDING_GATE_KEY, BINDING_VERSION_KEY, ...kindKeys(receipt.account), ...priorityKeys(receipt), ...pacingKeys(receipt), localWorkKey(receipt.account)], arguments: [receipt.leaseId,
          String(quota.accountQuota.concurrency), String(quota.modelQuota.concurrency),
          String(quota.accountQuota.requestsPerMinute ?? 0), String(quota.accountQuota.tokensPerMinute ?? 0),
          String(quota.modelQuota.requestsPerMinute ?? 0), String(quota.modelQuota.tokensPerMinute ?? 0), String(quota.tokens), providerCanIncrease(quota.group) ? '1' : '0', epoch, receipt.account, request.providerId, quota.group?.id ?? '', request.kind, dispatchBinding, request.kind, String(quota.kindConcurrency), String(dispatchRevision), requestClass, String(quota.coreReserved), teacher,
          String(window?.windowMs ?? 0), String(window?.requests ?? 0), String(window?.tokens ?? 0), String(pacingInput), String(pacingOutput), String(window?.maxInFlight ?? 0),
          keys({ account: receipt.account, model: request.wireModelId ? digest(request.wireModelId) : model })[1], String(currentGenerationExecution()?.queueTicketId ?? ''), request.modelId ?? request.kind, String(currentGenerationExecution()?.pagePriority ?? 2), handoff ? 'handoff' : 'poll'] });
        if (!Array.isArray(values) || values.length < 2) throw new Error('Invalid shared quota response');
      } catch (error) {
        // An acquire response can be lost after Redis reserved a permit. No
        // provider work ran, so record not-sent evidence and safely reconcile
        // this exact receipt instead of leaking capacity or buying a retry.
        let settled = true;
        try { await request.onSettled?.(receipt, 'not-sent'); } catch { settled = false; }
        const released = await boundedQuotaEval(client, RELEASE_UNSENT_PROVIDER_QUOTA_SCRIPT, {
          keys: releaseKeys(receipt), arguments: [receipt.leaseId],
        }).catch(() => null);
        if (Number(released) === 1) wakeQuotaProbe(receipt.account);
        admission.signal.throwIfAborted();
        if (settled && Number(released) === 1 && request.durableLedger === 'postgres' && unsentProbeRetries < 2
          && error && typeof error === 'object' && 'code' in error && error.code === 'REDIS_COMMAND_TIMEOUT') {
          // The old permit is reconciled before a new identity enters the queue.
          // Back off outside the local slot so sibling pages can keep advancing.
          receipt = { ...receipt, leaseId: randomUUID() };
          unsentProbeRetries++;
          return defer(1_000 * unsentProbeRetries + Math.floor(Math.random() * 500));
        }
        throw error instanceof SharedProviderQuotaUnavailable ? error : new SharedProviderQuotaUnavailable('领取派发名额', error);
      }
      if (Number(values[0]) === -2 || Number(values[0]) === -3) {
        await refreshGenerationScheduling(true);
        if (Number(values[0]) === -3 && dispatchBinding === schedulingAccountBindingFingerprint(currentGenerationSchedulingConfig())) {
          throw Object.assign(new Error('供应商额度账号绑定身份尚未激活或与数据库不一致，已暂停新派发'), { code: 'PROVIDER_QUOTA_BINDING_CONFLICT', isRetryable: false });
        }
        quota = resolveQuota(request); receipt.account = quota.account; identity = `${quota.account}:${model}:${request.kind}`;
        return defer(250);
      }
      if (Number(values[0]) === -4) {
        await refreshGenerationScheduling(true);
        if (currentGenerationSchedulingConfig().revision <= dispatchRevision) throw Object.assign(new Error('共享账号额度配置版本领先于本进程，已暂停旧配置派发'), { code: 'PROVIDER_QUOTA_CONFIG_STALE', isRetryable: true });
        return defer(50);
      }
      if (Number(values[0]) === -1) {
        epoch = await ensureProviderQuotaEpoch(request.durableLedger === 'postgres', true);
        receipt.epoch = epoch;
        return defer(50);
      }
      // An unavailable account only occupies a resource slot for this atomic
      // probe. Backoff happens outside the pool, so other accounts keep moving.
      if (Number(values[0]) === 0) {
        admission.observeDispatch(Number(values[2]));
        if (typeof values[3] === 'string') wakeQuotaProbe(receipt.account, values[3]);
      }
      if (Number(values[0]) !== 1) return defer(Math.max(50, Math.min(1_000, Number(values[1]) || 250)), receipt);
      if (Number(values[2]) === 1) wakeQuotaProbe(receipt.account);
      let started = false;
      observation?.acquired();
      let endObservation: ((success: boolean) => void) | undefined;
      let startedAt = 0;
      let heartbeat: ReturnType<typeof setInterval> | undefined;
      const stopHeartbeat = () => { if (heartbeat) clearInterval(heartbeat); };
      let cancellation: ReturnType<typeof drainCancelledProvider> | undefined;
      let abandoned = false;
      const touch = (phase: 'pending' | 'running') => boundedQuotaEval(client, TOUCH_LOCAL_WORK_SCRIPT, {
        keys: [...keys(receipt).slice(0, 2), localWorkKey(receipt.account), PROVIDER_QUOTA_EPOCH_KEY],
        arguments: [receipt.leaseId, epoch, phase],
      });
      let pacedUsage: ProviderUsage | undefined;
      let outcome: 'response' | 'rejected' | 'unknown' | 'not-sent' = 'not-sent';
      let early = false;
      let signalResult!: () => void;
      let releaseResult!: () => void;
      const published = new Promise<void>(resolve => { signalResult = resolve; });
      const released = new Promise<void>(resolve => { releaseResult = resolve; });
      try {
        admission.signal.throwIfAborted();
        await request.onLease?.(receipt);
        admission.signal.throwIfAborted();
        if (Number(await touch('pending').catch(error => { throw new SharedProviderQuotaUnavailable('核对发送前许可', error); })) !== 1) {
          throw new SharedProviderQuotaUnavailable('发送前许可已失效');
        }
        admission.signal.throwIfAborted();
        if (inherited?.request.durableLedger === 'postgres') inherited.request.signal?.throwIfAborted();
        watching?.delete(admission.noteDispatch);
        for (const observe of localAdmissionWaiters.get(dispatchKey) ?? []) observe();
        admission.stop();
        heartbeat = setInterval(() => { void touch('running').catch(() => {}); }, LOCAL_WORK_LEASE_MS / 3);
        heartbeat.unref?.();
        if (request.durableLedger === 'postgres' && request.signal) {
          cancellation = drainCancelledProvider(request.signal, stopHeartbeat);
        }
        if (request.kind === 'llm') endObservation = observedModelCapacity.start();
        recordQueue(); started = true; startedAt = performance.now();
        const pending = Promise.resolve(held.run({ identities: new Set([...(held.getStore()?.identities ?? []), identity]), request,
          recordUsage: window?.tokens ? usage => { pacedUsage = usage; } : undefined,
          publishResult: () => { signalResult(); return released; } }, work));
        const settled = pending.then(value => ({ kind: 'value' as const, value }), error => ({ kind: 'error' as const, error }));
        const choices = [settled, published.then(() => ({ kind: 'published' as const })), ...(cancellation ? [cancellation.deadline] : [])];
        const next = await Promise.race(choices);
        if (next.kind === 'abandoned') { abandoned = true; throw next.error; }
        if (next.kind === 'error') throw next.error;
        endObservation?.(true);
        outcome = 'response';
        reportGenerationResourceCompletion(request.kind, Math.max(0, performance.now() - startedAt));
        if (next.kind === 'published') {
          early = true;
          if (!cancellation) return { admitted: true, value: pending };
          const remaining = Promise.race([settled, cancellation.deadline]).then(result => {
            if (result.kind !== 'value') throw result.error;
            return result.value;
          }).finally(cancellation.dispose);
          // Quota settlement may still be in progress when download exits.
          void remaining.catch(() => undefined);
          return { admitted: true, value: remaining };
        }
        return { admitted: true, value: next.value };
      } catch (error) {
        endObservation?.(false);
        const status = error && typeof error === 'object' ? Number((error as { status?: number; statusCode?: number }).statusCode
          ?? (error as { status?: number }).status) : 0;
        const finished = Boolean(error && typeof error === 'object' && 'providerExecutionFinished' in error && error.providerExecutionFinished === true);
        // Gateway/transport errors do not prove the provider stopped remote execution.
        const gatewayUncertain = request.durableLedger === 'postgres' && [408, 502, 504].includes(status);
        const known = !abandoned && (finished || (request.outcomeIsKnown?.(error) ?? (!gatewayUncertain && status >= 400 && status <= 599)));
        // A stalled callback may resume after we leave. Only a settled callback
        // can use a false invocation marker as proof of a not-sent request.
        outcome = abandoned ? 'unknown' : !started || request.wasProviderInvoked?.() === false ? 'not-sent' : known ? 'rejected' : 'unknown';
        if (!abandoned && (status === 429 || status === 503)) {
          const backoff = retryAfter(error) ?? (status === 429 ? 30_000 : 5_000);
          await boundedQuotaEval(client, BACKOFF_PROVIDER_QUOTA_SCRIPT, { keys: keys(receipt).slice(6,8), arguments: [String(backoff), String(status), String(quota.accountQuota.concurrency)] }).catch(() => {});
        }
        throw error;
      } finally {
        stopHeartbeat();
        if (!early) cancellation?.dispose();
        const elapsed = started ? Math.max(0, performance.now() - startedAt) : 0;
        if (started) recordGenerationTiming(request.kind === 'llm' ? 'model' : request.kind, elapsed);
        // DB settlement precedes deletion. Bootstrap holds a row lock while
        // restoring reserved/unknown rows, so it cannot reinsert a completed
        // permit after this release.
        let settlementSaved = true;
        try { await request.onSettled?.(receipt, outcome); }
        catch (error) { settlementSaved = false; console.error('[generation-quota] outcome persistence failed; retain request ledger and permit', error); }
        if (outcome !== 'unknown' && (request.durableLedger !== 'postgres' || settlementSaved)) {
          try {
            const completion = outcome === 'response' ? String(elapsed) : '-1';
            const argumentsForRelease = [receipt.leaseId, completion];
            if (outcome === 'not-sent') {
              await boundedQuotaEval(client, RELEASE_UNSENT_PROVIDER_QUOTA_SCRIPT, {
                keys: releaseKeys(receipt), arguments: argumentsForRelease,
              });
            } else if (window?.tokens) {
              const chargeOutput = outcome === 'response' ? pacingOutput : 0;
              await boundedQuotaEval(client, RELEASE_PACED_PROVIDER_QUOTA_SCRIPT, {
                keys: [...releaseKeys(receipt), ...pacingKeys(receipt)],
                arguments: [...argumentsForRelease, settledPacingTokens(pacedUsage?.inputTokens),
                  settledPacingTokens(pacedUsage?.outputTokens), String(window.windowMs), String(chargeOutput), String(elapsed)],
              });
            } else {
              await boundedQuotaEval(client, RELEASE_PROVIDER_QUOTA_SCRIPT, { keys: releaseKeys(receipt), arguments: argumentsForRelease });
            }
            wakeQuotaProbe(receipt.account);
          }
          catch (error) {
            console.error('[generation-quota] release requires reconciliation', { receipt, message: error instanceof Error ? error.message : 'Redis unavailable' });
          }
        } else {
          // Local execution has relinquished the slot. Keep uncertain accounting
          // and remove it from the live short-window pacing lane.
          await boundedQuotaEval(client, "return redis.call('HDEL', KEYS[1], ARGV[1])", {
            keys: [localWorkKey(receipt.account)], arguments: [receipt.leaseId],
          }).catch(() => {});
        }
        // A callback that publishes after the bounded drain can still unwind.
        releaseResult();
      }
    }, { signal: admission.signal, key: request.key, llmClass: request.kind === 'llm' ? request.llmClass ?? 'core' : undefined, recordCompletion: false, recordQueue: false });
    if (result.admitted) return result.value;
    handoff = await result.resume;
  }
  } finally {
    watching?.delete(admission.noteDispatch);
    if (watchingKey && localAdmissionWaiters.get(watchingKey) === watching && !watching?.size) localAdmissionWaiters.delete(watchingKey);
    try {
      const client = await getClient();
      for (const account of waitingAccounts) {
        const priority = priorityKeys({ account, model });
        await boundedQuotaEval(client, `
          redis.call('ZREM', KEYS[1], ARGV[1]); redis.call('HDEL', KEYS[2], ARGV[1]); redis.call('ZREM', KEYS[3], ARGV[1])
          if redis.call('ZCARD', KEYS[4]) == 0 and redis.call('ZCARD', KEYS[1]) == 0 then redis.call('DEL', KEYS[5], KEYS[6]) end
          return 1`, { keys: [`openpbl:provider-quota:v1:{${account}}:waiters`, priority[2]!, priority[3]!,
          keys({ account, model })[0]!, priority[5]!, priority[6]!], arguments: [receipt.leaseId] });
      }
    } catch { /* Waiting metadata expires; active permits never do. */ }
  }
  } finally { observation?.done(); admission.stop(); recordQueue(); }
}

/** List only exact current occupancy, pruning reservations that never crossed
 * the dispatch fence. An absent owner alone does not settle a paid request. */
export async function readUnownedProviderQuotaAdmissions(): Promise<Array<{ account: string; leaseId: string }>> {
  const client = await getClient();
  const rows = await boundedQuotaEval(client, `
    ${REDIS_CLOCK}
    ${READ_LOCAL_WORK}
    local unowned = {}
    for _, account in ipairs(redis.call('SMEMBERS', KEYS[1])) do
      local prefix = 'openpbl:provider-quota:v1:{' .. account .. '}'
      local active = prefix .. ':active'
      local ownership = prefix .. ':local-work'
      readLocalWork(active, ownership)
      for _, id in ipairs(redis.call('ZRANGE', active, 0, -1)) do
        if redis.call('HEXISTS', ownership, id) == 0 then table.insert(unowned, {account, id}) end
      end
    end
    return unowned
  `, { keys: [PROVIDER_QUOTA_ACCOUNTS_KEY], arguments: [] });
  if (!Array.isArray(rows)) throw new SharedProviderQuotaUnavailable('读取名额占用状态');
  return rows.map(([account, leaseId]) => ({ account, leaseId }));
}

function providerCanIncrease(group?: ProviderQuotaGroup): boolean {
  if (!group?.verified || currentGenerationSchedulingConfig().mode !== 'automatic') return false;
  const { pressure } = generationCapacitySnapshot();
  const limits = currentGenerationSchedulingConfig().pressure;
  return !!pressure && [pressure.cpu, pressure.memoryAvailable, pressure.eventLoopP95Ms, pressure.databaseWaitP95Ms].every(value => typeof value === 'number' && Number.isFinite(value))
    && pressure.cpu <= limits.cpu && pressure.memoryAvailable >= limits.memoryAvailable
    && pressure.eventLoopP95Ms <= limits.eventLoopP95Ms && pressure.databaseWaitP95Ms! <= limits.databaseWaitP95Ms;
}

export type ProviderQuotaRuntimeSnapshot = { account: string; providerId: string; groupId?: string; kind?: string;
  models?: Array<{ name: string; active: number; queued: number; limit: number; maxInFlight: number; windowTokens: number; windowMs: number }>;
  active: number; queued: number; target: number | null; cooldownUntil: number; reason: string };
/** Shared Redis values include unknown paid calls retained across worker restarts.
 * This aggregate is returned only by the administrator settings endpoint. */
export async function readSharedProviderQuotaSnapshots(): Promise<ProviderQuotaRuntimeSnapshot[]> {
  const client = await getClient();
  const raw = await boundedQuotaEval(client, `
    local clock = redis.call('TIME')
    local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
    local rows = {}
    if redis.call('EXISTS', KEYS[2]) == 0 then
      local cursor = '0'; local batches = 0
      repeat
        local page = redis.call('SCAN', cursor, 'MATCH', 'openpbl:provider-quota:v1:*:active', 'COUNT', 500)
        cursor = page[1]; batches = batches + 1
        for _, key in ipairs(page[2]) do
          local account = string.match(key, '^openpbl:provider%-quota:v1:{([a-f0-9]+)}:active$')
          if account then redis.call('SADD', KEYS[1], account) end
        end
        if batches > 200 then break end
      until cursor == '0'
      if cursor == '0' then redis.call('SET', KEYS[2], '1') end
    end
    for _, account in ipairs(redis.call('SMEMBERS', KEYS[1])) do
      local prefix = 'openpbl:provider-quota:v1:{' .. account .. '}'
      local active = redis.call('ZCARD', prefix .. ':active')
      for _, entry in ipairs(redis.call('ZRANGEBYSCORE', prefix .. ':waiters', '-inf', now - 5000)) do
        redis.call('ZREM', prefix .. ':waiters', entry)
        redis.call('HDEL', prefix .. ':waiter-metadata', entry); redis.call('ZREM', prefix .. ':waiter-arrival', entry)
      end
      local queued = redis.call('ZCARD', prefix .. ':waiters')
      local seenAt = tonumber(redis.call('HGET', prefix .. ':metadata', 'seenAt') or '0')
      if active > 0 or queued > 0 or seenAt > now - 1800000 then
        local queuedByModel = {}
        for _, value in ipairs(redis.call('HVALS', prefix .. ':waiter-metadata')) do
          local waiter = cjson.decode(value)
          queuedByModel[waiter.model] = (queuedByModel[waiter.model] or 0) + 1
        end
        local models = {}
        for _, field in ipairs(redis.call('HKEYS', prefix .. ':metadata')) do
          if string.sub(field, 1, 6) == 'model:' then
            local m = cjson.decode(redis.call('HGET', prefix .. ':metadata', field))
            table.insert(models, {m.name, redis.call('ZCARD', m.model), queuedByModel[m.model] or 0,
              m.limit, m.maxInFlight, m.windowTokens, m.windowMs})
          end
        end
        table.insert(rows, {account, redis.call('HGET', prefix .. ':metadata', 'providerId') or '',
          redis.call('HGET', prefix .. ':metadata', 'groupId') or '', redis.call('HGET', prefix .. ':metadata', 'kind') or '',
          active, queued, redis.call('HGET', prefix .. ':capacity', 'target') or '',
          redis.call('GET', prefix .. ':cooldown') or '0', redis.call('HGET', prefix .. ':capacity', 'reason') or 'initial', models})
      end
    end
    return rows
  `, { keys: [PROVIDER_QUOTA_ACCOUNTS_KEY, 'openpbl:provider-quota:v1:accounts-index-ready'], arguments: [] });
  if (!Array.isArray(raw)) throw new SharedProviderQuotaUnavailable('读取供应商运行状态');
  return raw.map(row => {
    const values = row as Array<string | number>;
    const models = Array.isArray(values[9]) ? values[9].map(([name, active, queued, limit, maxInFlight, windowTokens, windowMs]) =>
      ({ name: String(name), active: Number(active), queued: Number(queued), limit: Number(limit),
        maxInFlight: Number(maxInFlight), windowTokens: Number(windowTokens), windowMs: Number(windowMs) })) : [];
    return { ...(models.length ? { models } : {}), account: String(values[0]), providerId: String(values[1]), groupId: String(values[2]) || undefined,
      kind: String(values[3]) || undefined, active: Number(values[4]), queued: Number(values[5]),
      target: values[6] === '' ? null : Number(values[6]), cooldownUntil: Number(values[7]), reason: String(values[8]) };
  });
}

/** Limit/rate changes keep account identity. Alias/group/kind changes require a
 * fenced idle migration because they would otherwise create a second namespace. */
export function schedulingAccountBindingFingerprint(config: Pick<GenerationSchedulingConfig, 'providerQuotas'>): string {
  return digest(JSON.stringify(config.providerQuotas.map(group => ({ id: group.id, providerIds: [...group.providerIds].sort(), kinds: [...group.kinds].sort() }))
    .sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)));
}
export type ProviderQuotaBindingMigration = { token: string; next: string };
export async function beginProviderQuotaBindingMigration(previous: string, next: string): Promise<ProviderQuotaBindingMigration> {
  await ensureProviderQuotaEpoch(false);
  const client = await getClient(); const token = randomUUID();
  const result = await boundedQuotaEval(client, `
    if redis.call('EXISTS', KEYS[1]) == 1 then return 0 end
    redis.call('SET', KEYS[1], ARGV[1], 'PX', 30000)
    local cursor = '0'
    local batches = 0
    repeat
      local page = redis.call('SCAN', cursor, 'MATCH', 'openpbl:provider-quota:v1:*:active', 'COUNT', 500)
      cursor = page[1]; batches = batches + 1
      for _, key in ipairs(page[2]) do
        if redis.call('ZCARD', key) > 0 then redis.call('DEL', KEYS[1]); return 0 end
      end
      if batches > 200 then redis.call('DEL', KEYS[1]); return -1 end
    until cursor == '0'
    for _, account in ipairs(redis.call('SMEMBERS', KEYS[3])) do
      local clock = redis.call('TIME')
      local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
      local waiting = 'openpbl:provider-quota:v1:{' .. account .. '}:waiters'
      redis.call('ZREMRANGEBYSCORE', waiting, '-inf', now - 5000)
      if redis.call('ZCARD', waiting) > 0 then redis.call('DEL', KEYS[1]); return 0 end
    end
    local current = redis.call('GET', KEYS[2])
    if current and current ~= ARGV[2] then redis.call('DEL', KEYS[1]); return -2 end
    redis.call('SET', KEYS[2], ARGV[2])
    return 1
  `, { keys: [BINDING_GATE_KEY, BINDING_VERSION_KEY, PROVIDER_QUOTA_ACCOUNTS_KEY], arguments: [token, previous] });
  if (Number(result) !== 1) throw Object.assign(new Error('供应商账号绑定仅可在共享额度无在途和等待请求且身份可确认时修改；现有请求及未知结果均保留'), { code: 'PROVIDER_QUOTA_BINDING_BUSY', isRetryable: false });
  return { token, next };
}
export async function finishProviderQuotaBindingMigration(migration: ProviderQuotaBindingMigration, committed: boolean): Promise<void> {
  const client = await getClient();
  const result = await boundedQuotaEval(client, `
    if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
    if ARGV[3] == '1' then redis.call('SET', KEYS[2], ARGV[2]) end
    redis.call('DEL', KEYS[1]); return 1
  `, { keys: [BINDING_GATE_KEY, BINDING_VERSION_KEY], arguments: [migration.token, migration.next, committed ? '1' : '0'] });
  if (Number(result) !== 1) throw Object.assign(new Error('额度账号配置已保存但身份激活未完成，已暂停新绑定派发，请恢复共享额度服务并核实配置'), { code: 'PROVIDER_QUOTA_BINDING_CONFLICT', isRetryable: false });
}

/** Caller must hold the settings DB lock and have read this exact pending
 * receipt alongside a committed config whose fingerprint equals `next`.
 * A receipt, rather than the config alone, authorizes retry after gate expiry. */
export async function activatePersistedProviderQuotaBindingMigration(receipt: { previous: string; next: string; token: string }): Promise<void> {
  await ensureProviderQuotaEpoch(false);
  const client = await getClient();
  const result = await boundedQuotaEval(client, `
    local current = redis.call('GET', KEYS[2])
    if current == ARGV[3] then return 2 end
    if current ~= ARGV[2] then return -2 end
    local gate = redis.call('GET', KEYS[1])
    if gate and gate ~= ARGV[1] then return 0 end
    local cursor = '0'
    local batches = 0
    repeat
      local page = redis.call('SCAN', cursor, 'MATCH', 'openpbl:provider-quota:v1:*:active', 'COUNT', 500)
      cursor = page[1]; batches = batches + 1
      for _, key in ipairs(page[2]) do
        if redis.call('ZCARD', key) > 0 then return 0 end
      end
      if batches > 200 then return -1 end
    until cursor == '0'
    local clock = redis.call('TIME')
    local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)
    for _, account in ipairs(redis.call('SMEMBERS', KEYS[3])) do
      local waiting = 'openpbl:provider-quota:v1:{' .. account .. '}:waiters'
      redis.call('ZREMRANGEBYSCORE', waiting, '-inf', now - 5000)
      if redis.call('ZCARD', waiting) > 0 then return 0 end
    end
    redis.call('SET', KEYS[2], ARGV[3])
    if gate then redis.call('DEL', KEYS[1]) end
    return 1
  `, { keys: [BINDING_GATE_KEY, BINDING_VERSION_KEY, PROVIDER_QUOTA_ACCOUNTS_KEY], arguments: [receipt.token, receipt.previous, receipt.next] });
  if (![1, 2].includes(Number(result))) throw Object.assign(new Error('调度配置已保存，供应商账号绑定待安全激活；在途、未知结果或身份冲突尚未解除'), {
    code: 'PROVIDER_QUOTA_BINDING_PENDING', isRetryable: true,
  });
}
