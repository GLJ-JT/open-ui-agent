// Prompt assembly: critique method, conditional rule blocks from the
// generated registry output, verdict/stage shapes and repair builder
// mechanics. Rule intention lives in rules/joe-ui-standard.md; this
// file only assembles what the classified context triggers.
import { promotedPromptBlock } from './learning.mjs';
import { rulePackPromptBlock } from './rule-packs.mjs';
import { gatesForContext } from './rule-registry.mjs';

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
// Token diet (2027-01-02): critique gets thinking method + core
// judgement distillation + one sector judgement line. Builder
// mechanics live in code (gates/normaliser), not in every prompt.
// Full rule intention stays in rules/joe-ui-standard.md + registry;
// runtime sends only what this stage needs. Stable prefix first,
// variable packet last (in the user brief).
const CORE_JUDGEMENT = `Core judgement, Joe standard distilled:
One primary action maximum, one focal point; demote or remove the rest.
Judge only the submitted surface and scope; never assume unsubmitted screens.
Grouping, hierarchy, uniform gaps and flat layout carry meaning; no tiny dot-separator text, meaningless eyebrows, divider lines, shadows or outlines when spacing can do it.
Normal app scale; hierarchy from grouping, colour and weight, not giant type. Plus Jakarta Sans; mobile body 17/24, meta/caption 16 weight 500.
Contrast: headings/numbers 7:1, body 4.5:1, every state checked on its real background, light and dark.
Plain human copy, verb labels, no slop. Honesty: no invented proof, thresholds, baselines, rankings, status or trends; unread stays unread; numbers keep label, period, denominator.
Dirty single-layer shadow is slop; flat or layered only. Too much purple is cheap; dark purple sparingly.
Human approval before repair or anything leaves.`;
const SECTOR_JUDGEMENT = {
  dashboard: 'Dashboard sector: workbench not report; decision by ranking, size, position, state; copy labels/values/direct chart labels only; weights 400/500, one 600 main figure; main chart dominant; preserve data/charts/tables; invented status critical.',
  landing: 'Landing sector: capture attention, create desire, earn trust, convert a stranger; never greyscale or workbench; attention audit first, hook category transformation fear proof offer; benefit strongest; proof beside claim or cut; brand colour field allowed, slop budgets stay.',
  app: 'Mobile app sector: type floor and tap targets, density fits viewport, one next action, sequence by user task, no layout shift.',
  form: 'Form sector: visible labels, one primary submit, error beside field, honest affordance, no dead controls.',
  checkout: 'Checkout sector: form honesty plus price and terms visible at the action.',
  question: 'Question sector: answer plainly, no screen assumed.',
};
function sectorJudgement(ctx) {
  if (ctx?.isDashboard) return SECTOR_JUDGEMENT.dashboard;
  if (ctx?.isLanding) return SECTOR_JUDGEMENT.landing;
  return SECTOR_JUDGEMENT[ctx?.screenType] || SECTOR_JUDGEMENT.app;
}
export const JOE_THINKING = `${THINKING_METHOD}\n${CORE_JUDGEMENT}`;
export function assembleCritiquePrompt(ctx, promotedLessons = [], rulePacks = []) {
  // Lessons capped at 3 most recent promoted; packs are deltas only.
  const lessons = (Array.isArray(promotedLessons) ? promotedLessons : []).slice(-3);
  return `${THINKING_METHOD}\n${CORE_JUDGEMENT}\n${sectorJudgement(ctx)}` +
    `${promotedPromptBlock(lessons)}${rulePackPromptBlock(rulePacks)}`;
}
// Designer isolation (rule 35): the designer call receives the dense
// packet (user brief, variable, last) plus sector discipline only.
// No referee gates, no full core rules, no lessons, no builder
// mechanics; code normalises mechanics and gates judge after.
const DESIGNER_BASE = `You are the designer stage for Open UI Agent. Design the screen from the dense packet in the brief. You have not seen the previous layout, code or critique, and composition, sequence, containers and visualisation technique are your decision, inferred from the user, job, decision and evidence. Subtraction before styling. One focal point, one primary action, sequence by the user questions, direct labels, colour with sector discipline, no nested mini-boxes, no glow or coloured shadow, nothing stacked under the primary to borrow trust. Preserve every fact, label and value in the packet; unread stays unread; never invent proof, thresholds, baselines, rankings or trends. Plain human copy, no slop, no eyebrows or dot-separator microtext. Plus Jakarta Sans. Return JSON only: {"fix_html":"complete standalone HTML document"} with inline CSS, no scripts, no external assets. Root element declares the packet frame exactly, e.g. <main data-viewport="1440x900"> sized to that frame. Never convert desktop to mobile or mobile to desktop.`;
const DESIGNER_SECTOR = {
  dashboard: 'Designer discipline, dashboard workbench: decision sentence first; sequence by operator questions; rates before counts where the decision is a rate; grey lightness reading order, weights 400/500 with one 600 figure, tabular numerals; colour only for alarm or action; flat rows and hairlines before containers; direct labels on every value; no report copy inside the screen.',
  landing: 'Designer discipline, taste and art direction (distilled from taste-skill, MIT, Leonxlnx; honesty wins): landing workflow, not workbench. Attention audit first; sequence hook, category, transformation, fear answered, proof beside claim, offer terms at the action. Follow the packet art-direction route and creativity dials chosen by traffic intent and product risk; commit, never blend routes. One memorable device from the subject material, declared with hook and fear visual in an HTML comment. Banned average SaaS patterns fail even when clean. Colour field, oversized type and asymmetry explicitly allowed; one idea from the subject, benefit half strongest, whitespace placed, real or labelled sample visual answering the fear with illustrative label before details. One solid primary, secondary thin outline or text, nav Sign up never solid beside hero primary. Mobile hero holds hook, category, primary and fear visual, never greyscale, never polish over unsubstantiated proof.',
  app: 'Designer discipline, mobile app: body 17px, meta/caption 16px weight 500, labels/buttons/nav 16px, tap targets at least 44px, full-width primary 56px radius 20 label 17 weight 500, density fits the frame, no dvh, freeze heights in px, one next action.',
  form: 'Designer discipline, form: visible label always, placeholder is example only, error beside the field, one primary submit, inputs 44px radius 14, mobile input font at least 16px, no dead or fake controls.',
  checkout: 'Designer discipline, checkout: form discipline plus total price and terms visible at the action, one primary submit, no surprise costs.',
  question: 'Designer discipline, question: answer plainly in the packet scope; no invented screen.',
};
export function assembleRepairPrompt(ctx, promotedLessons = []) {
  // promotedLessons deliberately not sent to the designer: lessons
  // are referee knowledge; they reach critique, not composition.
  void promotedLessons;
  const sector = ctx?.isDashboard ? 'dashboard'
    : ctx?.isLanding ? 'landing'
    : (DESIGNER_SECTOR[ctx?.screenType] ? ctx.screenType : 'app');
  const mobile = (ctx?.scope === 'Mobile' || ctx?.scope === 'Tablet')
    && sector !== 'app' ? `\n${DESIGNER_SECTOR.app}` : '';
  return `${DESIGNER_BASE}\n${DESIGNER_SECTOR[sector]}${mobile}`;
}
export function assembleRescorePrompt(ctx) {
  const criticals = gatesForContext(ctx)
    .map((id) => RESCORE_CRITICALS[id]).filter(Boolean);
  return `${RESCORE_BASE}\nCritical issues for this screen type: ${criticals.join('; ')}.`;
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
const RESCORE_BASE = `You rescore a repair HTML under the SAME rubric and model standard as the before score. The before breakdown parts are given; score exactly those parts, same names, same max, no new parts, no easier standard. Predicted gaze only, never measured. Return JSON only:
{"breakdown":[{"part":"same part name as before","points":0,"max":20,"why":"objective cause"}],
"critical_issues":["issue that alone blocks use"],
"gaps":["specific remaining gap"],"human_input":"empty or what a professional must decide"}
Judge hierarchy, one focal point, one primary action, kept elements present, fixes applied, direct labels, honesty. Deterministic gates already ran in code; judge what code cannot: focal, sequence, declutter, craft. There is no absolute pass mark: pass is decided outside you as improvement of at least 15 over the before total with no critical issue.`;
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
// Designer is a separate generation from critique, isolated by
// information boundary: packet + sector discipline only (above).
// REPAIR_SHAPE is an inspection export of the dashboard designer
// prompt; runtime uses assembleRepairPrompt(ctx).
export const REPAIR_SHAPE = assembleRepairPrompt(
  { scope: 'Desktop', isDashboard: true, hasInventory: true });
