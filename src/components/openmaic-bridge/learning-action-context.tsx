'use client';

import { createContext, useContext } from 'react';
import type { LearningEvent } from '@/lib/session/types';

/** The host supplies the authenticated learning scope; previews have no recorder. */
export type LearningActionRecorder = (
  type: 'playback-action' | 'interaction-result' | 'interaction-action' | 'quiz-evidence',
  sceneId: string | undefined,
  metadata: NonNullable<LearningEvent['metadata']>,
) => void;

export const LearningActionContext = createContext<LearningActionRecorder | undefined>(undefined);
export const useLearningActionRecorder = () => useContext(LearningActionContext);

/** Private browser cache namespace; never inferred from rendered labels. */
export const LearningActionScopeContext = createContext<string | undefined>(undefined);
export const useLearningActionScope = () => useContext(LearningActionScopeContext);
