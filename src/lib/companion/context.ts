export type CompanionContextSnapshot = {
  stageKey: string;
  stageLabel: string;
  studentId?: string;
  studentName?: string;
  sections: {
    course: string;
    project: string;
    progress: string;
    submissions: string;
    uploads: string;
    teacherFeedback: string;
    scoring: string;
    aiEvaluation: string;
    aiSupports: string;
    reflection: string;
    processEvidence: string;
    teacherGuidance: string;
  };
  prompt: string;
};
