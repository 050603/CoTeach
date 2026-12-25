/** Local operator entry. Read-only unless the exact version, cycle, strategy
 * and a new operator-supplied idempotency key are explicitly selected. */
import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';

async function main() {
  const { values } = parseArgs({ options: {
    'job-id': { type: 'string' }, 'deployment-secrets': { type: 'boolean' }, help: { type: 'boolean' },
    queue: { type: 'boolean' }, 'expected-version': { type: 'string' }, 'request-id': { type: 'string' },
    'cycle-id': { type: 'string' }, strategy: { type: 'string' }, 'authorize-replacement': { type: 'boolean' },
  } });
  if (values.help) {
    console.log('node --conditions=import --import tsx scripts/inspect-course-generation.ts --job-id <id> [--deployment-secrets]');
    console.log('仅在确认计划后追加 --queue --expected-version <version> --cycle-id <cycleId> --strategy <strategy> --request-id <uniqueId> [--authorize-replacement]');
    return;
  }
  const jobId = values['job-id'];
  if (!jobId) throw new Error('需要 --job-id');
  if (!process.env.DATABASE_URL && values['deployment-secrets']) {
    process.env.DATABASE_URL = (await readFile('deploy/secrets/database_url.txt', 'utf8')).trim();
  }
  if (!process.env.DATABASE_URL) throw new Error('需要 DATABASE_URL 或 --deployment-secrets');
  const { prisma } = await import('../src/lib/db/client');
  try {
    const { projectGenerationJob } = await import('../src/lib/course-generation/job-storage');
    const { courseGenerationRecoveryCapability, recoverCourseGeneration } = await import('../src/lib/course-generation/recovery');
    const row = await prisma.generationJob.findUnique({ where: { id: jobId } });
    if (!row || (row.jobType !== 'COURSE_DESIGN' && row.jobType !== 'COURSE_CONTENT')) throw new Error('未找到课程设计或制作任务');
    const kind = row.jobType === 'COURSE_DESIGN' ? 'design' : 'content';
    const job = projectGenerationJob(row);
    const plan = await courseGenerationRecoveryCapability(kind, job);
    if (values.queue) {
      const cycle = values['cycle-id'];
      const selected = cycle === plan.cycleId ? plan : plan.interruptedPages?.find(page => page.cycleId === cycle);
      if (!selected || job.status !== 'failed' || Number(values['expected-version']) !== job.version
        || !cycle || !values['request-id'] || !values.strategy || !plan.available) throw new Error('请核对当前失败任务、版本、恢复范围和命令编号');
      if (selected === plan && values.strategy !== plan.strategy) throw new Error('恢复策略不匹配');
      if ((selected !== plan || !['resume', 'recompile'].includes(values.strategy)) && !values['authorize-replacement']) {
        throw new Error('替换稿件可能产生新费用，请确认供应商状态和调用预算后显式授权');
      }
      const queued = await recoverCourseGeneration(kind, job.courseId, {
        expectedVersion: job.version, requestId: values['request-id'], expectedJobId: job.id,
        expectedCycleId: cycle, expectedStrategy: values.strategy,
        ...(selected !== plan ? { interruptedPageCycleId: cycle } : {}),
      }, job.requestedBy ?? undefined);
      console.log(JSON.stringify({ id: queued?.id, version: queued?.version, status: queued?.status }));
      return;
    }
    // Do not print free-form provider errors, prompt bodies, manuscript text,
    // student content, credentials or arbitrary checkpoint payloads.
    const [diagnostics] = await prisma.$queryRaw`
      SELECT state->>'code' AS code, state->>'stage' AS stage, state->>'artifactId' AS artifact,
        state->'localFailures' AS "failedPages", jsonb_array_length(coalesce(state->'runtimeIssues','[]'::jsonb)) AS "runtimeIssueCount"
      FROM "GenerationCheckpoint" WHERE "jobId" = ${jobId} AND step = 'failure:current'` as unknown[];
    const calls = await prisma.$queryRaw`
      SELECT state->>'callId' AS id, state->>'source' AS source, state->>'purpose' AS purpose,
        state->>'pageId' AS page, state->>'sectionId' AS section, state->>'modelId' AS model,
        state->>'requestFingerprint' AS fingerprint, state->>'outcome' AS outcome,
        state->'totalTokens' AS tokens, state->'queueMs' AS "queueMs", state->'durationMs' AS "durationMs"
      FROM "GenerationCheckpoint" WHERE "jobId" = ${jobId} AND starts_with(step,'model-usage:') AND step <> 'model-usage:status'
      ORDER BY state->>'startedAt', step`;
    const { available, category, strategy, artifactId, stage, cycleId, requestState, remainingContentCalls, interruptedPages } = plan;
    console.log(JSON.stringify({ jobId, kind, version: job.version, status: job.status, attempt: job.attempt, step: job.step,
      progress: job.progress, scenesGenerated: job.scenesGenerated, totalScenes: job.totalScenes, diagnostics,
      recovery: { available, category, strategy, artifactId, stage, cycleId, requestState, remainingContentCalls, interruptedPages },
      tokenUsageIncomplete: job.tokenUsageIncomplete, calls }, null, 2));
  } finally { await prisma.$disconnect(); }
}

main().catch(error => {
  console.error(error instanceof Error && /^[\u4e00-\u9fa5]/u.test(error.message) ? error.message.split('\n')[0] : '无法检查或继续任务，请核对数据库、请求身份与当前状态');
  process.exitCode = 1;
});
