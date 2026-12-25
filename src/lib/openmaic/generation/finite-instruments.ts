import { parseFragment, serialize, type DefaultTreeAdapterMap } from 'parse5';
import type { ChoiceContent } from './finite-exploration';

// Parse displayed quantities, never selector ids or arbitrary numbers in prose.
function quantity(label: string) {
  const match = /^([+−-]?(?:\d+(?:\.\d+)?|\.\d+))\s*([\p{L}°%/²³·×]{1,8})$/u.exec(label);
  if (!match) return;
  const value = Number(match[1].replace('−', '-'));
  if (Number.isFinite(value)) return { value, unit: match[2] };
}

export function instrumentScale(readings: string[]) {
  const quantities = readings.map(quantity);
  const unit = quantities[0]?.unit;
  if (!unit || !quantities.every(q => q && q.unit === unit)) return;
  const numbers = quantities.map(q => q!.value);
  const low = Math.min(0, ...numbers);
  const high = Math.max(0, ...numbers);
  const span = high - low;
  if (span < 0.001 || span > 10000 || new Set(numbers).size < 2) return;
  const magnitude = 10 ** Math.floor(Math.log10(span / 4));
  const step = [1, 2, 2.5, 5, 10].map(n => n * magnitude).find(n => n * 5 >= span)!;
  const first = Math.floor(low / step);
  const last = Math.ceil(high / step);
  const count = last - first;
  const angle = (position: number) => Number((-78 + 156 * position / count).toFixed(6));
  const marks = Array.from({ length: count * 5 + 1 }, (_, index) => ({
    angle: angle(index / 5),
    label: index % 5 === 0 ? String(Number(((first + index / 5) * step).toPrecision(8))) : '',
  }));
  return { marks, angles: numbers.map(n => angle(n / step - first)), numbers,
    readingSize: Math.min(32, Math.floor(132 / Math.max(...readings.map(s => s.length)))) };
}

type Scale = NonNullable<ReturnType<typeof instrumentScale>>;

// All marks and the live needle rotate about the same pivot. The readout is
// bound by the normal state renderer, including on reset and silent restore.
function dial(scale: Scale, cx: number, cy: number, radius: number) {
  const ticks = scale.marks.map(({ angle, label }) => {
    const degrees = angle * Math.PI / 180;
    const size = label.length < 3 ? 20 : label.length === 3 ? 16 : 13;
    return `<path transform="rotate(${angle})" d="M0 -81V${label ? -67 : -74}" stroke="#213c62" stroke-width="${label ? 3 : 1.5}"/>`
      + (label ? `<text x="${96 * Math.sin(degrees)}" y="${-96 * Math.cos(degrees)}" dy=".34em" font-size="${size}">${label}</text>` : '');
  }).join('');
  return `<g data-calibrated-dial="" transform="translate(${cx} ${cy}) scale(${radius / 120})" stroke="none" fill="#173255" text-anchor="middle" font-weight="650">
<circle r="117" fill="#cedbed" stroke="#243f63" stroke-width="6"/>
<circle r="108" fill="#fff" stroke="#95aac1" stroke-width="2"/>
<g transform="translate(0 14)"><path d="M-79.23 -16.84A81 81 0 0 1 79.23 -16.84" fill="none" stroke="#547498" stroke-width="2"/>
${ticks}
<path data-needle="" d="M-3.8 12L-2 -56L0 -81L2 -56L3.8 12Z" fill="#e44225"/>
<circle r="10" fill="#263e5e"/><circle r="4.25" fill="#fff"/></g>
<text data-value="reading" y="72" font-size="${scale.readingSize}" fill="#104fb6"></text></g>`;
}

type Element = DefaultTreeAdapterMap['element'];
const attr = (node: Element, name: string) => node.attrs.find(a => a.name === name)?.value;

export function instrumentDiagram(data: ChoiceContent) {
  const scale = instrumentScale(data.states.map(s => s.reading));
  if (!scale || data.states.some(s => s.reading.length > 8)
    || scale.marks.some(m => m.label.length > 4)) return;
  const tree = parseFragment(data.diagram);
  const root = tree.childNodes[0] as Element;
  // An author can reserve a round instrument in any subject's drawing.
  const slots = root.childNodes.filter((n): n is Element => 'tagName' in n && n.tagName === 'circle'
    && attr(n, 'data-dial') === 'reading');
  if (slots.length !== 1) return;
  const [slot] = slots;
  const [cx, cy, radius] = ['cx', 'cy', 'r'].map(name => Number(attr(slot, name)));
  const [x, y, w, h] = (attr(root, 'viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  if (![cx, cy, radius, x, y, w, h].every(Number.isFinite) || radius < w * 0.13
    || cx - radius < x || cy - radius < y || cx + radius > x + w || cy + radius > y + h || attr(slot, 'transform')) return;
  const face = parseFragment(root, dial(scale, cx, cy, radius), {});
  root.childNodes.splice(root.childNodes.indexOf(slot), 1, ...face.childNodes);
  return { diagram: serialize(tree), scale };
}
