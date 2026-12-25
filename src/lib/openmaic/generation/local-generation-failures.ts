/** Only explicit completed-output/compiler contracts are page-local. Unknown
 * errors and every transport, storage, cancellation or identity cause stop
 * dispatch; a teaching-facing wrapper cannot override a terminal cause. */
export function isLocalGenerationFailure(error: unknown, infrastructureErrors: ReadonlySet<unknown> = new Set()): boolean {
  const seen = new Set<unknown>();
  let local = false;
  const inspect = (value: unknown): boolean => {
    if (!value || typeof value !== 'object' || seen.has(value)) return false;
    seen.add(value);
    const item = value as Record<string, unknown>;
    if (infrastructureErrors.has(value) || item.name === 'AbortError' || item.isRetryable === true
      || item.status !== undefined || item.statusCode !== undefined || item.status_code !== undefined) return false;
    const code = item.code;
    const knownCode = typeof code === 'string' && (/^diagram-(?:allocation|geometry|topology|node-identity|edge-endpoint|edge-identity|group-membership|contract)$/u.test(code)
      || ['COURSE_GENERATION_INTERACTIVE_SOURCE_INVALID', 'COURSE_GENERATION_INTERACTIVE_RUNTIME_INVALID', 'COURSE_GENERATION_INTERACTIVE_BROWSER_INVALID',
        'INVALID_GENERATED_OUTPUT', 'INVALID_GENERATED_CONTENT', 'INVALID_CONTENT'].includes(code));
    if (code !== undefined && !knownCode) return false;
    const known = knownCode || item.generationFailureKind === 'invalid-generated-output'
      || item.name === 'TextLayoutError' || item.name === 'SectionCapacityRecoveryError';
    local ||= known;
    const nested = [item.cause, item.lastError, ...(Array.isArray(item.errors) ? item.errors : [])]
      .filter((cause) => cause !== undefined);
    if (!nested.length) return Boolean(known);
    return nested.every(inspect);
  };
  return inspect(error) && local;
}
