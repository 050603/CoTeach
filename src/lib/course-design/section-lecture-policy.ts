/** Each saved revision pins its authoring and downstream page contracts. */
export const CURRENT_SECTION_LECTURE_POLICY = 'progressive-explanation-v4';

export function usesAudioFirstLecture(policy: unknown): policy is 'progressive-explanation-v3' | typeof CURRENT_SECTION_LECTURE_POLICY {
  return policy === 'progressive-explanation-v3' || policy === CURRENT_SECTION_LECTURE_POLICY;
}

export function usesSourceGroundedLecture(policy: unknown): policy is 'progressive-explanation-v2' | 'progressive-explanation-v3' | typeof CURRENT_SECTION_LECTURE_POLICY {
  return policy === 'progressive-explanation-v2' || usesAudioFirstLecture(policy);
}
