import { describe, expect, it } from 'vitest';
import { repairControlBindings } from './interactive-control-bindings';

describe('unambiguous generated control bindings', () => {
  it('keeps the native label target, scripts, comments, inert markup and attribute values verbatim', () => {
    const sample = '<div id="level"><label for="level">Level</label><input type="range" id="level"></div>';
    const prefix = '<!-- ' + sample + ' --><template>' + sample + '</template><script>const example = ' + JSON.stringify(sample) + '</script>';
    const html = prefix + sample + '<span ID=colour><label for=colour>Colour</label><select id=colour></select></span>';
    const repaired = repairControlBindings(html);
    expect(repaired).toBe(prefix + sample.replace('div id="level"', 'div ')
      + '<span ><label for=colour>Colour</label><select id=colour></select></span>');
    expect(repairControlBindings(repaired)).toBe(repaired);
  });

  it.each([
    '<div id="a"><input id="a"></div>',
    '<label for=a></label><div id=a></div><input id=a>',
    '<label for=a></label><div id=a><input id=a><select id=a></select></div>',
    '<label for=a></label><div id=a><input type=hidden id=a></div>',
    '<label for=a></label><div role="slider" id=a><input id=a></div>',
    '<style>#a input { width:100% }</style><label for=a></label><div id=a><input id=a></div>',
  ])('leaves ambiguous and intentional structures untouched: %s', html => {
    expect(repairControlBindings(html)).toBe(html);
  });
});
