import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { classroomExplorationPrompt, withBrightClassroom } from './classroom-exploration';

describe('classroom exploration authoring', () => {
  const original = readFileSync('packages/@openmaic/generation/snippets/baseline-interactive-exploration-v3.md', 'utf8');
  it('replaces the controls-only restore path while preserving the classroom bridge', () => {
    const prompt = classroomExplorationPrompt(original, true, false);
    expect(prompt).not.toMatch(/On sync-apply|quiet dividers/);
    for (const text of ['__maicSync.register', '__maicSync.changed', 'data-maic-result', 'SET_WIDGET_STATE',
      'executed trace', 'pointerdown', 'data-activity-reset', 'data-activity-complete']) expect(prompt).toContain(text);
    expect(classroomExplorationPrompt(original, false, false)).not.toContain('executed trace');
  });
  it('leaves subjects and scripts untouched when adding the classroom surface', () => {
    const body = '<body><svg><path stroke="#e93218"/></svg><script>const msg = "</head>";</script></body>';
    const page = withBrightClassroom('<html><head></head>' + body + '</html>');
    expect(withBrightClassroom(page)).toBe(page);
    expect(page).toContain(body);
    expect(page).toContain('#f2f7ff');
  });
});
