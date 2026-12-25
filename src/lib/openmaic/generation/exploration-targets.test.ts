import { describe, expect, it } from 'vitest';
import { recoverExplorationTargets } from './exploration-targets';

const binding = { id: 'workspace', label: 'A & B' };
const plan = { directManipulationTargets: [binding], controls: [{ type: 'reset', id: 'restart' }] };
const model = '<section aria-label="A &amp; B" data-maic-model></section>';
const config = '<script type="application/json" id="widget-config">{"model":{"controls":[{"id":"restart","action":"reset"}]}}</script>';
const button = '<button type="button" id="restart">Reset</button>';
const recover = (html: string, widget: unknown = plan) => recoverExplorationTargets(html, widget, ['workspace']);

describe('exploration wiring recovery', () => {
  it('only inserts missing markers and preserves the original script, handlers and text', () => {
    const script = '<script>const mock = \'<button id="restart">\';</script>';
    const fixed = recover(script + model + button + config);
    expect(fixed).toBe(script + model.replace('<section', '<section id="workspace"')
      + button.replace('<button', '<button data-activity-reset') + config);
    expect(recover(fixed)).toBe(fixed);
    expect(recoverExplorationTargets(model, plan, [])).toBe(model);
  });
  it.each([model + model, model + '<i id="workspace"></i>', model.replace('A &amp; B', 'A'),
    model.replace('<section', '<section id="existing"'), '<div hidden>' + model + '</div>',
    '<div inert>' + model + '</div>', '<div aria-hidden="true">' + model + '</div>'])(
    'leaves ambiguous or inactive models alone %s', html => expect(recover(html)).toBe(html));
  it('rejects ambiguous plan fields and unsafe identifiers', () => {
    expect(recover(model, { directManipulationTargets: [binding, binding] })).toBe(model);
    expect(recover(model, { ...plan, readouts: [binding] })).toBe(model);
    const id = 'x" hidden="true';
    expect(recoverExplorationTargets(model, { directManipulationTargets: [{ ...binding, id }] }, [id])).toBe(model);
  });
  it.each([button, config + button + button, config + config + button, config.replace('reset', 'next') + button,
    config.replace('restart', 'other') + button, config.replace('{"model"', 'bad') + button,
    config + button.replace('<button', '<button disabled'), config + button.replace('<button', '<button data-activity-complete'),
    config + button.replace('type="button"', 'type="submit"'), config + button + '<i data-activity-reset></i>'])(
    'requires agreement on a unique native reset button %s', html => expect(recover(html)).toBe(html));
});
