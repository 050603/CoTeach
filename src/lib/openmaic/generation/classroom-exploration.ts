import { insertInteractiveHeadMarkup } from '@openmaic/generation/interactive-html';

// Supply the common chrome once. Subject drawings, legends and their color
// scales belong to the activity. Never recolor SVG, canvas, code or stimuli.
const classroomStyle = `<style data-maic-classroom="bright-v1">
  :root { color-scheme: light; --maic-blue:#185bd7; --maic-ink:#102954; --maic-sky:#eaf3ff; --maic-teal:#007b75 }
  html body { background:#f2f7ff!important; color:var(--maic-ink); font-family:system-ui,"Noto Sans SC","Microsoft YaHei",sans-serif; accent-color:var(--maic-blue) }
  body main:has([data-maic-workspace]) { background:transparent!important; box-shadow:none; border:0 }
  body main h1 { color:var(--maic-ink); line-height:1.23; font-size:clamp(22px,2.5vw,32px); font-weight:720; text-wrap:balance }
  [data-maic-workspace] > :is([data-maic-model],[data-maic-panel]) {
    background:#fff!important; border:1px solid #cedff8; border-radius:16px; box-shadow:0 5px 18px rgba(27,87,165,.065);
    padding:clamp(12px,1.3vw,18px)
  }
  [data-maic-workspace] > [data-maic-panel] { color:var(--maic-ink) }
  [data-maic-panel] :is(select,input[type=range]) { accent-color:var(--maic-blue); min-height:44px }
  [data-maic-panel] select { background-color:white; border:1px solid #96b8ed; border-radius:9px; color:var(--maic-ink) }
  [data-maic-panel] [data-maic-result] { color:#104fb6; background:var(--maic-sky); border-radius:10px; padding:8px 12px; font-weight:700; font-variant-numeric:tabular-nums }
  [data-maic-panel] [data-maic-result] output { color:inherit; font-variant-numeric:tabular-nums }
  [data-maic-panel]:has(input[data-previous]) output[data-value="reading"] { color:#1056c9; font-size:clamp(32px,3.2vw,42px); font-weight:750 }
  [data-maic-panel]:has(input[data-previous]) p[data-maic-feedback] { background:#ebf5ff; color:#103b78; padding:10px 12px; border-radius:10px }
  body button:is([data-activity-complete],[data-activity-reset]) { border-radius:10px; min-height:44px; font-weight:650; cursor:pointer }
  body button[data-activity-reset] { background:white; border:1px solid #a2bdec; color:#164fa7 }
  body button[data-activity-complete] { background:#185bd7; border:1px solid #185bd7; color:white }
  body button[data-activity-complete]:hover { background:#104bb6 }
  body :is(button,input,select,textarea):focus-visible { outline:3px solid #0868d2; outline-offset:3px }
  @media (forced-colors:active) { body button:focus-visible { outline-color:Highlight } }
</style>`;

export function withBrightClassroom(html: string) {
  return html.includes('<style data-maic-classroom="bright-v1">') ? html : insertInteractiveHeadMarkup(html, classroomStyle);
}

// Let the authored scene choose its palette and surfaces. Supply accessible
// fallbacks at zero specificity, without painting over the subject or controls.
const subjectStyle = `<style data-maic-classroom="subject-v1">
  :where(html) { color-scheme: light }
  :where(body) { background:#f6f8fc; color:#19243a; font-family:system-ui,"Noto Sans SC",sans-serif }
  :where(button,select,input[type=range]) { min-height:44px; max-width:100% }
  :where(button,input,select,textarea,[tabindex]):focus-visible { outline:3px solid Highlight; outline-offset:3px }
  :where(button[data-activity-complete]) { background:#175acb; color:#fff; border-radius:9px }
</style>`;

export function withSubjectClassroom(html: string) {
  return html.includes('<style data-maic-classroom="subject-v1">') ? html : insertInteractiveHeadMarkup(html, subjectStyle);
}

const subjectDirection = 'Choose a bright classroom palette suited to the subject. Give the working scene its own visual identity, with strong contrast, meaningful color and clear state cues. A dark viewing field is fine within a light page. Avoid aged paper, decorative texture, stacks of dashboard cards and oversized numeric summaries. Keep essential actions and the visual together at phone size, with readable labels and minimal scrolling.';
const colorDirection = 'Use bright projection colors. The host provides a sky blue page, white workspace surfaces, navy text, soft edges and blue navigation. Keep those surfaces unstyled. Use vivid blue #185bd7 for controls and a clear contrasting accent for changes. Preserve subject colors. Avoid paper texture, beige, gray washes, ornamental gradients, nested boxes and excessive rules. Give the primary reading or selected evidence one data-maic-result block. Use large legible sans text. Keep key labels clear of ticks, arrows and other labels. On phones move crowded labels to an adjacent key instead of shrinking text.';
const replay = `- Keep data-sync on native state controls for compatibility. Once initialized call window.__maicSync.register({capture(){return snapshot},restore(s){...}}) with real functions. Capture a nonempty plain JSON object under 32 KiB including selection, progress, comparison baseline and any displayed execution result. Restore must silently replace state and redraw, including transient highlights and explanation, without triggering actions, executing code, or completing. Call window.__maicSync.changed() after user changes, reset and async results. The host transports the snapshot. No separate messaging or sync-apply listener.`;
const consistency = `- All views use the same source-grounded observations. Hide conclusions until exploration. Expose all current choices without a detour. Each render updates every branch, including inactive and previously visited items. Reset clears progress and pending updates. Compare a continuous gesture with its value at pointerdown or keydown, never the final input increment. For simultaneous changes describe all differences or show absolute values. Use one coordinate transform for marks, labels and scales.`;

/** Only used by new requests. Replace superseded instructions so the model
 * never gets conflicting sync protocols. Keep the widget-specific runtime. */
export function classroomExplorationPrompt(system: string, code: boolean, finite: boolean, subject = false) {
  if (finite) return system.replace('Light background, navy strokes, teal accent',
    'Bright white ground, navy lines, vivid blue reading, contrasting highlights');
  const palette = 'Use a light canvas, deep navy headings, slate text, quiet dividers and a consistent accent for the active state.';
  const sync = /^- Put data-sync on stateful form controls,.*$/m;
  const direction = subject ? subjectDirection : colorDirection;
  const visual = system.includes(palette) ? system.replace(palette, direction) : system + '\n' + direction;
  const contract = sync.test(visual) ? visual.replace(sync, replay) : visual + '\n' + replay;
  return contract + '\n' + consistency + (code
    ? '\n- Render one trace entry per executed step. Separate the initial value. Derive explanations from the executed trace or parsed operations, never substring matches in source text or comments. Editing invalidates stale results.'
    : '');
}
