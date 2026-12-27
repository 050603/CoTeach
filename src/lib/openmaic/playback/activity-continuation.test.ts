import { describe, expect, it, vi } from 'vitest';
import { continueAfterActivityConfirmation } from './activity-continuation';

const quiz = { sceneId: 'quiz-1', purpose: 'quiz' as const };
const submission = { sceneId: 'quiz-1', purpose: 'quiz-submit' as const };
const exploration = { sceneId: 'exploration-1', purpose: 'interaction' as const };

describe('player-managed exploration navigation', () => {
  it.each(['playing', 'paused'] as const)('leaves the native debrief to the %s engine', mode => {
    const engine = { completeActivity: vi.fn(() => true), getMode: () => mode, resume: vi.fn() };
    const advance = vi.fn();
    continueAfterActivityConfirmation(engine, exploration, exploration.sceneId, false, vi.fn(), advance, true);
    expect(engine.completeActivity).toHaveBeenCalledWith(exploration.sceneId, 'interaction');
    expect(engine.resume).toHaveBeenCalledTimes(mode === 'paused' ? 1 : 0);
    expect(advance).not.toHaveBeenCalled();
  });

  it('preserves the native introduction on early confirmation and allows manual continuation without playback', () => {
    const advance = vi.fn();
    const engine = { completeActivity: vi.fn(() => false), getMode: () => 'playing' as const, resume: vi.fn() };
    continueAfterActivityConfirmation(engine, exploration, exploration.sceneId, false, vi.fn(), advance, true);
    expect(advance).not.toHaveBeenCalled();
    continueAfterActivityConfirmation(null, exploration, exploration.sceneId, false, vi.fn(), advance, true);
    expect(advance).toHaveBeenCalledExactlyOnceWith(exploration.sceneId);
  });

  it.each(['idle', 'playing', 'paused'] as const)(
    'continues from the current exploration during %s playback',
    (mode) => {
      const engine = {
        completeActivity: vi.fn(() => false),
        getMode: () => mode,
        resume: vi.fn(),
      };
      const advanceQuiz = vi.fn();
      const continueExploration = vi.fn();

      continueAfterActivityConfirmation(engine, exploration, exploration.sceneId, false, advanceQuiz, continueExploration);

      expect(continueExploration).toHaveBeenCalledExactlyOnceWith(exploration.sceneId);
      expect(engine.completeActivity).not.toHaveBeenCalled();
      expect(advanceQuiz).not.toHaveBeenCalled();
    },
  );

  it('ignores navigation while a modal blocks playback or the learner is on another page', () => {
    const continueExploration = vi.fn();
    continueAfterActivityConfirmation(null, exploration, exploration.sceneId, true, vi.fn(), continueExploration);
    continueAfterActivityConfirmation(null, exploration, 'somewhere-else', false, vi.fn(), continueExploration);
    expect(continueExploration).not.toHaveBeenCalled();
  });

  it('releases older interaction gates through the playback engine', () => {
    const engine = {
      completeActivity: vi.fn(() => true),
      getMode: () => 'playing' as const,
      resume: vi.fn(),
    };
    const advanceQuiz = vi.fn();
    continueAfterActivityConfirmation(engine, exploration, exploration.sceneId, false, advanceQuiz);
    expect(engine.completeActivity).toHaveBeenCalledExactlyOnceWith(exploration.sceneId, 'interaction');
    expect(advanceQuiz).not.toHaveBeenCalled();
  });
});

describe('quiz playback continuation', () => {
  it('advances after confirmation when an older quiz has already exhausted playback', () => {
    const engine = {
      completeActivity: vi.fn(() => false),
      getMode: vi.fn(() => 'idle' as const),
      resume: vi.fn(),
    };
    const advance = vi.fn();

    continueAfterActivityConfirmation(engine, quiz, quiz.sceneId, false, advance);

    expect(engine.completeActivity).toHaveBeenCalledWith('quiz-1', 'quiz');
    expect(advance).toHaveBeenCalledExactlyOnceWith('quiz-1');
    expect(engine.resume).not.toHaveBeenCalled();
  });

  it('advances a quiz with no playback engine', () => {
    const advance = vi.fn();

    continueAfterActivityConfirmation(null, quiz, quiz.sceneId, false, advance);

    expect(advance).toHaveBeenCalledExactlyOnceWith('quiz-1');
  });

  it('resumes feedback narration after a tutor explanation paused the quiz gate', () => {
    const engine = {
      completeActivity: vi.fn(() => true),
      getMode: vi.fn(() => 'paused' as const),
      resume: vi.fn(),
    };
    const advance = vi.fn();

    continueAfterActivityConfirmation(engine, quiz, quiz.sceneId, false, advance);

    expect(engine.completeActivity).toHaveBeenCalledWith('quiz-1', 'quiz');
    expect(engine.resume).toHaveBeenCalledOnce();
    expect(advance).not.toHaveBeenCalled();
  });

  it('does not advance for a stale scene or while an overlay blocks playback', () => {
    const engine = {
      completeActivity: vi.fn(() => false),
      getMode: vi.fn(() => 'idle' as const),
      resume: vi.fn(),
    };
    const advance = vi.fn();

    continueAfterActivityConfirmation(engine, quiz, 'next-scene', false, advance);
    continueAfterActivityConfirmation(engine, quiz, quiz.sceneId, true, advance);

    expect(advance).not.toHaveBeenCalled();
    expect(engine.resume).not.toHaveBeenCalled();
  });

  it('releases a submitted quiz for review without advancing the scene', () => {
    const engine = {
      completeActivity: vi.fn(() => true),
      getMode: vi.fn(() => 'playing' as const),
      resume: vi.fn(),
    };
    const advance = vi.fn();

    continueAfterActivityConfirmation(engine, submission, submission.sceneId, false, advance);

    expect(engine.completeActivity).toHaveBeenCalledExactlyOnceWith('quiz-1', 'quiz-submit');
    expect(advance).not.toHaveBeenCalled();
  });

  it('does not resume unrelated paused narration when confirmation arrives before its gate', () => {
    const engine = {
      completeActivity: vi.fn(() => false),
      getMode: vi.fn(() => 'paused' as const),
      resume: vi.fn(),
    };

    continueAfterActivityConfirmation(engine, quiz, quiz.sceneId, false, vi.fn());

    expect(engine.resume).not.toHaveBeenCalled();
  });
});
