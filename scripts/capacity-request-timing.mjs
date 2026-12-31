/** Pair phases with their own request; nested service phases are not additive
 * with handler. Missing outer measurements must not become a zero-duration gap.
 */
export function pairCapacityRequestTiming({ category, requestId, elapsedMs, serverTiming }) {
  const phases = {};
  const occurrences = new Map();
  for (const part of (serverTiming ?? '').split(',')) {
    const match = part.trim().match(/^([a-z][a-z-]*);dur=(\d+(?:\.\d+)?)(?:;desc="[^"]*")?$/);
    if (!match || !Number.isFinite(Number(match[2]))) continue;
    // Preserve separate attempts. Durations of nested spans must not be added.
    const name = match[1];
    const attempt = (occurrences.get(name) ?? 0) + 1;
    occurrences.set(name, attempt);
    phases[attempt === 1 ? name : `${name}#${attempt}`] = Number(match[2]);
  }
  const { proxy, dispatch, handler } = phases;
  return { category, requestId, elapsedMs, phases,
    ...(proxy !== undefined && dispatch !== undefined && handler !== undefined
      ? { outsideMeasuredMs: elapsedMs - proxy - dispatch - handler } : {}) };
}
