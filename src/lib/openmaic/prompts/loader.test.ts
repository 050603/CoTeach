import fs from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { buildPrompt, loadPrompt } from './loader';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

it('fails to load an existing user template with a missing instructional snippet', () => {
  vi.stubEnv('OPENPBL_RUNTIME_BUILD_ID', '');
  vi.spyOn(fs, 'readFileSync').mockImplementation(file => {
    if (String(file).endsWith('system.md')) return 'course';
    if (String(file).endsWith('user.md')) return '{{snippet:missing-resource}}';
    throw Object.assign(new Error('Missing snippet'), { code: 'ENOENT' });
  });
  expect(loadPrompt('slide-content')).toBeNull();
});

it('reuses the immutable template while interpolating each course independently', () => {
  vi.stubEnv('OPENPBL_RUNTIME_BUILD_ID', 'test-release');
  const read = vi.spyOn(fs, 'readFileSync').mockImplementation(file =>
    String(file).endsWith('system.md') ? 'system' : '{{course}}');
  expect(buildPrompt('quiz-content', { course: '数学' })?.user).toBe('数学');
  expect(buildPrompt('quiz-content', { course: '物理' })?.user).toBe('物理');
  expect(read).toHaveBeenCalledTimes(2);
});
