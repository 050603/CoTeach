import { describe, expect, it } from 'vitest';
import { bindDeclaredActivityButtons } from './interactive-native-controls';

const widget = {
  controls: [{ id: 'reset-sample', type: 'button' }], resetBehavior: 'restore selection',
  completionControl: { id: 'continue-reading' },
};
const targets = ['reset-sample', 'continue-reading'];
const html = '<button type="button" id="reset-sample">Start over</button>'
  + '<button type="button" id="continue-reading">Next</button>';
const bind = (markup: string) => bindDeclaredActivityButtons(markup, widget, targets);
describe('declared player actions', () => {
  it('restores only lifecycle markers on two adopted, unambiguous native controls', () => {
    const fixed = bind(html);
    expect(fixed).toContain('data-activity-reset');
    expect(fixed).toContain('data-activity-complete');
    expect(fixed.replace(/ data-activity-(reset|complete)/g, '')).toEqual(html);
    expect(bind(fixed)).toEqual(fixed);
  });
  it('does not guess by copy or override disabled, conflicting, duplicated or inert actions', () => {
    for (const source of [html.replace('type=', 'disabled type='), html.replace('type=', 'data-activity-complete type='),
      html.replace('reset-sample', 'retry'), html.replace('type="button"', 'type="submit"'), html + html,
      '<template>' + html + '</template>']) expect(bind(source)).toEqual(source);
    expect(bindDeclaredActivityButtons(html, { ...widget, resetBehavior: null }, targets)).toBe(html);
    expect(bindDeclaredActivityButtons(html, widget, targets.slice(0, 1))).toBe(html);
  });
});
