import { withOrganizationAiRequest } from "@/lib/organizations/ai-context";
/**
 * MAIC Agent — SSE transport endpoint.
 *
 * Hosts a server-side pi Agent and streams its `AgentEvent`s to the editor
 * sidebar as Server-Sent Events. Standalone editor access uses the master flag;
 * the teacher preparation editor instead uses ownership of its course scope.
 */
import type { NextRequest } from 'next/server';
import type { AgentEvent, AgentMessage } from '@earendil-works/pi-agent-core';
import type { UserModelMessage } from 'ai';
import { isMaicEditorEnabled } from '@openmaic/lib/config/feature-flags';
import { resolveModelFromRequest } from '@openmaic/lib/server/resolve-model';
import type { LlmStage } from '@openmaic/lib/server/model-routes';
import { createCallLlmStreamFn } from '@openmaic/lib/agent/runtime/stream-fn';
import { buildAgent, buildSystemPrompt } from '@openmaic/lib/agent/runtime/build-agent';
import { buildToolset } from '@openmaic/lib/agent/tools/registry';
import { callLLM } from '@openmaic/lib/ai/llm';
import { createLogger } from '@openmaic/lib/logger';
import type { SceneContext } from '@openmaic/lib/agent/tools/regenerate-scene-actions';
import { authorizeTemplateRequest } from '@/lib/platform/template-access';
import { loadPblTemplateCourse } from '@/lib/platform/pbl-template-repository';
import { courseRedrawSourceFingerprint, withCourseRedrawContext } from '@openmaic/lib/agent/server/course-redraw-context';

const log = createLogger('MAIC Agent');

// A single `regenerate_scene` tool call runs slide content generation *and*
// action generation inside this SSE turn, matching the dedicated scene-content
// route's budget (300s) — not the 60s a plain chat turn needs. Cap to 300 so
// slow models / media-heavy slides aren't terminated mid-stream.
export const maxDuration = 300;

/**
 * Scene/stage context map sent by the client.
 * Keyed by scene id; the client reads `useStageStore` to build this so the
 * server never has to access a (non-existent) server-side scene store.
 */
export type SceneContextMap = Record<string, SceneContext>;

interface AgentEditBody {
  message: string;
  /** Teacher course scope used by the preparation editor when the global gate is off. */
  courseId?: string;
  scene?: { id: string; title: string };
  /**
   * Prior conversation turns (text only) sent by the client so the agent has
   * multi-turn memory — without this each request is stateless and the agent
   * cannot recall earlier exchanges.
   */
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  /**
   * Trusted scene/stage context for every scene the agent may act on.
   * The client includes the active scene (and all sibling scenes) so the
   * `regenerate_scene_actions` tool can resolve outline + content without
   * relying on model-fabricated arguments.
   */
  sceneContextMap?: SceneContextMap;
}

/** Max prior turns carried into context (keeps the prompt bounded). */
const MAX_HISTORY_TURNS = 24;

/** Convert the client's text-only history into pi `AgentMessage`s. */
function toHistoryMessages(history: AgentEditBody['history']): AgentMessage[] {
  if (!Array.isArray(history)) return [];
  const turns = history
    .filter(
      (m): m is { role: 'user' | 'assistant'; text: string } =>
        !!m &&
        (m.role === 'user' || m.role === 'assistant') &&
        typeof m.text === 'string' &&
        m.text.trim().length > 0,
    )
    .slice(-MAX_HISTORY_TURNS);
  // Don't let the seeded transcript end on a user turn: agent.prompt() appends
  // the new user message, and two consecutive user messages degrade on some
  // providers. (Trailing user turns are dropped tool-call-only replies, etc.)
  while (turns.length > 0 && turns[turns.length - 1].role === 'user') turns.pop();
  return turns.map((m) =>
    m.role === 'user'
      ? ({ role: 'user', content: m.text } as AgentMessage)
      : ({ role: 'assistant', content: [{ type: 'text', text: m.text }] } as AgentMessage),
  );
}

async function handlePost(req: NextRequest) {
  const body = (await req.json()) as AgentEditBody & Record<string, unknown>;
  const courseId = typeof body.courseId === 'string' ? body.courseId.trim() : '';
  if (courseId) {
    const authorization = await authorizeTemplateRequest(req, courseId);
    if (authorization instanceof Response) return authorization;
  } else if (!isMaicEditorEnabled()) {
    return new Response('Not found', { status: 404 });
  }
  const message = (body.message ?? '').toString().trim();
  if (!message) {
    return new Response('message is required', { status: 400 });
  }

  // Resolve via the 'maic-agent' stage so operators can route the editor agent
  // to a dedicated model via MODEL_ROUTES (per-stage config). When unrouted it
  // falls back to the client's active frontend model config (x-model headers +
  // thinkingConfig body), then DEFAULT_MODEL — see resolveModel.
  const { model, modelInfo, thinkingConfig, modelString } = await resolveModelFromRequest(
    req,
    body,
    'maic-agent',
  );
  if (req.signal.aborted) return new Response(null, { status: 499 });

  // Per-stage model resolution for the generation tools. Each tool is a
  // self-contained black box that names the generation stage it produces (e.g.
  // `scene-content:interactive`, `scene-content:slide`, `scene-actions`); we
  // resolve that stage's model via MODEL_ROUTES (cached per stage for this turn),
  // independent of the `maic-agent` conversation model that drives streamFn below.
  // Unrouted stages fall back to the client's active frontend model, so default
  // behaviour is unchanged unless an operator routes a stage explicitly.
  const stageCache = new Map<LlmStage, Awaited<ReturnType<typeof resolveModelFromRequest>>>();
  const aiCall = async (
    stage: LlmStage,
    system: string,
    prompt: string,
    signal?: AbortSignal,
    images?: Array<{ id: string; src: string }>,
  ): Promise<string> => {
    let resolved = stageCache.get(stage);
    if (!resolved) {
      resolved = await resolveModelFromRequest(req, body, stage);
      stageCache.set(stage, resolved);
    }
    const concreteImages = resolved.modelInfo?.capabilities?.vision
      ? images?.filter(({ src }) => /^(?:data:image\/|https?:\/\/)/iu.test(src)) ?? [] : [];
    const content: UserModelMessage['content'] = concreteImages.length ? [
      { type: 'text', text: prompt },
      ...concreteImages.flatMap(({ id, src }) => [
        { type: 'text' as const, text: `Image reference: ${id}` },
        { type: 'file' as const, data: src, mediaType: /^data:(image\/[^;,]+)/iu.exec(src)?.[1] ?? 'image/*' },
      ]),
    ] : prompt;
    const r = await callLLM(
      {
        model: resolved.model,
        system,
        messages: [{ role: 'user', content }],
        maxOutputTokens: resolved.modelInfo?.outputWindow,
        // Abort the in-flight generation when the user cancels the turn — pi
        // passes each tool an AbortSignal, which the tools thread through here.
        abortSignal: signal,
      },
      'maic-agent-regen',
      undefined,
      resolved.thinkingConfig,
    );
    return r.text;
  };

  const course = courseId ? await loadPblTemplateCourse(courseId) : null;
  if (courseId && !course) return new Response('Course design not found', { status: 404 });
  const sceneContextMap: SceneContextMap = course
    ? withCourseRedrawContext(body.sceneContextMap ?? {}, course) : body.sceneContextMap ?? {};
  const sourceFingerprint = course ? courseRedrawSourceFingerprint(course) : undefined;
  const tools = buildToolset({
    aiCall,
    getSceneContext: (sceneId) => sceneContextMap[sceneId],
    activeSceneId: body.scene?.id,
    ...(sourceFingerprint ? { assertCurrentSources: async () => {
      const current = await loadPblTemplateCourse(courseId);
      return Boolean(current && courseRedrawSourceFingerprint(current) === sourceFingerprint);
    } } : {}),
  });

  const abortController = new AbortController();
  const streamFn = createCallLlmStreamFn({
    languageModel: model,
    maxOutputTokens: modelInfo?.outputWindow,
    thinkingConfig,
    source: 'maic-agent',
    abortSignal: abortController.signal,
  });

  const agent = buildAgent({
    streamFn,
    systemPrompt: buildSystemPrompt(body.scene),
    tools,
    history: toHistoryMessages(body.history),
  });
  let closeStream = () => {};
  const onRequestAbort = () => {
    abortController.abort(req.signal.reason);
    agent.abort();
    closeStream();
  };
  if (req.signal.aborted) {
    onRequestAbort();
  } else {
    req.signal.addEventListener('abort', onRequestAbort, { once: true });
  }
  log.info(`agent edit turn [model=${modelString}] scene=${body.scene?.id ?? 'none'}`);

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      let unsubscribe = () => {};
      const heartbeat = setInterval(() => send(': heartbeat\n\n'), 15_000);
      heartbeat.unref?.();
      closeStream = () => {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        req.signal.removeEventListener('abort', onRequestAbort);
        try {
          controller.close();
        } catch {
          /* The consumer may already have cancelled the stream. */
        }
      };
      const send = (frame: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(frame));
        } catch {
          onRequestAbort();
        }
      };
      if (req.signal.aborted || abortController.signal.aborted) {
        onRequestAbort();
        return;
      }
      unsubscribe = agent.subscribe((event: AgentEvent) => {
        send(`data: ${JSON.stringify(event)}\n\n`);
      });
      // Regeneration can be silent for minutes while a tool awaits the model.
      // Send comments independently of model events so every proxy sees live
      // traffic, including before the first token and between tool calls.
      send(': connected\n\n');
      void (async () => {
        try {
          await agent.prompt(message);
          await agent.waitForIdle();
        } catch (err) {
          if (!abortController.signal.aborted) {
            log.error(`agent run failed: ${err instanceof Error ? err.message : String(err)}`);
            send(`event: error\ndata: ${JSON.stringify({
              code: 'AGENT_RUN_FAILED', message: 'AI 编辑未能完成，请重试未完成的部分。',
            })}\n\n`);
          }
        } finally {
          send('event: close\ndata: {}\n\n');
          closeStream();
        }
      })();
    },
    cancel() {
      onRequestAbort();
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}

export const POST = withOrganizationAiRequest(handlePost, "teacher");
