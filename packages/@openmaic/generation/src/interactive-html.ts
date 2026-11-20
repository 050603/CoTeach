// Use document boundaries so examples in comments or in authored scripts
// cannot receive the runtime shims. Preserve the original markup byte for byte.
const trivia = String.raw`(?:\s|<!--[\s\S]*?-->)*`;
const attributes = String.raw`(?:[^>"']|"[^"]*"|'[^']*')*>`;
const headPrefix = new RegExp(String.raw`^${trivia}(?:<!doctype\b${attributes}${trivia})?(?:<html(?=[\s/>])${attributes}${trivia})?(?:<head(?=[\s/>])${attributes})?`, 'i');
const bodyEnd = new RegExp(String.raw`</body\s*>(?=${trivia}(?:</html\s*>${trivia})?$)`, 'i');
const htmlEnd = new RegExp(String.raw`</html\s*>(?=${trivia}$)`, 'i');
const markupStart = new RegExp(String.raw`^${trivia}(?:<!doctype\s+html(?=[\s>])|<(?:html|head|body)(?=[\s/>]))`, 'i');
const fragmentStart = new RegExp(String.raw`^${trivia}<[a-z][\w:-]*(?=[\s/>])`, 'i');
const fencedBlocks = /^ {0,3}(`{3,}|~{3,})[ \t]*(\S*)[ \t]*\r?\n([\s\S]*?)^ {0,3}\1[ \t]*\r?$/gm;
const documentTokens = new RegExp([
  String.raw`<!--[\s\S]*?(?:-->|$)`,
  String.raw`<(script|style|textarea|title|xmp|iframe|noembed|noframes|noscript)(?=[\s/>])${attributes}[\s\S]*?(?:</\1\s*>|$)`,
  String.raw`(?<opening><!doctype\s+html(?=[\s>])${attributes}|<html(?=[\s/>])${attributes})`,
  String.raw`(?<closing></html\s*>)|<[a-z][\w:-]*(?=[\s/>])${attributes}`,
].join('|'), 'gi');

export function insertInteractiveHeadMarkup(html: string, insertion: string): string {
  const offset = headPrefix.exec(html)?.[0].length ?? 0;
  return html.slice(0, offset) + insertion + html.slice(offset);
}

export function insertInteractiveBodyMarkup(html: string, insertion: string): string {
  const offset = bodyEnd.exec(html)?.index ?? htmlEnd.exec(html)?.index ?? html.length;
  return html.slice(0, offset) + insertion + html.slice(offset);
}

/** Unwrap a model response before applying the application runtime contract.
 * HTML documents can omit the root tags and the browser supplies them. */
export function extractInteractiveHtml(response: string): string | null {
  const trimmed = response.trim();
  const startsWithDocument = markupStart.test(trimmed);
  if (!startsWithDocument) {
    for (const [, , language, body] of trimmed.matchAll(fencedBlocks)) {
      const markup = body.trim();
      if (language.toLowerCase() === 'html' ? fragmentStart.test(markup) || markupStart.test(markup)
        : !language && markupStart.test(markup)) return markup;
    }
    if (/^[{"\[]/.test(trimmed)) return null;
  }

  // Mask other fenced languages during the search and keep the original offsets.
  const candidate = startsWithDocument ? trimmed : trimmed.replace(fencedBlocks, block => ' '.repeat(block.length));
  let start: number | undefined;
  let end: number | undefined;
  for (const token of candidate.matchAll(documentTokens)) {
    if (token.groups?.opening) start ??= token.index;
    if (token.groups?.closing) end = token.index + token[0].length;
  }
  if (startsWithDocument) return trimmed.slice(0, end);
  // Some completions surround a full document with prose. Preserve that
  // document using actual tags outside of comments, attributes and scripts.
  return start !== undefined && end !== undefined && start < end ? trimmed.slice(start, end) : null;
}
