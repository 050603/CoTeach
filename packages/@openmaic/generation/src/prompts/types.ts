/**
 * Simplified prompt system type definitions
 */

/** Prompt template identifier for generation-owned prompts. */
export type PromptId =
  | 'requirements-to-outlines'
  | 'requirements-to-outlines-capabilities'
  | 'slide-content'
  | 'quiz-content'
  | 'simulation-content'
  | 'diagram-content'
  | 'code-content'
  | 'game-content'
  | 'visualization3d-content'
  | 'procedural-skill-content'
  | 'slide-actions'
  | 'quiz-actions'
  | 'interactive-actions'
  | 'pbl-actions';

/** Snippets referenced by generation-owned prompt templates. */
export type SnippetId =
  | 'baseline-interactive-design-v3'
  | 'baseline-interactive-exploration-v3'
  | 'baseline-interactive-design-v2'
  | 'baseline-interactive-exploration-v2'
  | 'baseline-interactive-design-v1'
  | 'baseline-interactive-simulation-v1'
  | 'baseline-interactive-diagram-v1'
  | 'baseline-interactive-code-v1'
  | 'baseline-interactive-game-v1'
  | 'baseline-interactive-visualization3d-v1'
  | 'lecture-only-outline-policy'
  | 'json-output-rules'
  | 'slide-title-guidelines'
  | 'image-instructions'
  | 'video-instructions'
  | 'media-safety-guidelines'
  | 'slide-image-instructions'
  | 'slide-generated-image-instructions'
  | 'slide-video-instructions';

/** Loaded prompt template. */
export interface LoadedPrompt {
  id: PromptId;
  systemPrompt: string;
  userPromptTemplate: string;
}

export type PromptVariableDefaults = Partial<Record<PromptId, Readonly<Record<string, unknown>>>>;
