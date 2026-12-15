/** Browser-safe contracts for private, page-scoped lecture questions. */
export type LectureChatPage = {
  classroomId: string;
  sceneId: string;
};

export type LectureChatPosition = {
  actionIndex: number;
  mediaTimeMs?: number;
};

export type LectureChatCitation = {
  id: string;
  textbookTitle: string;
  revisionId: string;
  sectionPath: string[];
  quote: string;
  sourceBlockId?: string;
};

/** A server-resolved snapshot of a selected element, distinct from textbook citations. */
export type LectureChatReference = {
  elementId: string;
  type: string;
  text: string;
  pageFingerprint: string;
};

export type LectureChatMessage = {
  id: string;
  role: 'student' | 'assistant';
  content: string;
  createdAt: string;
  requestId: string;
  position: LectureChatPosition;
  citations?: LectureChatCitation[];
  references?: LectureChatReference[];
};

export type LectureChatThread = {
  id: string;
  page: LectureChatPage;
  pageTitle: string;
  messages: LectureChatMessage[];
};

export type LectureChatRequestState = {
  requestId: string;
  status: 'RUNNING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';
  error?: string;
};

export type LectureChatHistory = {
  thread: LectureChatThread;
  requests: LectureChatRequestState[];
  writable: boolean;
  pageFingerprint?: string;
};

export type LectureChatInput = LectureChatPage & LectureChatPosition & {
  /** Explicit teacher sandbox; the server authenticates the actual actor. */
  teacherPreview?: boolean;
  teacherPreviewQuestionId?: string;
  message: string;
  requestId: string;
  /** Omit to allow a follow-up to inherit references; [] explicitly clears them. */
  referenceElementIds?: string[];
  referencePageFingerprint?: string;
};

export type LectureChatStreamEvent =
  | { type: 'heartbeat' }
  | { type: 'status'; message: string }
  | { type: 'delta'; text: string }
  | { type: 'done'; thread: LectureChatThread }
  | { type: 'error'; error: string; message: string };
