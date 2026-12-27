/**
 * Prompt loader for packaged Markdown templates and snippets.
 */

import { interactiveLibraryPrompt, interactiveLibraryUrl } from '../interactive-libraries.js';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { LoadedPrompt, PromptId, PromptVariableDefaults, SnippetId } from './types.js';

// `src/prompts` and `dist/prompts` have the same depth below the package root.
// Resolve from this module's URL via path operations so app bundlers do not
// mistake the Markdown directory for a statically imported module asset.
const DEFAULT_PROMPTS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

// Only packaged templates in an immutable app release are cached. Custom
// template directories continue to reflect caller edits between invocations.
const templates = new Map<PromptId, LoadedPrompt>();

const PROMPT_VARIABLE_DEFAULTS = {
  'requirements-to-outlines-capabilities': { operationPlanning: true, legacyOperationPlanning: true, interactiveSceneCountGuidance: 'Limit to **1-2 interactive scenes per course** (they are resource-intensive)' },
  'pbl-actions': {
    projectSummary:
      '(No generated milestones are available; introduce the project topic without inventing any.)',
  },
} satisfies PromptVariableDefaults;

function isMissingFileError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

/** Load a snippet by ID. */
export function loadSnippet(
  snippetId: SnippetId,
  promptsDir: string = DEFAULT_PROMPTS_DIR,
): string {
  const snippetPath = join(promptsDir, 'snippets', `${snippetId}.md`);

  try {
    return readFileSync(snippetPath, 'utf-8').trim();
  } catch {
    // Fail loud rather than silently shipping `{{snippet:foo}}` to the model.
    throw new Error(`Snippet not found: ${snippetId}`);
  }
}

/** Replace snippet includes with their file content. */
export function processSnippets(
  template: string,
  promptsDir: string = DEFAULT_PROMPTS_DIR,
): string {
  return template.replace(/\{\{snippet:(\w[\w-]*)\}\}/g, (_, snippetId) => {
    return loadSnippet(snippetId as SnippetId, promptsDir);
  });
}

/** Include or remove non-nested conditional blocks according to truthiness. */
export function processConditionalBlocks(
  template: string,
  conditions: Record<string, unknown>,
): string {
  return template.replace(
    /\{\{#if (\w+)\}\}([\s\S]*?)\{\{\/if\}\}/g,
    (_, conditionName: string, content: string) => {
      return conditions[conditionName] ? content : '';
    },
  );
}

/** Load a prompt by ID. */
export function loadPrompt(
  promptId: PromptId,
  promptsDir: string = DEFAULT_PROMPTS_DIR,
): LoadedPrompt | null {
  const pinned = Boolean(process.env.OPENPBL_RUNTIME_BUILD_ID) && promptsDir === DEFAULT_PROMPTS_DIR;
  const cached = pinned ? templates.get(promptId) : undefined;
  if (cached) return { ...cached };
  const promptDir = join(promptsDir, 'templates', promptId);
  const systemPath = join(promptDir, 'system.md');
  let systemPrompt: string;

  try {
    systemPrompt = readFileSync(systemPath, 'utf-8').trim();
  } catch (error) {
    if (isMissingFileError(error)) return null;
    throw error;
  }
  systemPrompt = processSnippets(systemPrompt, promptsDir);

  const userPath = join(promptDir, 'user.md');
  let userPromptTemplate = '';
  try {
    userPromptTemplate = readFileSync(userPath, 'utf-8').trim();
  } catch (error) {
    // user.md is optional, but only when it is genuinely absent.
    if (!isMissingFileError(error)) throw error;
  }
  userPromptTemplate = processSnippets(userPromptTemplate, promptsDir);

  const prompt = { id: promptId, systemPrompt, userPromptTemplate };
  if (pinned) templates.set(promptId, prompt);
  return { ...prompt };
}

/** Replace camelCase or snake_case placeholders with supplied values. */
export function interpolateVariables(template: string, variables: Record<string, unknown>): string {
  // `\w+` leaves kebab-case placeholders untouched by design.
  return template.replace(/\{\{(\w+)\}\}/g, (match, key) => {
    const value = variables[key];
    if (value === undefined) return match;
    if (typeof value === 'object') return JSON.stringify(value, null, 2);
    return String(value);
  });
}

function applyPromptVariableDefaults(
  promptId: PromptId,
  variables: Record<string, unknown>,
): Record<string, unknown> {
  const defaults = PROMPT_VARIABLE_DEFAULTS[promptId as keyof typeof PROMPT_VARIABLE_DEFAULTS];
  if (!defaults) return variables;

  const resolved = { ...variables };
  for (const [key, value] of Object.entries(defaults)) {
    if (resolved[key] === undefined) resolved[key] = value;
  }
  return resolved;
}

/**
 * Build a complete prompt in this order: snippets, conditionals, variables.
 */
export function buildPrompt(
  promptId: PromptId,
  variables: Record<string, unknown>,
  promptsDir: string = DEFAULT_PROMPTS_DIR,
): { system: string; user: string } | null {
  const prompt = loadPrompt(promptId, promptsDir);
  if (!prompt) return null;
  const resolvedVariables = applyPromptVariableDefaults(promptId, variables);

  return {
    system: interpolateVariables(
      processConditionalBlocks(prompt.systemPrompt, resolvedVariables),
      resolvedVariables,
    ),
    user: interpolateVariables(
      processConditionalBlocks(prompt.userPromptTemplate, resolvedVariables),
      resolvedVariables,
    ),
  };
}

/** Pinned upstream assets live separately from legacy templates. In particular,
 * do not inject a historical snippet, defaults or a cached prompt from a
 * different deployment asset base into OpenMAIC's page writer. */
export function buildOpenMaicPrompt(
  promptId: PromptId,
  variables: Record<string, unknown>,
  options?: { adaptiveInteractionPlanning?: boolean },
): { system: string; user: string } | null {
  const root = join(DEFAULT_PROMPTS_DIR, 'templates', 'openmaic', promptId);
  function expand(template: string) {
    return template.trim().replace(/\{\{snippet:(\w[\w-]*)\}\}/g, (_, id) =>
      readFileSync(join(DEFAULT_PROMPTS_DIR, 'snippets', 'openmaic', id + '.md'), 'utf-8')
        .trim().replace('{{interactiveLibraryAllowlist}}', interactiveLibraryPrompt()),
    );
  }
  let system: string;
  try {
    system = readFileSync(join(root, 'system.md'), 'utf-8');
  } catch (error) {
    if (isMissingFileError(error)) return null;
    throw error;
  }
  let user = '';
  try {
    user = readFileSync(join(root, 'user.md'), 'utf-8');
  } catch (error) {
    if (!isMissingFileError(error)) throw error;
  }
  // Remove the old course quota from the pinned template only. Teacher
  // requirements and adopted source text have not been interpolated yet.
  if (options?.adaptiveInteractionPlanning && promptId === 'requirements-to-outlines') {
    system = system
      .replace('- Limit to **1-2 interactive scenes per course** (they are resource-intensive)\n', '')
      .replace(' Use interactive scenes sparingly (max 1-2 per course).', '');
    user = user.replace(' Limit to 1-2 per course.', '');
  }
  system = expand(system)
    .replaceAll('{{threeModuleUrl}}', interactiveLibraryUrl('three'))
    .replaceAll('{{threeAddonsUrl}}', interactiveLibraryUrl('three', 'examples/jsm/'));
  return {
    system: interpolateVariables(processConditionalBlocks(system, variables), variables),
    user: interpolateVariables(processConditionalBlocks(expand(user), variables), variables),
  };
}
