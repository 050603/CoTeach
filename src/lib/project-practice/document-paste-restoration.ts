import { parseFragment } from "parse5";
import { isDocumentBlockId, DOCUMENT_BLOCK_ID_ATTRIBUTE } from "@/lib/ai-collaboration/document-comment-anchor";

const tags = new Set("p br h1 h2 h3 h4 h5 h6 blockquote strong em b i u s mark sup sub code pre a figure figcaption img table tbody thead tfoot tr td th ul ol li hr div span".split(" "));
const styleProperty = /^(?:color|background-color|font-size|font-family|font-weight|font-style|text-decoration|text-align|vertical-align|line-height|letter-spacing|white-space|word-break|text-indent|width|max-width|min-width|height|max-height|min-height|margin(?:-(?:left|top|right|bottom))?|padding(?:-(?:left|top|right|bottom))?|border(?:-(?:top|right|bottom|left|color|style|width|collapse|spacing|radius))?|list-style-type|table-layout|display)$/i;

function safeAttribute(tag: string, name: string, value: string): boolean {
  if (name === DOCUMENT_BLOCK_ID_ATTRIBUTE) return isDocumentBlockId(value);
  if (name === "style") return value.split(";").every(raw => {
    if (!raw.trim()) return true;
    const [property, cssValue, ...extra] = raw.split(":").map(part => part.trim());
    return !extra.length && styleProperty.test(property) && Boolean(cssValue)
      && /^[\p{L}\p{N} #'".,%+()/\s-]+$/u.test(cssValue)
      && [...cssValue.matchAll(/([\w-]+)\s*\(/g)].every(match => /^(?:rgba?|hsla?)$/i.test(match[1]));
  });
  if (name === "src" && tag === "img" && /^data:image\/(?:png|jpe?g|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i.test(value)) return true;
  if (name === "src" && tag === "img" || name === "href" && tag === "a") {
    return /^(?:https?:\/\/|mailto:|\/)/i.test(value) && !/[\u0000-\u001f\u007f]/.test(value);
  }
  if (name === "target" && tag === "a") return value === "_blank";
  if (name === "rel" && tag === "a") return value.split(/\s+/).every(token => ["noreferrer", "noopener"].includes(token));
  if (name === "rowspan" || name === "colspan") return (tag === "td" || tag === "th") && /^\d{1,4}$/.test(value);
  return name === "title" || name === "alt" && tag === "img" || name === "data-list-style" && tag === "p";
}

/** A client inverse can contain fragments of tags. Validate the composed HTML in its parsed context. */
export function inspectRestoredDocument(html: string): { safe: boolean; text: string } {
  const nodes = parseFragment(html).childNodes.slice().reverse();
  const text: string[] = [];
  let safe = true;
  while (nodes.length) {
    const node = nodes.pop()!;
    if ("value" in node) { text.push(node.value); continue; }
    if (!("tagName" in node)) { safe = false; continue; }
    if (node.namespaceURI !== "http://www.w3.org/1999/xhtml" || !tags.has(node.tagName)
      || node.attrs.some(attr => !safeAttribute(node.tagName, attr.name, attr.value))) safe = false;
    for (let index = node.childNodes.length - 1; index >= 0; index--) nodes.push(node.childNodes[index]);
  }
  return { safe, text: text.join("") };
}
