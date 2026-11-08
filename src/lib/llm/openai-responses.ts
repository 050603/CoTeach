/** Adapt the native Responses contract to the legacy client's accounting and recovery flow. */
type ResponsesUsage = {
  input_tokens?: number; output_tokens?: number; total_tokens?: number;
  input_tokens_details?: { cached_tokens?: number };
  output_tokens_details?: { reasoning_tokens?: number };
};
type ModelResponse = {
  status?: string;
  incomplete_details?: { reason?: string };
  output?: Array<{ type: string; content?: Array<{ type: string; text?: string }> }>;
  usage?: ResponsesUsage;
};

function completionUsage(usage?: ResponsesUsage) {
  return usage ? {
    prompt_tokens: usage.input_tokens, completion_tokens: usage.output_tokens, total_tokens: usage.total_tokens,
    prompt_tokens_details: { cached_tokens: usage.input_tokens_details?.cached_tokens },
    completion_tokens_details: { reasoning_tokens: usage.output_tokens_details?.reasoning_tokens },
  } : undefined;
}

function finishReason(response: ModelResponse): string {
  if (response.status === 'completed') return 'stop';
  if (response.incomplete_details?.reason === 'max_output_tokens') return 'length';
  if (response.incomplete_details?.reason === 'content_filter') return 'content_filter';
  return response.status || 'unknown';
}

export function normalizeOpenAIResponse(response: ModelResponse) {
  const content = (response.output ?? []).filter(item => item.type === 'message')
    .flatMap(item => item.content ?? []).filter(part => part.type === 'output_text')
    .map(part => part.text ?? '').join('');
  return { choices: [{ finish_reason: finishReason(response), message: { content } }], usage: completionUsage(response.usage) };
}

export function openAIResponsesBody(body: Record<string, unknown>): Record<string, unknown> {
  const { messages, reasoning_effort, max_completion_tokens, max_tokens, response_format,
    stream_options: _streamOptions, ...rest } = body;
  void _streamOptions;
  return {
    ...rest, store: false,
    input: (messages as Array<{ role: string; content: string }>).map(message => ({
      ...message, role: message.role === 'system' ? 'developer' : message.role,
    })),
    ...(reasoning_effort !== undefined ? { reasoning: { effort: reasoning_effort } } : {}),
    ...(max_completion_tokens !== undefined || max_tokens !== undefined
      ? { max_output_tokens: max_completion_tokens ?? max_tokens } : {}),
    ...(response_format ? { text: { format: response_format } } : {}),
  };
}

/** Preserve incremental delivery, cancellation and failures without starting another request. */
export function normalizeOpenAIResponseStream(response: Response): Response {
  if (!response.ok || !response.body) return response;
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = '';
  const transform = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) { consume(decoder.decode(chunk, { stream: true }), controller); },
    flush(controller) { consume(`${decoder.decode()}\n`, controller); },
  });
  function consume(text: string, controller: TransformStreamDefaultController<Uint8Array>) {
    buffer += text;
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (!payload) continue;
      const event = JSON.parse(payload) as { type: string; delta?: string; response?: ModelResponse; message?: string };
      let chunk: unknown;
      if (event.type === 'response.output_text.delta') chunk = { choices: [{ delta: { content: event.delta } }] };
      else if (event.type === 'response.reasoning_summary_text.delta') {
        chunk = { choices: [{ delta: { reasoning_content: event.delta } }] };
      } else if (event.type === 'response.completed' || event.type === 'response.incomplete' || event.type === 'response.failed') {
        chunk = { choices: [{ delta: {}, finish_reason: finishReason(event.response ?? {}) }], usage: completionUsage(event.response?.usage) };
      } else if (event.type === 'error') throw new Error(event.message || 'OpenAI Responses stream failed');
      if (chunk) controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      if (event.type === 'response.completed' || event.type === 'response.incomplete' || event.type === 'response.failed') {
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      }
    }
  }
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.delete('content-encoding');
  return new Response(response.body.pipeThrough(transform), { status: response.status, headers });
}
