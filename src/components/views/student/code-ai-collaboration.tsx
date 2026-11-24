"use client";

import { ProjectLearningMaterialsLink } from "@/components/classroom/project-learning-materials-link";
import { queueAiInteractionEvent, flushAiInteractionEvents } from "@/lib/browser/ai-event-outbox";
import { createAiRevisionSource } from "@/lib/browser/ai-revision-source";
import { SubmissionSaveConflictPanel } from "./submission-save-conflict";
import { getStudentPracticeCourse } from "@/lib/classroom/early-project-access";
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import Editor, {
  DiffEditor,
  type Monaco,
  type OnMount,
} from "@monaco-editor/react";
import {
  Bot,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Code2,
  FileCode2,
  Keyboard,
  LoaderCircle,
  Play,
  Plus,
  RotateCcw,
  Save,
  Sparkles,
  Square,
  TerminalSquare,
  Trash2,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { PrimaryButton } from "@/components/ui";
import {
  CodeAiMemberWorkspace,
  type CodeAiWorkspaceMessage,
} from "@/components/views/student/code-ai-member-workspace";
import { CodeAiCommentThreadPanel } from "@/components/views/student/code-ai-comment-thread";
import {
  createCodeArtifact,
  normalizeCodeFileName,
  parseCodeArtifact,
  serializeCodeArtifact,
  type CodeArtifact,
  type CodeArtifactLanguage,
} from "@/lib/ai-collaboration/code-artifact";
import type {
  CodeAiChangeSet,
  CodeCollaborationIntent,
  CodeCollaborationResponse,
  CodeRunContext,
  CodeSelection,
} from "@/lib/ai-collaboration/code-policy";
import type { CodeAiCommentThread } from "@/lib/ai-collaboration/code-comment-types";
import type { CodeRunnerResult } from "@/lib/code-runner/client";
import { useCourse, useHydrated, useSession } from "@/lib/session/store";
import { cn } from "@/lib/utils";
import { collaborationBackHref } from "@/lib/system-mode";
import { DashboardTopBar } from "@/components/dashboard-shell";
import { useCoursePresence } from "@/hooks/use-course-presence";
import type { ProjectMemoryEntry, ProjectSupportDetails } from "@/lib/ai-collaboration/project-support-types";
import { useProjectMemory } from "@/components/views/student/use-project-memory";

import { useCodeDraft } from "./use-code-draft";
import { CollaborationProjectDetails } from "./collaboration-project-details";
import { acknowledgeCodeAiRequest, readPendingCodeAiRequest, requestBackgroundCodeAi, requestCodeAi, readPendingBackgroundCodeAi, codeBackgroundScope, type PendingCodeAiRequest } from "@/lib/browser/code-ai-request";
import { loadCodeEditorRuntime } from "@/lib/browser/code-editor-runtime";
import { boundedFetch } from "@/lib/browser/bounded-fetch";
import collaborationStyles from "./collaboration-responsive.module.css";
const PROACTIVE_REVIEW_IDLE_MS = 9_000;
const RUNNER_MARKER_OWNER = "openpbl-code-runner";

type MonacoEditor = Parameters<OnMount>[0];
type MonacoDisposable = { dispose: () => void };

function codeSubmissionTitle(language: CodeArtifactLanguage): string {
  return language === "python" ? "Python 项目代码" : "C 语言项目代码";
}

function nowId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function modelPath(courseId: string, language: CodeArtifactLanguage, filePath: string): string {
  return `file:///openpbl/${encodeURIComponent(courseId)}/${language}/${filePath.split("/").map(encodeURIComponent).join("/")}`;
}

function normalizeCodeForDiff(content: string): string {
  return content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

function contentFingerprint(content: string): string {
  let hash = 2_166_136_261;
  for (let index = 0; index < content.length; index += 1) {
    hash ^= content.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return (hash >>> 0).toString(36);
}

function collaborationMessage(value: unknown): CodeAiWorkspaceMessage | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id : "";
  const content = typeof record.content === "string" ? record.content : "";
  const role = record.role === "student" || record.role === "user"
    ? "user"
    : record.role === "agent" || record.role === "assistant"
      ? "assistant"
      : undefined;
  if (!id || !content || !role) return null;
  return {
    id,
    role,
    content,
    createdAt: typeof record.createdAt === "string" ? record.createdAt : new Date().toISOString(),
    support: record.projectSupport && typeof record.projectSupport === "object"
      ? record.projectSupport as ProjectSupportDetails
      : undefined,
  };
}

function outputStatusLabel(result: CodeRunnerResult | null, running: boolean): string {
  if (running) return "运行中";
  if (!result) return "等待运行";
  if (result.status === "success") return `运行完成 · ${result.durationMs} ms`;
  if (result.status === "timeout") return `运行超时 · ${result.durationMs} ms`;
  return result.phase === "compile" ? "编译未通过" : `运行失败 · 退出码 ${String(result.exitCode)}`;
}

function applyChangeSet(artifact: CodeArtifact, changeSet: CodeAiChangeSet): CodeArtifact {
  const byPath = new Map(changeSet.changes.map((change) => [change.filePath, change]));
  const retained = artifact.files.flatMap((file) => {
    const change = byPath.get(file.path);
    if (!change) return [file];
    if (change.operation === "delete") return [];
    if (change.operation === "modify") return [{ ...file, content: change.proposedContent }];
    return [file];
  });
  const created = changeSet.changes
    .filter((change) => change.operation === "create")
    .map((change) => ({ id: nowId("ai-file"), path: change.filePath, content: change.proposedContent }));
  const files = [...retained, ...created];
  if (!files.length) return artifact;
  const activeFileId = files.some((file) => file.id === artifact.activeFileId)
    ? artifact.activeFileId
    : files[0].id;
  return { ...artifact, files, activeFileId };
}

function threadIsUnread(thread: CodeAiCommentThread): boolean {
  const latestAssistantAt = thread.comments
    .filter((comment) => comment.role === "assistant")
    .map((comment) => Date.parse(comment.createdAt))
    .sort((left, right) => right - left)[0];
  return Boolean(latestAssistantAt && (!thread.readAt || Date.parse(thread.readAt) < latestAssistantAt));
}

function threadMatchesArtifact(thread: CodeAiCommentThread, artifact: CodeArtifact): boolean {
  if (thread.resolvedAt) return false;
  const file = artifact.files.find((item) => item.path === thread.filePath);
  if (!file) return false;
  if (thread.quotedCode) return file.content.includes(thread.quotedCode);
  return thread.startLine <= Math.max(1, file.content.split("\n").length);
}

export function CodeAiCollaboration({
  courseId,
  language,
}: {
  courseId: string;
  language: CodeArtifactLanguage;
}) {
  const router = useRouter();
  const hydrated = useHydrated();
  const authoritativeCourse = useCourse(courseId);
  const session = useSession();
  const studentId = session.studentId ?? "";
  const course = useMemo(() => authoritativeCourse ? getStudentPracticeCourse(authoritativeCourse, studentId) : undefined, [authoritativeCourse, studentId]);
  const earlyPractice = Boolean(course && authoritativeCourse && course.currentStageIndex !== authoritativeCourse.currentStageIndex);
  const stage = course?.stages[course.currentStageIndex];
  useCoursePresence({
    courseId: course?.id,
    role: "student",
    enabled: course?.status === "teaching",
    heartbeat: true,
    readSnapshot: false,
    readPendingSaves: session.readPendingSubmissionSaves,
  });
  const stageKey = stage?.key ?? "";
  const supportedStage = stageKey === "make" && course?.status === "teaching";
  const projectMemory = useProjectMemory({
    courseId,
    studentId,
    enabled: Boolean(course && studentId && supportedStage),
    initialRead: "deferred",
  });
  const replaceProjectMemories = projectMemory.replaceMemories;
  const refreshProjectMemories = projectMemory.refresh;
  const historyCourseId = course?.id;
  const loadedScopeRef = useRef("");
  const editorRef = useRef<MonacoEditor | null>(null);
  const monacoRef = useRef<Monaco | null>(null);
  const editorDisposablesRef = useRef<MonacoDisposable[]>([]);
  const findingDecorationIdsRef = useRef<string[]>([]);
  const commentThreadsRef = useRef<CodeAiCommentThread[]>([]);
  const activeCommentThreadIdRef = useRef<string | null>(null);
  const artifactRef = useRef<CodeArtifact>(createCodeArtifact(language));
  const lastReviewedArtifactRef = useRef("");
  const proactiveAbortRef = useRef<AbortController | null>(null);
  const startersAbortRef = useRef<AbortController | null>(null);
  const backgroundResumeAbortRef = useRef<AbortController | null>(null);
  const lastStartersFingerprintRef = useRef("");
  const [backgroundRetry, setBackgroundRetry] = useState(0);
  const backgroundRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleBackgroundRetry = useCallback(() => {
    if (backgroundRetryTimer.current) return;
    backgroundRetryTimer.current = setTimeout(() => {
      backgroundRetryTimer.current = null; setBackgroundRetry(value => value + 1);
    }, 30_000 + Math.random() * 5_000);
  }, []);
  useEffect(() => () => { if (backgroundRetryTimer.current) clearTimeout(backgroundRetryTimer.current); }, []);

  const [artifact, setArtifact] = useState<CodeArtifact>(() => createCodeArtifact(language));
  const [artifactReady, setArtifactReady] = useState(false);
  const [addingFile, setAddingFile] = useState(false);
  const [pendingDeleteFileId, setPendingDeleteFileId] = useState<string | null>(null);
  const [newFileName, setNewFileName] = useState("");
  const [fileError, setFileError] = useState<string | null>(null);
  const [monacoLocaleStatus, setMonacoLocaleStatus] = useState<"loading" | "ready" | "error">("loading");
  const [running, setRunning] = useState(false);
  const [runResult, setRunResult] = useState<CodeRunnerResult | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [stdin, setStdin] = useState("");
  const [consoleTab, setConsoleTab] = useState<"output" | "input">("output");
  const [filesPanelOpen, setFilesPanelOpen] = useState(true);
  const [consoleRatio, setConsoleRatio] = useState(0.28);
  const [resizingConsole, setResizingConsole] = useState(false);
  const [memberOpen, setMemberOpen] = useState(false);
  const [memberMode, setMemberMode] = useState<"discuss" | "task">("discuss");
  const [aiBusy, setAiBusy] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const streamWasVisibleRef = useRef(false);
  useEffect(() => { if (streamingText) streamWasVisibleRef.current = true; }, [streamingText]);
  const aiRequestScope = `${courseId}:${studentId}:${stageKey}:${language}`;
  const [pendingAiRecovery, setPendingAiRecovery] = useState<PendingCodeAiRequest | null>(null);
  const [pendingCommentRecovery, setPendingCommentRecovery] = useState<PendingCodeAiRequest | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => {
      setPendingAiRecovery(readPendingCodeAiRequest(aiRequestScope, "sidebar"));
      setPendingCommentRecovery(readPendingCodeAiRequest(aiRequestScope, "comment"));
    }, 0);
    return () => clearTimeout(timer);
  }, [aiRequestScope]);
  const [aiDraft, setAiDraft] = useState("");
  const [aiError, setAiError] = useState<string | null>(null);
  const [backgroundFailureScope, setBackgroundFailureScope] = useState<string | null>(null);
  const [backgroundResumeBusy, setBackgroundResumeBusy] = useState(false);
  const [historyRevision, refreshRecoveredHistory] = useReducer((revision: number) => revision + 1, 0);
  const historyIdentity = useMemo(() => ({ scope: aiRequestScope, ready: artifactReady && supportedStage }), [aiRequestScope, artifactReady, supportedStage]);
  const [loadedHistory, setLoadedHistory] = useState<typeof historyIdentity | null>(null);
  const historyLoaded = loadedHistory === historyIdentity;
  const [conversationId, setConversationId] = useState("legacy");
  const [messages, setMessages] = useState<CodeAiWorkspaceMessage[]>([]);
  useEffect(() => {
    if (!messages.some(message => message.animate)) return;
    const timer = window.setTimeout(() => setMessages(current => current.map(message => message.animate
      ? { ...message, animate: false } : message)), 300);
    return () => window.clearTimeout(timer);
  }, [messages]);
  const [selection, setSelection] = useState<CodeSelection | undefined>(undefined);
  const [commentThreads, setCommentThreads] = useState<CodeAiCommentThread[]>([]);
  const [activeCommentThreadId, setActiveCommentThreadId] = useState<string | null>(null);
  const [commentPanelTop, setCommentPanelTop] = useState(12);
  const [commentDraft, setCommentDraft] = useState("");
  const [commentProcessing, setCommentProcessing] = useState<{ scope: string; threadId: string } | null>(null);
  const commentBusy = commentProcessing !== null;
  const [commentError, setCommentError] = useState<string | null>(null);
  const [pendingChangeSet, setPendingChangeSet] = useState<CodeAiChangeSet | null>(null);
  const [pendingChangeSourceThreadId, setPendingChangeSourceThreadId] = useState<string | null>(null);
  const pendingChangeRequestId = useRef<string | undefined>(undefined);
  const aiRevisionSources = useRef(new Map<string, { before: string; requestId: string; action: "adopted" | "undo" }>());
  const [interactionSyncError, setInteractionSyncError] = useState<string | null>(null);
  const [revisionNote, setRevisionNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submittedSequence, setSubmittedSequence] = useState<number | null>(null);
  const [previewChangeIndex, setPreviewChangeIndex] = useState(0);
  const [undoArtifact, setUndoArtifact] = useState<{ artifact: CodeArtifact; title: string; requestId?: string; afterContent: string } | null>(null);
  const codeWorkspaceStackRef = useRef<HTMLDivElement | null>(null);

  const group = course?.groups?.find((item) =>
    item.members.some((member) => member.studentId === studentId));
  const existingCode = useMemo(() => {
    if (!course || !studentId || !supportedStage) return undefined;
    return [...(course.submissions ?? [])]
      .filter((item) =>
        item.stageKey === stageKey
        && item.type === "code"
        && (
          item.studentId === studentId
          || Boolean(group?.id && item.groupId === group.id)
        )
        && Boolean(parseCodeArtifact(item.content, language)))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))[0];
  }, [course, group, language, stageKey, studentId, supportedStage]);
  const projectTitle = group?.topic || course?.drivingQuestion || course?.name || codeSubmissionTitle(language);
  const activeFile = artifact.files.find((file) => file.id === artifact.activeFileId) ?? artifact.files[0];
  const serializedArtifact = useMemo(() => serializeCodeArtifact(artifact), [artifact]);
  const activePreview = pendingChangeSet?.changes[previewChangeIndex];
  const previewOriginal = normalizeCodeForDiff(activePreview
    ? artifact.files.find((file) => file.path === activePreview.filePath)?.content ?? ""
    : "");
  const previewModified = normalizeCodeForDiff(activePreview?.operation === "delete" ? "" : activePreview?.proposedContent ?? "");
  const previewModelKey = activePreview
    ? `${contentFingerprint(previewOriginal)}-${contentFingerprint(previewModified)}`
    : "empty";
  const runContext: CodeRunContext = useMemo(() => runResult
    ? {
        status: runResult.status,
        phase: runResult.phase,
        exitCode: runResult.exitCode,
        stdout: runResult.stdout,
        stderr: runResult.stderr,
      }
    : { status: "idle" }, [runResult]);
  const fallbackTaskStarters = useMemo(() => {
    const main = activeFile?.path ?? (language === "python" ? "main.py" : "main.c");
    if (runResult?.status === "failed") {
      return [
        `结合刚才的${runResult.phase === "compile" ? "编译" : "运行"}错误，帮我定位原因，但先不要改代码`,
        "为这个错误补一个能复现问题的非核心测试",
        `检查 ${main} 中是否还有同类问题`,
      ];
    }
    if (runResult?.status === "success") {
      return [
        "根据刚才的运行结果，帮我找一个还没有覆盖的边界情况",
        `检查 ${main} 的可读性和重复逻辑`,
        "帮我补充不改变核心算法的测试用例",
      ];
    }
    return [
      `先帮我检查 ${main} 是否具备可运行条件`,
      "对照项目要求，我们现在最值得先验证什么？",
      "帮我设计一个最小测试，但不要替我实现核心算法",
    ];
  }, [activeFile?.path, language, runResult]);
  const [taskStarters, setTaskStarters] = useState<string[]>([]);
  const [taskStartersFingerprint, setTaskStartersFingerprint] = useState("");
  const visibleCommentThreads = useMemo(
    () => commentThreads.filter((thread) => threadMatchesArtifact(thread, artifact)),
    [artifact, commentThreads],
  );
  const activeCommentThread = visibleCommentThreads.find((thread) => thread.id === activeCommentThreadId);
  const siblingCommentThreads = activeCommentThread
    ? visibleCommentThreads.filter((thread) => thread.filePath === activeCommentThread.filePath
      && thread.startLine === activeCommentThread.startLine)
    : [];
  const activeCommentSiblingIndex = activeCommentThread
    ? Math.max(0, siblingCommentThreads.findIndex((thread) => thread.id === activeCommentThread.id))
    : 0;
  const currentStartersFingerprint = `${aiRequestScope}:${serializedArtifact}:${JSON.stringify(runContext)}:${memberMode}`;
  const liveBackgroundContext = useRef({ review: "", starters: "", scope: aiRequestScope });
  useEffect(() => { liveBackgroundContext.current = { review: `${aiRequestScope}:${serializedArtifact}:${JSON.stringify(runContext)}`, starters: currentStartersFingerprint, scope: aiRequestScope }; }, [aiRequestScope, currentStartersFingerprint, serializedArtifact, runContext]);
  useEffect(() => () => { proactiveAbortRef.current?.abort(); startersAbortRef.current?.abort(); }, [aiRequestScope]);
  const acceptBackgroundReceipt = useCallback((original: Record<string, unknown>, payload: { starters?: string[] }) => {
    refreshRecoveredHistory();
    const recovered = parseCodeArtifact(typeof original.artifact === 'string' ? original.artifact : JSON.stringify(original.artifact), language);
    if (!recovered) return;
    const fingerprint = `${aiRequestScope}:${serializeCodeArtifact(recovered)}:${JSON.stringify(original.run)}`;
    if (original.intent === 'proactive-review' && liveBackgroundContext.current.review === fingerprint) lastReviewedArtifactRef.current = fingerprint;
    const startersFingerprint = `${fingerprint}:${original.mode === 'task' ? 'task' : 'discuss'}`;
    if (original.action === 'code-task-starters' && liveBackgroundContext.current.starters === startersFingerprint && Array.isArray(payload.starters)) {
      setTaskStarters(payload.starters); setTaskStartersFingerprint(startersFingerprint);
      lastStartersFingerprintRef.current = startersFingerprint;
    }
  }, [aiRequestScope, language]);
  useEffect(() => {
    if (!studentId || !supportedStage || !artifactReady) return;
    const controller = new AbortController();
    const restore = async () => {
      try {
        const rows = readPendingBackgroundCodeAi(codeBackgroundScope({ courseId, studentId, stageKey, language }));
        for (const row of rows) {
          if (row.terminalScope) continue;
          controller.signal.throwIfAborted();
          try {
            const original = JSON.parse(row.body);
            const response = await requestBackgroundCodeAi(original, controller.signal);
            const payload = await response.json();
            controller.signal.throwIfAborted();
            if (!response.ok || payload.status !== 'completed') throw new Error(payload.message || '代码审阅恢复暂时失败，原请求已保留。');
            // Refresh persisted history even if the original version is now old.
            // Only matching artifact/run results may affect current UI suggestions.
            acceptBackgroundReceipt(original, payload);
          } catch (error) {
            if (controller.signal.aborted) throw error;
            setBackgroundFailureScope(aiRequestScope);
            setAiError(error instanceof Error ? error.message : '代码审阅恢复暂时失败，原请求已保留。');
          }
        }
      } catch (error) {
        if (!controller.signal.aborted) { setBackgroundFailureScope(aiRequestScope); setAiError(error instanceof Error ? error.message : '代码审阅恢复暂时失败，原请求已保留。'); }
      }
    };
    void restore();
    return () => { controller.abort(); backgroundResumeAbortRef.current?.abort(); };
  }, [courseId, studentId, stageKey, language, supportedStage, artifactReady, acceptBackgroundReceipt, aiRequestScope]);
  const retryBackground = async () => {
    if (backgroundResumeBusy) return;
    const controller = new AbortController(); backgroundResumeAbortRef.current = controller;
    setBackgroundResumeBusy(true);
    try {
      const restarted = new Set<string>();
      for (const row of readPendingBackgroundCodeAi(codeBackgroundScope({ courseId, studentId, stageKey, language }))) {
        let original = JSON.parse(row.body);
        if (row.terminalScope) {
          const kind = original.action || original.intent;
          if (restarted.has(kind)) continue;
          restarted.add(kind);
          original = { ...original, artifact: artifactRef.current, run: runContext, mode: memberMode };
        }
        const response = await requestBackgroundCodeAi(original, controller.signal, row.terminalScope ? undefined : { resume: true });
        const payload = await response.json(); controller.signal.throwIfAborted();
        if (!response.ok || payload.status !== 'completed') throw new Error(payload.message || '代码审阅重试未完成，原请求已保留。');
        acceptBackgroundReceipt(original, payload);
      }
      setBackgroundFailureScope(null); setAiError(null);
    } catch (error) {
      if (!controller.signal.aborted) setAiError(error instanceof Error ? error.message : '代码审阅重试未完成，原请求已保留。');
    } finally { if (backgroundResumeAbortRef.current === controller) setBackgroundResumeBusy(false); }
  };
  const visibleTaskStarters = taskStartersFingerprint === currentStartersFingerprint && taskStarters.length
    ? taskStarters
    : fallbackTaskStarters;

  useEffect(() => {
    artifactRef.current = artifact;
  }, [artifact]);

  useEffect(() => {
    commentThreadsRef.current = visibleCommentThreads;
  }, [visibleCommentThreads]);

  useEffect(() => {
    activeCommentThreadIdRef.current = activeCommentThreadId;
  }, [activeCommentThreadId]);

  useEffect(() => {
    if (!hydrated) return;
    if (session.joinedCourseId && session.joinedCourseId !== courseId) router.replace("/student");
  }, [courseId, hydrated, router, session.joinedCourseId]);

  useEffect(() => {
    let cancelled = false;
    void loadCodeEditorRuntime().then(
      () => { if (!cancelled) setMonacoLocaleStatus("ready"); },
      () => { if (!cancelled) setMonacoLocaleStatus("error"); },
    );
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!course || !studentId || !supportedStage) return;
    const scopeKey = `${course.id}:${studentId}:${stageKey}:${language}`;
    if (loadedScopeRef.current === scopeKey) return;
    loadedScopeRef.current = scopeKey;
    setStreamingText('');
    aiRevisionSources.current.clear();
    pendingChangeRequestId.current = undefined;
    setRevisionNote("");
    setSubmittedSequence(null);
    const initialArtifact = existingCode
      ? parseCodeArtifact(existingCode.content, language) ?? createCodeArtifact(language)
      : createCodeArtifact(language);
    artifactRef.current = initialArtifact;
    setArtifact(initialArtifact);
    setArtifactReady(true);
    setAddingFile(false);
    setNewFileName("");
    setFileError(null);
    setRunResult(null);
    setRunError(null);
    setCommentThreads([]);
    setActiveCommentThreadId(null);
    setPendingChangeSet(null);
    setUndoArtifact(null);
    setSelection(undefined);
    lastReviewedArtifactRef.current = "";
    lastStartersFingerprintRef.current = "";
  }, [course, existingCode, language, stageKey, studentId, supportedStage]);

  const codeDraft = useCodeDraft({
    scope: `${courseId}:${studentId}:${stageKey}:code:${language}`,
    content: serializedArtifact,
    initial: { id: existingCode?.id, version: existingCode?.version ?? 0,
      content: existingCode?.content ?? serializedArtifact },
    enabled: artifactReady && Boolean(course && studentId && supportedStage),
    restore: (content) => {
      const recovered = parseCodeArtifact(content, language);
      if (recovered) { artifactRef.current = recovered; setArtifact(recovered); }
    },
    persist: async (content, id, expectedVersion, draftKey, recoveredDraftKey) => {
      const source = aiRevisionSources.current.get(content);
      const aiRevisionSource = source ? await createAiRevisionSource(source.before, content, source) : undefined;
      const saved = await session.persistSubmission({
        id, courseId, studentId, studentName: session.studentName ?? session.user.name,
        groupId: group?.id, stageKey, type: "code", title: codeSubmissionTitle(language), content, expectedVersion, draftKey, recoveredDraftKey, aiRevisionSource,
      });
      if (saved) aiRevisionSources.current.delete(content);
      return saved;
    },
  });
  const saveConflict = session.submissionSaveConflicts?.find(item => item.action.payload.courseId === courseId
    && item.actorId === studentId && item.action.payload.submission.stageKey === stageKey && item.action.payload.submission.type === "code");
  const saveStatus = codeDraft.status;
  const persistArtifact = codeDraft.save;

  useEffect(() => {
    if (!artifactReady || !historyCourseId || !studentId || !supportedStage) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ courseId, studentId, stageKey, language });
    void boundedFetch(`/api/ai-collaboration/code?${query.toString()}`, { cache: "no-store", signal: controller.signal })
      .then(async (response) => {
        const payload = await response.json() as { messages?: unknown[]; conversationId?: string; commentThreads?: CodeAiCommentThread[]; memories?: ProjectMemoryEntry[]; message?: string };
        if (controller.signal.aborted) return;
        if (!response.ok) throw new Error(payload.message || "无法加载代码协作记录。");
        setMessages((payload.messages ?? []).map(collaborationMessage).filter((item): item is CodeAiWorkspaceMessage => Boolean(item)));
        setConversationId(payload.conversationId || "legacy");
        setCommentThreads(payload.commentThreads ?? []);
        if (Array.isArray(payload.memories)) replaceProjectMemories(payload.memories);
        else void refreshProjectMemories(controller.signal);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setAiError(error instanceof Error ? error.message : "无法加载代码协作记录。");
        void refreshProjectMemories(controller.signal);
      })
      .finally(() => { if (!controller.signal.aborted) setLoadedHistory(historyIdentity); });
    return () => controller.abort();
  }, [artifactReady, historyCourseId, historyIdentity, historyRevision, courseId, language, replaceProjectMemories, refreshProjectMemories, stageKey, studentId, supportedStage]);

  const captureSelection = useCallback((editor = editorRef.current): CodeSelection | undefined => {
    const model = editor?.getModel();
    const currentSelection = editor?.getSelection();
    if (!model || !currentSelection || currentSelection.isEmpty()) return undefined;
    const text = model.getValueInRange(currentSelection);
    if (!text.trim()) return undefined;
    const file = artifactRef.current.files.find((item) => item.id === artifactRef.current.activeFileId);
    if (!file) return undefined;
    return {
      filePath: file.path,
      startLine: currentSelection.startLineNumber,
      startColumn: currentSelection.startColumn,
      endLine: currentSelection.endLineNumber,
      endColumn: currentSelection.endColumn,
      text,
    };
  }, []);

  const syncCommentPanelPosition = useCallback((editor = editorRef.current) => {
    const threadId = activeCommentThreadIdRef.current;
    if (!editor || !threadId) return;
    const thread = commentThreadsRef.current.find((item) => item.id === threadId);
    if (!thread) return;
    const position = editor.getScrolledVisiblePosition({ lineNumber: thread.startLine, column: 1 });
    const editorHeight = editor.getLayoutInfo().height;
    const requestedTop = position ? position.top - 8 : 12;
    setCommentPanelTop(Math.max(12, Math.min(requestedTop, Math.max(12, editorHeight - 230))));
  }, []);

  const markCommentRead = useCallback((threadId: string) => {
    const readAt = new Date().toISOString();
    setCommentThreads((current) => current.map((thread) => thread.id === threadId ? { ...thread, readAt } : thread));
    void fetch("/api/ai-collaboration/code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        courseId,
        studentId,
        stageKey,
        language,
        action: "read-code-comment",
        commentThreadId: threadId,
        artifact: artifactRef.current,
      }),
    }).catch(() => undefined);
  }, [courseId, language, stageKey, studentId]);

  const openCommentThread = useCallback((thread: CodeAiCommentThread) => {
    const file = artifactRef.current.files.find((item) => item.path === thread.filePath);
    if (!file) return;
    setArtifact((current) => ({ ...current, activeFileId: file.id }));
    setActiveCommentThreadId(thread.id);
    setCommentDraft("");
    setCommentError(null);
    setMemberOpen(false);
    markCommentRead(thread.id);
    window.setTimeout(() => {
      const editor = editorRef.current;
      if (!editor) return;
      editor.revealLinesInCenter(thread.startLine, thread.endLine);
      editor.setPosition({ lineNumber: thread.startLine, column: 1 });
      syncCommentPanelPosition(editor);
      editor.focus();
    }, 80);
  }, [markCommentRead, syncCommentPanelPosition]);

  const openSelectionCollaboration = useCallback((kind: "discuss" | "review" | "edit") => {
    const nextSelection = captureSelection();
    if (!nextSelection) return;
    setSelection(nextSelection);
    setActiveCommentThreadId(null);
    setMemberOpen(true);
    setMemberMode(kind === "edit" ? "task" : "discuss");
    setAiError(null);
    if (kind === "review") setAiDraft("请检查我选中的代码，先准确指出具体问题和影响，不要直接修改。");
    else if (kind === "edit") setAiDraft("请针对我选中的代码提出一份局部修改，保留我的核心思路，并说明修改理由。");
    else setAiDraft("我想和你讨论这段代码。请先说说这里最值得关注的一点，再和我一起判断。");
  }, [captureSelection]);

  const handleEditorMount: OnMount = useCallback((editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;
    editorDisposablesRef.current.forEach((item) => item.dispose());
    editorDisposablesRef.current = [
      editor.onDidChangeCursorSelection(() => setSelection(captureSelection(editor))),
      editor.onDidScrollChange(() => syncCommentPanelPosition(editor)),
      editor.addAction({
        id: "openpbl-ai-discuss-selection",
        label: "与 AI 组员讨论所选代码",
        contextMenuGroupId: "openpbl.ai",
        contextMenuOrder: 1,
        precondition: "editorHasSelection",
        run: () => openSelectionCollaboration("discuss"),
      }),
      editor.addAction({
        id: "openpbl-ai-review-selection",
        label: "请 AI 组员检查所选代码",
        contextMenuGroupId: "openpbl.ai",
        contextMenuOrder: 2,
        precondition: "editorHasSelection",
        run: () => openSelectionCollaboration("review"),
      }),
      editor.addAction({
        id: "openpbl-ai-edit-selection",
        label: "请 AI 组员提出修改",
        contextMenuGroupId: "openpbl.ai",
        contextMenuOrder: 3,
        precondition: "editorHasSelection",
        run: () => openSelectionCollaboration("edit"),
      }),
      editor.onMouseDown((event) => {
        if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN || !event.target.position) return;
        const currentFile = artifactRef.current.files.find((item) => item.id === artifactRef.current.activeFileId);
        const matches = commentThreadsRef.current.filter((item) =>
          item.filePath === currentFile?.path
          && item.startLine <= event.target.position!.lineNumber
          && item.endLine >= event.target.position!.lineNumber);
        const thread = matches.find(threadIsUnread) ?? matches[0];
        if (thread) openCommentThread(thread);
      }),
    ];
  }, [captureSelection, openCommentThread, openSelectionCollaboration, syncCommentPanelPosition]);

  useEffect(() => () => {
    editorDisposablesRef.current.forEach((item) => item.dispose());
    editorDisposablesRef.current = [];
    proactiveAbortRef.current?.abort();
    startersAbortRef.current?.abort();
  }, []);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const relevant = visibleCommentThreads.filter((thread) => thread.filePath === activeFile?.path);
    const grouped = new Map<string, CodeAiCommentThread[]>();
    relevant.forEach((thread) => {
      const key = String(thread.startLine);
      grouped.set(key, [...(grouped.get(key) ?? []), thread]);
    });
    findingDecorationIdsRef.current = editor.deltaDecorations(
      findingDecorationIdsRef.current,
      [...grouped.values()].map((threads) => {
        const representative = threads[0];
        const unread = threads.some(threadIsUnread);
        return ({
        range: {
          startLineNumber: representative.startLine,
          startColumn: 1,
          endLineNumber: Math.max(...threads.map((thread) => thread.endLine)),
          endColumn: 1,
        },
        options: {
          isWholeLine: true,
          className: unread ? "openpbl-ai-code-line-unread" : "openpbl-ai-code-line-read",
          glyphMarginClassName: unread ? "openpbl-ai-code-glyph-unread" : "openpbl-ai-code-glyph-read",
          glyphMarginHoverMessage: {
            value: `**AI 组员在这里留下 ${threads.length} 条批注**\n\n${threads.map((thread) => `- ${thread.title}`).join("\n")}`,
          },
          overviewRuler: {
            color: unread ? "#f59e0b" : "#a8a29e",
            position: 2,
          },
        },
      }); }),
    );
    syncCommentPanelPosition(editor);
  }, [activeFile?.path, syncCommentPanelPosition, visibleCommentThreads]);

  useEffect(() => {
    if (
      !artifactReady
      || !supportedStage || !studentId
      || aiBusy
      || pendingChangeSet
      || running
      || artifact.files.every((file) => file.content.trim().length < 40)
    ) return;
    const reviewFingerprint = `${aiRequestScope}:${serializedArtifact}:${JSON.stringify(runContext)}`;
    if (reviewFingerprint === lastReviewedArtifactRef.current) return;
    const timer = window.setTimeout(() => {
      const controller = new AbortController();
      proactiveAbortRef.current?.abort();
      proactiveAbortRef.current = controller;
      const fingerprint = reviewFingerprint;
      void requestBackgroundCodeAi({ courseId, studentId, stageKey, language,
        intent: "proactive-review", artifact, run: runContext,
      }, controller.signal).then(async (response) => {
        const payload = await response.json() as { result?: CodeCollaborationResponse; commentThreads?: CodeAiCommentThread[]; message?: string };
        if (controller.signal.aborted || liveBackgroundContext.current.scope !== aiRequestScope) return;
        if (!response.ok) throw new Error(payload.message || "主动检查暂时未完成。");
        const currentFingerprint = liveBackgroundContext.current.review;
        if (currentFingerprint === fingerprint) {
          lastReviewedArtifactRef.current = fingerprint;
          const incoming = payload.commentThreads ?? [];
          if (incoming.length) {
            setCommentThreads((current) => {
              const incomingIds = new Set(incoming.map((thread) => thread.id));
              return [...current.filter((thread) => !incomingIds.has(thread.id)), ...incoming];
            });
          }
        }
      }).catch((error) => {
        if (controller.signal.aborted || liveBackgroundContext.current.scope !== aiRequestScope) return;
        setBackgroundFailureScope(aiRequestScope);
        scheduleBackgroundRetry();
        console.warn("[code-collaboration] proactive review failed", error);
      });
    }, runResult?.status === "failed" ? 1_200 : PROACTIVE_REVIEW_IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [aiBusy, aiRequestScope, artifact, artifactReady, backgroundRetry, courseId, language, pendingChangeSet, runContext, runResult?.status, running, scheduleBackgroundRetry, serializedArtifact, stageKey, studentId, supportedStage]);

  useEffect(() => {
    if (!memberOpen || !artifactReady || !supportedStage || !studentId || pendingChangeSet || aiBusy) return;
    const fingerprint = currentStartersFingerprint;
    if (lastStartersFingerprintRef.current === fingerprint) return;
    const timer = window.setTimeout(() => {
      const controller = new AbortController();
      startersAbortRef.current?.abort();
      startersAbortRef.current = controller;
      void requestBackgroundCodeAi({ courseId, studentId, stageKey, language,
        action: "code-task-starters", mode: memberMode, artifact, run: runContext,
      }, controller.signal).then(async (response) => {
        const payload = await response.json() as { starters?: string[]; message?: string };
        if (controller.signal.aborted || liveBackgroundContext.current.scope !== aiRequestScope) return;
        if (!response.ok) throw new Error(payload.message || "暂时无法生成代码建议。");
        if (liveBackgroundContext.current.starters !== fingerprint) return;
        if (payload.starters?.length) {
          setTaskStarters(payload.starters);
          setTaskStartersFingerprint(fingerprint);
        }
        lastStartersFingerprintRef.current = fingerprint;
      }).catch((error) => {
        if (!controller.signal.aborted && liveBackgroundContext.current.scope === aiRequestScope) { setBackgroundFailureScope(aiRequestScope); scheduleBackgroundRetry(); console.warn("[code-collaboration] starter refresh failed", error); }
      });
    }, 1_600);
    return () => window.clearTimeout(timer);
  }, [aiBusy, aiRequestScope, artifact, artifactReady, backgroundRetry, courseId, currentStartersFingerprint, language, memberMode, memberOpen, pendingChangeSet, runContext, scheduleBackgroundRetry, stageKey, studentId, supportedStage]);

  function updateActiveFile(content: string) {
    setArtifact((current) => ({
      ...current,
      files: current.files.map((file) => file.id === current.activeFileId ? { ...file, content } : file),
    }));
    setUndoArtifact(null);
  }

  function addFile() {
    const path = normalizeCodeFileName(newFileName, language);
    if (!path) {
      setFileError("请输入有效的项目内文件名");
      return;
    }
    if (artifact.files.some((file) => file.path.toLocaleLowerCase() === path.toLocaleLowerCase())) {
      setFileError("这个文件已经存在");
      return;
    }
    const id = nowId("file");
    setArtifact((current) => ({ ...current, activeFileId: id, files: [...current.files, { id, path, content: "" }] }));
    setAddingFile(false);
    setNewFileName("");
    setFileError(null);
    setSelection(undefined);
  }

  function deleteFile(fileId: string) {
    if (artifact.files.length <= 1 || pendingChangeSet) return;
    setArtifact((current) => {
      const files = current.files.filter((file) => file.id !== fileId);
      const activeFileId = current.activeFileId === fileId ? files[0].id : current.activeFileId;
      return { ...current, files, activeFileId };
    });
    setPendingDeleteFileId(null);
    setSelection(undefined);
    setActiveCommentThreadId(null);
    setRunResult(null);
    setUndoArtifact(null);
  }

  async function runCode() {
    if (running || pendingChangeSet) return;
    void persistArtifact(serializedArtifact);
    setRunning(true);
    setRunError(null);
    setConsoleTab("output");
    try {
      const response = await fetch("/api/ai-collaboration/code/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ courseId, studentId, stageKey, language, artifact, stdin }),
      });
      const payload = await response.json() as CodeRunnerResult & { message?: string };
      if (!response.ok) throw new Error(payload.message || "代码没有正常启动。");
      setRunResult(payload);
      const monaco = monacoRef.current;
      if (monaco) {
        artifact.files.forEach((file) => {
          const model = monaco.editor.getModel(monaco.Uri.parse(modelPath(courseId, language, file.path)));
          if (!model) return;
          monaco.editor.setModelMarkers(
            model,
            RUNNER_MARKER_OWNER,
            payload.diagnostics.filter((item) => item.filePath === file.path).map((item) => ({
              startLineNumber: item.line,
              startColumn: item.column ?? 1,
              endLineNumber: item.line,
              endColumn: item.column ? item.column + 1 : Math.max(2, model.getLineMaxColumn(item.line)),
              severity: item.severity === "error" ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
              message: item.message,
              source: language === "c" ? "GCC" : "Python",
            })),
          );
        });
      }
    } catch (error) {
      setRunError(error instanceof Error ? error.message : "代码没有正常启动。");
      setRunResult(null);
    } finally {
      setRunning(false);
    }
  }

  async function submitAiRequest(override?: { message: string; intent: CodeCollaborationIntent; selection?: CodeSelection }) {
    const requestMessage = (override?.message ?? aiDraft).trim();
    if (!requestMessage || aiBusy || pendingChangeSet) return;
    const intent = override?.intent ?? (memberMode === "task" ? "delegate" : selection ? "review" : "discuss");
    const requestSelection = override?.selection ?? selection;
    setAiBusy(true);
    setStreamingText('');
    streamWasVisibleRef.current = false;
    setAiError(null);
    const optimisticId = nowId("student-message");
    const optimistic: CodeAiWorkspaceMessage = {
      id: optimisticId,
      role: "user",
      content: requestMessage,
      createdAt: new Date().toISOString(),
    };
    setMessages((current) => [...current, optimistic]);
    setAiDraft("");
    try {
      const { response, pending } = await requestCodeAi(aiRequestScope, "sidebar", {
        courseId, studentId, stageKey, language, intent, message: requestMessage,
        artifact, selection: requestSelection, run: runContext, conversationId,
      }, { onText: (text) => {
        if (loadedScopeRef.current === aiRequestScope) setStreamingText(text);
      } });
      if (loadedScopeRef.current !== aiRequestScope) return;
      const payload = await response.json() as {
        result?: CodeCollaborationResponse;
        messages?: unknown[];
        conversationId?: string;
        message?: string;
        memories?: ProjectMemoryEntry[];
      };
      if (!response.ok || !payload.result) throw new Error(payload.message || "AI 组员暂时无法回应。");
      acknowledgeCodeAiRequest(aiRequestScope, "sidebar", pending.requestId);
      setPendingAiRecovery(null);
      const serverMessages = (payload.messages ?? []).map(collaborationMessage).filter((item): item is CodeAiWorkspaceMessage => Boolean(item));
      const serverUser = serverMessages.find((item) => item.role === "user");
      const serverAgent = serverMessages.find((item) => item.role === "assistant");
      setMessages((current) => [
        ...current.filter((item) => item.id !== optimisticId && item.id !== serverUser?.id && item.id !== serverAgent?.id),
        serverUser ?? optimistic,
        {
          id: serverAgent?.id ?? nowId("ai-message"),
          role: "assistant",
          content: payload.result!.message,
          animate: !streamWasVisibleRef.current,
          createdAt: serverAgent?.createdAt ?? new Date().toISOString(),
          kind: payload.result!.kind,
          support: payload.result!.support,
        },
      ]);
      if (payload.memories) projectMemory.replaceMemories(payload.memories);
      setConversationId(payload.conversationId || conversationId);
      if (payload.result.changeSet && JSON.stringify(pending.body.artifact) !== JSON.stringify(artifactRef.current)) {
        setAiError("AI 的修改基于之前的代码。当前代码已变化，请以当前版本重新发起修改；本次回复已保留。");
      } else if (payload.result.changeSet) {
        pendingChangeRequestId.current = pending.requestId;
        setPendingChangeSet(payload.result.changeSet);
        setPendingChangeSourceThreadId(null);
        setPreviewChangeIndex(0);
        setMemberOpen(true);
      }
    } catch (error) {
      setPendingAiRecovery(readPendingCodeAiRequest(aiRequestScope, "sidebar"));
      setMessages((current) => current.filter((item) => item.id !== optimisticId));
      setAiDraft(requestMessage);
      setAiError(error instanceof Error ? error.message : "AI 组员暂时无法回应。");
    } finally {
      setAiBusy(false);
      setStreamingText('');
    }
  }

  async function resetConversation() {
    setAiBusy(true);
    setAiError(null);
    try {
      const response = await fetch("/api/ai-collaboration/code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ courseId, studentId, stageKey, language, action: "reset-conversation" }),
      });
      const payload = await response.json() as { conversationId?: string; message?: string };
      if (!response.ok) throw new Error(payload.message || "无法开始新对话。");
      if (pendingAiRecovery) acknowledgeCodeAiRequest(aiRequestScope, "sidebar", pendingAiRecovery.requestId);
      setPendingAiRecovery(null);
      setMessages([]);
      setConversationId(payload.conversationId || "legacy");
      setSelection(undefined);
      setAiDraft("");
    } catch (error) {
      setAiError(error instanceof Error ? error.message : "无法开始新对话。");
    } finally {
      setAiBusy(false);
    }
  }

  async function deleteMessage(messageId: string) {
    const query = new URLSearchParams({ courseId, studentId, stageKey, language, messageId, conversationId });
    try {
      const response = await fetch(`/api/ai-collaboration/code?${query.toString()}`, { method: "DELETE" });
      if (!response.ok) throw new Error();
      setMessages((current) => current.filter((item) => item.id !== messageId));
      projectMemory.replaceMemories((current) => current.filter((memory) =>
        !memory.sourceMessageIds.includes(messageId)));
    } catch {
      setAiError("这条消息暂时无法移除，请稍后重试。");
    }
  }

  async function submitCommentReply(override?: string, recovery?: PendingCodeAiRequest) {
    const thread = recovery ? commentThreads.find(item => item.id === recovery.body.commentThreadId) : activeCommentThread;
    const requestMessage = (override ?? (recovery ? String(recovery.body.message) : commentDraft)).trim();
    if (!thread || !requestMessage || commentBusy || pendingChangeSet) return;
    setCommentProcessing({ scope: aiRequestScope, threadId: thread.id });
    setCommentError(null);
    setCommentDraft("");
    try {
      const { response, pending } = await requestCodeAi(aiRequestScope, "comment", {
        courseId, studentId, stageKey, language, action: "reply-code-comment", commentThreadId: thread.id,
        message: requestMessage, artifact, run: runContext,
      });
      if (loadedScopeRef.current !== aiRequestScope) return;
      const payload = await response.json() as {
        commentThread?: CodeAiCommentThread;
        result?: CodeCollaborationResponse;
        message?: string;
      };
      if (!response.ok || !payload.commentThread || !payload.result) throw new Error(payload.message || "AI 组员暂时无法回应这条批注。");
      acknowledgeCodeAiRequest(aiRequestScope, "comment", pending.requestId);
      setPendingCommentRecovery(null);
      setCommentThreads((current) => current.map((item) => item.id === thread.id ? { ...payload.commentThread!, readAt: new Date().toISOString() } : item));
      if (payload.result.changeSet && JSON.stringify(pending.body.artifact) !== JSON.stringify(artifactRef.current)) {
        setCommentError("AI 的修改基于之前的代码。当前代码已变化，请以当前版本重新发起修改；本次回复已保留。");
      } else if (payload.result.changeSet) {
        pendingChangeRequestId.current = pending.requestId;
        setPendingChangeSet(payload.result.changeSet);
        setPendingChangeSourceThreadId(thread.id);
        setPreviewChangeIndex(0);
      }
      markCommentRead(thread.id);
    } catch (error) {
      setPendingCommentRecovery(readPendingCodeAiRequest(aiRequestScope, "comment"));
      setCommentDraft(requestMessage);
      setCommentError(error instanceof Error ? error.message : "AI 组员暂时无法回应这条批注。");
    } finally {
      setCommentProcessing(current => current?.scope === aiRequestScope && current.threadId === thread.id ? null : current);
    }
  }

  function resolveCommentThread(threadId: string) {
    const resolvedAt = new Date().toISOString();
    setCommentThreads((current) => current.map((thread) => thread.id === threadId ? { ...thread, resolvedAt } : thread));
    void fetch("/api/ai-collaboration/code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ courseId, studentId, stageKey, language, action: "resolve-code-comment", commentThreadId: threadId, artifact: artifactRef.current }),
    }).catch(() => undefined);
  }

  useEffect(() => {
    if (!studentId || !supportedStage) return;
    let active = true;
    const replay = () => { void flushAiInteractionEvents(aiRequestScope).then(() => { if (active) setInteractionSyncError(null); }).catch(() => { if (active) setInteractionSyncError("协作过程记录已暂存，恢复连接后将重试。"); }); };
    replay();
    const timer = window.setInterval(replay, 15000);
    window.addEventListener("online", replay); window.addEventListener("focus", replay); window.addEventListener("pagehide", replay);
    return () => { active = false; clearInterval(timer); window.removeEventListener("online", replay); window.removeEventListener("focus", replay); window.removeEventListener("pagehide", replay); };
  }, [aiRequestScope, studentId, supportedStage]);

  function recordCodeDecision(decision: "adopted" | "rejected" | "undo", requestId: string | undefined, title: string) {
    try {
      queueAiInteractionEvent(aiRequestScope, { courseId, studentId, stageKey, actorRole: "student", source: "sidebar", eventType: decision === "undo" ? "undo" : "decision", content: `${decision === "adopted" ? "接受" : decision === "rejected" ? "拒绝" : "撤销"} AI 代码修改：${title}`, payload: { decision, ...(requestId ? { sourceRequestId: requestId } : {}) } });
      void flushAiInteractionEvents(aiRequestScope).then(() => setInteractionSyncError(null)).catch(() => setInteractionSyncError("协作过程记录已暂存，恢复连接后将重试。"));
    } catch { setInteractionSyncError("浏览器未能暂存协作过程记录，请保持此页打开。"); }
  }

  function acceptChangeSet() {
    if (!pendingChangeSet) return;
    const before = artifact;
    const next = applyChangeSet(artifact, pendingChangeSet);
    const afterContent = serializeCodeArtifact(next);
    const requestId = pendingChangeRequestId.current;
    if (requestId) aiRevisionSources.current.set(afterContent, { before: serializeCodeArtifact(before), requestId, action: "adopted" });
    setArtifact(next);
    setUndoArtifact({ artifact: before, title: pendingChangeSet.title, requestId, afterContent });
    recordCodeDecision("adopted", requestId, pendingChangeSet.title);
    pendingChangeRequestId.current = undefined;
    if (pendingChangeSourceThreadId) resolveCommentThread(pendingChangeSourceThreadId);
    setPendingChangeSet(null);
    setPendingChangeSourceThreadId(null);
    setPreviewChangeIndex(0);
    setSelection(undefined);
  }

  function rejectChangeSet() {
    if (!pendingChangeSet) return;
    recordCodeDecision("rejected", pendingChangeRequestId.current, pendingChangeSet.title);
    pendingChangeRequestId.current = undefined;
    setPendingChangeSet(null);
    setPendingChangeSourceThreadId(null);
    setPreviewChangeIndex(0);
  }

  async function submitFinalCode() {
    if (submitting || pendingChangeSet || !studentId || stageKey !== "make") return;
    setSubmitting(true);
    const scope = loadedScopeRef.current;
    try {
      await codeDraft.finalize(async snapshot => {
        if (!await session.flushSaves()) throw new Error("代码尚未保存成功，请稍后重试。");
        const response = await boundedFetch("/api/project-practice/submissions/finalize-code", {
          method: "POST", headers: { "Content-Type": "application/json", "X-OpenPBL-Role": "student" },
          body: JSON.stringify({ courseId, studentId, submissionId: snapshot.id, expectedVersion: snapshot.version, stageKey: "make", requestId: `finalize-code:${snapshot.id}:${snapshot.version}`, ...(revisionNote.trim() ? { revisionNote: revisionNote.trim() } : {}) }),
        });
        const payload = await response.json() as { message?: string; sequence?: number; submissionVersion?: number };
        if (!response.ok || !payload.submissionVersion || !payload.sequence) throw new Error(payload.message ?? "代码正式提交失败，请重试。");
        if (scope === loadedScopeRef.current) setSubmittedSequence(payload.sequence);
        return { submissionVersion: payload.submissionVersion };
      });
    } finally { setSubmitting(false); }
  }

  function reopenChangeExplanation() {
    if (!pendingChangeSet) return;
    if (pendingChangeSourceThreadId) {
      const thread = visibleCommentThreads.find((item) => item.id === pendingChangeSourceThreadId);
      if (thread) {
        setMemberOpen(false);
        setActiveCommentThreadId(thread.id);
        setCommentError(null);
        markCommentRead(thread.id);
        return;
      }
    }
    setActiveCommentThreadId(null);
    setMemberOpen(true);
    setAiError(null);
  }

  function setClampedConsoleRatio(nextRatio: number) {
    setConsoleRatio(Math.min(0.62, Math.max(0.16, nextRatio)));
  }

  function resizeConsoleFromPointer(clientY: number) {
    const bounds = codeWorkspaceStackRef.current?.getBoundingClientRect();
    if (!bounds || bounds.height <= 0) return;
    setClampedConsoleRatio((bounds.bottom - clientY) / bounds.height);
  }

  if (!hydrated || !course) {
    return <div className="grid min-h-screen place-items-center bg-[var(--pbl-bg)] text-sm text-stone-500"><span className="inline-flex items-center gap-2"><LoaderCircle className="animate-spin" size={20} />正在准备代码协作空间…</span></div>;
  }

  if (!studentId || !supportedStage) {
    return (
      <div className="grid min-h-screen place-items-center bg-[var(--pbl-bg)] px-6">
        <div className="max-w-md text-center">
          <Code2 className="mx-auto text-stone-400" size={28} />
          <p className="mt-3 text-sm text-stone-600">{!studentId
            ? "学生身份尚未初始化，请重新进入课堂。"
            : course.status === "finished"
              ? "课堂已经结束，协作成果现已只读保存。"
              : "代码协作目前仅在项目实践阶段开放。"}</p>
          <PrimaryButton className="mt-4" onClick={() => router.replace(collaborationBackHref(course.id))} tone="slate" variant="outline">返回课堂</PrimaryButton>
        </div>
      </div>
    );
  }

  return (
    <main className="flex min-h-dvh flex-col bg-[var(--pbl-bg)] pt-16 text-[var(--pbl-text)]">
      <DashboardTopBar
        currentCourse={{ id: course.id, name: course.name, status: course.status }}
        currentStage={{ index: course.currentStageIndex, total: course.stages.length, label: earlyPractice ? "提前项目实践" : stage?.label ?? "项目实践" }}
        currentTask={stage?.description}
        studentClassroomCourse={stage && !earlyPractice ? course : undefined}
        headerSlot={stageKey === "make" ? <div className="flex min-w-0 items-center gap-2">
          {earlyPractice && <span className="hidden truncate text-sm font-semibold text-[var(--pbl-student)] sm:inline" title="额外实践时间，正式项目计时尚未开始">提前项目实践</span>}
          <ProjectLearningMaterialsLink course={course} />
        </div> : undefined}
        saveStatus={{
          state: session.saveState === "error" ? "error"
            : saveStatus === "saved" && session.saveState === "saving" ? "saving" : saveStatus,
          onRetry: () => {
            if (saveStatus === "error" || saveStatus === "unsaved") void persistArtifact(serializedArtifact);
            else void session.retrySave();
          },
        }}
        hideCourseSwitcher
        leadRole="学生"
        role="student"
        userName={session.studentName ?? session.user.name}
      />
      {backgroundFailureScope === aiRequestScope && <div className="flex items-center justify-between gap-3 bg-amber-50 px-4 py-2 text-xs text-amber-900" role="alert">
        <span>后台代码审阅尚未完成，原请求与代码已保留。</span>
        <PrimaryButton disabled={backgroundResumeBusy} onClick={() => { void retryBackground(); }} size="sm" tone="slate" variant="outline">{backgroundResumeBusy ? '正在恢复…' : '重试后台审阅'}</PrimaryButton>
      </div>}
      {saveConflict && <SubmissionSaveConflictPanel conflict={saveConflict} localContent={serializedArtifact} onResolve={async (choice) => {
        await codeDraft.resolveConflict(content => session.resolveSubmissionSaveConflict(saveConflict.requestId, choice, content));
      }} />}
      <header className={cn(collaborationStyles.workspaceHeader, "sticky top-16 z-[60] min-h-16 border-b border-[var(--pbl-border)] bg-[color-mix(in_srgb,var(--pbl-surface)_96%,transparent)] backdrop-blur-sm")}>
        <div className="flex min-h-16 w-full flex-wrap items-center justify-between gap-3 px-2 py-2 sm:px-3 lg:px-4">
          <CollaborationProjectDetails course={course} stageKey={stageKey} projectTitle={projectTitle} projectGoal={group?.goal} />
          <div className={cn(collaborationStyles.headerActions, "flex items-center gap-2 sm:gap-3")}>
            {pendingAiRecovery && <button disabled={aiBusy || Boolean(pendingChangeSet)} type="button" className="min-h-11 text-xs underline" onClick={() => { void submitAiRequest({ message: String(pendingAiRecovery.body.message), intent: pendingAiRecovery.body.intent as CodeCollaborationIntent, selection: pendingAiRecovery.body.selection as CodeSelection | undefined }); }}>恢复上次 AI 结果</button>}
            {pendingCommentRecovery && <button disabled={commentBusy || Boolean(pendingChangeSet)} type="button" className="min-h-11 text-xs underline" onClick={() => { void submitCommentReply(undefined, pendingCommentRecovery); }}>恢复批注回复</button>}
            {session.saveState === "error" && session.saveError && <span role="alert" className="text-xs text-rose-700">{session.saveError}</span>}
            {interactionSyncError && <span role="alert" className="text-xs text-amber-700">{interactionSyncError}</span>}
            {codeDraft.error && <span role="alert" className="max-w-md text-xs text-red-700">{codeDraft.error}<button type="button" onClick={codeDraft.download} className="ml-2 min-h-11 underline">下载本机代码草稿</button></span>}
            <PrimaryButton controlFeedback="action" disabled={saveStatus === "saving" || submitting} onClick={() => { void persistArtifact(serializedArtifact); }} size="sm" tone="slate" variant="outline"><Save size={14} />保存</PrimaryButton>
            {stageKey === "make" && <>
              <details className="relative text-xs"><summary className="cursor-pointer">提交修改说明（可选）</summary><label className="absolute right-0 top-7 z-20 block w-72 rounded border bg-white p-3 shadow">本次改了什么，为什么这样改？<textarea aria-label="提交修改说明" className="mt-2 min-h-20 w-full rounded border p-2" value={revisionNote} maxLength={2000} onChange={event => setRevisionNote(event.target.value)} /></label></details>
              <PrimaryButton controlFeedback="action" size="sm" disabled={submitting || saveStatus === "saving" || Boolean(pendingChangeSet) || Boolean(saveConflict)} onClick={() => { void submitFinalCode(); }}>{submitting ? "正在提交…" : "正式提交代码"}</PrimaryButton>
              {submittedSequence && <span role="status" className="text-xs text-emerald-700">第 {submittedSequence} 版已提交</span>}
            </>}
          </div>
        </div>
      </header>

      <div className={cn(collaborationStyles.workspaceContent, "flex min-h-[calc(100dvh-8rem)] flex-1 flex-col py-3")}>
        <section className="flex min-h-[calc(100dvh-9.5rem)] min-w-0 flex-1 flex-col overflow-hidden border border-stone-200 bg-white shadow-sm md:flex-row">
          <aside aria-label="项目文件" className={cn("flex w-full shrink-0 flex-col border-b border-stone-200 bg-stone-50/70 transition-[width] duration-200 md:border-b-0 md:border-r", filesPanelOpen ? "md:w-56" : "md:w-11")}>
            {filesPanelOpen ? (
              <div className="flex h-11 items-center justify-between border-b border-stone-200 px-2.5">
                <span className="pl-0.5 text-xs font-semibold uppercase tracking-[0.08em] text-stone-500">项目文件</span>
                <div className="flex items-center gap-0.5">
                  <button aria-label="新建代码文件" className="grid h-7 w-7 place-items-center rounded text-stone-500 transition hover:bg-stone-200 hover:text-stone-800" disabled={Boolean(pendingChangeSet)} onClick={() => { setAddingFile(true); setFileError(null); }} title="新建代码文件" type="button"><Plus size={15} /></button>
                  <button aria-label="折叠项目文件栏" className="grid h-7 w-7 place-items-center rounded text-stone-500 transition hover:bg-stone-200 hover:text-stone-800" onClick={() => setFilesPanelOpen(false)} title="折叠项目文件栏" type="button"><ChevronLeft size={15} /></button>
                </div>
              </div>
            ) : (
              <div className="flex h-11 items-center justify-center border-b border-stone-200">
                <button aria-label="展开项目文件栏" className="relative grid h-8 w-8 place-items-center rounded text-stone-500 transition hover:bg-stone-200 hover:text-stone-800" onClick={() => setFilesPanelOpen(true)} title="展开项目文件栏" type="button">
                  <ChevronRight size={16} />
                  {visibleCommentThreads.some(threadIsUnread) ? <span className="absolute right-1 top-1 size-1.5 rounded-full bg-amber-500" /> : null}
                </button>
              </div>
            )}
            {filesPanelOpen ? (
            <div className="max-h-44 min-h-0 flex-1 overflow-y-auto py-1.5 md:max-h-none">
              {artifact.files.map((file) => (
                <div className={cn("group/file relative flex items-center transition", file.id === artifact.activeFileId ? "bg-stone-200/80" : "hover:bg-stone-100")} key={file.id}>
                  <button className={cn("flex min-w-0 flex-1 items-center gap-2 px-3 py-2 pr-10 text-left text-sm", file.id === artifact.activeFileId ? "font-medium text-stone-950" : "text-stone-600 hover:text-stone-900")} disabled={Boolean(pendingChangeSet)} onClick={() => { setArtifact((current) => ({ ...current, activeFileId: file.id })); setSelection(undefined); setActiveCommentThreadId(null); }} type="button">
                    <FileCode2 className="shrink-0 text-stone-500" size={15} />
                    <span className="truncate">{file.path}</span>
                    {visibleCommentThreads.some((thread) => thread.filePath === file.path && threadIsUnread(thread)) ? <span className="ml-auto size-2 shrink-0 rounded-full bg-amber-500" title="有未读的 AI 组员批注" /> : null}
                  </button>
                  <button aria-label={`删除 ${file.path}`} className="absolute right-2 grid size-7 place-items-center rounded text-stone-400 transition hover:bg-white hover:text-rose-600 md:opacity-0 md:group-hover/file:opacity-100 focus:opacity-100 [@media(pointer:coarse)]:opacity-100 disabled:hidden" disabled={artifact.files.length <= 1 || Boolean(pendingChangeSet)} onClick={() => setPendingDeleteFileId(file.id)} title={artifact.files.length <= 1 ? "项目至少保留一个文件" : "删除文件"} type="button"><Trash2 size={13} /></button>
                  {pendingDeleteFileId === file.id ? (
                    <div className="absolute left-2 right-2 top-[calc(100%-2px)] z-30 rounded-lg border border-stone-200 bg-white p-2.5 text-[10px] text-stone-600 shadow-lg">
                      <p>确定删除 <strong className="font-mono text-stone-900">{file.path}</strong>？项目会自动保存这次删除。</p>
                      <div className="mt-2 flex justify-end gap-1.5"><button className="rounded px-2 py-1 hover:bg-stone-100" onClick={() => setPendingDeleteFileId(null)} type="button">取消</button><button className="rounded bg-rose-600 px-2 py-1 font-medium text-white hover:bg-rose-700" onClick={() => deleteFile(file.id)} type="button">删除</button></div>
                    </div>
                  ) : null}
                </div>
              ))}
              {addingFile ? (
                <div className="mx-2 mt-1 rounded-md border border-stone-200 bg-white p-2 shadow-sm">
                  <div className="flex items-center gap-1.5"><input aria-label="新文件名" autoFocus className="h-8 min-w-0 flex-1 rounded border border-stone-300 px-2 text-xs outline-none focus:border-stone-500" onChange={(event) => { setNewFileName(event.target.value); setFileError(null); }} onKeyDown={(event) => { if (event.nativeEvent.isComposing || event.keyCode === 229) return; if (event.key === "Enter") addFile(); if (event.key === "Escape") setAddingFile(false); }} placeholder={language === "python" ? "例如 utils.py" : "例如 helper.c"} value={newFileName} /><button aria-label="创建文件" className="grid h-8 w-8 place-items-center rounded bg-stone-800 text-white" onClick={addFile} type="button"><Check size={14} /></button><button aria-label="取消新建" className="grid h-8 w-8 place-items-center rounded text-stone-500 hover:bg-stone-100" onClick={() => setAddingFile(false)} type="button"><X size={14} /></button></div>
                  {fileError ? <p className="mt-1.5 text-[11px] text-red-600">{fileError}</p> : null}
                </div>
              ) : null}
            </div>
            ) : (
              <button aria-label="展开项目文件栏" className="mx-auto mt-2 grid h-8 w-8 place-items-center rounded text-stone-500 transition hover:bg-stone-200 hover:text-stone-800" onClick={() => setFilesPanelOpen(true)} title="项目文件" type="button"><FileCode2 size={16} /></button>
            )}
          </aside>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <div className="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-stone-200 bg-white px-3 py-1">
              <div className="flex min-w-0 items-center gap-1.5 text-xs text-stone-500">
                {pendingChangeSet ? <Sparkles className="text-sky-600" size={14} /> : <Code2 size={14} />}
                <span>{pendingChangeSet ? "修改预览" : language === "python" ? "Python" : "C 语言"}</span><ChevronRight size={12} /><span className="truncate font-medium text-stone-800">{pendingChangeSet ? activePreview?.filePath : activeFile?.path}</span>
              </div>
              <div className="flex items-center gap-2">
                {pendingChangeSet ? (
                  <>
                    {pendingChangeSet.changes.length > 1 ? (
                      <div className="flex h-8 items-center rounded-md border border-stone-200 bg-white">
                        <button aria-label="查看上一个修改文件" className="grid size-7 place-items-center text-stone-500 hover:bg-stone-50 hover:text-stone-900 disabled:opacity-30" disabled={previewChangeIndex === 0} onClick={() => setPreviewChangeIndex((current) => Math.max(0, current - 1))} type="button"><ChevronLeft size={13} /></button>
                        <span className="min-w-10 text-center text-[10px] font-medium text-stone-500">{previewChangeIndex + 1}/{pendingChangeSet.changes.length}</span>
                        <button aria-label="查看下一个修改文件" className="grid size-7 place-items-center text-stone-500 hover:bg-stone-50 hover:text-stone-900 disabled:opacity-30" disabled={previewChangeIndex >= pendingChangeSet.changes.length - 1} onClick={() => setPreviewChangeIndex((current) => Math.min(pendingChangeSet.changes.length - 1, current + 1))} type="button"><ChevronRight size={13} /></button>
                      </div>
                    ) : null}
                    <button className="inline-flex h-8 items-center gap-1.5 rounded-md border border-stone-200 bg-white px-2.5 text-xs font-medium text-stone-700 transition hover:bg-stone-50" onClick={reopenChangeExplanation} title="重新查看 AI 组员的修改说明" type="button"><Bot size={14} /><span className="hidden lg:inline">查看说明</span></button>
                    <button className="inline-flex h-8 items-center gap-1.5 rounded-md border border-stone-300 bg-white px-2.5 text-xs font-medium text-stone-700 transition hover:bg-stone-50" onClick={rejectChangeSet} title="拒绝本次修改，保留原代码" type="button"><X size={14} /><span className="hidden sm:inline">保留原代码</span></button>
                    <button className="inline-flex h-8 items-center gap-1.5 rounded-md bg-stone-950 px-2.5 text-xs font-semibold text-white transition hover:bg-stone-800" onClick={acceptChangeSet} title="接受并写入全部修改" type="button"><CheckCircle2 size={14} /><span className="hidden sm:inline">接受修改</span></button>
                  </>
                ) : (
                  <>
                    {undoArtifact ? (
                      <div className="flex h-8 items-center gap-1.5 rounded-md bg-emerald-50 px-2 text-[10px] font-medium text-emerald-800 ring-1 ring-inset ring-emerald-200" title={`已应用 AI 组员修改“${undoArtifact.title}”`}>
                        <Check size={12} />
                        <span className="hidden xl:inline">已应用修改</span>
                        <button className="inline-flex h-6 items-center gap-1 rounded px-1.5 font-semibold text-emerald-900 hover:bg-emerald-100" onClick={() => {
                          if (serializedArtifact !== undoArtifact.afterContent) { setAiError("代码在应用修改后已发生变化，无法整体撤销。"); setUndoArtifact(null); return; }
                          const content = serializeCodeArtifact(undoArtifact.artifact);
                          if (undoArtifact.requestId) aiRevisionSources.current.set(content, { before: serializedArtifact, requestId: undoArtifact.requestId, action: "undo" });
                          recordCodeDecision("undo", undoArtifact.requestId, undoArtifact.title);
                          setArtifact(undoArtifact.artifact); setUndoArtifact(null); setPendingChangeSet(null);
                        }} type="button"><RotateCcw size={11} />撤销</button>
                      </div>
                    ) : null}
                    <span className="hidden text-[10px] text-stone-400 xl:inline">{language === "python" ? "运行 main.py（缺失时运行当前文件），支持项目内导入" : "编译项目内全部 .c 文件"}</span>
                    <button className="inline-flex h-8 items-center gap-1.5 rounded-md border border-stone-200 bg-white px-3 text-xs font-medium text-stone-700 transition hover:bg-stone-50" onClick={() => { setMemberOpen(true); setActiveCommentThreadId(null); setAiError(null); }} type="button"><Bot size={14} />AI 组员</button>
                    <button className="inline-flex h-8 items-center gap-1.5 rounded-md bg-stone-950 px-3 text-xs font-semibold text-white transition hover:bg-stone-800 disabled:cursor-not-allowed disabled:opacity-40" disabled={running} onClick={() => { void runCode(); }} type="button">{running ? <LoaderCircle className="animate-spin" size={13} /> : <Play size={13} />}{running ? "运行中" : "运行"}</button>
                  </>
                )}
              </div>
            </div>

            <div className="flex min-h-0 flex-1 flex-col" ref={codeWorkspaceStackRef}>
            <div className="relative min-h-48 flex-1 bg-white">
              {pendingChangeSet && activePreview && monacoLocaleStatus === "ready" ? (
                <DiffEditor
                  height="100%"
                  language={language === "python" ? "python" : "cpp"}
                  modified={previewModified}
                  modifiedModelPath={`file:///openpbl-ai-preview/${language}/modified/${encodeURIComponent(activePreview.filePath)}-${previewChangeIndex}-${previewModelKey}`}
                  options={{
                    automaticLayout: true,
                    diffAlgorithm: "advanced",
                    diffWordWrap: "on",
                    enableSplitViewResizing: true,
                    fontFamily: "JetBrains Mono Variable, JetBrains Mono, ui-monospace, monospace",
                    fontSize: 13,
                    glyphMargin: true,
                    hideUnchangedRegions: {
                      contextLineCount: 3,
                      enabled: true,
                      minimumLineCount: 8,
                      revealLineCount: 5,
                    },
                    ignoreTrimWhitespace: true,
                    lineHeight: 21,
                    minimap: { enabled: false },
                    originalEditable: false,
                    readOnly: true,
                    renderSideBySide: true,
                    scrollBeyondLastLine: false,
                  }}
                  original={previewOriginal}
                  originalModelPath={`file:///openpbl-ai-preview/${language}/original/${encodeURIComponent(activePreview.filePath)}-${previewChangeIndex}-${previewModelKey}`}
                  theme="vs"
                />
              ) : artifactReady && activeFile && monacoLocaleStatus === "ready" ? (
                <Editor
                  height="100%"
                  keepCurrentModel
                  language={language === "python" ? "python" : "cpp"}
                  loading={<div className="flex h-full items-center justify-center gap-2 text-sm text-stone-500"><LoaderCircle className="animate-spin" size={18} />正在加载代码编辑器…</div>}
                  onChange={(value) => updateActiveFile(value ?? "")}
                  onMount={handleEditorMount}
                  options={{
                    automaticLayout: true,
                    bracketPairColorization: { enabled: true },
                    cursorSmoothCaretAnimation: "on",
                    folding: true,
                    fontFamily: "JetBrains Mono Variable, JetBrains Mono, ui-monospace, monospace",
                    fontSize: 14,
                    glyphMargin: true,
                    lineHeight: 22,
                    minimap: { enabled: true, showSlider: "mouseover" },
                    padding: { top: 18, bottom: 24 },
                    renderWhitespace: "selection",
                    scrollBeyondLastLine: false,
                    smoothScrolling: true,
                    stickyScroll: { enabled: true },
                    tabSize: 4,
                    wordWrap: "on",
                  }}
                  path={modelPath(courseId, language, activeFile.path)}
                  saveViewState
                  theme="vs"
                  value={activeFile.content}
                />
              ) : monacoLocaleStatus === "error" ? (
                <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-stone-500"><span>代码编辑器加载失败或超时，请检查网络后重新加载。</span><PrimaryButton onClick={() => window.location.reload()} size="sm" tone="slate" variant="outline">重新加载</PrimaryButton></div>
              ) : (
                <div className="flex h-full items-center justify-center gap-2 text-sm text-stone-500"><LoaderCircle className="animate-spin" size={18} />正在加载代码编辑器…</div>
              )}

              {activeCommentThread ? (
                <CodeAiCommentThreadPanel
                  busy={commentBusy}
                  processingThreadId={commentProcessing?.scope === aiRequestScope ? commentProcessing.threadId : null}
                  changeSet={pendingChangeSourceThreadId === activeCommentThread.id ? pendingChangeSet : null}
                  draft={commentDraft}
                  error={commentError}
                  onAcceptChangeSet={acceptChangeSet}
                  onChangeDraft={setCommentDraft}
                  onClose={() => { setActiveCommentThreadId(null); setCommentDraft(""); setCommentError(null); }}
                  onNavigate={(direction) => {
                    if (!siblingCommentThreads.length) return;
                    const index = (activeCommentSiblingIndex + direction + siblingCommentThreads.length) % siblingCommentThreads.length;
                    openCommentThread(siblingCommentThreads[index]);
                  }}
                  onPreviewChange={setPreviewChangeIndex}
                  onRejectChangeSet={rejectChangeSet}
                  onRequestEdit={() => { void submitCommentReply(`请针对“${activeCommentThread.title}”提出一份局部修改，保留我的核心思路，并说明修改理由。`); }}
                  onSubmit={() => { void submitCommentReply(); }}
                  positionTop={commentPanelTop}
                  previewChangeIndex={previewChangeIndex}
                  siblingCount={siblingCommentThreads.length}
                  siblingIndex={activeCommentSiblingIndex}
                  thread={activeCommentThread}
                />
              ) : null}
            </div>

            <div
              aria-label="调整代码编辑区与运行面板的高度"
              aria-orientation="horizontal"
              aria-valuemax={62}
              aria-valuemin={16}
              aria-valuenow={Math.round(consoleRatio * 100)}
              className={cn(
                "group relative z-20 h-2 shrink-0 cursor-row-resize touch-none bg-stone-200 outline-none transition-colors hover:bg-sky-200 focus-visible:bg-sky-200",
                resizingConsole && "bg-sky-300",
              )}
              onKeyDown={(event) => {
                if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setClampedConsoleRatio(consoleRatio + 0.04);
                } else if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setClampedConsoleRatio(consoleRatio - 0.04);
                } else if (event.key === "Home") {
                  event.preventDefault();
                  setClampedConsoleRatio(0.16);
                } else if (event.key === "End") {
                  event.preventDefault();
                  setClampedConsoleRatio(0.62);
                }
              }}
              onPointerCancel={(event) => {
                if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
                setResizingConsole(false);
              }}
              onPointerDown={(event) => {
                event.preventDefault();
                event.currentTarget.setPointerCapture(event.pointerId);
                setResizingConsole(true);
                resizeConsoleFromPointer(event.clientY);
              }}
              onPointerMove={(event) => {
                if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                resizeConsoleFromPointer(event.clientY);
              }}
              onPointerUp={(event) => {
                resizeConsoleFromPointer(event.clientY);
                if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
                setResizingConsole(false);
              }}
              role="separator"
              tabIndex={0}
              title="拖动调整代码区与运行面板高度"
            >
              <span className="absolute left-1/2 top-1/2 h-0.5 w-10 -translate-x-1/2 -translate-y-1/2 rounded-full bg-stone-400 transition-colors group-hover:bg-sky-600 group-focus-visible:bg-sky-600" />
            </div>

            <div className="min-h-[7.5rem] max-h-[62%] shrink-0 bg-stone-950 text-stone-300" style={{ height: `${consoleRatio * 100}%` }}>
              <div className="flex h-10 items-center justify-between border-b border-stone-800 px-3">
                <div className="flex h-full items-center gap-1">
                  <button className={cn("inline-flex h-full items-center gap-1.5 border-b-2 px-2 text-xs font-medium", consoleTab === "output" ? "border-white text-white" : "border-transparent text-stone-500 hover:text-stone-300")} onClick={() => setConsoleTab("output")} type="button"><TerminalSquare size={14} />运行结果</button>
                  <button className={cn("inline-flex h-full items-center gap-1.5 border-b-2 px-2 text-xs font-medium", consoleTab === "input" ? "border-white text-white" : "border-transparent text-stone-500 hover:text-stone-300")} onClick={() => setConsoleTab("input")} type="button"><Keyboard size={14} />标准输入</button>
                </div>
                <span className={cn("inline-flex items-center gap-1.5 text-[10px]", running ? "text-sky-300" : runResult?.status === "success" ? "text-emerald-400" : runResult || runError ? "text-rose-400" : "text-stone-500")}>{running ? <LoaderCircle className="animate-spin" size={11} /> : runResult?.status === "success" ? <Check size={11} /> : runResult || runError ? <CircleAlert size={11} /> : <Square size={9} />}{runError || outputStatusLabel(runResult, running)}</span>
              </div>
              {consoleTab === "input" ? (
                <div className="h-[calc(100%-2.5rem)] p-3"><textarea className="h-full w-full resize-none rounded-md border border-stone-700 bg-stone-900 px-3 py-2 font-mono text-xs leading-5 text-stone-200 outline-none placeholder:text-stone-600 focus:border-stone-500" maxLength={32000} onChange={(event) => setStdin(event.target.value)} placeholder="需要 input() 或 scanf() 时，在这里预先输入；每行会按顺序提供给程序。" value={stdin} /></div>
              ) : (
                <pre className="h-[calc(100%-2.5rem)] overflow-auto whitespace-pre-wrap px-4 py-3 font-mono text-xs leading-5 text-stone-300">{running ? "正在安全沙箱中编译并运行…" : runError ? runError : runResult ? [runResult.stdout, runResult.stderr].filter(Boolean).join(runResult.stdout && runResult.stderr ? "\n" : "") || "程序已正常结束，没有输出。" : "点击“运行”后，Python 或 C 代码会在无网络、有限时、有限资源的独立沙箱中执行。"}</pre>
              )}
            </div>
            </div>
          </div>
        </section>
      </div>

      {memberOpen ? (
        <CodeAiMemberWorkspace
          busy={aiBusy}
          streamingText={streamingText}
          changeSet={pendingChangeSet}
          draft={aiDraft}
          error={aiError}
          historyLoaded={historyLoaded}
          messages={messages}
          memories={projectMemory.memories}
          memoryContinuation={projectMemory.continuation}
          mode={memberMode}
          onAcceptChangeSet={acceptChangeSet}
          onChangeDraft={setAiDraft}
          onClearSelection={() => setSelection(undefined)}
          onClose={() => setMemberOpen(false)}
          onDeleteMessage={(id) => { void deleteMessage(id); }}
          onDismissError={() => setAiError(null)}
          onModeChange={(mode) => { setMemberMode(mode); setAiError(null); }}
          onNewConversation={() => { void resetConversation(); }}
          onPreviewChange={setPreviewChangeIndex}
          onRejectChangeSet={rejectChangeSet}
          onSubmit={() => { void submitAiRequest(); }}
          onUpdateMemory={projectMemory.updateMemory}
          onDeleteMemory={projectMemory.deleteMemory}
          onClearMemories={projectMemory.clearMemories}
          previewChangeIndex={previewChangeIndex}
          projectTitle={projectTitle}
          selection={selection}
          starters={visibleTaskStarters}
        />
      ) : null}
    </main>
  );
}
