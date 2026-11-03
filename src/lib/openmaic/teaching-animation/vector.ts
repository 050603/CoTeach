const color = (v: string) => /^(?:none|transparent|currentColor|#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})|(?:rgb|rgba)\([\d\s.,%]+\)|url\(#[A-Za-z][\w.-]*\))$/i.test(v);

const vectorTags = new Set(['g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon', 'defs', 'linearGradient', 'radialGradient', 'stop', 'clipPath']);
const numericAttributes = new Set(['x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'stroke-width', 'stroke-dashoffset', 'opacity', 'fill-opacity', 'stroke-opacity', 'offset', 'stop-opacity', 'fx', 'fy']);
const colorAttributes = new Set(['fill', 'stroke', 'stop-color']);
const numberList = /^[\d\s.,eE+-]+$/;
const boundedNumbers = (v: string) => [...v.matchAll(/[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/gi)]
  .every((m) => Number.isFinite(Number(m[0])) && Math.abs(Number(m[0])) <= 100_000);

/** A passive vector illustration vocabulary, deliberately independent of any
 * icon library or whiteboard DSL. Models may create original topic artwork,
 * but cannot execute code, load URLs, embed HTML or define an animation clock. */
export function safeAnimationVector(value: unknown): string | undefined {
  if (!(typeof value === 'string' && value.trim().length > 0 && value.length <= 100_000) || /<\s*(?:script|style|foreignObject|image|use|a|animate|set|text)\b/i.test(value)) return;
  const tokens = value.match(/<[^>]*>|[^<]+/g);
  if (!tokens || tokens.length > 3000 || tokens.join('') !== value) return;
  const stack: string[] = []; const output: string[] = [];
  for (const token of tokens) {
    if (!token.startsWith('<')) { if (token.trim()) return; continue; }
    const closing = /^<\/([\w]+)\s*>$/.exec(token);
    if (closing) { if (stack.pop() !== closing[1]) return; output.push(token); continue; }
    const opening = /^<([\w]+)((?:\s+[\s\S]*?)?)\s*(\/?)>$/.exec(token);
    if (!opening || !vectorTags.has(opening[1])) return;
    const attrs = opening[2]; let consumed = 0;
    const matches = attrs.matchAll(/\s+([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g);
    const names = new Set<string>();
    for (const m of matches) {
      if (m.index !== consumed) return;
      consumed = m.index + m[0].length;
      const name = m[1]; const v = m[2] ?? m[3];
      if (names.has(name) || /[<>&]/.test(v)) return;
      names.add(name);
      if (numericAttributes.has(name)) {
        if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?%?$/i.test(v) || Math.abs(parseFloat(v)) > 100_000) return;
        if (name === 'stroke-dashoffset' && v.endsWith('%')) return;
      } else if (colorAttributes.has(name)) { if (!color(v)) return; }
      else if (name === 'd') { if (!/^[MmLlHhVvCcSsQqTtAaZz\d\s.,eE+-]+$/.test(v) || !boundedNumbers(v)) return; }
      else if (name === 'stroke-dasharray' && v === 'none') { /* SVG's standard solid-line value. */ }
      else if (name === 'points' || name === 'stroke-dasharray') { if (!numberList.test(v) || !boundedNumbers(v)) return; }
      else if (name === 'transform') {
        if (!/^(?:(?:translate|scale|rotate|matrix)\([\d\s.,eE+-]+\)\s*)+$/.test(v) || !boundedNumbers(v)) return;
      } else if (name === 'id') { if (!/^[A-Za-z][\w.-]{0,63}$/.test(v)) return; }
      else if (name === 'clip-path') { if (!/^url\(#[A-Za-z][\w.-]*\)$/.test(v)) return; }
      else if (name === 'stroke-linecap') { if (!['round', 'square', 'butt'].includes(v)) return; }
      else if (name === 'stroke-linejoin') { if (!['round', 'miter', 'bevel'].includes(v)) return; }
      else if (name === 'fill-rule' || name === 'clip-rule') { if (!['evenodd', 'nonzero'].includes(v)) return; }
      else if (name === 'gradientUnits') { if (!['userSpaceOnUse', 'objectBoundingBox'].includes(v)) return; }
      else return;
    }
    if (attrs.slice(consumed).trim()) return;
    if (!opening[3]) stack.push(opening[1]);
    output.push(token);
  }
  if (stack.length || !output.length) return;
  return output.join('');
}
