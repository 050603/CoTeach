// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { auditInteractiveBrowser } from '../server/interactive-browser-audit';

const orbit = '<ellipse cx="50" cy="50" rx="40" ry="32" stroke="blue" fill="none"/>';

function inspect(marks: string, cover = '') {
  return auditInteractiveBrowser({
    executionPolicy: 'learner-paced-v1', activityLifecycle: 'player-managed-v1',
    initialVisibleTargetIds: ['plot'],
    html: `<!doctype html><html><body>
      <svg viewBox="0 0 120 100" width="360" height="300">
        <g transform="translate(10,0)"><g id="plot">${marks}</g></g>${cover}
      </svg>
      <button type="button" data-activity-reset>重置</button>
      <button type="button" data-activity-complete>完成</button>
    </body></html>`,
  }, []);
}

describe.runIf(process.env.OPENPBL_INTERACTIVE_BROWSER_TEST === '1')('SVG readiness in the lesson sandbox', () => {
  it.each([
    ['a scaled outline with an empty center', orbit, ''],
    ['an outline with its midpoint covered', orbit, '<rect width="35" height="100" fill="white"/>'],
    ['a horizontal line with a zero-height box', '<line x1="10" x2="90" y1="50" y2="50" stroke="blue"/>', ''],
  ])('accepts %s', async (_, marks, cover) => {
    expect(await inspect(marks, cover)).toMatchObject({ status: 'checked', errors: [], ready: true });
  }, 15000);

  it.each([
    ['covered by a sibling', orbit, '<rect width="120" height="100" fill="white"/>'],
    ['inside a transparent layer', `<g opacity="0">${orbit}</g>`, ''],
    ['without visible paint', '<rect width="80" height="80" fill="transparent"/>', ''],
  ])('rejects an outline %s', async (_, marks, cover) => {
    const result = await inspect(marks, cover);
    expect(result).toMatchObject({ status: 'checked', ready: false });
    expect(result.errors.join(' ')).toContain('hidden or covered: plot');
  }, 15000);
});
