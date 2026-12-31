"use client";

import { uploadMultipartWithReceipt } from "@/lib/browser/upload-request";
import { uploadProgressLabel } from "@/lib/browser/upload-transport";
import { useVisibilityPolling } from "@/hooks/use-visibility-polling";
import { courseDetailHref } from "@/lib/courses/preparation-navigation";
import type { GenerationRecoveryCapability } from '@/lib/course-generation/recovery-policy';
import { GENERATION_SUPPORT_MESSAGE, teacherCourseRequestError, teacherGenerationFailureMessage } from '@/lib/course-generation/teacher-generation-feedback';

import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  Ellipsis,
  FileText,
  FlaskConical,
  Image as ImageIcon,
  Layers,
  ListChecks,
  LoaderCircle,
  Paperclip,
  PenLine,
  Presentation,
  Send,
  Settings2,
  Sparkles,
  Video,
  Volume2,
  X,
  type LucideIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { AnimatePresence, LayoutGroup } from "motion/react";
import { Select } from "radix-ui";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { CourseGenerationGlyph } from "@/components/course-workshop-animation";
import { QuickKnowledgeReviewDialog } from "@/components/teacher/quick-knowledge-review-dialog";
import { QuickOutlineReviewDialog } from "@/components/teacher/quick-outline-review-dialog";
import { GenerationRecoveryAction, QuickGenerationStage } from "@/components/teacher/quick-generation-stage";
import { teacherSettingsHref } from "@/lib/navigation/teacher-return";
import { StudentStageHost } from "@/components/openmaic-bridge/student-stage-host";
import { CollaborativePreparation } from "@/components/teacher/collaborative-preparation";
import type { ConfirmedPreparation } from "@/lib/collaborative-preparation/types";
import { ResourcePackageForm } from "@/components/teacher/resource-package-form";
import { CourseTextbookSelector } from "@/components/teacher/course-textbook-selector";
import { preparationThemeClassName } from "@/components/teacher/preparation-shell";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/feedback";
import type { CourseResourcePackage, ResourcePackageJobSnapshot } from "@/lib/resource-package/types";
import { courseGenerationDraftKey, courseGenerationSettingsKey, readCourseGenerationDraft, readCourseGenerationSettings, type CourseGenerationInputDraft, type CourseGenerationSettings, type PreparationMode } from "@/lib/teacher/course-generation-draft";
import {
  buildQuickClassroomArtifacts,
  combineQuickGenerationProgress,
  resolveQuickClassroomActiveArtifactId,
  type QuickClassroomGenerationSnapshot,
} from "@/lib/course-generation/quick-artifacts";
import { isGenerationHeartbeatStale } from "@/lib/course-generation/heartbeat";
import { resolveLatestCompletedArtifactId } from "@/lib/course-design/active-artifact";
import { readJsonResponse } from "@/lib/http/read-json-response";
import type {
  Course,
  CourseContent,
  CourseDesignGenerationArtifact,
  CourseDesignGenerationTraceEntry,
  KnowledgeGraph,
  KnowledgePoint,
  OpenMaicSceneOutlineSnapshot,
  TeachingBlueprint,
} from "@/lib/session/types";
import type { SceneOutline } from "@/lib/openmaic/types/generation";
import { cn } from "@/lib/utils";
import {
  GENERATION_REFERENCE_ACCEPT,
  MAX_GENERATION_REFERENCE_FILES,
} from "@/lib/course-design/generation-reference-policy";
import type { ClassroomGenerationScope } from "@/lib/course-generation/generation-scope";
import type { CourseEvidenceSnapshot, CourseTextbookSelection } from "@/lib/textbook/course-evidence-types";
import styles from "./fast-course-generator.module.css";

type JobStatus = "queued" | "running" | "review_available" | "paused" | "cancelling" | "cancelled" | "completed" | "failed";

type DesignJob = {
  progressToken?: string;
  queue?: CourseQueueStatus;
  id: string;
  version?: number;
  recovery?: GenerationRecoveryCapability;
  status: JobStatus;
  step: string;
  reviewStatus: "unavailable" | "available" | "paused" | "approved" | "auto-continued";
  reviewKind?: "knowledge" | "capacity" | "outline" | null;
  reviewAvailableUntil?: string | null;
  stepIndex: number;
  progress: number;
  message: string;
  tokenUsage?: {
    totalTokens: number;
    calls: number;
    approximate: boolean;
  };
  currentCall?: {
    stage?: string;
    status?: "queued" | "awaiting-first-output" | "reasoning" | "receiving-output" | "retry-wait";
    attempt?: number;
    maxAttempts?: number;
    queueMs?: number;
    startedAt?: number;
    lastActivityAt?: number;
    firstOutputAt?: number;
    retryAt?: number;
    reasoningCharacters?: number;
    textCharacters?: number;
  } | null;
  trace: Array<CourseDesignGenerationTraceEntry & { progress?: number; stepIndex?: number }>;
  qualityReport?: { score?: number; summary?: string; checks?: string[] } | null;
  error?: string | null;
  startedAt?: string | null;
  lastHeartbeatAt?: string | null;
  updatedAt?: string | null;
  requestPreview?: {
    teacherBrief?: string;
    resourcePackageId?: string;
    resourcePackageRevision?: number;
    preparationSessionId?: string;
    preparationRevision?: number;
    confirmedPreparation?: ConfirmedPreparation;
    supplementalAnswers?: { brief?: string };
    generationScope?: ClassroomGenerationScope;
    testLessonPlanning?: "first-section-v1";
    testSectionId?: string;
    generationMode?: CourseGenerationMode;
    assessmentMode?: AssessmentMode;
    studentTimeReservePercent?: number;
    options?: GenerationOptions | null;
    referenceMaterials?: UploadedKnowledgeReference[];
    textbookSelections?: CourseTextbookSelection[];
  };
};

type ResponsePayload = {
  whiteboardAllowed?: boolean;
  backgroundEnabled: boolean;
  job: DesignJob | null;
  knowledgePreview?: {
    knowledgePoints: KnowledgePoint[];
    knowledgeGraph: KnowledgeGraph;
    knowledgeScopePlan?: CourseContent["knowledgeScopePlan"];
    courseEvidence?: CourseEvidenceSnapshot;
  } | null;
  outlinePreview?: OpenMaicSceneOutlineSnapshot[];
  blueprintPreview?: TeachingBlueprint | null;
  error?: string;
  detail?: string;
};

type CourseQueueStatus = import('@/lib/course-generation/course-queue').CourseQueueStatus;

type ClassroomGenerationResponse = {
  backgroundEnabled: boolean;
  recoveryPhase?: "design";
  detail?: string;
  job: (QuickClassroomGenerationSnapshot & {
    progressToken?: string;
    queue?: CourseQueueStatus;
    id: string;
    version?: number;
    recovery?: GenerationRecoveryCapability;
    error?: string | null;
    startedAt?: string | null;
    lastHeartbeatAt?: string | null;
    updatedAt?: string | null;
  }) | null;
  error?: string;
};

function recoveryCommand(courseId: string, phase: 'design' | 'content', job: { id: string; version?: number } | null) {
  const key = `course-recovery:${courseId}:${phase}`;
  try {
    const saved = JSON.parse(window.sessionStorage.getItem(key) ?? 'null');
    if (saved?.jobId === job?.id && saved?.expectedVersion === job?.version && typeof saved.requestId === 'string') {
      return { action: 'recover', requestId: saved.requestId, expectedVersion: saved.expectedVersion };
    }
  } catch { /* Storage restrictions never change server-side idempotency. */ }
  const command = { action: 'recover', requestId: crypto.randomUUID(), expectedVersion: job?.version ?? 1 };
  try { window.sessionStorage.setItem(key, JSON.stringify({ ...command, jobId: job?.id })); } catch { /* Same request is kept by the server. */ }
  return command;
}

type GenerationOptions = {
  enableImageGeneration: boolean;
  enableTTS: boolean;
  enableVideoGeneration: boolean;
  enableInteractiveWhiteboard: boolean;
};

const DEFAULT_PACKAGE_OPTIONS: GenerationOptions = {
  enableImageGeneration: true,
  enableTTS: true,
  enableVideoGeneration: false,
  enableInteractiveWhiteboard: false,
};

const DEFAULT_COLLABORATIVE_OPTIONS: GenerationOptions = {
  enableImageGeneration: false,
  enableTTS: false,
  enableVideoGeneration: false,
  enableInteractiveWhiteboard: false,
};

const RESOURCE_OPTIONS = [
  { key: "enableImageGeneration", label: "图片", packageLabel: "图片", icon: ImageIcon, description: "为适合的课堂页面生成配图" },
  { key: "enableTTS", label: "语音", packageLabel: "语音", icon: Volume2, description: "为授课内容生成中文语音" },
  { key: "enableInteractiveWhiteboard", label: "白板", packageLabel: "互动白板", icon: Presentation, description: "为重难点生成随讲解展开的互动白板" },
  { key: "enableVideoGeneration", label: "视频", packageLabel: "视频", icon: Video, description: "在适合的页面尝试生成视频资源" },
] as const;
const VIDEO_UNAVAILABLE_MESSAGE = "该功能暂未开放";

function defaultOptions(mode: PreparationMode) {
  return mode === "collaborative-preparation" ? DEFAULT_COLLABORATIVE_OPTIONS : DEFAULT_PACKAGE_OPTIONS;
}

type CourseGenerationMode = "standard" | "deep-interaction";
type AssessmentMode = "adaptive" | "constructed-response";

type UploadedKnowledgeReference = {
  id: string;
  fileName: string;
  fileType?: string;
  mimeType?: string;
  size?: string;
};

function sceneOutlinesForPreview(outlines: readonly OpenMaicSceneOutlineSnapshot[] = []): SceneOutline[] {
  return outlines.map((outline, index) => ({
    ...outline,
    type: outline.type === "quiz" || outline.type === "interactive" || outline.type === "pbl" ? outline.type : "slide",
    description: outline.description ?? "",
    keyPoints: outline.keyPoints ?? [],
    order: outline.order ?? index + 1,
  })) as SceneOutline[];
}

export function designCallLabel(call: DesignJob["currentCall"]): string {
  if (!call) return "";
  const status = call.status === "queued"
    ? "等待模型并发槽位"
    : call.status === "awaiting-first-output"
      ? "等待供应商首个响应"
      : call.status === "reasoning"
        ? "模型推理中"
        : call.status === "receiving-output"
          ? call.stage === "knowledgePoints"
            ? "正在接收图谱"
            : "正在接收结构化结果"
          : call.status === "retry-wait"
            ? "等待传输重试"
            : "模型处理中";
  const details = [status];
  if ((call.attempt ?? 1) > 1) details.push(`第 ${call.attempt}/${call.maxAttempts ?? 3} 次尝试`);
  if ((call.queueMs ?? 0) >= 1_000) details.push(`排队 ${Math.ceil(call.queueMs! / 1_000)} 秒`);
  if (call.startedAt) details.push(`已执行 ${Math.max(0, Math.floor((Date.now() - call.startedAt) / 1_000))} 秒`);
  if (call.lastActivityAt) {
    details.push(`最近输出 ${Math.max(0, Math.floor((Date.now() - call.lastActivityAt) / 1_000))} 秒前`);
  }
  if (call.status === "retry-wait" && call.retryAt) {
    details.push(`${Math.max(0, Math.ceil((call.retryAt - Date.now()) / 1_000))} 秒后重试`);
  }
  return details.join("，");
}

function liveDesignArtifact(
  job: DesignJob | null,
  course: Course,
): CourseDesignGenerationArtifact | null {
  if (!job || job.status === "completed" || job.status === "queued") return null;
  const message = job.message || "正在读取本次课程的已确认信息。";
  const common = {
    summary: job.currentCall ? `${message}（${designCallLabel(job.currentCall)}）` : message,
    accent: "blue" as const,
  };
  if (["queued", "base"].includes(job.step)) {
    return {
      id: "new-system-base",
      kind: "facts",
      eyebrow: "课程生成 · 课程定位",
      title: "正在确认课程定位",
      ...common,
      accent: "orange",
      items: [
        { label: "课程", value: course.name || "本次课程" },
        { label: "学习对象", value: course.grade || "正在读取" },
        { label: "教师课时容量", value: `${Math.round(course.hours * 60)} 分钟` },
      ],
    };
  }
  if (["knowledgePoints", "knowledgeReview"].includes(job.step)) {
    return {
      id: "new-system-knowledge",
      kind: "facts",
      eyebrow: "课程生成 · 知识图谱",
      title: job.status === "paused" || job.status === "review_available" ? "知识图谱等待教师确认" : "正在生成知识图谱",
      ...common,
      items: [
        { label: "课程主题", value: course.name || "本次课程" },
        { label: "生成内容", value: "知识点、层级与依赖关系" },
        { label: "下一步", value: job.status === "paused" || job.status === "review_available" ? "教师确认后进入时长规划" : "完成后继续规划讲授时长" },
      ],
    };
  }
  if (["aiDurationPlanning", "capacityReview"].includes(job.step)) {
    return {
      id: "new-system-ai-duration",
      kind: "facts",
      eyebrow: "课程生成 · 时长规划",
      title: job.step === "capacityReview" ? "知识范围与时间存在冲突" : "正在规划知识讲授时长",
      ...common,
      accent: "violet",
      items: [
        { label: "课程容量", value: `${Math.round(course.hours * 60)} 分钟` },
        { label: "规划依据", value: "知识层级、依赖关系与学情" },
        { label: "时间范围", value: course.content.stagePlan ? "采用教师确认的教案时长" : "整课时长的 20%–40%" },
        ...(job.step === "capacityReview" ? [{ label: "处理方式", value: "等待教师决定，不会倒计时继续" }] : []),
      ],
    };
  }
  if (["lessonOutline", "outlineReview"].includes(job.step)) {
    const firstSectionTest = job.requestPreview?.generationScope === "test-lesson"
      && job.requestPreview.testLessonPlanning === "first-section-v1";
    return {
      id: "new-system-pages",
      kind: "facts",
      eyebrow: "课程生成 · 页面大纲",
      title: firstSectionTest
        ? job.status === "paused" || job.status === "review_available" ? "首小节大纲已保存" : "正在编排首小节大纲"
        : job.status === "paused" || job.status === "review_available" ? "页面大纲等待教师确认" : "正在编排页面大纲",
      ...common,
      accent: "green",
      items: [
        { label: "知识讲解", value: firstSectionTest ? "仅展开首个知识小节" : "按知识小节组织页面" },
        { label: "互动练习", value: "在需要操作与反馈处安排" },
        { label: "学习检测", value: "每个知识小节结束后检查达成" },
      ],
    };
  }
  return null;
}

export function FastCourseGenerator({
  course,
  teacherId,
  onOpenDetailed,
  simplified = false,
}: {
  course: Course;
  teacherId?: string;
  onOpenDetailed: () => void | Promise<void>;
  simplified?: boolean;
}) {
  const router = useRouter();
  const [brief, setBrief] = useState("");
  const savedPreparationSource = course.content?.preparationSource;
  const defaultPreparationMode = course.content?.resourcePackage ? "resource-package" : "collaborative-preparation";
  const [preparationMode, setPreparationMode] = useState<PreparationMode>(() => savedPreparationSource ?? defaultPreparationMode);
  const modeHeading = useRef<HTMLHeadingElement>(null);
  const focusModeHeading = useRef(false);
  const [collaborativeReferences, setCollaborativeReferences] = useState<UploadedKnowledgeReference[]>([]);
  const [collaborativeTextbooks, setCollaborativeTextbooks] = useState<CourseTextbookSelection[]>([]);
  const collaborativeSourcesRestored = useRef(false);
  const textbookDraftKey = teacherId ? `openpbl:preparation-textbooks:v1:${encodeURIComponent(teacherId)}:${encodeURIComponent(course.id)}` : "";
  useEffect(() => {
    if (!textbookDraftKey) return;
    try {
      const saved = JSON.parse(window.sessionStorage.getItem(textbookDraftKey) ?? "null") as CourseTextbookSelection[] | null;
      if (Array.isArray(saved)) queueMicrotask(() => {
        if (!collaborativeSourcesRestored.current) setCollaborativeTextbooks(saved);
      });
    } catch { /* Browser draft is optional. */ }
  }, [textbookDraftKey]);
  function changeCollaborativeTextbooks(value: CourseTextbookSelection[]) {
    collaborativeSourcesRestored.current = true;
    setCollaborativeTextbooks(value);
    if (textbookDraftKey) try { window.sessionStorage.setItem(textbookDraftKey, JSON.stringify(value)); } catch { /* Browser draft is optional. */ }
  }
  const modeStorageKey = teacherId ? `openpbl:preparation-mode:v1:${encodeURIComponent(teacherId)}:${encodeURIComponent(course.id)}` : "";
  const modeSettings = useRef<Partial<Record<PreparationMode, CourseGenerationSettings>>>({});
  const [confirmedPackage, setConfirmedPackage] = useState<CourseResourcePackage | null>(null);
  const [hasResourcePackage, setHasResourcePackage] = useState(false);
  const [packageSnapshot, setPackageSnapshot] = useState<ResourcePackageJobSnapshot | null>();
  const [inputStep, setInputStep] = useState(0);
  const [sourceReviewOpen, setSourceReviewOpen] = useState(false);
  const [sourceReviewStep, setSourceReviewStep] = useState(1);
  const lastPackageTransition = useRef("");
  const packageHasContent = useRef(false);
  const [jobLoaded, setJobLoaded] = useState(false);
  const [restoredInputKey, setRestoredInputKey] = useState("");
  const restoredSourceKey = useRef<string | undefined>(undefined);
  const requestHydrated = useRef(false);
  const legacyInput = useRef(false);
  const [generationMode, setGenerationMode] = useState<CourseGenerationMode>("standard");
  const [generationScope, setGenerationScope] = useState<ClassroomGenerationScope>("full-course");
  const [assessmentMode, setAssessmentMode] = useState<AssessmentMode>("adaptive");
  const [job, setJob] = useState<DesignJob | null>(null);
  const [classroomJob, setClassroomJob] = useState<ClassroomGenerationResponse["job"]>(null);
  const [backgroundEnabled, setBackgroundEnabled] = useState<boolean | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [uploadingReference, setUploadingReference] = useState(false);
  const [referenceProgress, setReferenceProgress] = useState<number>();
  const [referenceMaterials, setReferenceMaterials] = useState<UploadedKnowledgeReference[]>([]);
  const [textbookSelections, setTextbookSelections] = useState<CourseTextbookSelection[]>([]);
  const [classroomRetrying, setClassroomRetrying] = useState(false);
  const [error, setError] = useState<string>();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const openedCourseHref = useRef<string | undefined>(undefined);
  const leavingGeneration = useRef(false);
  const [knowledgePreview, setKnowledgePreview] = useState<{
    knowledgePoints: KnowledgePoint[];
    knowledgeGraph: KnowledgeGraph;
    knowledgeScopePlan?: CourseContent["knowledgeScopePlan"];
    courseEvidence?: CourseEvidenceSnapshot;
  }>({ knowledgePoints: [], knowledgeGraph: { nodes: [], edges: [] } });
  const [knowledgeReviewOpen, setKnowledgeReviewOpen] = useState(false);
  const [outlinePreview, setOutlinePreview] = useState<SceneOutline[]>(() => sceneOutlinesForPreview(course.content?._openmaicSceneOutlines));
  const [blueprintPreview, setBlueprintPreview] = useState<TeachingBlueprint | null>(course.content?.teachingBlueprint ?? null);
  const [outlineReviewOpen, setOutlineReviewOpen] = useState(false);
  const [outlineDetailsOpen, setOutlineDetailsOpen] = useState(false);
  const [outlineDetailsRefreshing, setOutlineDetailsRefreshing] = useState(false);
  const [outlineDetailsError, setOutlineDetailsError] = useState<string>();
  const [generationPreview, setGenerationPreview] = useState<{
    classroomId: string;
    loadedScenesCount: number;
    revision: number;
  } | null>(null);
  const [savedOptions, setOptions] = useState(() => defaultOptions(preparationMode));
  const [boardPermission, setBoardPermission] = useState<{ courseId: string; allowed: boolean }>();
  const whiteboardAllowed = boardPermission?.courseId === course.id && boardPermission.allowed;
  const options = useMemo(() => whiteboardAllowed ? savedOptions : { ...savedOptions, enableInteractiveWhiteboard: false }, [whiteboardAllowed, savedOptions]);
  const settings = useMemo<CourseGenerationSettings>(() => ({
    generationMode,
    generationScope,
    assessmentMode,
    studentTimeReservePercent: null,
    options: preparationMode === "collaborative-preparation" && options.enableVideoGeneration
      ? { ...options, enableVideoGeneration: false }
      : options,
  }), [generationMode, generationScope, assessmentMode, options, preparationMode]);
  const running = job?.status === "queued"
    || job?.status === "running"
    || job?.status === "review_available"
    || job?.status === "paused"
    || job?.status === "cancelling";
  // An unchanged failed request has one server-planned recovery action.
  const savedRequest = job?.requestPreview;
  const savedGenerationInputsMatch = Boolean(savedRequest) && brief === (savedRequest?.teacherBrief ?? "")
    && generationMode === (savedRequest?.generationMode ?? "standard")
    && generationScope === (savedRequest?.generationScope ?? "full-course")
    && assessmentMode === (savedRequest?.assessmentMode ?? "adaptive")
    && options.enableImageGeneration === (savedRequest?.options?.enableImageGeneration !== false)
    && options.enableTTS === (savedRequest?.options?.enableTTS !== false)
    && options.enableVideoGeneration === (savedRequest?.options?.enableVideoGeneration === true)
    && options.enableInteractiveWhiteboard === (savedRequest?.options?.enableInteractiveWhiteboard !== false)
    && JSON.stringify(referenceMaterials.map((item) => item.id).sort()) === JSON.stringify((savedRequest?.referenceMaterials ?? []).map((item) => item.id).sort())
    && JSON.stringify(textbookSelections) === JSON.stringify(savedRequest?.textbookSelections ?? []);
  const legacyResumeAvailable = !hasResourcePackage && savedGenerationInputsMatch
    && (job?.status === 'failed' || job?.status === 'cancelled')
    && !savedRequest?.resourcePackageId && !savedRequest?.preparationSessionId;
  const changedFailedInputs = job?.status === 'failed' && (!savedGenerationInputsMatch
    || confirmedPackage?.id !== savedRequest?.resourcePackageId
    || confirmedPackage?.revision !== savedRequest?.resourcePackageRevision);

  useEffect(() => {
    if (!jobLoaded || !teacherId) return;
    modeSettings.current[preparationMode] = settings;
    try {
      window.localStorage.setItem(courseGenerationSettingsKey(teacherId, course.id, preparationMode), JSON.stringify(settings));
    } catch { /* Settings remain usable when browser storage is unavailable. */ }
  }, [course.id, jobLoaded, preparationMode, settings, teacherId]);

  const restoreCollaborativeSources = useCallback((references: UploadedKnowledgeReference[], textbooks: CourseTextbookSelection[]) => {
    if (collaborativeSourcesRestored.current) return;
    collaborativeSourcesRestored.current = true;
    setCollaborativeReferences(references);
    setCollaborativeTextbooks(textbooks);
  }, []);
  function changePreparationMode(mode: PreparationMode) {
    if (modeStorageKey) try { window.localStorage.setItem(modeStorageKey, mode); } catch { /* Optional browser preference. */ }
    if (mode === preparationMode) return;
    focusModeHeading.current = true;
    modeSettings.current[preparationMode] = settings;
    const next = modeSettings.current[mode];
    setGenerationMode(next?.generationMode ?? "standard");
    setGenerationScope(next?.generationScope ?? "full-course");
    setAssessmentMode(next?.assessmentMode ?? "adaptive");
    setOptions(next?.options ?? defaultOptions(mode));
    setPreparationMode(mode);
  }

  useEffect(() => {
    if (!focusModeHeading.current || !modeHeading.current) return;
    focusModeHeading.current = false;
    modeHeading.current.focus();
  }, [preparationMode]);

  const handlePackageSnapshot = useCallback((next: ResourcePackageJobSnapshot | null) => {
    setPackageSnapshot(next);
    const pack = next?.package;
    packageHasContent.current = Boolean(pack);
    const transition = `${next?.id ?? "none"}:${next?.status ?? "none"}:${pack?.id ?? ""}:${pack?.revision ?? ""}:${pack?.confirmedAt ?? ""}`;
    if (lastPackageTransition.current !== transition) {
      lastPackageTransition.current = transition;
      setInputStep(pack?.confirmedAt && next?.status === "ready" ? 2 : pack && ["ready", "blocked"].includes(next?.status ?? "") ? 1 : !next && legacyInput.current ? 2 : 0);
    }
  }, []);
  const handleConfirmedPackage = useCallback((pack: CourseResourcePackage | null) => {
    setConfirmedPackage(pack);
    if (!pack && packageHasContent.current) setInputStep((current) => current === 2 ? 1 : current);
  }, []);

  const inputStorageKey = teacherId ? courseGenerationDraftKey(teacherId, course.id) : "";
  const sourceKey = packageSnapshot?.package ? `${packageSnapshot.package.id}:${packageSnapshot.package.revision}` : "legacy";
  const inputIdentity = `${inputStorageKey}:${sourceKey}:${job?.id ?? "new"}`;
  useEffect(() => {
    if (preparationMode !== "resource-package" || !inputStorageKey || !jobLoaded || packageSnapshot === undefined || restoredInputKey === inputIdentity) return;
    const editable = !running && job?.status !== "completed";
    // A local confirmation advances the same package's revision. Keep the live
    // teacher input and bind it to that revision; only a different package (or
    // teacher/course) replaces the source. Fresh mounts still require an exact
    // revision match before restoring a browser draft.
    const scopeKey = `${inputStorageKey}:${packageSnapshot?.package?.id ?? "legacy"}`;
    const sameActiveSource = restoredSourceKey.current === scopeKey;
    let saved: CourseGenerationInputDraft | null = null;
    try { if (editable && !sameActiveSource) saved = readCourseGenerationDraft(window.sessionStorage, inputStorageKey, sourceKey, job?.id ?? null); } catch { /* Storage may be disabled by the browser. */ }
    const sourceReplaced = restoredSourceKey.current !== undefined && !sameActiveSource;
    queueMicrotask(() => {
      if (editable && (saved || sourceReplaced)) {
        setBrief(saved?.brief ?? "");
        setGenerationMode(saved?.generationMode ?? "standard");
        setGenerationScope(saved?.generationScope ?? "full-course");
        setAssessmentMode(saved?.assessmentMode ?? "adaptive");
        setOptions(saved?.options ?? DEFAULT_PACKAGE_OPTIONS);
        setReferenceMaterials(saved?.referenceMaterials ?? []);
        setTextbookSelections(saved?.textbookSelections ?? []);
      }
      restoredSourceKey.current = scopeKey;
      setRestoredInputKey(inputIdentity);
    });
  }, [inputIdentity, inputStorageKey, job?.id, job?.status, jobLoaded, packageSnapshot, preparationMode, restoredInputKey, running, sourceKey]);

  useEffect(() => {
    if (preparationMode !== "resource-package" || !inputStorageKey || restoredInputKey !== inputIdentity || running || job?.status === "completed") return;
    const saved: CourseGenerationInputDraft = { ...settings, sourceKey, jobId: job?.id ?? null, brief, referenceMaterials, textbookSelections };
    try { window.sessionStorage.setItem(inputStorageKey, JSON.stringify(saved)); } catch { /* Input remains usable when session storage is unavailable. */ }
  }, [brief, inputIdentity, inputStorageKey, job?.id, job?.status, preparationMode, referenceMaterials, restoredInputKey, running, settings, sourceKey, textbookSelections]);

  const applyPayload = useCallback((payload: ResponsePayload) => {
    if (payload.whiteboardAllowed !== undefined) setBoardPermission({ courseId: course.id, allowed: payload.whiteboardAllowed });
    setBackgroundEnabled(payload.backgroundEnabled);
    setJob(payload.job);
    setJobLoaded(true);
    if (!requestHydrated.current) {
      requestHydrated.current = true;
      const request = payload.job?.requestPreview;
      const requestMode: PreparationMode = request?.preparationSessionId ? "collaborative-preparation" : "resource-package";
      let remembered: string | null = null;
      try {
        remembered = modeStorageKey ? window.localStorage.getItem(modeStorageKey) ?? window.sessionStorage.getItem(modeStorageKey) : null;
        if (teacherId) for (const mode of ["resource-package", "collaborative-preparation"] as const) {
          const stored = readCourseGenerationSettings(window.localStorage, courseGenerationSettingsKey(teacherId, course.id, mode));
          if (stored) modeSettings.current[mode] = stored;
        }
      } catch { /* Optional browser preferences. */ }
      // A persisted course source takes precedence over an old browser preference
      // or a retained generation task from the other preparation mode.
      const rememberedMode = remembered === "resource-package" || remembered === "collaborative-preparation" ? remembered : undefined;
      const activeMode: PreparationMode = savedPreparationSource ?? (request ? requestMode : rememberedMode ?? defaultPreparationMode);
      if (request) {
        const requestSettings: CourseGenerationSettings = {
          generationMode: request.generationMode ?? "standard",
          generationScope: request.generationScope ?? "full-course",
          assessmentMode: request.assessmentMode ?? "adaptive",
          studentTimeReservePercent: request.studentTimeReservePercent ?? null,
          options: {
            enableImageGeneration: request.options?.enableImageGeneration !== false,
            enableTTS: request.options?.enableTTS !== false,
            enableVideoGeneration: request.options?.enableVideoGeneration === true,
            enableInteractiveWhiteboard: request.options?.enableInteractiveWhiteboard !== false,
          },
        };
        const requestInProgress = payload.job && !["failed", "cancelled"].includes(payload.job.status);
        if (requestInProgress || !modeSettings.current[requestMode]) modeSettings.current[requestMode] = requestSettings;
      }
      const settings = modeSettings.current[activeMode];
      setPreparationMode(activeMode);
      setGenerationMode(settings?.generationMode ?? "standard");
      setGenerationScope(settings?.generationScope ?? "full-course");
      setAssessmentMode(settings?.assessmentMode ?? "adaptive");
      setOptions(settings?.options ?? defaultOptions(activeMode));
      if (payload.job?.requestPreview && !payload.job.requestPreview.preparationSessionId && !payload.job.requestPreview.resourcePackageId && ["failed", "cancelled"].includes(payload.job.status)) {
        legacyInput.current = true;
        setInputStep(2);
      }
      const savedBrief = payload.job?.requestPreview?.teacherBrief;
      if (savedBrief && !payload.job?.requestPreview?.preparationSessionId) setBrief(savedBrief);
      const savedReferences = payload.job?.requestPreview?.referenceMaterials;
      if (!payload.job?.requestPreview?.preparationSessionId) {
        if (savedReferences?.length) setReferenceMaterials((current) => current.length > 0 ? current : savedReferences);
        if (payload.job?.requestPreview?.textbookSelections?.length) setTextbookSelections((current) => current.length ? current : payload.job!.requestPreview!.textbookSelections!);
      }
    }
    if (payload.knowledgePreview) setKnowledgePreview(payload.knowledgePreview);
    if (payload.outlinePreview) setOutlinePreview(sceneOutlinesForPreview(payload.outlinePreview));
    if (payload.blueprintPreview !== undefined) setBlueprintPreview(payload.blueprintPreview);
    if (payload.job && ["queued", "running", "review_available", "paused", "completed"].includes(payload.job.status)) {
      // Clear the previous failure only after the durable task has resumed.
      setError(undefined);
    }
    if (payload.job?.status === "cancelled") setError("本次快速生成已中断，可以修改要求后重新开始。");
  }, [course.id, defaultPreparationMode, modeStorageKey, savedPreparationSource, teacherId]);

  const fetchJobPayload = useCallback(async (signal?: AbortSignal, previous?: DesignJob | null) => {
    const token = previous?.progressToken;
    const response = await fetch(`/api/courses/${course.id}/design-generation`, { cache: "no-store", signal,
      ...(token ? { headers: { "X-CoTeach-Progress": token } } : {}) });
    const payload = await readJsonResponse<ResponsePayload>(response, "快速生成服务没有返回内容，请刷新页面后重试。");
    if (!response.ok) throw new Error(teacherCourseRequestError(response.status, payload.detail, "暂时无法读取课程生成状态"));
    if (token && payload.job?.progressToken === token) return { ...payload, job: { ...previous, ...payload.job } };
    return { ...payload, whiteboardAllowed: payload.whiteboardAllowed !== false };
  }, [course.id]);
  const designSync = useVisibilityPolling({
    scopeKey: `${course.id}:design`, intervalMs: running ? 2_000 : false,
    paused: submitting, request: signal => fetchJobPayload(signal, job), onData: applyPayload,
  });
  const refreshDesign = designSync.refresh;
  const fetchJob = useCallback(async () => {
    const payload = await refreshDesign();
    if (!payload) throw new Error("课程设计状态暂时无法同步，请稍后重试。");
    return payload;
  }, [refreshDesign]);

  const fetchClassroomPayload = useCallback(async (startPersistedJob = false, signal?: AbortSignal,
    previous?: ClassroomGenerationResponse["job"]) => {
    const token = previous?.progressToken;
    const response = await fetch(`/api/courses/${course.id}/generation`, startPersistedJob
      ? {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "start-persisted-job" }),
        }
      : { cache: "no-store", signal, ...(token ? { headers: { "X-CoTeach-Progress": token } } : {}) });
    const payload = await readJsonResponse<ClassroomGenerationResponse>(response, "无法读取最终课程生成进度，请稍后重试。");
    if (!response.ok) throw new Error(teacherCourseRequestError(response.status, payload.detail, "暂时无法读取课堂生成进度"));
    if (token && payload.job?.progressToken === token) return { ...payload, job: { ...previous, ...payload.job } };
    return payload;
  }, [course.id]);
  const applyClassroomPayload = useCallback((payload: ClassroomGenerationResponse) => {
    setBackgroundEnabled(payload.backgroundEnabled);
    setClassroomJob(payload.job);
    if (payload.job?.status === "cancelled") setError("本次课程生成已中断，可以返回备课后重新生成。");
    else if (payload.job) setError(undefined);
    else setError(`课堂生成暂未开始。${GENERATION_SUPPORT_MESSAGE}`);
  }, []);
  const classroomRunning = job?.status === "completed" && (classroomJob?.status === "queued"
    || classroomJob?.status === "running" || classroomJob?.status === "cancelling");
  const classroomSync = useVisibilityPolling({
    scopeKey: `${course.id}:classroom`, enabled: job?.status === "completed",
    intervalMs: classroomRunning ? 2_000 : false, paused: classroomRetrying,
    request: (signal) => fetchClassroomPayload(false, signal, classroomJob), onData: applyClassroomPayload,
  });
  const invalidateClassroom = classroomSync.invalidate;
  const locallyStartedJob = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (job?.status !== "completed" || classroomJob?.status !== "queued" || backgroundEnabled
      || locallyStartedJob.current === classroomJob.id) return;
    // This compatibility handoff starts the already persisted job once; failed
    // status reads never create or retry paid generation requests.
    locallyStartedJob.current = classroomJob.id;
    let cancelled = false;
    void fetchClassroomPayload(true).then((payload) => {
      if (!cancelled) { invalidateClassroom(); applyClassroomPayload(payload); }
    }).catch((cause) => {
      if (!cancelled) setError(cause instanceof Error ? cause.message : "无法继续生成最终课程内容");
    });
    return () => { cancelled = true; };
  }, [applyClassroomPayload, backgroundEnabled, classroomJob?.id, classroomJob?.status, invalidateClassroom, fetchClassroomPayload, job?.status]);
  const activeSync = job?.status === "completed" ? classroomSync : designSync;

  useEffect(() => {
    if (!confirmCancel) return;
    const timer = window.setTimeout(() => setConfirmCancel(false), 4_000);
    return () => window.clearTimeout(timer);
  }, [confirmCancel]);

  async function start(preparation?: ConfirmedPreparation) {
    if (!preparation && !confirmedPackage?.confirmedAt && !legacyResumeAvailable) {
      setError("请先上传资源包并确认教学要求。");
      return;
    }
    designSync.invalidate();
    setSubmitting(true);
    setError(undefined);
    const { studentTimeReservePercent: reserve, ...generationSettings } = preparation?.generationSettings ?? settings;
    try {
      const response = await fetch(`/api/courses/${course.id}/design-generation`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          teacherBrief: preparation ? "" : brief,
          ...(preparation ? { preparationSessionId: preparation.sessionId, preparationRevision: preparation.revision } : confirmedPackage?.confirmedAt ? {
            supplementalAnswers: { brief },
            resourcePackageId: confirmedPackage.id,
            resourcePackageRevision: confirmedPackage.revision,
          } : {}),
          ...generationSettings,
          ...(reserve !== null ? { studentTimeReservePercent: reserve } : {}),
          referenceIds: preparation?.referenceIds ?? referenceMaterials.map((material) => material.id),
          textbookSelections: preparation?.textbookSelections ?? textbookSelections,
        }),
      });
      const payload = await readJsonResponse<ResponsePayload>(
        response,
        "快速生成服务没有返回内容。请确认数据库迁移已完成，然后重试。",
      );
      if (!response.ok) throw new Error(teacherCourseRequestError(response.status, payload.detail, "暂时无法开始生成课程"));
      if (!preparation && inputStorageKey) try { window.sessionStorage.removeItem(inputStorageKey); } catch { /* Optional draft storage. */ }
      designSync.invalidate();
      applyPayload(payload);
      setSourceReviewOpen(false);
    } catch (cause) {
      if (preparation) throw cause;
      setError(cause instanceof Error ? cause.message : "无法启动快速生成");
    } finally {
      setSubmitting(false);
    }
  }

  async function resumeSavedFirstDraft() {
    designSync.invalidate();
    setSubmitting(true);
    setError(undefined);
    try {
      const response = await fetch(`/api/courses/${course.id}/design-generation`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(recoveryCommand(course.id, 'design', job)),
      });
      const payload = await readJsonResponse<ResponsePayload>(response, "未收到继续生成的响应，请稍后查看任务状态。");
      if (!response.ok) throw new Error(teacherCourseRequestError(response.status, payload.detail, "暂时无法恢复生成"));
      designSync.invalidate();
      applyPayload(payload);
      setSourceReviewOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "已保存首稿暂时无法继续生成");
    } finally {
      setSubmitting(false);
    }
  }

  async function uploadKnowledgeReferences(files: readonly File[]) {
    const collaborative = preparationMode === "collaborative-preparation";
    const setReferences = collaborative ? setCollaborativeReferences : setReferenceMaterials;
    const available = MAX_GENERATION_REFERENCE_FILES - (collaborative ? collaborativeReferences : referenceMaterials).length;
    if (collaborative) collaborativeSourcesRestored.current = true;
    if (available <= 0) {
      setError(`最多上传 ${MAX_GENERATION_REFERENCE_FILES} 份知识资料。`);
      return;
    }
    const selected = files.slice(0, available);
    setUploadingReference(true);
    setError(undefined);
    try {
      for (const file of selected) {
        const form = new FormData();
        form.append("file", file);
        form.append("courseId", course.id);
        form.append("purpose", "generation-reference");
        setReferenceProgress(undefined);
        const response = await uploadMultipartWithReceipt(`generation-reference:${teacherId}:${course.id}`, file, form, {
          receiptShape: "attachment", onProgress: setReferenceProgress,
        });
        const payload = await readJsonResponse<UploadedKnowledgeReference & { message?: string; error?: string }>(
          response,
          "知识资料上传后没有收到响应，请重试。",
        );
        if (!response.ok || !payload.id || !payload.fileName) {
          throw new Error(payload.message || payload.error || `无法上传“${file.name}”`);
        }
        setReferences((current) => current.some((item) => item.id === payload.id)
          ? current
          : [...current, payload]);
      }
      if (files.length > selected.length) {
        setError(`最多上传 ${MAX_GENERATION_REFERENCE_FILES} 份知识资料，其余文件未上传。`);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "知识资料上传失败，请重试。");
    } finally {
      setUploadingReference(false);
      setReferenceProgress(undefined);
    }
  }

  async function removeKnowledgeReference(material: UploadedKnowledgeReference) {
    setError(undefined);
    if (preparationMode === "collaborative-preparation") {
      // Submitted discussion revisions may still reference this source. Remove
      // the current selection without deleting a historical source asset.
      collaborativeSourcesRestored.current = true;
      setCollaborativeReferences((current) => current.filter((item) => item.id !== material.id));
      return;
    }
    try {
      const response = await fetch(`/api/uploads/${material.id}`, { method: "DELETE" });
      if (!response.ok && response.status !== 404) throw new Error(`无法移除“${material.fileName}”`);
      setReferenceMaterials((current) => current.filter((item) => item.id !== material.id));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法移除知识资料，请重试。");
    }
  }

  async function cancelGeneration() {
    if (!confirmCancel) {
      setConfirmCancel(true);
      return;
    }
    setConfirmCancel(false);
    try {
      if (job?.status === "completed" && classroomJob && classroomJob.status !== "completed") {
        const response = await fetch(`/api/courses/${course.id}/generation`, { method: "DELETE" });
        const payload = await readJsonResponse<ClassroomGenerationResponse>(response, "中断请求没有得到响应，请稍后重试。");
        if (!response.ok) throw new Error(teacherCourseRequestError(response.status, payload.detail, "暂时无法中断课堂生成"));
        classroomSync.invalidate();
        setClassroomJob(payload.job);
      } else {
        const response = await fetch(`/api/courses/${course.id}/design-generation`, { method: "DELETE" });
        const payload = await readJsonResponse<ResponsePayload>(response, "中断请求没有得到响应，请稍后重试。");
        if (!response.ok) throw new Error(teacherCourseRequestError(response.status, payload.detail, "暂时无法中断生成"));
        designSync.invalidate();
        applyPayload(payload);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法中断生成");
    }
  }

  async function resumeClassroomGeneration() {
    classroomSync.invalidate();
    setClassroomRetrying(true);
    setError(undefined);
    try {
      const response = await fetch(`/api/courses/${course.id}/generation`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(recoveryCommand(course.id, 'content', classroomJob)),
      });
      const payload = await readJsonResponse<ClassroomGenerationResponse>(response, "续生成请求没有得到响应，请稍后重试。");
      if (!response.ok) throw new Error(teacherCourseRequestError(response.status, payload.detail, "暂时无法恢复生成"));
      setBackgroundEnabled(payload.backgroundEnabled);
      classroomSync.invalidate();
      setClassroomJob(payload.job);
      setSourceReviewOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法从已完成页面继续生成");
    } finally {
      setClassroomRetrying(false);
    }
  }

  async function reviewArtifact() {
    try {
      if (job?.status === "review_available") {
        const response = await fetch(`/api/courses/${course.id}/design-generation`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "pause" }),
        });
        const payload = await readJsonResponse<ResponsePayload>(response, "暂停请求没有得到响应，请稍后重试。");
        if (!response.ok) throw new Error(teacherCourseRequestError(response.status, payload.detail, "暂时无法暂停生成"));
        designSync.invalidate();
        applyPayload(payload);
      }
      const latest = await fetchJob();
      if (latest.job?.status !== "review_available" && latest.job?.status !== "paused") {
        throw new Error("确认窗口已结束，任务正在自动继续。请查看当前生成进度。");
      }
      if (latest.job?.reviewKind === "knowledge") {
        setKnowledgePreview(latest.knowledgePreview ?? {
          knowledgePoints: [],
          knowledgeGraph: { nodes: [], edges: [] },
        });
        setKnowledgeReviewOpen(true);
      } else if (latest.job?.reviewKind === "capacity") {
        const accepted = window.confirm(`${latest.job.message}\n\n选择“确定”表示按当前知识范围与时长继续；选择“取消”会保持暂停，便于先调整课程资料或时间。`);
        if (accepted) await resumeAfterCapacityReview();
      } else {
        setOutlinePreview(sceneOutlinesForPreview(latest.outlinePreview));
        setOutlineReviewOpen(true);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法打开待确认内容");
    }
  }

  async function viewOutlineDetails() {
    setOutlineDetailsOpen(true);
    setOutlineDetailsRefreshing(true);
    setOutlineDetailsError(undefined);
    try {
      const payload = await fetchJobPayload();
      if (payload.outlinePreview) setOutlinePreview(sceneOutlinesForPreview(payload.outlinePreview));
      if (payload.blueprintPreview !== undefined) setBlueprintPreview(payload.blueprintPreview);
    } catch (cause) {
      setOutlineDetailsError(cause instanceof Error ? cause.message : "最新课程设计读取失败，已保存的详情仍可查看。");
    } finally {
      setOutlineDetailsRefreshing(false);
    }
  }

  async function resumeAfterCapacityReview() {
    setError(undefined);
    const response = await fetch(`/api/courses/${course.id}/design-generation`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "resume", reviewKind: "capacity" }),
    });
    const payload = await readJsonResponse<ResponsePayload>(response, "保存容量决定后未收到响应，请稍后重试。");
    if (!response.ok) throw new Error(teacherCourseRequestError(response.status, payload.detail, "暂时无法按当前范围与时长继续生成"));
    designSync.invalidate();
    applyPayload(payload);
  }

  async function resumeAfterKnowledgeReview(
    knowledgePoints: KnowledgePoint[],
    knowledgeGraph: KnowledgeGraph,
  ) {
    setError(undefined);
    const response = await fetch(`/api/courses/${course.id}/design-generation`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "resume",
        reviewKind: "knowledge",
        knowledgePoints,
        knowledgeGraph,
      }),
    });
    const payload = await readJsonResponse<ResponsePayload>(response, "保存知识图谱后未收到响应，请稍后重试。");
    if (!response.ok) throw new Error(teacherCourseRequestError(response.status, payload.detail, "暂时无法保存知识图谱并继续生成"));
    setKnowledgePreview({ knowledgePoints, knowledgeGraph });
    setKnowledgeReviewOpen(false);
    designSync.invalidate();
    applyPayload(payload);
  }

  async function resumeAfterOutlineReview(outlines: SceneOutline[], testSectionId?: string) {
    setError(undefined);
    const response = await fetch(`/api/courses/${course.id}/design-generation`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "resume", reviewKind: "outline", sceneOutlines: outlines, testSectionId }),
    });
    const payload = await readJsonResponse<ResponsePayload>(response, "保存大纲后未收到响应，请稍后重试。");
    if (!response.ok) throw new Error(teacherCourseRequestError(response.status, payload.detail, "暂时无法保存大纲并继续生成"));
    if (payload.job?.reviewStatus !== "approved"
      || !["queued", "running", "completed"].includes(payload.job.status)) {
      throw new Error("大纲未被采用，确认窗口可能已结束。请返回生成进度查看最新状态。");
    }
    setOutlinePreview(outlines);
    setOutlineReviewOpen(false);
    designSync.invalidate();
    applyPayload(payload);
  }

  const artifacts = useMemo<CourseDesignGenerationArtifact[]>(() => {
    const seen = new Set<string>();
    const completedArtifacts = (job?.trace ?? []).flatMap((entry) => entry.artifacts ?? []).filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
    const liveArtifact = liveDesignArtifact(job, course);
    if (liveArtifact && !seen.has(liveArtifact.id)) completedArtifacts.push(liveArtifact);
    return completedArtifacts;
  }, [course, job]);

  const combinedArtifacts = useMemo(
    () => [...artifacts, ...buildQuickClassroomArtifacts(classroomJob, { aiLearningOnly: simplified })],
    [artifacts, classroomJob, simplified],
  );

  const completedClassroomId = job?.status === "completed" && classroomJob?.status === "completed" ? classroomJob.result?.id : undefined;
  const classroomCompleted = Boolean(completedClassroomId);
  const classroomFailed = job?.status === "completed" && classroomJob?.status === "failed";
  const failedJob = job?.status === "failed" ? job : classroomFailed ? classroomJob : null;
  const failureMessage = failedJob ? teacherGenerationFailureMessage(failedJob.recovery) : undefined;
  const designRecovering = isGenerationHeartbeatStale(job);
  const classroomRecovering = isGenerationHeartbeatStale(classroomJob);
  const recovering = job?.status === "completed" ? classroomRecovering : designRecovering;
  const overallProgress = job?.status === "completed"
    ? combineQuickGenerationProgress(100, classroomJob?.progress ?? 0, classroomCompleted)
    : combineQuickGenerationProgress(job?.progress ?? 0, 0, false);
  const activeArtifactId = job?.status === "completed"
    ? resolveQuickClassroomActiveArtifactId(classroomJob, { aiLearningOnly: simplified })
    : resolveLatestCompletedArtifactId(artifacts);
  const generationMessage = job?.status === "completed"
    ? classroomJob?.message || "课程设计已完成，正在衔接课堂内容生成"
    : job?.message || "正在分析课程信息";
  const generationStartedAt = job?.startedAt
    ?? (job?.status === "completed" ? classroomJob?.startedAt ?? null : null);
  const tokenUsage = Math.max(0, job?.tokenUsage?.totalTokens ?? 0)
    + Math.max(0, classroomJob?.tokenUsage?.totalTokens ?? 0);
  const showGenerationCanvas = !sourceReviewOpen && (running || job?.status === "completed" || classroomRunning || classroomCompleted);
  const completedCourseHref = showGenerationCanvas && completedClassroomId
    ? courseDetailHref(course.id, { view: "overview", classroomId: completedClassroomId })
    : undefined;
  useEffect(() => {
    if (!completedCourseHref || leavingGeneration.current || openedCourseHref.current === completedCourseHref) return;
    openedCourseHref.current = completedCourseHref;
    router.replace(completedCourseHref);
  }, [completedCourseHref, router]);

  const outlineDetailsAvailable = outlinePreview.length > 0 || Boolean(blueprintPreview?.sections.length);
  const configurationHref = `${teacherSettingsHref(`/teacher/prepare/${encodeURIComponent(course.id)}/verify`)}&section=ai&tab=llm`;
  function openSourceConfirmation() {
    setSourceReviewOpen(true);
    changePreparationMode(savedPreparationSource ?? preparationMode);
    setSourceReviewStep(1);
    setInputStep(1);
  }
  function inspectRecovery() {
    if (classroomJob?.preview?.scenesCount) {
      setGenerationPreview({ classroomId: classroomJob.preview.classroomId, loadedScenesCount: classroomJob.preview.scenesCount, revision: 0 });
    } else if (outlineDetailsAvailable) void viewOutlineDetails();
    else router.push(`/teacher/prepare/${encodeURIComponent(course.id)}/preview?view=overview`);
  }

  const outlineDetailsDialog = (
    <AnimatePresence>
      {outlineDetailsOpen ? (
        <QuickOutlineReviewDialog
          blueprint={blueprintPreview}
          initialOutlines={outlinePreview}
          onClose={() => setOutlineDetailsOpen(false)}
          readOnly
          refreshing={outlineDetailsRefreshing}
          refreshError={outlineDetailsError}
          testMode={generationScope === "test-lesson"}
          testLessonPlanning={savedRequest?.testLessonPlanning}
        />
      ) : null}
    </AnimatePresence>
  );

  if (showGenerationCanvas) {
    return (
      <LayoutGroup id={`quick-generation-${course.id}`}>
      <QuickGenerationStage
        activeArtifactId={activeArtifactId}
        courseName={course.name && !/^(未命名课程|新建课程)$/.test(course.name) ? course.name : undefined}
        artifacts={combinedArtifacts}
        backgroundEnabled={backgroundEnabled}
        brief={job?.requestPreview?.teacherBrief || brief}
        cancelling={job?.status === "cancelling" || classroomJob?.status === "cancelling"}
        confirmCancel={confirmCancel}
        completed={classroomCompleted}
        failed={classroomFailed}
        failureMessage={failureMessage}
        operationError={error}
        onReturnToPreparation={classroomFailed ? () => setSourceReviewOpen(true) : undefined}
        queued={(job?.status === "completed" ? classroomJob : job)?.status === "queued"}
        queue={(job?.status === "completed" ? classroomJob : job)?.queue}
        message={generationMessage}
        onCancel={() => void cancelGeneration()}
        onLeave={() => {
          leavingGeneration.current = true;
          router.push("/teacher/templates");
        }}
        onOpenCourse={() => {
          if (completedCourseHref) router.replace(completedCourseHref);
        }}
        onPreviewGenerated={() => {
          if (!classroomJob?.preview) return;
          setGenerationPreview({
            classroomId: classroomJob.preview.classroomId,
            loadedScenesCount: classroomJob.preview.scenesCount,
            revision: 0,
          });
        }}
        onRetry={() => void resumeClassroomGeneration()}
        recoveryAvailable={classroomJob?.recovery?.available !== false}
        recoveryAction={classroomJob?.recovery?.action}
        configurationHref={configurationHref}
        onConfirmSource={openSourceConfirmation}
        onInspectRecovery={inspectRecovery}
        onReview={() => void reviewArtifact()}
        onViewOutline={() => void viewOutlineDetails()}
        outlineDetailsAvailable={outlineDetailsAvailable}
        paused={job?.status === "paused"}
        progress={overallProgress}
        previewScenesCount={classroomJob?.preview?.scenesCount ?? 0}
        recovering={recovering}
        retrying={classroomRetrying}
        reviewAvailable={job?.status === "review_available" || job?.status === "paused"}
        reviewAvailableUntil={job?.reviewAvailableUntil ?? null}
        reviewKind={job?.reviewKind ?? null}
        testMode={generationScope === "test-lesson"}
        testLessonPlanning={savedRequest?.testLessonPlanning}
        startedAt={generationStartedAt}
        tokenUsage={tokenUsage}
        syncError={activeSync.error}
        lastSyncedAt={activeSync.lastSyncedAt}
        syncing={activeSync.syncing}
        onRefreshSync={() => void activeSync.refresh()}
      />
      <AnimatePresence>
        {knowledgeReviewOpen ? (
          <QuickKnowledgeReviewDialog
            courseEvidence={knowledgePreview.courseEvidence ?? course.content.courseEvidence}
            initialKnowledgeGraph={knowledgePreview.knowledgeGraph}
            initialKnowledgePoints={knowledgePreview.knowledgePoints}
            knowledgeScopePlan={knowledgePreview.knowledgeScopePlan ?? course.content.knowledgeScopePlan}
            onClose={() => setKnowledgeReviewOpen(false)}
            onConfirm={resumeAfterKnowledgeReview}
          />
        ) : null}
        {outlineReviewOpen ? (
          <QuickOutlineReviewDialog
            blueprint={blueprintPreview}
            initialOutlines={outlinePreview}
            testMode={generationScope === "test-lesson"}
            testLessonPlanning={savedRequest?.testLessonPlanning}
            onClose={() => setOutlineReviewOpen(false)}
            onConfirm={resumeAfterOutlineReview}
          />
        ) : null}
      </AnimatePresence>
      {outlineDetailsDialog}
      {generationPreview ? (
        <GenerationCheckpointPreview
          availableScenesCount={classroomJob?.preview?.scenesCount ?? generationPreview.loadedScenesCount}
          course={course}
          preview={generationPreview}
          lifecycleKey={`${classroomJob?.id ?? ''}:${classroomJob?.status ?? ''}`}
          onClose={() => setGenerationPreview(null)}
        />
      ) : null}
      </LayoutGroup>
    );
  }

  const collaborative = preparationMode === "collaborative-preparation";
  function toggleResource(key: keyof GenerationOptions) {
    setOptions((current) => ({ ...current, [key]: !current[key] }));
  }
  function toggleDeepInteraction() {
    setGenerationMode((current) => current === "deep-interaction" ? "standard" : "deep-interaction");
  }
  const collaborativeOptions = (
    <>
      {RESOURCE_OPTIONS.map(({ key, label, icon, description }) => key === "enableVideoGeneration"
        ? <GenerationOptionButton key={key} label={label} icon={icon} active={false} description={VIDEO_UNAVAILABLE_MESSAGE}
          onClick={() => toast.info(VIDEO_UNAVAILABLE_MESSAGE, { id: "collaborative-preparation-video-unavailable" })} />
        : <GenerationOptionButton key={key} label={label} icon={icon}
          active={options[key]} disabled={key === "enableInteractiveWhiteboard" && !whiteboardAllowed}
                description={key === "enableInteractiveWhiteboard" && !whiteboardAllowed ? "组织未开放互动白板" : description} onClick={() => toggleResource(key)} />)}
      <GenerationOptionButton label="深度交互" icon={Sparkles} active={generationMode === "deep-interaction"}
        description="开启后可安排模拟、编程与探索。关闭时采用普通讲授。" onClick={toggleDeepInteraction} />
    </>
  );

  const packageGenerationSettings = (
        <details className="rounded-xl border border-slate-200 bg-white px-5 py-3 sm:px-6">
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold text-slate-900">生成设置<span className="ml-2 font-normal text-slate-500">{generationScope === "test-lesson" ? "测试首小节" : "完整课程"} · {assessmentMode === "constructed-response" ? "综合简答" : "普通检测"} · {generationMode === "deep-interaction" ? "深度交互" : "讲授模式"}</span></summary>
          <fieldset className="space-y-5 border-t border-slate-100 py-4" disabled={submitting}>
            <div role="group" aria-label="生成内容选项" className="flex flex-wrap gap-3">
              {RESOURCE_OPTIONS.map(({ key, packageLabel, icon, description }) => <OptionToggle key={key} label={packageLabel} icon={icon}
                active={options[key]} disabled={key === "enableInteractiveWhiteboard" && !whiteboardAllowed}
                description={key === "enableInteractiveWhiteboard" && !whiteboardAllowed ? "组织未开放互动白板" : description} onClick={() => toggleResource(key)} />)}
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <GenerationModeButton active={generationScope === "test-lesson"} ariaLabel={generationScope === "test-lesson" ? "关闭测试模式，生成完整课程" : "开启首小节测试模式"} icon={FlaskConical} label="测试首小节" description="规划整课结构与时长，仅生成首小节大纲、讲稿、页面和资源；满意后保留首节，继续补齐全课。" onClick={() => setGenerationScope((current) => current === "test-lesson" ? "full-course" : "test-lesson")} />
              <GenerationModeButton active={assessmentMode === "constructed-response"} ariaLabel={assessmentMode === "constructed-response" ? "关闭深度作答，使用普通检测" : "开启深度作答模式"} icon={PenLine} label="深度作答" description="每次检测用一道综合简答题。知识讲授不足 20 分钟时，讲完所有小节再统一检测。" onClick={() => setAssessmentMode((current) => current === "constructed-response" ? "adaptive" : "constructed-response")} />
              <GenerationModeButton active={generationMode === "deep-interaction"} ariaLabel={generationMode === "deep-interaction" ? "关闭深度交互，使用讲授模式" : "开启深度交互模式"} icon={Sparkles} label="深度交互" description="在适合的知识点安排模拟、编程与探索。" onClick={toggleDeepInteraction} />
            </div>
          </fieldset>
        </details>
  );

  function renderCollaborativeGenerationSettings(disabled: boolean) {
    return <div className={styles.settingFields}>
      <GenerationSelect label="生成范围" icon={Layers} value={generationScope} onChange={setGenerationScope} disabled={disabled}
        choices={[
          ["full-course", "完整课程", "生成已规划的全部小节"],
          ["test-lesson", "测试首小节", "先生成首小节，可继续补齐全课"],
        ]} />
      <GenerationSelect label="课堂检测" icon={ListChecks} value={assessmentMode} onChange={setAssessmentMode} disabled={disabled}
        choices={[
          ["adaptive", "普通检测", "根据教学内容选用客观题"],
          ["constructed-response", "综合简答", "每次检测用一道简答题检查思路"],
        ]} />
    </div>;
  }

  const textbookTopic = [course.name, course.subject].filter((part) => part && !/^(?:未命名课程|新建课程)$/u.test(part.trim())).join(" ");
  const effectiveInputStep = sourceReviewOpen ? sourceReviewStep : inputStep;
  function changeInputStep(step: number) { setSourceReviewStep(step); setInputStep(step); }

  return (
    <section className={cn("mx-auto w-full max-w-[1120px] px-4 py-4 sm:px-6", styles.entryShell)}>
      <header className={styles.header}>
        <h1 ref={modeHeading} tabIndex={-1}>{collaborative ? "AI 协同备课" : "准备课程资料"}</h1>
        {collaborative ? <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button aria-label="更多备课操作" title="更多备课操作" className={styles.headerAction} disabled={submitting || uploadingReference || !jobLoaded} type="button"><Ellipsis size={20} aria-hidden="true" /></button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className={cn("pbl-platform-theme", preparationThemeClassName)}>
            <DropdownMenuItem className="min-h-11 px-3" onSelect={() => changePreparationMode("resource-package")}><FileText aria-hidden="true" />导入交接包</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu> : (
          <button type="button" className={styles.headerAction} disabled={submitting || uploadingReference || !jobLoaded} onClick={() => changePreparationMode("collaborative-preparation")}><ArrowLeft size={16} aria-hidden="true" />返回协同备课</button>
        )}
        {!simplified ? <button className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm" onClick={() => void onOpenDetailed()} type="button"><Settings2 className="mr-2 inline size-4" />课程设计</button> : null}
      </header>
      {failedJob ? <section aria-label="课程生成未完成" className="mb-5 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-red-200 bg-red-50 p-4">
        <p role="alert" className="text-sm leading-6 text-red-900">{failureMessage}</p>
        <div className="flex flex-wrap gap-2"><GenerationRecoveryAction action={failedJob.recovery?.action} configurationHref={configurationHref} onConfirmSource={openSourceConfirmation} onInspect={inspectRecovery} />
        <button className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-[var(--pbl-teacher-border)] bg-white px-4 text-sm font-semibold text-[var(--pbl-teacher)] disabled:opacity-45" disabled={submitting || classroomRetrying || uploadingReference || failedJob.recovery?.available === false} onClick={() => void (classroomFailed ? resumeClassroomGeneration() : resumeSavedFirstDraft())} type="button">{submitting || classroomRetrying ? '正在恢复…' : '恢复生成'}</button></div>
      </section> : null}
      {!jobLoaded ? <p role="status" className="py-10 text-center text-sm text-slate-500">正在读取备课进度…</p> : collaborative ? <CollaborativePreparation
        key={`${teacherId ?? "teacher"}:${course.id}`} courseId={course.id} teacherId={teacherId}
        autoStartEnabled={!sourceReviewOpen && !failedJob && !designSync.error}
        disabled={submitting || uploadingReference} referenceMaterials={collaborativeReferences} textbookSelections={collaborativeTextbooks}
        textbookTopic={textbookTopic} onTextbookChange={changeCollaborativeTextbooks} onRestoreSources={restoreCollaborativeSources} onConfirmed={start}
        generationSettings={settings} generationSettingsControls={renderCollaborativeGenerationSettings} generationOptions={collaborativeOptions}
        sourceControls={<section className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 sm:p-6">
          <CompactKnowledgeUpload progress={referenceProgress} disabled={submitting || collaborativeReferences.length >= MAX_GENERATION_REFERENCE_FILES} uploading={uploadingReference} onFiles={(files) => void uploadKnowledgeReferences(files)} />
          {collaborativeReferences.length ? <ul aria-label="已上传知识资料" className="flex flex-wrap gap-2">{collaborativeReferences.map((item) => <li key={item.id} className="flex min-w-0 items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 pl-3 text-sm"><span className="max-w-60 truncate">{item.fileName}</span><button className="grid size-11 shrink-0 place-items-center" aria-label={`移除知识资料 ${item.fileName}`} disabled={submitting || uploadingReference} type="button" onClick={() => void removeKnowledgeReference(item)}><X className="size-4" /></button></li>)}</ul> : null}
        </section>}
      /> : <>
      <ol aria-label="备课步骤" className="mb-6 grid grid-cols-3 gap-2 rounded-xl border border-slate-200 bg-white p-2">
        {["上传资源包", "核对解析结果", "补充要求与生成"].map((label, index) => <li key={label}>
          <button aria-current={effectiveInputStep === index ? "step" : undefined} className={cn("flex min-h-14 w-full items-center gap-2 rounded-lg px-2 py-3 text-left text-xs font-medium transition sm:px-4 sm:text-sm disabled:cursor-not-allowed disabled:opacity-45", effectiveInputStep === index ? "bg-[var(--pbl-teacher-soft)] text-[var(--pbl-teacher)]" : "text-slate-500 hover:bg-slate-50")}
            disabled={submitting || (index === 1 && !packageSnapshot?.package) || (index === 2 && !confirmedPackage?.confirmedAt && !legacyResumeAvailable)} onClick={() => changeInputStep(index)} type="button">
            <span className={cn("grid size-7 shrink-0 place-items-center rounded-full border text-xs", effectiveInputStep === index ? "border-[var(--pbl-teacher)] bg-[var(--pbl-teacher)] text-white" : "border-slate-300")}>{index < effectiveInputStep ? <Check className="size-4" /> : index + 1}</span><span>{label}</span>
          </button>
        </li>)}
      </ol>
      <div hidden={effectiveInputStep === 2}>
        <ResourcePackageForm courseId={course.id} teacherId={teacherId} disabled={submitting || running || classroomRunning} displayStep={effectiveInputStep === 0 ? "upload" : "review"} onConfirmed={handleConfirmedPackage} onPackagePresent={setHasResourcePackage} onSnapshot={handlePackageSnapshot} />
        <div className="flex flex-wrap justify-between gap-3">
          {effectiveInputStep === 1 ? <button className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm text-slate-700" onClick={() => changeInputStep(0)} type="button"><ArrowLeft className="size-4" />上一步：资源包</button> : <span />}
          {effectiveInputStep === 0 && packageSnapshot?.package && ["ready", "blocked"].includes(packageSnapshot.status) ? <button className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--pbl-teacher)] px-5 text-sm font-semibold text-white" onClick={() => changeInputStep(1)} type="button">核对解析结果<ArrowRight className="size-4" /></button> : null}
          {effectiveInputStep === 1 && confirmedPackage?.confirmedAt ? <button className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-[var(--pbl-teacher)] px-5 text-sm font-semibold text-white" onClick={() => changeInputStep(2)} type="button">继续：补充要求与生成<ArrowRight className="size-4" /></button> : null}
        </div>
      </div>
      {effectiveInputStep === 2 ? <div className="space-y-5">
        {confirmedPackage ? <section aria-label="已采用的课程资料" className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[var(--pbl-teacher-border)] bg-[var(--pbl-teacher-soft)] px-5 py-4">
          <div><p className="text-xs font-medium text-[var(--pbl-teacher)]">已确认的课程资料</p><h2 className="mt-1 font-semibold text-slate-900">{confirmedPackage.draft.courseName}</h2><p className="mt-1 text-sm text-slate-600">{confirmedPackage.draft.grade} · {confirmedPackage.draft.totalMinutes} 分钟 · {confirmedPackage.source.fileName}</p></div>
          <button className="min-h-11 rounded-lg border border-[var(--pbl-teacher-border)] bg-white px-4 text-sm font-medium text-[var(--pbl-teacher)]" onClick={() => changeInputStep(1)} type="button">查看或修改资料</button>
        </section> : <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-900">旧任务可沿用原有要求继续。修改要求或创建新课堂时，需先上传并确认资源包。<button className="ml-2 min-h-11 font-semibold underline" onClick={() => changeInputStep(0)} type="button">上传资源包</button></p>}
        <section className="rounded-xl border border-slate-200 bg-white p-5 sm:p-6">
          <label className="block"><span className="text-base font-semibold text-slate-900">补充教学要求 <span className="text-sm font-normal text-slate-500">（可选）</span></span><span className="mt-2 block text-sm leading-6 text-slate-600">已有资料足够时可以直接生成，也可以补充教学重点、学生困难或案例偏好。</span>
            <textarea aria-label="补充课程生成要求（可选）" className="mt-4 min-h-32 w-full resize-y rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm leading-7 text-slate-900 focus-visible:outline-2 focus-visible:outline-[var(--pbl-teacher)]" disabled={submitting} maxLength={4000} onChange={(event) => setBrief(event.target.value)} placeholder="例如：重点解释概念之间的区别，采用贴近学生生活的案例。" value={brief} />
          </label>
          <div className="mt-4"><CompactKnowledgeUpload progress={referenceProgress} disabled={submitting || referenceMaterials.length >= MAX_GENERATION_REFERENCE_FILES} onFiles={(files) => void uploadKnowledgeReferences(files)} uploading={uploadingReference} /></div>
          {referenceMaterials.length ? <ul aria-label="已上传知识资料" className="mt-3 flex flex-wrap gap-2">{referenceMaterials.map((material) => <li className="flex min-w-0 items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 pl-3 text-sm text-slate-700" key={material.id}><span className="max-w-72 truncate">{material.fileName}</span><button aria-label={`移除知识资料 ${material.fileName}`} className="grid size-11 shrink-0 place-items-center rounded-lg hover:bg-slate-200" disabled={submitting || uploadingReference} onClick={() => void removeKnowledgeReference(material)} type="button"><X className="size-4" /></button></li>)}</ul> : null}
        </section>
        <details className="rounded-xl border border-slate-200 bg-white px-5 py-3 sm:px-6"><summary className="min-h-11 cursor-pointer py-3 text-sm font-semibold text-slate-900">选用教材（可选）<span className="ml-2 font-normal text-slate-500">{textbookSelections.length ? `已选 ${textbookSelections.length} 本` : "使用教材原文作为课程依据"}</span></summary><div className="pb-2 pt-3"><CourseTextbookSelector disabled={submitting} onChange={setTextbookSelections} value={textbookSelections} returnTo={`/teacher/prepare/${encodeURIComponent(course.id)}/verify`} /></div></details>
        {packageGenerationSettings}
        {job?.status !== 'failed' || changedFailedInputs ? <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white/95 p-4 shadow-lg backdrop-blur">
          <div><button className="inline-flex min-h-11 items-center gap-2 text-sm text-slate-600" onClick={() => changeInputStep(confirmedPackage ? 1 : 0)} type="button"><ArrowLeft className="size-4" />返回核对资料</button>{teacherId ? <p className="text-xs text-slate-500">未提交的要求保留在当前浏览器会话。</p> : null}</div>
          <div className="flex flex-wrap gap-2">
            <button aria-label={changedFailedInputs ? '按新要求生成' : '开始生成课程'} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-[var(--pbl-teacher)] px-5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-45" disabled={submitting || uploadingReference || (!confirmedPackage?.confirmedAt && !legacyResumeAvailable)} onClick={() => void start()} type="button">{submitting ? <CourseGenerationGlyph className="size-5" /> : <Send className="size-4" />}{submitting ? '正在提交…' : changedFailedInputs ? '按新要求生成' : '开始生成课程'}</button>
          </div>
        </div> : null}
      </div> : null}
      </>}
      {outlineDetailsAvailable ? <div className="mt-5"><button className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-700" onClick={() => void viewOutlineDetails()} type="button"><FileText className="size-4" />查看大纲与蓝图</button></div> : null}
      {activeSync.error ? <div className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm text-stone-600" role="status">
        <p>暂时无法同步生成进度。如果仍无法同步，{GENERATION_SUPPORT_MESSAGE}</p>
        <button className="min-h-11 font-medium underline" disabled={activeSync.syncing} onClick={() => void activeSync.refresh()} type="button">重新同步进度</button>
      </div> : null}
      {error ? <p role="alert" className="mt-4 rounded-lg bg-red-50 px-4 py-3 text-sm leading-6 text-red-700">{error}</p> : null}
      {outlineDetailsDialog}
    </section>
  );
}

function GenerationCheckpointPreview({
  availableScenesCount,
  course,
  onClose,
  preview,
  lifecycleKey,
}: {
  availableScenesCount: number;
  course: Course;
  onClose: () => void;
  preview: { classroomId: string; loadedScenesCount: number; revision: number };
  lifecycleKey: string;
}) {

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onClose]);

  return (
    <div aria-label="已生成课程页面预览" aria-modal="true" className="fixed inset-0 z-[100] flex flex-col bg-stone-100" role="dialog">
      <header className="flex min-h-16 shrink-0 flex-wrap items-center justify-between gap-3 border-b border-stone-200 bg-white px-4 py-3 shadow-sm sm:px-6">
        <div className="min-w-0">
          <p className="text-sm font-black text-stone-950">已生成页面预览</p>
          <p className="mt-0.5 text-xs text-stone-500">
            当前已生成 {availableScenesCount} 页 · 页面与音频自动同步
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            className="inline-flex min-h-11 items-center gap-2 rounded-[8px] bg-stone-950 px-4 text-xs font-bold text-white transition hover:bg-[var(--pbl-teacher)]"
            onClick={onClose}
            type="button"
          >
            返回生成进度 <X className="size-3.5" />
          </button>
        </div>
      </header>
      <div className="min-h-0 flex-1 p-2 sm:p-3">
        <StudentStageHost
          backHref={`/teacher/prepare/${course.id}/verify`}
          className="h-full min-h-0 overflow-hidden rounded-[10px] border border-stone-200 bg-white shadow-sm"
          classroomId={preview.classroomId}
          courseId={course.id}
          key={preview.classroomId}
          knowledgeGraph={course.content.knowledgeGraph}
          courseMindMap={course.content.courseMindMap}
          knowledgePoints={course.content.knowledgePoints}
          mode="teacher-preview"
          previewRefreshKey={lifecycleKey}
          standalone
          variant="embedded"
        />
      </div>
    </div>
  );
}

function CompactKnowledgeUpload({
  disabled,
  onFiles,
  uploading,
  progress,
}: {
  progress?: number;
  disabled: boolean;
  onFiles: (files: File[]) => void;
  uploading: boolean;
}) {
  return <div className="space-y-2">
    <label className={cn("inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-4 text-sm font-medium text-slate-700", disabled || uploading ? "cursor-not-allowed opacity-50" : "cursor-pointer hover:bg-slate-50")}>
      {uploading ? <LoaderCircle className="size-4 animate-spin" /> : <Paperclip className="size-4" />}{uploading ? uploadProgressLabel(progress) : "添加参考资料（可选）"}
      <input accept={GENERATION_REFERENCE_ACCEPT} aria-describedby="generation-reference-types" aria-label="上传知识资料" className="sr-only" disabled={disabled || uploading} multiple onChange={(event) => { const files = Array.from(event.target.files ?? []); event.target.value = ""; if (files.length) onFiles(files); }} type="file" />
    </label>
    <p className="text-xs leading-5 text-slate-500" id="generation-reference-types">支持 PDF、Word（DOCX）、PPT（PPTX）、TXT 和 Markdown，最多上传 {MAX_GENERATION_REFERENCE_FILES} 份。资料仅作为课程生成依据，不会直接发布给学生。</p>
  </div>;
}

function GenerationSelect<T extends string>({ label, icon: Icon, value, choices, disabled, onChange }: {
  label: string;
  icon: LucideIcon;
  value: T;
  choices: Array<[value: T, label: string, description: string]>;
  disabled: boolean;
  onChange: (value: T) => void;
}) {
  const labelId = useId();
  const valueId = `${labelId}-value`;
  return <div className={styles.settingField}>
    <span id={labelId} className={styles.settingLabel}><Icon size={16} aria-hidden="true" />{label}</span>
    <Select.Root disabled={disabled} value={value} onValueChange={(nextValue) => onChange(nextValue as T)}>
      <Select.Trigger aria-labelledby={labelId} aria-describedby={valueId} className={styles.settingTrigger}>
        <Select.Value id={valueId} />
        <Select.Icon asChild><ChevronDown size={16} aria-hidden="true" /></Select.Icon>
      </Select.Trigger>
      <Select.Portal>
        <Select.Content aria-labelledby={labelId} position="popper" align="end" sideOffset={6} collisionPadding={12}
          className={cn("pbl-platform-theme", preparationThemeClassName, styles.settingMenu)}>
          <Select.Viewport className={styles.settingMenuItems}>
            {choices.map(([option, text, description]) => <Select.Item key={option} value={option} className={styles.settingOption}
              aria-describedby={`${labelId}-${option}`}>
              <div className={styles.settingOptionText}>
                <Select.ItemText>{text}</Select.ItemText>
                <small id={`${labelId}-${option}`}>{description}</small>
              </div>
              <Select.ItemIndicator className={styles.settingIndicator}><Check size={16} aria-hidden="true" /></Select.ItemIndicator>
            </Select.Item>)}
          </Select.Viewport>
        </Select.Content>
      </Select.Portal>
    </Select.Root>
  </div>;
}

function GenerationModeButton({
  active,
  description,
  icon: Icon,
  label,
  ariaLabel,
  onClick,
}: {
  active: boolean;
  ariaLabel: string;
  description: string;
  icon: typeof Sparkles;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      aria-pressed={active}
      aria-label={ariaLabel}
      className={cn(
        "min-h-24 rounded-lg border border-slate-200 p-3 text-left text-sm transition",
        active
          ? "border-[var(--pbl-teacher-border)] bg-[var(--pbl-teacher-soft)] text-[var(--pbl-teacher)]"
          : "text-stone-500 hover:text-stone-800",
      )}
      onClick={onClick}
      title={description}
      type="button"
    >
      <span className="flex items-center gap-2 font-semibold"><Icon className="size-4" />{label}</span><span className="mt-2 block text-xs leading-5 text-slate-500">{description}</span>
    </button>
  );
}

function OptionToggle({
  disabled, active,
  description,
  icon: Icon,
  label,
  onClick,
}: {
  disabled?: boolean;
  active: boolean;
  description: string;
  icon: LucideIcon;
  label: string;
  onClick: () => void;
}) {
  return (
    <button disabled={disabled}
      aria-pressed={active}
      aria-label={`${label}：${description}`}
      className={cn(
        "inline-flex min-h-11 items-center gap-2 rounded-lg border px-4 text-sm font-medium transition",
        active ? "border-[var(--pbl-teacher-border)] bg-[var(--pbl-teacher-soft)] text-[var(--pbl-teacher)]" : "border-stone-200 bg-white text-stone-500 hover:bg-stone-50",
      )}
      onClick={onClick}
      title={description}
      type="button"
    >
      <Icon className="size-3.5" aria-hidden="true" />{label}
    </button>
  );
}

function GenerationOptionButton({ disabled, active, description, icon: Icon, label, onClick }: {
  disabled?: boolean;
  active: boolean;
  description: string;
  icon: LucideIcon;
  label: string;
  onClick: () => void;
}) {
  return <button disabled={disabled} type="button" aria-pressed={active} title={description} className={`${styles.generationOption} pbl-choice`} onClick={onClick}>
    <Icon size={15} aria-hidden="true" />{label}
  </button>;
}
