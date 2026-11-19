import { configureCourseGenerationWorkerDatabase } from './worker-database-config';

/** Standalone Node entry: no HTTP routes, Next instrumentation or request
 * lifetime. --self-check imports the same dependency graph without DB calls. */
async function main() {
  configureCourseGenerationWorkerDatabase();
  const { runCourseGenerationWorker } = await import('./worker-runtime');
  if (process.argv.includes('--self-check')) {
    const { buildPrompt, loadSnippet, PROMPT_IDS } = await import('@/lib/openmaic/prompts');
    for (const id of [PROMPT_IDS.SLIDE_CONTENT, PROMPT_IDS.GAME_CONTENT, PROMPT_IDS.QUIZ_CONTENT]) {
      const prompt = buildPrompt(id, {});
      if (!prompt?.system || !prompt.user) throw new Error(`Generation worker prompt asset missing: ${id}`);
    }
    if (!loadSnippet('instructional-presentation-policy').trim()) throw new Error('Generation worker snippet assets missing');
    // The default slide wrapper executes this external workspace package. Its
    // module-relative assets differ from the app's cwd-based prompt directory.
    const generation = await import('@openmaic/generation');
    for (const id of [generation.PROMPT_IDS.SLIDE_CONTENT, generation.PROMPT_IDS.GAME_CONTENT, generation.PROMPT_IDS.QUIZ_CONTENT]) {
      try {
        const prompt = generation.buildPrompt(id, {});
        if (!prompt?.system || !prompt.user) throw new Error('Empty packaged prompt');
      } catch (cause) {
        throw new Error(`Generation worker packaged prompt asset missing: ${id}`, { cause });
      }
    }
    let stubCalls = 0;
    let slideFailure: string | undefined;
    const slide = await generation.generateSceneContent({
      id: 'generation-worker-self-check', type: 'slide', title: 'Worker self-check',
      description: 'Validate the packaged slide contract without network access.', keyPoints: [], order: 0,
    }, async () => {
      stubCalls += 1;
      return JSON.stringify({ elements: [{ type: 'text', left: 40, top: 40, width: 800, height: 60,
        content: '<p style="font-size:24px">Worker self-check</p>' }] });
    }, { onFailure: failure => { slideFailure = failure.code; } });
    if (stubCalls !== 1 || !slide || !('elements' in slide) || slide.elements.length === 0) {
      throw new Error(`Generation worker packaged slide contract failed: ${slideFailure ?? 'invalid slide'}`);
    }
    const { forwardedActivitySignals } = await import('@/lib/openmaic/generation/interactive-lifecycle-contract');
    if (forwardedActivitySignals(`<script>
      window.__maicActivity = window.__maicActivity || { ready: function(){}, complete: function(){}, reset: function(){} };
      function send(fn, payload) { const api = window.__maicActivity; if (api && typeof api[fn] === 'function') api[fn](payload); }
      send("ready"); send("complete"); send("reset");
    </script>`).size !== 3) {
      throw new Error('Generation worker interactive lifecycle validation failed');
    }
    const { default: sharp } = await import('sharp');
    await sharp({ create: { width: 1, height: 1, channels: 4, background: '#fff' } }).png().toBuffer();
    console.log(JSON.stringify({ protocol: 1, role: 'course-generation-worker', node: process.versions.node,
      prompts: 3, packagePrompts: 3, packageSlide: true, nativeImage: true }));
    return;
  }
  const providerSharesPrimary = !process.env.PROVIDER_CONFIG_DATABASE_URL
    || process.env.PROVIDER_CONFIG_DATABASE_URL === process.env.DATABASE_URL;
  console.info('Course generation worker database pools configured', {
    primaryConnections: process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL).searchParams.get('connection_limit') : null,
    providerConnections: providerSharesPrimary ? 'shared-primary'
      : new URL(process.env.PROVIDER_CONFIG_DATABASE_URL!).searchParams.get('connection_limit'),
    readWorkers: process.env.OPENPBL_COURSE_READ_WORKERS,
  });
  const controller = new AbortController();
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    if (controller.signal.aborted) return;
    controller.abort(new Error('Course generation worker shutting down'));
    deadline = setTimeout(() => process.exit(1), 25_000);
    deadline.unref();
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  try { await runCourseGenerationWorker(controller.signal); }
  finally {
    if (deadline) clearTimeout(deadline);
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
  }
}
void main().catch(error => { console.error('Course generation worker stopped', error); process.exitCode = 1; });
