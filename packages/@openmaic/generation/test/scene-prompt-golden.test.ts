import { expect, it } from 'vitest';
import type { AICallFn } from '@openmaic/generation';
import { generateSceneContent } from '@openmaic/generation';
import {
  pblOutline,
  quizOutline,
  slideOutline,
  validPBLResponse,
  widgetOutline,
} from './scene-fixtures.js';

it('routes scene-specific inputs and language directives into the generated prompts', async () => {
  const captured: Record<string, { system: string; user: string }> = {};

  const capture =
    (kind: string, response: string): AICallFn =>
    async (system, user) => {
      captured[kind] = { system, user };
      return response;
    };

  await generateSceneContent(
    slideOutline(),
    capture(
      'slide',
      JSON.stringify({ elements: [], background: { type: 'solid', color: '#fff' } }),
    ),
    { languageDirective: 'Teach in English.' },
  );
  await generateSceneContent(quizOutline(), capture('quiz', '[]'), {
    languageDirective: 'Teach in English.',
  });
  await generateSceneContent(
    widgetOutline(),
    capture('interactive', '<!DOCTYPE html><html><head></head><body></body></html>'),
    { languageDirective: 'Teach in English.' },
  );
  await generateSceneContent(pblOutline(), capture('pbl', validPBLResponse()), {
    languageDirective: 'Reply in English.',
    targetLanguage: 'en-US',
  });

  for (const [kind, content, language] of [
    ['slide', 'Dependency Injection', 'Teach in English.'],
    ['quiz', 'Dependency Injection Check', 'Teach in English.'],
    ['interactive', 'Energy transfer', 'Teach in English.'],
    ['pbl', 'CSV Data Analyzer', 'Reply in English.'],
  ]) {
    const prompt = `${captured[kind].system}\n${captured[kind].user}`;
    expect(prompt).toContain(content);
    expect(prompt).toContain(language);
    expect(prompt).not.toMatch(/\{\{(?:#if|\/if|snippet:|\w+\}\})/);
  }
  expect(captured.slide.system).toContain('Instructional Slide Title Contract');
  expect(captured.slide.user).toContain('render `Dependency Injection` verbatim as the visible primary heading');
  expect(captured.slide.system).toContain('Keep text scannable, but preserve the complete meaning');
  expect(captured.slide.system).toContain('Split longer definitions into short labeled lines');
  expect(captured.slide.user).toContain('display its complete basic meaning');
  expect(captured.slide.user).toContain('organize longer statements into readable labeled lines');
  expect(`${captured.slide.system}\n${captured.slide.user}`).not.toContain('{{snippet:slide-title-guidelines}}');
});
