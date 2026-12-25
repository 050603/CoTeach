import { ELEMENT_DEFAULTS, type PPTShapeElement, type PPTTextElement } from '@openmaic/dsl';
import { SVGPathData } from 'svg-pathdata';

// Adapted from OpenMAIC geometry (e381647b). These budgets apply only to new
// model input. Neither saved slides nor imported graphics pass through here.
const arity: Readonly<Record<string, number>> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
const limit = 1_000_000;
const bounded = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= limit;

/** Tokenize with explicit SVG separators before svg-pathdata resolves relative
 * positions. Its raw parser accepts numbers after Z and splits leading zeroes.
 * The normalized string is for validation only; keep the exact authored path. */
export function generatedShapeIssue(shape: PPTShapeElement): string | undefined {
  const { path, viewBox, width, height } = shape;
  if (![width, height].every(value => bounded(value) && value > 0)) return 'invalid width or height';
  if (!viewBox.every(value => bounded(value) && value > 0)) return 'invalid viewBox';
  const sx = width / viewBox[0], sy = height / viewBox[1];
  if (!Number.isFinite(sx) || !Number.isFinite(sy)) return 'non-finite viewBox scaling';
  if (path.length > 100_000) return 'path exceeds the input size limit';
  const number = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;
  const segments: string[] = [];
  let index = 0, command = '';
  const skipSpaces = () => { while (index < path.length && /[ \t\r\n\f]/u.test(path[index])) index++; };
  skipSpaces();
  if (!/^[Mm]$/u.test(path[index])) return 'path must start with a moveto';
  while (index < path.length) {
    if (segments.length >= 10_000) return 'path exceeds the command limit';
    const explicit = Object.hasOwn(arity, path[index].toUpperCase());
    if (explicit) command = path[index++];
    const upper = command.toUpperCase();
    if (!explicit && upper === 'Z') return 'unexpected coordinate after closepath at ' + index;
    const args: number[] = [];
    for (let arg = 0; arg < arity[upper]; arg++) {
      const before = index;
      skipSpaces();
      if (path[index] === ',') {
        if (explicit && arg === 0) return 'unexpected comma in path at ' + index;
        index++;
        skipSpaces();
      }
      const followsFlag = upper === 'A' && (arg === 4 || arg === 5);
      if (index === before && !(explicit && arg === 0) && !followsFlag && !/[+\-.]/u.test(path[index])) {
        return 'missing path separator at ' + index;
      }
      number.lastIndex = index;
      const flag = upper === 'A' && (arg === 3 || arg === 4);
      const token = flag ? /^[01]$/u.test(path[index]) ? path[index] : undefined : number.exec(path)?.[0];
      const value = Number(token);
      if (!token || !bounded(value) || upper === 'A' && arg < 2 && value < 0) return 'invalid path parameter at ' + index;
      args.push(value);
      index += token.length;
    }
    segments.push(command + ' ' + args.join(' '));
    if (upper === 'M') command = command === 'm' ? 'l' : 'L';
    const end = index;
    skipSpaces();
    if (index < path.length && !Object.hasOwn(arity, path[index].toUpperCase())) index = end;
  }
  try {
    for (const part of new SVGPathData(segments.join(' ')).toAbs().commands) {
      for (const [key, value] of Object.entries(part)) {
        if (typeof value !== 'number') continue;
        const scale = /^(x[12]?|rX)$/u.test(key) ? sx : /^(y[12]?|rY)$/u.test(key) ? sy : 1;
        if (!bounded(value) || !bounded(value * scale)) return 'path coordinate outside the drawing budget';
      }
    }
  } catch { return 'invalid SVG path'; }
}

/** Keep the real, already resolved label instead of inventing replacement
 * geometry or a caption. Never copy a broken path onto the text element. */
export function recoverShapeLabel(shape: Record<string, unknown>): PPTTextElement | null {
  if (!shape.text || typeof shape.text !== 'object' || Array.isArray(shape.text)) return null;
  const label = shape.text as Record<string, unknown>;
  if (typeof label.content !== 'string') return null;
  const visible = label.content.replace(/<!--[\s\S]*?-->/gu, '');
  if (!visible.replace(/<[^>]*>|&nbsp;|&#160;/giu, '').trim() && !/data-inline-math|<math\b|<img\b/iu.test(visible)) return null;
  const dimension = (v: unknown) => bounded(v) && v > 0 ? Math.min(4000, v) : 100;
  return {
    type: 'text', id: typeof shape.id === 'string' ? shape.id : '',
    left: bounded(shape.left) ? shape.left : 0, top: bounded(shape.top) ? shape.top : 0,
    width: dimension(shape.width), height: dimension(shape.height), rotate: bounded(shape.rotate) ? shape.rotate : 0,
    ...(typeof shape.groupId === 'string' ? { groupId: shape.groupId } : {}),
    ...(typeof shape.fill === 'string' && shape.fill ? { fill: shape.fill } : {}),
    content: label.content,
    defaultFontName: typeof label.defaultFontName === 'string' && label.defaultFontName || ELEMENT_DEFAULTS.text.defaultFontName,
    defaultColor: typeof label.defaultColor === 'string' && label.defaultColor || ELEMENT_DEFAULTS.text.defaultColor,
    vAlign: label.align === 'top' || label.align === 'bottom' ? label.align : 'middle',
    ...(bounded(label.lineHeight) && label.lineHeight > 0 ? { lineHeight: label.lineHeight } : {}),
    ...(bounded(label.wordSpace) ? { wordSpace: label.wordSpace } : {}),
    ...(bounded(label.paragraphSpace) ? { paragraphSpace: label.paragraphSpace } : {}),
  };
}
