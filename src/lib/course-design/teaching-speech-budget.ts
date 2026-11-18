import {
  calculateTtsContentBudget,
  getTtsTimingProfile,
  type TtsTimingProfile,
} from '@/lib/openmaic/audio/tts-timing';

export type TeachingSpeechTiming = {
  providerId?: string;
  modelId?: string;
  voiceId?: string;
  language?: string;
};

type SpeechRange = { min: number; max: number };

export type TeacherSpeechTarget = {
  durationSec?: SpeechRange;
  hanCharacters?: { target: number; recommended?: SpeechRange };
};

export type TeacherSpeechPart = { part: number; targetHanCharacters: number; focus: string };

export function readTeacherSpeechParts(teacherBrief: string): TeacherSpeechPart[] {
  const parts = [...teacherBrief.matchAll(/第\s*(\d{1,2})\s*(?:部分|段)(?:的讲稿|讲稿)?\s*(?:约)?\s*(\d{1,4})\s*(?:个)?(?:汉)?字[，,:：]?\s*([^。\n]+)/gu)]
    .map(([, part, count, focus]) => ({ part: Number(part), targetHanCharacters: Number(count), focus: focus!.trim() }));
  return parts.length > 1 && parts.every((part, index) => part.part === index + 1 && part.targetHanCharacters > 0) ? parts : [];
}

const RANGE_SEPARATOR = String.raw`\s*(?:至|到|[-–—~～])\s*`;
const DURATION_LITERAL = String.raw`\d{1,4}(?:\s*分(?:钟)?(?:\s*\d{1,2}\s*秒)?|\s*秒|[:：][0-5]\d)?`;
const SPEECH_DURATION_RANGE = new RegExp(String.raw`(?:讲授(?:\s*(?:和|与|及)\s*互动引导)?|主讲|口播|讲稿)(?:\s|的|音频|语音|原速|时长|合计|总计|控制在|约|为|[:：])*?(${DURATION_LITERAL})${RANGE_SEPARATOR}(${DURATION_LITERAL})`, 'u');
const HAN_TARGET = /(?:成文|讲稿|讲词|口播)(?:\s|的|合计|总计|字数|目标|约|为|[:：])*?(\d{1,4})\s*(?:个\s*)?(?:汉字|中文字|字)(?!数)/u;
const HAN_RECOMMENDED_RANGE = new RegExp(String.raw`^\s*[（(，,]?\s*建议\s*(\d{1,4})${RANGE_SEPARATOR}(\d{1,4})`, 'u');

function durationInSeconds(value: string, unit: number): number {
  const minutes = /^(\d+)\s*分(?:钟)?(?:\s*(\d+)\s*秒)?$/u.exec(value);
  if (minutes) return Number(minutes[1]) * 60 + Number(minutes[2] ?? 0);
  const clock = /^(\d+)[:：]([0-5]\d)$/u.exec(value);
  if (clock) return Number(clock[1]) * 60 + Number(clock[2]);
  return Number.parseInt(value, 10) * (/秒$/u.test(value) ? 1 : unit);
}

/** Read explicit whole-manuscript targets from the teacher's adopted instructions. */
export function readTeacherSpeechTarget(teacherBrief: string): TeacherSpeechTarget | undefined {
  const range = SPEECH_DURATION_RANGE.exec(teacherBrief);
  const target: TeacherSpeechTarget = {};
  if (range && /(?:分(?:钟)?|秒|[:：]\d{2})$/u.test(range[2]!)) {
    const min = durationInSeconds(range[1]!, /分(?:钟)?$/u.test(range[2]!) ? 60 : 1);
    const max = durationInSeconds(range[2]!, 1);
    if (min > 0 && max >= min) target.durationSec = { min, max };
  }
  const han = HAN_TARGET.exec(teacherBrief);
  if (han && Number(han[1]) > 0) {
    const characters = Number(han[1]);
    const recommended = HAN_RECOMMENDED_RANGE.exec(teacherBrief.slice(han.index + han[0].length));
    const min = Number(recommended?.[1]);
    const max = Number(recommended?.[2]);
    target.hanCharacters = { target: characters,
      ...(min > 0 && min <= characters && characters <= max ? { recommended: { min, max } } : {}) };
  }
  return target.durationSec || target.hanCharacters ? target : undefined;
}

/** First-authoring guidance using the same natural-speed model as real TTS. */
export function buildTeachingSpeechBudget(input: TeachingSpeechTiming & {
  targetDurationSec: number;
  narrationDurationSec?: number;
  profile?: TtsTimingProfile;
  speed?: 1;
  pageHints?: readonly { pageId: string; narrationDurationSec: number }[];
}) {
  const targetDurationSec = Math.max(0, Number(input.targetDurationSec) || 0);
  const narrationDurationSec = Math.max(0, Math.min(targetDurationSec,
    input.narrationDurationSec ?? targetDurationSec));
  const language = input.language ?? 'zh-CN';
  const profile = input.profile ?? getTtsTimingProfile(input.providerId, input.modelId, input.voiceId, language, 1);
  const budgetFor = (seconds: number) => {
    const budget = calculateTtsContentBudget(Math.max(1, seconds), { profile, language, speed: 1 });
    return seconds > 0 ? budget : { ...budget, targetDurationSec: 0, targetUnits: 0, minUnits: 0, maxUnits: 0 };
  };
  return {
    ...budgetFor(narrationDurationSec),
    targetDurationSec,
    narrationDurationSec,
    reservedDurationSec: targetDurationSec - narrationDurationSec,
    naturalSpeed: 1 as const,
    profile: { id: profile.id, providerId: input.providerId ?? profile.providerId,
      modelId: input.modelId ?? profile.modelId, voiceId: input.voiceId ?? profile.voiceId,
      source: profile.source },
    allocation: 'section-total-with-soft-page-hints' as const,
    enforcement: 'reference-only' as const,
    priority: 'clear-and-complete-explanation' as const,
    referenceTolerance: 0.1,
    quoteExpansionIncluded: true,
    pageHints: (input.pageHints ?? []).map((page) => ({ pageId: page.pageId,
      narrationDurationSec: Math.max(0, page.narrationDurationSec),
      ...budgetFor(Math.max(0, page.narrationDurationSec)),
    })),
    guidance: '时长和文字量仅用于安排节奏、定位重复，不作为质量通过或失败的条件。各页份额与全节时长均可按解释需要调整，必要超时允许；优先把应教知识、案例前提和推理讲清楚。单位数计入完整引句展开与估计标点停顿；阅读、操作、视频及切换时间另行保留，不重复计入朗读。自然语速固定1.0，不靠加速、重复、填充或删减必需教学内容凑预算。',
  };
}
