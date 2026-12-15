import path from 'node:path';

/** Build-time observation for the disposable acceptance worker. The real
 * modules still own every read, request, commit and retry. A selected barrier
 * notifies the parent and pauses until this child is terminated. */
export function workerCheckpointBarriers(root) {
  const directory = path.join(root, 'src/lib/course-generation');
  return { name: 'acceptance-worker-boundaries', setup(builder) {
    builder.onResolve({ filter: /(?:^|\/)(checkpoint-storage|job-storage)$/ }, async args => {
      if (args.pluginData?.resolvedBoundary) return;
      const resolved = await builder.resolve(args.path, { importer: args.importer, resolveDir: args.resolveDir,
        kind: args.kind, pluginData: { resolvedBoundary: true } });
      if (!resolved.path || path.dirname(resolved.path) !== directory) return;
      return { path: resolved.path, namespace: 'acceptance-worker-boundaries' };
    });
    builder.onLoad({ filter: /.*/, namespace: 'acceptance-worker-boundaries' }, ({ path: pathname }) => {
      const original = JSON.stringify(pathname);
      const start = `export * from ${original};
        async function barrier(name, jobId) {
          if (process.env.OPENPBL_CRASH_BOUNDARY !== name) return;
          if (!process.send) throw new Error('Isolated worker requires its parent IPC channel');
          process.send({name,jobId});
          await new Promise(() => {});
        }`;
      const body = pathname.endsWith('/checkpoint-storage.ts') ? `
        import { saveGenerationCheckpoint as persist } from ${original};
        export async function saveGenerationCheckpoint(jobId, step, state, ...options) {
          if (step === 'course-design-attempt:course-seed') await barrier('before-send', jobId);
          const result = await persist(jobId, step, state, ...options);
          if (step === 'design-authoring:courseSeed' && state.complete) await barrier('raw-saved', jobId);
          if (step === 'course-finalization' && state.courseLinkedAt && !state.assetsCompletedAt) await barrier('classroom-linked', jobId);
          return result;
        }` : `
        import { contentGenerationJobs as jobs } from ${original};
        export const contentGenerationJobs = {...jobs};
        for (const method of ['create','replace']) contentGenerationJobs[method] = async function(input) {
          const result = await jobs[method](input);
          if (input.handoff) await barrier('design-handed-off', result.id);
          return result;
        };`;
      return { contents: start + body, resolveDir: directory, loader: 'js' };
    });
  } };
}
