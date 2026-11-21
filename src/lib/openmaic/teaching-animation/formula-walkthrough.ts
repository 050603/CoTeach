import { withoutEquationTags } from '@openmaic/generation/equation-tags';
import { escapeAttribute, escapeText } from 'entities';
import { animationManuscriptFingerprint, parseTeachingAnimationResource } from './resource';

export type FormulaWalkthrough = {
  formula: string;
  steps: { speechQuote: string; label: string; latex: string; explanation?: string }[];
  exitQuote: string;
};

const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : undefined;
const text = (value: unknown, max: number) => typeof value === 'string' && value.trim().length <= max ? value.trim() : '';
const unnumberedMath = (value: unknown) => withoutEquationTags(text(value, 3000)).trim();

export function parseFormulaWalkthrough(value: unknown): FormulaWalkthrough | undefined {
  const raw = record(value);
  if (!raw || !Array.isArray(raw.steps) || raw.steps.length < 2 || raw.steps.length > 40) return;
  const formula = unnumberedMath(raw.formula), exitQuote = text(raw.exitQuote, 500);
  if (!formula || !exitQuote) return;
  const steps: FormulaWalkthrough['steps'] = [];
  for (const entry of raw.steps) {
    const step = record(entry);
    if (!step) return;
    const label = text(step.label, 140), latex = unnumberedMath(step.latex), speechQuote = text(step.speechQuote, 500);
    if (!label || !latex || !speechQuote) return;
    const explanation = text(step.explanation, 500);
    steps.push({ label, latex, speechQuote, ...(explanation ? { explanation } : {}) });
  }
  return { formula, steps, exitQuote };
}

/** Bind each board state to one exact, ordered phrase in the speech that will actually play. */
export function compileFormulaWalkthrough(pageId: string, title: string, plan: FormulaWalkthrough,
  narration: readonly { id: string; text: string }[]) {
  let priorEnd = -1;
  const anchors: { speechId: string; speechAnchor: { quote: string; occurrence: number } }[] = [];
  for (const quote of [...plan.steps.map(step => step.speechQuote), plan.exitQuote]) {
    let offset = 0;
    let match: { speechId: string; position: number } | undefined;
    for (const speech of narration) {
      const at = speech.text.indexOf(quote);
      if (at >= 0) {
        if (match || at !== speech.text.lastIndexOf(quote)) return;
        match = { speechId: speech.id, position: offset + at };
      }
      offset += speech.text.length + 1;
    }
    if (!match || match.position < priorEnd) return;
    priorEnd = match.position + quote.length;
    anchors.push({ speechId: match.speechId, speechAnchor: { quote, occurrence: 0 } });
  }
  const math = (latex: string) => `<div class="math" data-math="${escapeAttribute(latex)}"></div>`;
  const panels = plan.steps.map((step, index) =>
    `<div class="step" data-node="step-${index + 1}"><h2>${escapeText(step.label)}</h2>${math(step.latex)}${step.explanation ? `<p>${escapeText(step.explanation)}</p>` : ''}</div>`).join('');
  return parseTeachingAnimationResource({
    id: `${pageId}:formula-walkthrough`, kind: 'teaching-animation', version: 2, actionPolicy: 'authored-v1',
    title, question: title, rationale: '跟随讲解逐步定位原式中的量、演算与含义。', sourceBasis: [plan.formula],
    visualIdea: '保留原式作对照，在讲到相应步骤时显示本步表达式。', width: 1280, height: 720,
    manuscriptFingerprint: animationManuscriptFingerprint(narration),
    visualDesign: {
      version: 'visual-evidence-v1', objective: title, pptComplements: [],
      subjects: plan.steps.map((step, i) => ({ id: `step-${i + 1}`, label: step.label, kind: 'formula',
        nodeIds: [`step-${i + 1}`], sourceQuote: plan.formula })),
      moments: plan.steps.map((step, i) => ({ beatId: `step-${i + 1}`, subjectIds: [`step-${i + 1}`],
        observe: step.latex, infer: step.explanation || step.speechQuote })),
    },
    scene: {
      html: `<section class="board"><div class="original" data-node="original">${math(plan.formula)}</div><div class="work">${panels}</div></section>`,
      css: '.board{display:grid;gap:20px;color:#182f48}.original{border-bottom:2px solid #b7c7ce;padding:12px 0 20px}.work{display:grid}.step{grid-area:1/1;display:grid;gap:12px;align-content:start}.step h2{color:#205957;font-size:30px}.math{font-size:30px}.step p{font-size:24px;line-height:1.4}',
    },
    beats: plan.steps.map((step, index) => {
      const nodeId = `step-${index + 1}`;
      return { id: nodeId, ...anchors[index], goal: step.label, explanation: step.explanation || step.label, durationMs: 400,
        states: [{ nodeId: 'original', visible: true }, { nodeId, visible: true }],
        actions: [{ nodeId, effect: 'appear', reason: step.label, at: 0, durationMs: 0 }] };
    }),
    exit: anchors.at(-1),
  }, narration);
}
