import type { AnimationNodeState, TeachingAnimationAction, TeachingAnimationHtmlScene, TeachingAnimationResource } from './types';
import { safeAnimationVector } from './vector';
import { decodeHTML, decodeHTMLAttribute } from 'entities';
import { TEACHING_ANIMATION_PAINT_PROPERTIES, TEACHING_ANIMATION_ACCESSIBILITY_ATTRIBUTES, safeTeachingAnimationAccessibility, TEACHING_ANIMATION_HTML_TAGS, TEACHING_ANIMATION_SVG_TAGS, TEACHING_ANIMATION_CSS_PROPERTIES } from './capabilities';

const identifier = /^[A-Za-z][\w-]{0,79}$/;
const htmlTags = new Set<string>(TEACHING_ANIMATION_HTML_TAGS);
const svgTags = new Set<string>(TEACHING_ANIMATION_SVG_TAGS);
// Passive illustration paint is distinct from host-owned reveal/animation.
const paintProperties = new Set<string>(TEACHING_ANIMATION_PAINT_PROPERTIES);
const properties = new Set<string>(TEACHING_ANIMATION_CSS_PROPERTIES);
const escapeAttribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;');
const escapeText = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;');

const selectorToken = /\.[A-Za-z][\w-]*|\[data-node=(?:"[A-Za-z][\w-]*"|'[A-Za-z][\w-]*')\]|[a-z][a-z0-9]*/g;
/** Tokenize the passive selector subset without nested repetition. A long
 * unsupported pseudo-class must be rejected promptly, not backtrack through
 * every possible partition of its class/tag name on the server or browser. */
function passiveSelectorParts(selector: string): string[] | undefined {
  const parts = selector.trim().split(/\s*(>)\s*|\s+/).filter(Boolean);
  if (!parts.length || parts[0] === '>' || parts.at(-1) === '>') return;
  for (let index = 0; index < parts.length; index++) {
    const part = parts[index];
    if (part === '>') { if (parts[index - 1] === '>') return; continue; }
    const tokens = part.match(selectorToken) ?? [];
    if (tokens.join('') !== part || tokens.some((token, tokenIndex) => tokenIndex > 0 && !token.startsWith('.') && !token.startsWith('['))) return;
  }
  return parts;
}

/** Small passive authoring language, not a general web document. Reject an
 * unsafe resource as a technical error rather than stripping teaching facts. */
export function safeTeachingAnimationCss(value: unknown, diagnostics?: string[]): string | undefined {
  const reject = (message: string) => { diagnostics?.push(message); return undefined; };
  if (typeof value !== 'string' || value.length > 24_000) return reject('scene.css 必须为不超过24000字符的CSS字符串');
  // Comments are inert, but never interpret comment markers inside strings.
  // Validate the resulting tokens as usual, including obfuscated url/import.
  let clean = ''; let quote = '';
  for (let index = 0; index < value.length; index++) {
    const char = value[index];
    if (!quote && value.startsWith('/*', index)) {
      const end = value.indexOf('*/', index + 2);
      if (end < 0) return reject('scene.css 的注释缺少结束标记');
      index = end + 1; continue;
    }
    if (char === '"' || char === "'") { if (!quote) quote = char; else if (quote === char) quote = ''; }
    clean += char;
  }
  if (quote || /[\\<]|url\s*\(|expression|!important/i.test(clean)) return reject('scene.css 含不安全语法（转义、HTML、url、expression或!important）或未闭合字符串；只允许被动局部排版');
  let input = clean.trim(); let output = '';
  while (input) {
    if (input.startsWith('@media') || input.startsWith('@container')) {
      const media = /^@(media|container)\s*\(\s*(max|min)-width\s*:\s*(\d{3,4})px\s*\)\s*\{/.exec(input);
      if (!media) return reject('CSS宽度查询只支持@container或@media的(max-width:数字px)或(min-width:数字px)');
      let depth = 1; let end = media[0].length;
      while (end < input.length && depth) { if (input[end] === '{') depth++; if (input[end] === '}') depth--; end++; }
      if (depth) return reject('CSS宽度查询缺少配对的右花括号');
      const child = safeTeachingAnimationCss(input.slice(media[0].length, end - 1), diagnostics);
      if (child === undefined) return;
      if (child.includes('@')) return reject('CSS 不支持嵌套的宽度查询');
      // Container queries measure the classroom's actual content area. Keep
      // authored viewport queries intact; silently changing their breakpoints
      // could turn an already valid two-column scene into an overloaded stack.
      output += `@${media[1]} (${media[2]}-width:${media[3]}px){${child}}`; input = input.slice(end).trim(); continue;
    }
    const rule = /^([^{}]+)\{([^{}]*)\}/.exec(input);
    if (!rule) return reject(`CSS规则无法解析：“${input.slice(0, 120)}”`);
    for (const selector of rule[1].split(',')) {
      if (!passiveSelectorParts(selector)) return reject(`CSS选择器“${selector.trim()}”不受支持；使用类、普通标签或data-node选择器`);
    }
    const declarations: string[] = [];
    for (const raw of rule[2].split(';').filter((item) => item.trim())) {
      const declaration = /^\s*([a-z-]+)\s*:\s*([\w\s#%(),.\/+\-:'"]+)\s*$/.exec(raw);
      if (!declaration) return reject(`CSS“${rule[1].trim()}”的声明“${raw.trim()}”含非法属性值或语法`);
      if (!properties.has(declaration[1]) && !paintProperties.has(declaration[1])) return reject(`CSS“${rule[1].trim()}”不支持属性“${declaration[1]}”及其值“${declaration[2].trim()}”；使用正常文档流/grid/flex，不能控制隐藏状态或独立动画`);
      const [, property, content] = declaration; const normalized = content.trim();
      if (paintProperties.has(property) && !safeAnimationVector(`<path ${property}="${normalized}"/>`)) return reject(`CSS“${rule[1].trim()}”的SVG绘图属性“${property}:${normalized}”非法；使用被动矢量颜色、线宽和线型`);
      if (property === 'stroke-dasharray' && normalized !== 'none' && normalized.split(/[\s,]+/).some((part) => Number(part) < 0)) return reject(`CSS“${rule[1].trim()}”的SVG虚线长度不能为负数`);
      if (property === 'display' && !/^(block|inline|inline-block|flex|inline-flex|grid|inline-grid|table|table-row|table-cell|table-header-group|table-row-group|table-footer-group|table-caption|table-column-group|table-column)$/.test(normalized)) return reject(`CSS“${rule[1].trim()}”的display值“${normalized}”不受支持；不得使用none/contents绕过节点揭示`);
      if (property === 'container-type' && !/^(normal|inline-size)$/.test(normalized)) return reject(`CSS“${rule[1].trim()}”的container-type值“${normalized}”不受支持；只允许normal或inline-size，不能隔离高度或隐藏内容`);
      if (property === 'font-size' && normalized !== 'inherit') {
        if (!/^\d+(?:\.\d+)?px$/.test(normalized)) return reject(`CSS“${rule[1].trim()}”的font-size值“${normalized}”非法；须使用24..256px的实际字号或inherit`);
        if (parseFloat(normalized) < 24) return reject(`CSS“${rule[1].trim()}”的font-size:${normalized}低于24px正文下限；重新编排，不得缩字`);
        if (parseFloat(normalized) > 256) return reject(`CSS“${rule[1].trim()}”的font-size:${normalized}超出256px上限；请检查显示区域中的实际公式布局`);
      }
      if (property === 'line-height' && normalized !== 'inherit' && normalized !== 'normal' && (!/^\d+(?:\.\d+)?$/.test(normalized) || Number(normalized) < 1 || Number(normalized) > 2)) return reject(`CSS“${rule[1].trim()}”的line-height值“${normalized}”非法；须为1..2的无单位数值`);
      if (/^(width|min-width|max-width|height|min-height|max-height|padding.*|margin.*|gap|row-gap|column-gap|letter-spacing|flex-basis|border-width)$/.test(property)
        && /(?:^|\s)-\d/.test(normalized)) return reject(`CSS“${rule[1].trim()}”的${property}:${normalized}含负尺寸或间距；不得用负间距遮盖相邻内容`);
      declarations.push(`${property}:${normalized}`);
    }
    output += `${rule[1].trim()}{${declarations.join(';')}}`; input = input.slice(rule[0].length).trim();
  }
  return output;
}

type PaintElement = { tag: string; attributes: Record<string, string>; parent?: PaintElement };
type StrokeRule = { selector: string; specificity: number; property: string; value: string; query?: { axis: 'media' | 'container'; bound: 'min' | 'max'; width: number } };
/** Same limited selector grammar as the executable stylesheet. CSS paint
 * overrides presentation attributes, then inherits from the actual parent. */
function matchesPaintSelector(element: PaintElement, selector: string): boolean {
  const parts = passiveSelectorParts(selector); if (!parts) return false;
  const compound = (node: PaintElement, part: string) => (part.match(selectorToken) ?? []).every((token) => {
    if (token.startsWith('.')) return (node.attributes.class ?? '').split(/\s+/).includes(token.slice(1));
    if (token.startsWith('[')) return node.attributes['data-node'] === token.slice(12, -2);
    return node.tag.toLowerCase() === token;
  });
  const match = (node: PaintElement | undefined, index: number): boolean => {
    if (!node || !compound(node, parts[index])) return false;
    if (!index) return true;
    if (parts[index - 1] === '>') return match(node.parent, index - 2);
    for (let parent = node.parent; parent; parent = parent.parent) if (match(parent, index - 1)) return true;
    return false;
  };
  return match(element, parts.length - 1);
}

function sceneStrokeResolver(css: string): ((element: PaintElement) => boolean) | undefined {
  const rules: StrokeRule[] = [];
  const collect = (text: string, query?: StrokeRule['query']) => {
    let rest = text;
    while (rest) {
      const width = /^@(media|container) \((max|min)-width:(\d+)px\)\{/.exec(rest);
      if (width) {
        let depth = 1; let end = width[0].length;
        while (depth && end < rest.length) { if (rest[end] === '{') depth++; if (rest[end] === '}') depth--; end++; }
        collect(rest.slice(width[0].length, end - 1), { axis: width[1] as 'media' | 'container', bound: width[2] as 'min' | 'max', width: Number(width[3]) });
        rest = rest.slice(end); continue;
      }
      const rule = /^([^{}]+)\{([^{}]*)\}/.exec(rest)!;
      const paints = rule[2].split(';').map((declaration) => declaration.split(':')).filter(([property]) => ['stroke', 'stroke-opacity', 'stroke-width'].includes(property));
      for (const [property, value] of paints) for (const selector of rule[1].split(',')) {
        const classes = (selector.match(/\.|\[/g) ?? []).length;
        const tags = (selector.replace(/\[[^\]]+\]|\.[\w-]+/g, '').match(/[a-z][a-z0-9]*/g) ?? []).length;
        rules.push({ selector, specificity: classes * 100 + tags, property, value, query });
      }
      rest = rest.slice(rule[0].length);
    }
  };
  collect(css);
  // Width-query boundaries partition the complete positive width domain;
  // use actual compatible contexts, never union contradictory paint rules.
  const widths = (axis: 'media' | 'container') => [...new Set([1, ...rules.flatMap(({ query }) => query?.axis === axis ? [query.width, query.width + 0.5] : [])])];
  const media = widths('media'), containers = widths('container');
  media.push(Math.max(...media, ...containers) + 1);
  if (media.length * containers.length > 256) return;
  const contexts = media.flatMap((viewport) => containers.filter((container) => container <= viewport || viewport === 1 && container === 1).map((container) => ({ media: viewport, container })));
  const caches = contexts.map(() => new WeakMap<PaintElement, Map<string, string>>());
  const paint = (element: PaintElement, contextIndex: number, property: string): string => {
    const cached = caches[contextIndex].get(element)?.get(property); if (cached !== undefined) return cached;
    let value = element.attributes[property]; let specificity = -1;
    for (const rule of rules) {
      const width = rule.query && contexts[contextIndex][rule.query.axis];
      if (rule.query && !(rule.query.bound === 'min' ? width! >= rule.query.width : width! <= rule.query.width)) continue;
      if (rule.property === property && rule.specificity >= specificity && matchesPaintSelector(element, rule.selector)) { value = rule.value; specificity = rule.specificity; }
    }
    const resolved = value ?? (element.parent ? paint(element.parent, contextIndex, property) : property === 'stroke' ? 'none' : '1');
    const cache = caches[contextIndex].get(element) ?? new Map<string, string>(); cache.set(property, resolved);
    caches[contextIndex].set(element, cache); return resolved;
  };
  return (element) => contexts.some((_, index) => !['none', 'transparent'].includes(paint(element, index, 'stroke').toLowerCase())
    && parseFloat(paint(element, index, 'stroke-opacity')) > 0 && parseFloat(paint(element, index, 'stroke-width')) > 0);
}

export type HtmlSceneNodeFact = {
  nodeId: string; tag: string; text: string; math?: string;
  /** Exact TeX of passive descendant formula leaves owned by this existing
   * control. Order and multiplicity are facts; no extra reveal node is added. */
  mathExpressions?: string[];
};
export type HtmlSceneFactOptions = {
  /** Fact recovery only; executable candidates must remain strict. */
  allowUnownedPassiveSvg?: boolean;
  /** Preserve exact existing prose while a repair adds reveal ownership. */
  allowUnownedTeachingText?: boolean;
};
export type CompiledTeachingAnimationHtml = TeachingAnimationHtmlScene & {
  nodeIds: string[]; pathIds: string[]; facts: HtmlSceneNodeFact[];
  drawableNodeIds: string[];
  /** Nearest controlled owners of actual geometry, including solid fills. */
  visualGeometryOwners: string[];
  /** Controlled objects nested inside actual pre/code, not only tagged roots. */
  codeNodeIds: string[];
  nodeSvgScopes: Record<string, string>; pathSvgScopes: Record<string, string>;
  nodeDescendants: Record<string, string[]>; nodeOwnText: Record<string, string>;
  /** Canonical visible leaf geometry, retaining duplicates and author order. */
  svgShapes: string[]; unownedSvgShapes: string[];
  /** Recovery evidence only, never executable unowned teaching content. */
  unownedTeachingText: string[];
};
export function compileTeachingAnimationHtmlScene(value: unknown, diagnostics?: string[], options?: HtmlSceneFactOptions): CompiledTeachingAnimationHtml | undefined {
  const reject = (message: string) => { diagnostics?.push(message); return undefined; };
  if (!value || typeof value !== 'object') return reject('scene必须包含html和css字符串');
  const raw = value as Record<string, unknown>;
  if (typeof raw.html !== 'string' || !raw.html.trim() || raw.html.length > 120_000) return reject('scene.html必须为非空且不超过120000字符的HTML片段');
  const css = safeTeachingAnimationCss(raw.css, diagnostics); if (css === undefined) return;
  // HTML preprocessing normalizes literal CR/CRLF before character-reference
  // decoding; an encoded &#13; remains a real CR and is serialized as an entity.
  const html = raw.html.replace(/\r\n?/g, '\n');
  const tokens = html.match(/<[^>]*>|[^<]+/g); if (!tokens || tokens.join('') !== html || tokens.length > 4000) return reject('scene.html无法完整解析或超过4000个标记；属性中的<和>须写成实体');
  const isStroked = sceneStrokeResolver(css);
  if (!isStroked) return reject('SVG描线样式的响应式查询组合超过256种；简化绘图样式，保留教学内容和布局');
  const stack: { tag: string; fact?: HtmlSceneNodeFact; svg: boolean; svgScope?: string; element: PaintElement; passiveMath?: boolean }[] = [];
  const drawableNodeIds = new Set<string>();
  const visualGeometryOwners = new Set<string>(); const codeNodeIds = new Set<string>();
  const facts: HtmlSceneNodeFact[] = []; const ids = new Set<string>(); const pathIds: string[] = []; const svgIds = new Set<string>(); const output: string[] = [];
  let svgIndex = 0; const nodeSvgScopes: Record<string, string> = {}; const pathSvgScopes: Record<string, string> = {};
  const nodeDescendants: Record<string, string[]> = {}; const nodeOwnText: Record<string, string> = {};
  const svgShapes: string[] = []; const unownedSvgShapes: string[] = [];
  const unownedTeachingText: string[] = [];
  for (const token of tokens) {
    if (!token.startsWith('<')) {
      const decoded = decodeHTML(token);
      if (decoded.trim() && stack.some((entry) => entry.passiveMath))
        return reject('继承受控父节点的data-math必须是空公式容器；不能让公式渲染覆盖原有教学文字');
      if (decoded.trim()) {
        if (stack.some((entry) => entry.svg) || !stack.some((entry) => entry.fact) && !options?.allowUnownedTeachingText)
          return reject(`HTML教学文字“${decoded.trim().slice(0, 80)}”没有受控data-node，或位于不允许文字的SVG内`);
        if (!stack.some((entry) => entry.fact)) unownedTeachingText.push(decoded.trim());
      }
      for (const entry of stack) if (entry.fact) entry.fact.text += decoded;
      const owner = [...stack].reverse().find((entry) => entry.fact)?.fact?.nodeId;
      if (owner) nodeOwnText[owner] += decoded;
      output.push(escapeText(decoded)); continue;
    }
    const closing = /^<\/([A-Za-z][\w]*)\s*>$/.exec(token);
    if (closing) { if (stack.pop()?.tag !== closing[1]) return reject(`HTML结束标签“${token}”未正确配对`); output.push(token); continue; }
    if (stack.some((entry) => entry.passiveMath))
      return reject('继承受控父节点的data-math不能包含其他节点；不能让公式渲染删除既有教学对象');
    const opening = /^<([A-Za-z][\w]*)((?:\s+[\s\S]*?)?)\s*(\/?)>$/.exec(token);
    if (!opening) return reject(`HTML标记“${token.slice(0, 100)}”无法解析`);
    const tag = opening[1]; const svg = tag === 'svg' || Boolean(stack.at(-1)?.svg);
    const svgScope = tag === 'svg' ? `svg-${++svgIndex}` : stack.at(-1)?.svgScope;
    if (!(svg ? svgTags : htmlTags).has(tag) || !svg && svgTags.has(tag)) return reject(`HTML包含不安全或不支持的节点“${tag}”；只允许被动教学HTML及SVG绘图`);
    const attrs = opening[2]; let consumed = 0; let nodeId: string | undefined; let math: string | undefined;
    const names = new Set<string>(); const safeAttrs: string[] = []; const vectorAttrs: string[] = []; const attributes: Record<string, string> = {};
    for (const match of attrs.matchAll(/\s+([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      if (match.index !== consumed) return reject(`HTML节点“${tag}”的属性语法无法解析；属性值须完整引号包裹`);
      consumed = match.index + match[0].length;
      const name = match[1], content = decodeHTMLAttribute(match[2] ?? match[3]);
      attributes[name] = content;
      if (names.has(name)) return reject(`HTML节点“${tag}”重复声明属性“${name}”`); names.add(name);
      if (name === 'data-node') { if (!identifier.test(content) || ids.has(content)) return reject(`HTML教学节点ID“${content}”格式非法或重复；保留唯一稳定身份`); nodeId = content; }
      else if (name === 'class') { if (!/^[A-Za-z][\w-]*(?:\s+[A-Za-z][\w-]*)*$/.test(content)) return reject(`HTML节点“${tag}”的class值“${content}”非法`); }
      else if (name === 'data-math') { if (svg || !content.trim() || content.length > 3000 || /[\u0000-\u0008]/.test(content)) return reject(`HTML节点“${tag}”的data-math为空、过长或不允许；公式应置于受控HTML节点`); math = content; }
      else if ((TEACHING_ANIMATION_ACCESSIBILITY_ATTRIBUTES as readonly string[]).includes(name)) {
        if (!safeTeachingAnimationAccessibility(name, content)) return reject(`HTML节点“${tag}”的被动无障碍属性“${name}”非法`);
      }
      else if (svg) {
        if (name === 'id') { if (!identifier.test(content) || svgIds.has(content)) return reject(`SVG对象ID“${content}”格式非法或重复`); svgIds.add(content); if (tag === 'path') { pathIds.push(content); pathSvgScopes[content] = svgScope!; } }
        if (tag === 'svg') {
          if (name === 'viewBox') { if (!/^[\d\s.,+-]+$/.test(content) || content.trim().split(/[\s,]+/).length !== 4 || content.trim().split(/[\s,]+/).some((v) => !Number.isFinite(Number(v)) || Math.abs(Number(v)) > 100_000) || content.trim().split(/[\s,]+/).slice(2).some((v) => Number(v) <= 0)) return reject(`SVG viewBox值“${content}”非法；须为4个有限数值`); }
          else if (name === 'preserveAspectRatio') { if (!/^(?:xMidYMid meet|xMinYMin meet|none)$/.test(content)) return reject(`SVG preserveAspectRatio值“${content}”不受支持`); }
          else if (!['width', 'height'].includes(name) || !/^\d+(?:\.\d+)?%?$/.test(content)) return reject(`SVG根节点的属性“${name}=${content}”不受支持或含非法值`);
        } else vectorAttrs.push(` ${name}="${escapeAttribute(content)}"`);
      } else if ((name === 'colspan' || name === 'rowspan') && (tag === 'td' || tag === 'th')) { if (!/^[1-9]\d?$/.test(content)) return reject(`HTML表格${name}值“${content}”非法`); }
      else return reject(`HTML节点“${tag}”含不安全或不支持属性“${name}”；禁止style、事件、脚本与外部资源`);
      safeAttrs.push(` ${name}="${escapeAttribute(content)}"`);
    }
    if (attrs.slice(consumed).trim()) return reject(`HTML节点“${tag}”的属性片段“${attrs.slice(consumed).slice(0, 80)}”无法解析`);
    const element: PaintElement = { tag, attributes, parent: stack.at(-1)?.element };
    if (svg && tag !== 'svg' && !safeAnimationVector(`<${tag}${vectorAttrs.join('')}/>`)) return reject(`SVG绘图节点“${tag}”含不安全或不支持的几何/颜色属性值：${vectorAttrs.join('').slice(0, 160)}`);
    // An svg/g may be a transparent layout container. Every visible leaf
    // still needs an owned reveal state; defs and clip paths do not display.
    if (svg && ['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon'].includes(tag)
      && !stack.some((entry) => ['defs', 'clipPath', 'linearGradient', 'radialGradient'].includes(entry.tag))) {
      const signature = `<${tag}${Object.keys(attributes).filter((name) => name !== 'data-node').sort()
        .map((name) => ` ${name}="${escapeAttribute(attributes[name])}"`).join('')}/>`;
      svgShapes.push(signature);
      const geometryOwner = nodeId ?? [...stack].reverse().find((entry) => entry.fact)?.fact?.nodeId;
      if (geometryOwner) visualGeometryOwners.add(geometryOwner);
      if (isStroked(element)) {
        if (nodeId) drawableNodeIds.add(nodeId);
        for (const entry of stack) if (entry.fact) drawableNodeIds.add(entry.fact.nodeId);
      }
      if (!nodeId && !stack.some((entry) => entry.fact)) {
        unownedSvgShapes.push(signature);
        if (!options?.allowUnownedPassiveSvg) return reject(`SVG可见图形“${signature.slice(0, 180)}”没有受控data-node；透明svg/g容器可无节点，但所有可见后代必须逐拍受控`);
      }
    }
    if (nodeId) {
      if (['pre', 'code'].includes(tag) || stack.some((entry) => ['pre', 'code'].includes(entry.tag))) codeNodeIds.add(nodeId);
      ids.add(nodeId); facts.push({ nodeId, tag, text: '', ...(math ? { math } : {}) }); if (svgScope) nodeSvgScopes[nodeId] = svgScope;
      nodeDescendants[nodeId] = []; nodeOwnText[nodeId] = '';
      for (const entry of stack) if (entry.fact) nodeDescendants[entry.fact.nodeId].push(nodeId);
    }
    const fact = nodeId ? facts.at(-1) : undefined;
    if (math && !fact) {
      const owner = [...stack].reverse().find((entry) => entry.fact)?.fact;
      if (!owner) return reject(`公式节点“${tag}”没有自己的或既有祖先的受控data-node；不能推测公式显示时序`);
      (owner.mathExpressions ??= []).push(math);
    }
    if (ids.size > 160) return reject('HTML教学节点超过160个；须按完整教学阶段分资源，不能删去教学条件和步骤');
    const selfClosing = Boolean(opening[3]) || tag === 'br';
    if (!selfClosing) stack.push({ tag, fact, svg, svgScope, element, ...(math && !fact ? { passiveMath: true } : {}) });
    // HTML ignores the XML self-closing flag on non-void elements. Preserve
    // the empty object parsed above explicitly, so a formula cannot swallow
    // later conditions when the browser builds the DOM or KaTeX replaces it.
    output.push(!svg && opening[3] && tag !== 'br'
      ? `<${tag}${safeAttrs.join('')}></${tag}>`
      : `<${tag}${safeAttrs.join('')}${opening[3] ? '/' : ''}>`);
  }
  if (stack.length) return reject(`HTML节点“${stack.at(-1)?.tag}”缺少结束标签`);
  if (!ids.size) return reject('HTML场景缺少可逐拍控制的data-node教学节点');
  return { html: output.join(''), css, nodeIds: [...ids], pathIds, facts, drawableNodeIds: [...drawableNodeIds],
    visualGeometryOwners: [...visualGeometryOwners], codeNodeIds: [...codeNodeIds],
    nodeSvgScopes, pathSvgScopes, nodeDescendants, nodeOwnText, svgShapes, unownedSvgShapes, unownedTeachingText };
}

/** Actionable structural evidence for the bounded local repair. This uses
 * exactly the executable parser, not a second, more permissive HTML grammar. */
export function diagnoseTeachingAnimationHtmlScene(value: unknown): string[] {
  const diagnostics: string[] = [];
  compileTeachingAnimationHtmlScene(value, diagnostics);
  return diagnostics;
}

/** Repair fact guard uses the same tokenizer as executable parsing. */
export function teachingAnimationHtmlFacts(scene: unknown, options?: HtmlSceneFactOptions): HtmlSceneNodeFact[] | undefined {
  return compileTeachingAnimationHtmlScene(scene, undefined, options)?.facts;
}

export type SampledAnimationNodeState = AnimationNodeState & {
  opacity: number; traceProgress?: number; motionProgress?: number; offsetY?: number; highlight?: number;
  actionProgress?: Partial<Record<TeachingAnimationAction['effect'], number>>;
};

/** Authored actions use a short media duration inside the longer spoken
 * event. Full compositions change discretely, never through implicit motion. */
function sampleAuthoredNodeStates(resource: TeachingAnimationResource, beatIndex: number, progress: number, eventDurationMs?: number): Map<string, SampledAnimationNodeState> {
  const beat = resource.beats[beatIndex]; if (!beat) return new Map();
  const time = Math.max(0, Math.min(1, progress));
  const composition = (time === 1 ? beat.states : [...(beat.keyframes ?? [])].reverse().find((key) => key.at <= time)?.states) ?? beat.states ?? [];
  const result = new Map<string, SampledAnimationNodeState>(composition.map(({ nodeId, visible }) => [nodeId,
    { nodeId, visible: visible !== false, opacity: visible !== false ? 1 : 0, draw: 1 }]));
  // Geometry remains at its completed endpoint through later spoken events.
  // Re-evaluate it from source on every seek; never accumulate DOM transforms.
  for (const prior of resource.beats.slice(0, beatIndex)) for (const action of prior.actions ?? []) {
    const state = result.get(action.nodeId); if (!state) continue;
    if (action.effect === 'draw') state.draw = action.to ?? 1;
    if (action.effect === 'rotate') { state.rotate = action.to; state.rotateOrigin = action.origin; }
    if (action.effect === 'trace') {
      state.trace = { pathId: action.pathId, from: action.from, to: action.to }; state.traceProgress = action.to ?? 1;
    }
  }
  const duration = eventDurationMs !== undefined && Number.isFinite(eventDurationMs) && eventDurationMs > 0 ? eventDurationMs : beat.durationMs;
  for (const action of beat.actions ?? []) {
    const state = result.get(action.nodeId); if (!state || state.visible === false) continue;
    const started = time >= action.at;
    const available = duration * (1 - action.at);
    const length = Math.min(action.durationMs, available);
    const p = time === 1 ? 1 : !started ? 0 : length > 0 ? Math.max(0, Math.min(1, (time - action.at) * duration / length)) : 1;
    const eased = p * p * (3 - 2 * p);
    state.actionProgress = { ...state.actionProgress, [action.effect]: p };
    const exiting = action.effect === 'fade' && action.direction === 'out';
    if ((['appear', 'pop', 'move'].includes(action.effect) || action.effect === 'fade' && !exiting) && !started) { state.visible = false; state.opacity = 0; continue; }
    switch (action.effect) {
      case 'appear': break;
      case 'fade': state.opacity = exiting ? 1 - eased : eased; if (exiting && p === 1) state.visible = false; break;
      case 'pop': state.offsetY = p === 0 || p === 1 ? 0 : -6 * Math.sin(Math.PI * p); break;
      case 'highlight': state.highlight = started ? eased : 0; break;
      case 'draw':
        if (started) state.draw = (action.from ?? 0) + ((action.to ?? 1) - (action.from ?? 0)) * eased;
        else if (!resource.beats[beatIndex - 1]?.states?.some((entry) => entry.nodeId === state.nodeId && entry.visible !== false)) { state.visible = false; state.opacity = 0; }
        break;
      case 'move':
        if (p < 1) { state.fromNodeId = action.fromNodeId; state.motionProgress = eased; }
        break;
      case 'rotate':
        if (started) { state.rotate = action.from + (action.to - action.from) * eased; state.rotateOrigin = action.origin; }
        break;
      case 'trace':
        if (started) { state.trace = { pathId: action.pathId, from: action.from, to: action.to }; state.traceProgress = (action.from ?? 0) + ((action.to ?? 1) - (action.from ?? 0)) * eased; }
        break;
    }
  }
  return result;
}

/** Full-state, absolute media-time evaluation, including backwards seeks. */
export function sampleTeachingAnimationNodeStates(resource: TeachingAnimationResource, beatIndex: number, progress: number, eventDurationMs?: number): Map<string, SampledAnimationNodeState> {
  if (resource.actionPolicy === 'authored-v1') return sampleAuthoredNodeStates(resource, beatIndex, progress, eventDurationMs);
  const beat = resource.beats[beatIndex]; if (!beat) return new Map();
  const time = Math.max(0, Math.min(1, progress));
  const points = [{ at: 0, states: resource.beats[beatIndex - 1]?.states ?? [] }, ...(beat.keyframes ?? []).map((key) => ({ at: key.at, states: key.states ?? [] })), { at: 1, states: beat.states ?? [] }].sort((a, b) => a.at - b.at);
  const left = [...points].reverse().find((key) => key.at <= time) ?? points[0];
  const right = points.find((key) => key.at > time) ?? left;
  const ratio = right.at === left.at ? 1 : Math.max(0, Math.min(1, (time - left.at) / (right.at - left.at)));
  const from = new Map(left.states.map((state) => [state.nodeId, state])); const to = new Map(right.states.map((state) => [state.nodeId, state]));
  const result = new Map<string, SampledAnimationNodeState>();
  for (const id of new Set([...from.keys(), ...to.keys()])) {
    const a = from.get(id), b = to.get(id); const first = Boolean(a && a.visible !== false), last = Boolean(b && b.visible !== false);
    // Replaced values may share a grid cell. Clear the old value before the
    // new value enters; a cross-fade would briefly teach two different sums.
    const active = b ?? a!; const opacity = first && last ? 1 : last ? ratio : ratio === 0 ? 1 : 0;
    const startDraw = a?.draw ?? (first ? 1 : 0), endDraw = b?.draw ?? (last ? 1 : 0);
    const trace = active.trace;
    result.set(id, { ...active, emphasis: Boolean(b?.emphasis && ratio > 0), visible: opacity > 0, opacity, draw: startDraw + (endDraw - startDraw) * ratio,
      rotate: (a?.rotate ?? 0) + ((b?.rotate ?? 0) - (a?.rotate ?? 0)) * ratio,
      ...(b?.rotateOrigin ?? a?.rotateOrigin ? { rotateOrigin: b?.rotateOrigin ?? a?.rotateOrigin } : {}),
      ...(active.fromNodeId ? { motionProgress: ratio } : {}),
      ...(trace ? { traceProgress: (trace.from ?? 0) + ((trace.to ?? 1) - (trace.from ?? 0)) * ratio } : {}) });
  }
  return result;
}
