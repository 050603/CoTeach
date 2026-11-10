const MAX_DEPTH = 4;
const MAX_NODES = 12;
const MAX_CHILDREN = 4;
const MAX_TEXT_BYTES = 5000;
const MAX_SERIALIZED_BYTES = 16384;

function field(value, key) {
  try { return value?.[key]; } catch { return undefined; }
}

function redact(value) {
  let text = value.replace(/\p{Cc}/gu, character => character === '\n' || character === '\t' ? character : ' ');
  text = text.replace(/\b(?:https?|postgres(?:ql)?|rediss?):\/\/[^\s"'<>]+/gi, match => {
    try {
      const url = new URL(match); url.username = ''; url.password = ''; url.search = ''; url.hash = '';
      return url.toString();
    } catch { return '[redacted URL]'; }
  }).replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9+/=_~.-]+/gi, '[redacted credential]')
    .replace(/\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted token]');
  const lines = [];
  for (const line of text.split('\n')) {
    // Bodies may span later lines. Keep only preceding diagnostic text; stack
    // frames are extracted independently, never from arbitrary body properties.
    const body = /\b(?:request[ _-]*body|response[ _-]*body|postData|payload|body)["']?\s*[:=]/i.exec(line);
    if (body) { lines.push(`${line.slice(0, body.index)}[redacted body]`); break; }
    const secret = /\b(?:authorization|set-cookie|cookie|password|secret|api[ _-]*key|access[ _-]*token|refresh[ _-]*token|token)["']?\s*[:=]/i.exec(line);
    lines.push(secret ? `${line.slice(0, secret.index)}[redacted credential]` : line);
  }
  return lines.join('\n');
}

/** Only diagnostic strings and explicit cause/AggregateError links cross into
 * the report. Request/response objects, assertion actual/expected values and
 * arbitrary enumerable properties are deliberately never serialized. */
export function completionReviewErrorEvidence(error) {
  let remaining = MAX_TEXT_BYTES; let nodes = 0;
  const seen = new WeakSet();
  const text = (value, limit) => {
    const safe = redact(typeof value === 'string' ? value : '');
    let selected = Buffer.from(safe).subarray(0, Math.min(remaining, limit)).toString('utf8');
    while (Buffer.byteLength(selected) > Math.min(remaining, limit)) selected = selected.slice(0, -1);
    remaining -= Buffer.byteLength(selected);
    return selected;
  };
  const visit = (value, depth) => {
    nodes++;
    if (!value || typeof value !== 'object') return { name: 'NonError', message: text(typeof value === 'string' ? value : '[non-error value omitted]', 900) };
    if (seen.has(value)) return { name: 'RepeatedError', message: '[cyclic error reference]' };
    seen.add(value);
    const record = { name: text(field(value, 'name') || 'Error', 64), message: text(field(value, 'message') || '[error message unavailable]', 900) };
    const code = field(value, 'code');
    if (typeof code === 'string' && /^[A-Z0-9_:-]{1,80}$/.test(code)) record.code = text(code, 80);
    const stack = field(value, 'stack');
    if (typeof stack === 'string') {
      // Error.stack starts with its potentially long message. Keep call frames
      // only, so a multiline body is not reintroduced through the stack field.
      record.frames = stack.split('\n').filter(line => /^\s*at\s/.test(line)).slice(0, 6).map(line => text(line, 180));
    }
    const cause = field(value, 'cause');
    if (cause !== undefined) {
      if (depth < MAX_DEPTH && nodes < MAX_NODES && remaining > 0) record.cause = visit(cause, depth + 1);
      else record.causeTruncated = true;
    }
    const errors = field(value, 'errors');
    if (Array.isArray(errors)) {
      record.errors = [];
      for (const child of errors.slice(0, MAX_CHILDREN)) {
        if (depth >= MAX_DEPTH || nodes >= MAX_NODES || remaining <= 0) break;
        record.errors.push(visit(child, depth + 1));
      }
      if (record.errors.length < errors.length) record.errorsOmitted = errors.length - record.errors.length;
    }
    return record;
  };
  const evidence = visit(error, 0);
  if (Buffer.byteLength(JSON.stringify(evidence)) <= MAX_SERIALIZED_BYTES) return evidence;
  return { name: 'ErrorEvidenceTruncated', message: text(field(error, 'message') || 'Error diagnostics exceeded their serialized size limit', 900), serializedLimitBytes: MAX_SERIALIZED_BYTES };
}

export function completionReviewErrorSummary(evidence) {
  return `${evidence.name}: ${evidence.message}${evidence.frames?.length ? `\n${evidence.frames.join('\n')}` : ''}`;
}
