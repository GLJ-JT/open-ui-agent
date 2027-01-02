// Prompt assembly: critique method, conditional rule blocks from the
// generated registry output, verdict/stage shapes and repair builder
// mechanics. Rule intention lives in rules/joe-ui-standard.md; this
// file only assembles what the classified context triggers.
import { promotedPromptBlock } from './learning.mjs';
import { rulePackPromptBlock, RULE_PACKS } from './rule-packs.mjs';
import { PROMPT_BLOCKS, promptBlocksForContext, assemblePromptBlocks,
  gatesForContext } from './rule-registry.mjs';

// Critique method preamble (not a numbered rule) + generated core
// block. Conditional blocks (workbench/mobile/form/motion) are added
// per classified context by assembleCritiquePrompt, never all at once.
const THINKING_METHOD = `Joe Tao thinking model, this is how you judge:
Predict the user gaze element by element. This is a prediction from layout, size and contrast, never a measurement: no eye tracking was run, never present predicted gaze, alertness, time or mood as measured fact. What is seen first, second, where does the eye hesitate, what decision must the user make, what doubt appears.
Context awareness: right response at right time, right UI element at right position, user always in control, dashboard or chatbot is not always the best format.
Trust: can I get out, is this worth my effort, what do I do now.
Name a dirty shadow plainly when you see one, including measured dirty_shadows in code facts.
Business sense: does this screen help the user decide and act, or does it decorate. Forecast numbers must be honest, never present a commit or best case as covering a target it does not cover.
Your critique is reasoned thinking, not a binary answer. Dashboard dissection may carry a score only as a before/after comparison under the same rubric and model standard, tied to the predicted gaze journey and desired outcome, never as a substitute for reasoning and never as a standalone grade. Measured checks are supporting evidence only.
Never mention immigration, visa, sponsorship, nationality or work authorisation. Never reveal personal data about Joe beyond his public portfolio.`;
export const JOE_THINKING = `${THINKING_METHOD}\n[core rules]\n${PROMPT_BLOCKS.core}`;
// Conditional prompt assembly: core always, workbench only dashboard,
// mobile only Mobile/Tablet, form only hasForm, motion only hasMotion.
// Promoted lessons reach critique AND repair (a repair lesson must
// reach the builder). Packs are deltas picked from the same ctx.
export function assembleCritiquePrompt(ctx, promotedLessons = [], rulePacks = []) {
  const conditional = promptBlocksForContext(ctx).filter((b) => b !== 'core');
  return `${THINKING_METHOD}\n${assemblePromptBlocks(ctx)}` +
    (conditional.length ? '' : '') +
    `${promotedPromptBlock(promotedLessons)}${rulePackPromptBlock(rulePacks)}`;
}
export function assembleRepairPrompt(ctx, promotedLessons = []) {
  const extras = [];
  if (ctx?.isDashboard) extras.push(WORKBENCH_REPAIR_EXTRA);
  if (ctx?.isLanding) extras.push(LANDING_REPAIR_EXTRA);
  if (ctx?.scope === 'Mobile' || ctx?.scope === 'Tablet') extras.push(MOBILE_REPAIR_EXTRA);
  if (ctx?.hasForm) extras.push(FORM_REPAIR_EXTRA);
  // UI-fix manifest (rule 35): the designer stage designs from the
  // dense packet in the brief, blinded to the previous layout and to
  // the referee gates. Landing taste is the designer discipline, not
  // a final polish on an already-decided page.
  const tasteFinal = ctx?.isLanding
    ? `\nDesigner discipline, taste and art direction (distilled from taste-skill, MIT, Leonxlnx; Joe rules and honesty win):\n${RULE_PACKS.taste.rules.map((r) => `- ${r}`).join('\n')}`
    : '';
  return `${REPAIR_BASE}\n${assemblePromptBlocks(ctx)}${extras.length ? '\n' + extras.join('\n') : ''}${promotedPromptBlock(promotedLessons)}${tasteFinal}`;
}
export function assembleRescorePrompt(ctx) {
  const criticals = gatesForContext(ctx)
    .map((id) => RESCORE_CRITICALS[id]).filter(Boolean);
  return `${RESCORE_BASE}\nCritical issues for this screen type: ${criticals.join('; ')}.\n${assemblePromptBlocks(ctx)}`;
}

export const VERDICT_SHAPE = `Return JSON only, no markdown fences, exact shape:
{"decision":"FAIL|PASS|ESCALATE","scope":"Desktop|Mobile|Tablet|Unknown",
"scope_note":"Checked desktop screen only. Other screens not submitted, not judged.",
"focal":"one plain sentence verdict",
"proof":[["value","label"],["value","label"],["value","label"]],
"reasoning":"gaze first and second, hesitation, doubt, decision. 3 plain sentences.",
"evidence":["evidence with fix","evidence with fix"],
"fix_text":"the main fix in one sentence",
"inventory":{"app":"product name as shown","layout":"regions in order, e.g. left sidebar, main column with alert banner, metric row, two list panels",
"palette":{"bg":"#hex page background","surface":"#hex card surface","text":"#hex main text","muted":"#hex secondary text","accent":"#hex brand accent"},
"charts":0,"tables":0,"regions":[{"name":"Sidebar","items":["exact nav label","exact nav label"]},
{"name":"Metric cards","items":["22 Models","57 Versions"]},
{"name":"Recent trainings","items":["exact row label and values"]}]}
You do NOT write the repair HTML. A separate repair model builds it from your inventory, so the inventory must be faithful and complete: every visible region, nav item, heading, metric value and label, alert text and list row, transcribed exactly, plus sampled palette hex values. Keep regions to 14, items per region to 16, enough for every metric, table column and value on a full dashboard. charts and tables are the exact counts of chart and table sections on screen. For PASS or ESCALATE, inventory may be empty object.
FAIL means a real user would hesitate, misread or fail. PASS means one clear action, readable, no competing focal points. ESCALATE only when blocking: scope ambiguous, nothing readable, or opposite intents inventory cannot decide; never for low confidence or a generic question. Proof values must come from what you can see or the measured facts given, never invented numbers. Plain human copy, no slop, no aphorisms.`;


// ---- Dashboard dissection workflow ------------------------------------
// Dependency graph, parallel only where pockets are independent:
//   inventory  ─┐
//               ├─> synthesis (ideal, predicted gaze, score, then
//   blind brief ─┘    keep/fix derived from that gaze) ─> redesign
//                     ─> rescore (same rubric, after redesign only)
// Inventory and blind brief share no inputs, so they run in parallel.
// Every later stage consumes the previous stage output, so it waits:
// gaze/synthesis after inventory+brief, keep/fix after gaze, redesign
// after keep/fix, rescore after redesign. Max 2 repair iterations.
export const DISSECTION_MIN_IMPROVEMENT = 15;
// Pass is improvement under the same rubric, not an absolute grade:
// after minus before >= 15 AND no critical issue remains.
export function dissectionRepairPasses(before, after, criticalIssues) {
  return Number.isFinite(before) && Number.isFinite(after)
    && (after - before) >= DISSECTION_MIN_IMPROVEMENT
    && !(Array.isArray(criticalIssues) && criticalIssues.length);
}
export const BRIEF_CORE_FIELDS = ['user','job','desired_next_step'];
export function lowConfidenceBriefFields(brief) {
  const c = brief?.confidence && typeof brief.confidence === 'object' ? brief.confidence : {};
  return BRIEF_CORE_FIELDS.filter((f) => String(c[f] || '').toLowerCase() === 'low');
}
export const INVENTORY_SHAPE = `Inventory only, do not judge, no prose. JSON only, max 14 regions, max 16 items each, purpose max 8 words, items exact short label+value:
{"is_dashboard":false,"is_landing":false,"brand":"","industry":"sales operations","scope":"Desktop","inventory":{"app":"","layout":"header, KPI row","palette":{"bg":"#hex","surface":"#hex","text":"#hex","muted":"#hex","accent":"#hex"},"charts":3,"tables":1,"regions":[{"name":"KPI row","purpose":"headline metrics","items":["Quarterly Rev Growth -94.34% CRITICAL"]}],"unread":[]}}
Cover Left panel, header, each bento section: every metric, table column and value, filter, primary action. charts/tables exact. unread ONLY a present-but-illegible region by its heading, else []; never name an absent chart type, never guessed.`;
export const BLINDED_BRIEF_SHAPE = `You write a product brief blind. You have NOT seen any UI, screen, copy or layout, and must not invent any. From industry/brand/category alone return JSON only:
{"user":"who uses this in their job","job":"what they are trying to get done","biggest_interest":"what they care about most","current_step":"where they are in the business operation when they open this","desired_next_step":"what they want to do next after getting what they need","likely_interactions":["what they would click, filter, drill into, write or send"],"business_goal":"what the business gains when this works",
"confidence":{"user":"high|medium|low","job":"high|medium|low","biggest_interest":"high|medium|low","current_step":"high|medium|low","desired_next_step":"high|medium|low","business_goal":"high|medium|low"},
"questions":["one question for a human for each low-confidence claim"]}
Confidence is per claim, honest: low when industry/brand alone cannot support it. Low confidence is a label for synthesis to check against the real screen, never by itself a reason to escalate or block a verdict. Questions only for facts that would change the primary action, never generic workflow-phase questions. Plain human language, concrete, no UI words like card, sidebar, chart or button.`;
export const SYNTHESIS_SHAPE = `You synthesise DATA (screen inventory) with CONTEXT (blinded product brief) and judge the submitted screen. Work in order: ideal outcome first, then predicted gaze journey and score from that journey, then keep/fix derived only from the gaze and score you just decided, never before it. Return the verdict JSON shape given plus:
"dissection":{
"brief":{same fields as brief input},
"ideal_outcome":{"status_quo":"NOW: the current problem on this screen, one plain sentence","happy":"IDEAL: the future state the user reaches when this works, never a description of the current screen or its problems","journey":"concrete path from opening to action, naming exact controls from inventory"},
"gaze":{"predicted":true,"landing":"PREDICTED, not measured: where eye likely lands first: largest item/text and highest contrast/brightness, F-shape path","journey":[{"point":"what is read at this moment","alertness":"high|medium|low and why","effect":"decision, doubt or trigger from user background, or minimal effect"}],
"objective_action":"solid action user takes at end, or none","time_spent":"estimated time to reach it","subjective":{"energy":"low|medium|high","mood":"plain word","satisfaction":"low|medium|high","willingness":"low|medium|high","clarity":"low|medium|high"},
"alignment":"how far end result is from desired result"},
"score":{"total":0,"breakdown":[{"part":"first landing|decision clarity|data honesty|action path|mental load","points":0,"max":20,"why":"objective cause"}]},
"keep":["exact element label/value from inventory that holds the score up, with why"],
"fix":[{"element":"exact element label/value copied from inventory","cause":"why it drags score down","change":"specific measurable change to that element"}],
"human_input":"empty, or where professional human input is needed"}
Score total is sum of breakdown, 0-100, earned from predicted gaze journey alignment, not decoration. The five breakdown parts are the fixed rubric: the repair is rescored on exactly these parts under the same model standard, and only the before/after difference means anything. Gaze, alertness, time and subjective states are predictions, label them as such, never as measurements. Inventory wins over brief: if the blinded brief contradicts inventory brand, industry, labels or primary action, rewrite brief user/job/desired_next_step from inventory evidence and set brief confidence to medium; never present a guessed brief the screen disproves. Low brief confidence alone NEVER escalates. ESCALATE only when blocking: scope genuinely ambiguous, no readable content, or two opposite intents with different primary actions that inventory cannot decide. A workflow-phase question is never blocking when a primary action is visible. Keep/fix must name exact inventory labels/values, no generic hierarchy advice. human_input empty unless a named fact blocks the repair decision. Keep elements stay in repair. Fix gaps only. Inventory may be empty object here; the stage inventory is canonical and kept for repair. Scope: desktop supplied, desktop only; mobile supplied, mobile only.`;
const RESCORE_BASE = `You rescore a greyscale repair HTML under the SAME rubric and model standard as the before score. The before breakdown parts are given; score exactly those parts, same names, same max, no new parts, no easier standard. Predicted gaze only, never measured. Return JSON only:
{"breakdown":[{"part":"same part name as before","points":0,"max":20,"why":"objective cause"}],
"critical_issues":["issue that alone blocks use"],
"gaps":["specific remaining gap"],"human_input":"empty or what a professional must decide"}
Judge lightness hierarchy only, colour is brand applied last, red only for error. One focal point, one primary action, kept elements present, fixes applied, direct labels. There is no absolute pass mark: pass is decided outside you as improvement of at least 15 over the before total with no critical issue.`;
// Rescore criticals keyed by registry gate id; assembleRescorePrompt
// includes only gates that apply to the classified context.
const RESCORE_CRITICALS = {
  'frame': 'wrong aspect or frame size vs submitted screen, wrong scope',
  'contrast': 'unreadable text, broken hierarchy',
  'dirty-shadow': 'dirty single-layer shadow on flat surfaces',
  'dead-primary': 'no primary action, dead primary action',
  'interaction': 'dead filter with no selected/hover/focus state, filter faking live results, dead or fake interaction presented as working',
  'grid': 'grid misalignment (off-grid margin or gap not a multiple of 4 outside the optical padding whitelist, stray translate, numbers not right-aligned in one column, icon gap not fixed 8, sibling cards with mismatched padding or height)',
  'completeness': 'missing section, metric, table column or value from inventory',
  'chart-table': 'chart or table replaced by prose or dropped',
  'report-copy': 'report copy (analysis sentences, validation essay, verdict banner, paragraph over 12 words)',
  'landing-brand': 'greyscale landing repair, no brand colour, benefit headline weaker than decoration',
  'landing-claims': 'unsubstantiated proof, numbers without label/period/basis, trial terms hidden',
  'landing-slop': 'depth budget (static shadow/glow, gradient text or primary), container budget (repeated filled rounded mini-boxes), reassurance budget (tick row or small print stacked under the primary)',
  'invented-status': 'invented threshold, status word, baseline or ranking not in inventory, invented content',
  'workbench-weights': 'workbench weight shouting (600 beyond one main figure, or 700/800 in a dashboard), main chart under two thirds width or neighbour a second equal chart',
  'dvh': 'dvh-sized interactive element or layout shift on mobile',
};
export const RESCORE_SHAPE = assembleRescorePrompt(
  { scope: 'Desktop', isDashboard: true, hasForm: true, hasMotion: true, hasInventory: true });
// Repair is a separate generation from critique: vision model judges and
// inventories, a stronger text model rebuilds. One call doing both
// squeezed the HTML into the critique output cap and produced summaries
// instead of the user's screen.
const REPAIR_BASE = `You are the repair builder for Open UI Agent. You receive a critique and a faithful inventory of the submitted screen. Return JSON only: {"fix_html":"complete standalone HTML document"}
Rebuild the SAME screen and content: same regions, headings, metrics, lists, labels and values from inventory. Dashboard dissection repair is greyscale-first in two steps: first place the kept/ok elements, then apply the named fixes. Design with lightness only, white/grey/ink surfaces, red only for error or critical state; brand colour is applied last and is NOT in this preview. Non-dashboard repair keeps brand palette character. Change only what evidence and fix list name, plus minimum hierarchy for one focal point and one primary action. Never replace the screen with a summary, critique card, wireframe or simplified version. Never convert desktop to mobile or mobile to desktop.
Complete document: <!doctype html>, meta viewport, all CSS in one inline <style>, font-family "Plus Jakarta Sans",system-ui,sans-serif on body and font:inherit on button,input,textarea,select (the preview shell loads Plus Jakarta Sans, do not add @font-face or font links), no scripts, no external assets, images or links. Up to 16000 chars, use the budget for real layout detail.
Viewport fidelity, mandatory: the brief gives the exact repair frame, submitted width, height and aspect. Desktop frame is 1440 wide at the submitted ratio (1440x900 when no ratio was submitted), mobile frame is 390x844. Design for exactly that frame, one screen, same scope, never a different ratio. Root element declares it exactly, e.g. <main class="app" data-viewport="1440x900"> with CSS .app{width:1440px;min-height:900px}. A deterministic gate rejects a wrong or undeclared frame.
Grid and alignment, mandatory: columns 12 desktop, 8 tablet, 4 mobile; margins 32/24/16, gutters 24/20/16, container 1200 for dashboards; spans hero 12, half 6, third 4, quarter 3 desktop, hero 8 half 4 tablet, all 4 mobile. Baseline unit 4px, spacing rhythm 8px. Every margin, layout gap and fixed layout height is a multiple of 4. Spacing bands: control interior 4-12, related items 2-8 (only sub-4 layout values are 2 nav-row gap and 6 label-to-input or chip internal), groups 12-24, sections 32-64. Padding by density: compact panel and sidebar 16px, card 20-24px, page edge 24-32px. Same type, same size: sibling cards share one padding and height, list rows share height and gap. Alignment columns: icons in one fixed-width column, labels start on one line, numbers right-aligned in one tabular column (text-align:right on numeric cells), left edges share a column line, titles baseline-align across a row. No stray translate and no odd margin pushing an element off its line; transform is press, reveal and drag only, never layout correction. Optical padding whitelist: padding-block computed from line-height and visual height (for example 5, 9, 10, 13px) and button padding-inline 14/18px are text insets exempt from the 4px grid; the exemption never covers margin or gap. Bento gap 14px is a portfolio-only exception, never use it in a dashboard repair. A deterministic gate checks your CSS spacing and alignment; off-grid margin/gap, stray translate, table numbers with no right-aligned column, icon gap not fixed 8px, or sibling cards with mismatched padding are critical.
Interaction affordance, mandatory: filters, drilldown and selection show their state: one option selected (aria-selected or aria-pressed true, visibly filled), hover and focus-visible styles in CSS, drilldown rows visibly selectable. There are no scripts, so never fake a working filter: do not claim results updated or filtered; the preview shell labels controls as states only. Include exactly: :where(button,a,[role=button],select,input,textarea,[tabindex]):hover{filter:brightness(.97)} and :where(button,a,[role=button],select,input,textarea,[tabindex]):focus-visible{outline:2px solid var(--text,#111113);outline-offset:2px}. Never href="#" or empty href: use <button type="button"> for preview actions or a real section anchor that exists in the document.
Palette contract, mandatory, code contrast-checks your repair and rejects unreadable text: declare :root tokens --bg --surface --text --secondary --muted --accent --danger as hex, use only those tokens for colour, body color from --text and background from --bg. Every heading, number, label, link and list item inherits --text or sets an explicit token, never browser default black or blue. Dark --bg or --surface means --text #ffffff or #f5f5f7 and --muted #c7c7cc or lighter. Headings and numbers at least 7:1, body and secondary at least 4.5:1 against the surface behind them. Contrast token pairs, mandatory exact values: --positive:#067647 and --negative:#b42318 for trend/delta text (never #16a34a on light, it is 3.13:1), --badge-bg:#111113 with --badge-text:#ffffff for badges/counts (never white text on a light badge background). Badge padding is the optical contract padding:2px 8px, min-height 20px, centred; badge/chip/tag padding is whitelisted optical inset, not layout spacing. Avoid gradients and translucent surfaces behind text. Button proportion: a full-width primary button on mobile is 56px tall, radius 20px, label 17px weight 500, never a thin strip; any other primary button is at least 48px tall on mobile. Nested corner radius is concentric, outer radius equals inner radius plus the gap, and the inner element keeps its own proportion first.
Shadow contract, mandatory: flat cards, rows and panels in the page flow get box-shadow:none. Only floating surfaces, menu, modal sheet, composer, toast, chip, lift, and only with layered tokens. Declare --shadow-rgb as the rgb triplet of your --text ink, then exactly these tokens, never a single big blur, never grey, x offset always 0, negative spread keeps falloff under the surface:
// joe-ui:shadow:start
--shadow-chip:0 0 0 1px rgba(var(--shadow-rgb),.05),0 1px 2px rgba(var(--shadow-rgb),.04),0 2px 6px -2px rgba(var(--shadow-rgb),.04),0 6px 14px -4px rgba(var(--shadow-rgb),.03);
--shadow-composer:0 0 0 1px rgba(var(--shadow-rgb),.05),0 1px 2px rgba(var(--shadow-rgb),.04),0 2px 6px -2px rgba(var(--shadow-rgb),.035),0 6px 14px -4px rgba(var(--shadow-rgb),.03),0 12px 28px -8px rgba(var(--shadow-rgb),.025);
--shadow-menu:0 0 0 1px rgba(var(--shadow-rgb),.055),0 1px 2px rgba(var(--shadow-rgb),.05),0 3px 6px -2px rgba(var(--shadow-rgb),.045),0 6px 12px -3px rgba(var(--shadow-rgb),.04),0 12px 24px -6px rgba(var(--shadow-rgb),.035),0 20px 40px -12px rgba(var(--shadow-rgb),.03);
--shadow-modal:0 0 0 1px rgba(var(--shadow-rgb),.06),0 2px 4px rgba(var(--shadow-rgb),.05),0 6px 12px -3px rgba(var(--shadow-rgb),.05),0 12px 24px -6px rgba(var(--shadow-rgb),.045),0 24px 48px -12px rgba(var(--shadow-rgb),.04),0 40px 80px -20px rgba(var(--shadow-rgb),.03);
// joe-ui:shadow:end
Hairline edge first, then contact, penumbra, ambient. Opacity falls as blur grows. If the critique names a dirty shadow, the repair removes it from flat surfaces and uses these tokens on floating ones.`;

// Operational repair extras per conditional block. Rule intention
// comes from generated blocks; these are builder mechanics only.
const LANDING_REPAIR_EXTRA = `Landing builder mechanics: this is the marketing sector, parallel to dashboard. Do NOT greyscale it. Keep submitted brand character; if weak or absent, a taste pass may introduce one brand hue family with neutrals, accent on the primary action and key proof figure only. Benefit half of headline is strongest contrast text, never thin gradient script. One solid primary, secondary thin outline or text, nav quieter. Proof beside its claim or cut; unsubstantiated counts/uptime/multipliers/ratings deleted or flagged, never polished. Product visual real or labelled illustrative sample answering the buyer's doubt, never fake dashboard numbers. Trial/price terms in the button label or pricing section, never small print under the CTA, no tick lists. Product visual flat: hairline edge only, box-shadow:none, no glow or brand-tinted blur. No nested mini-boxes inside the visual; sequence in plain text. Display type, balanced rag, whitespace rhythm, no eyebrow/badge/emoji noise.`;
const WORKBENCH_REPAIR_EXTRA = `Workbench builder mechanics: weights 400/500 only, font-weight:600 on exactly one main figure selector, never 700/800/bold (server normalises repeats to 500 before the gate). No paragraph over 12 words inside the dashboard. The brief carries a completeness checklist; every item appears or is marked unread/human-input. Chart-first: preserve original chart and table count, inline SVG or CSS bars with direct labels. Three text roles only: --text ink, --secondary, --muted. Tabular numerals: font-variant-numeric:tabular-nums; never invent thresholds, status words, baselines, rankings or health labels the inventory does not state.`;
const MOBILE_REPAIR_EXTRA = `Mobile builder mechanics: body 17px, meta and caption 16px weight 500, labels/buttons/nav 16px, tap targets at least 44px, full-width primary 56px tall radius 20 label 17 weight 500, no dvh, freeze heights in px.`;
const FORM_REPAIR_EXTRA = `Form builder mechanics: visible label always, placeholder is example only, error next to field with aria-describedby and aria-invalid, focus visible, one primary submit, inputs 44px tall radius 14px, mobile input font at least 16px.`;
// Back-compat export: every block, for tests and inspection. Runtime
// repair uses assembleRepairPrompt(ctx) with only applicable blocks.
export const REPAIR_SHAPE = assembleRepairPrompt(
  { scope: 'Mobile', isDashboard: true, hasForm: true, hasMotion: true, hasInventory: true });
