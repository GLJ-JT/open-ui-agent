// Open UI Agent chat endpoint, called by the Worker in src/index.js.
// POST /api/chat, NDJSON event stream:
//   {type:'status',stage,label,detail} real pipeline stages, in order
//   {type:'critique',verdict:{...repair_status:'building'},historyName}
//     FAIL verdict shown immediately, repair is a separate stage
//   {type:'heartbeat',stage:'repair',elapsed_s} every 10s in repair
//   {type:'repair',verdict:{...}} repair passed, failed or timed out
//   {type:'verdict',verdict:{...},historyName} PASS/ESCALATE, then done
//   {type:'error',message}
// Free Gemini models only (Joe blocked all paid Gemini activity forever,
// 2026-12-31). Stage routing (Joe, 2027-01-02): cheap reading stages
// (inventory, blind brief) start on Flash-Lite, judgement stages
// (synthesis, repair) start on Helium. Key is the
// OPEN_UI_AGENT Worker secret on this isolated project, server-side only, never sent to browser.
//
// Learning loop: shared feedback episodes live in KV (feedback.js).
// Only human-promoted lessons enter the prompt below, versioned in
// every verdict so a regression can be traced to a prompt change.

import {
  PROMPT_VERSION,
  promotedPromptBlock,
  effectivePromptVersion,
  FREE_THINKING_MODELS,
  FREE_MODEL_LABEL,
} from '../_lib/learning.mjs';
import { selectRulePacks, rulePackPromptBlock } from '../_lib/rule-packs.mjs';
import { PROMPT_BLOCKS, classifyScreenContext, promptBlocksForContext,
  assemblePromptBlocks, gateApplies, gatesForContext } from '../_lib/rule-registry.mjs';

// Promoted lessons cached per isolate; promotion takes effect within
// minutes without a redeploy. Empty until KV is bound and a human
// promotes a candidate lesson.
let promotedCache = { at: 0, lessons: [] };
async function loadPromotedLessons(env) {
  if (!env.EPISODES) return [];
  if (Date.now() - promotedCache.at < 5 * 60 * 1000) return promotedCache.lessons;
  try {
    const raw = await env.EPISODES.get('lessons:promoted');
    const parsed = raw ? JSON.parse(raw) : [];
    promotedCache = { at: Date.now(), lessons: Array.isArray(parsed) ? parsed : [] };
  } catch {
    promotedCache = { at: Date.now(), lessons: [] };
  }
  return promotedCache.lessons;
}

const MAX_BODY_BYTES = 6_500_000; // image cap below plus JSON overhead
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_CODE_CHARS = 200_000;
const MAX_MESSAGE_CHARS = 2000;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_REQUESTS = 12;
// No artificial model time cap (Joe, 2027-01-02): an attempt runs
// until Gemini returns or errors. Thinking labels report how long
// the previous model actually tried, never an 'up to' limit. The
// user stop button still aborts; Cloudflare/Gemini platform limits
// may still cut a very long request, and that is labelled as such.
const REPAIR_HEARTBEAT_MS = 10_000;
// Best-effort only: Workers isolates are ephemeral and per-colo.
const rateBuckets = new Map();

const FREE_MODELS = FREE_THINKING_MODELS;
const MODEL_LABEL = FREE_MODEL_LABEL;
// Model selection, same method as JoeGPT selector, but respected here:
// 'auto' (or anything invalid) is best free model first. A picked free
// model is a ceiling, not just a reordering: it goes first and every
// earlier (better but slower/busier) model is skipped entirely, so
// picking Flash-Lite never waits on Helium/Hydrogen/Flash first.
// Fallback only goes down the chain from the pick. Paid models are
// never in the allowlist, so a client can never select one.
export function resolveModelPreference(value) {
  const id = String(value || '').trim();
  return FREE_MODELS.includes(id) ? id : null;
}
export function modelOrder(preferModel) {
  const i = FREE_MODELS.indexOf(preferModel);
  return i >= 0 ? FREE_MODELS.slice(i) : [...FREE_MODELS];
}
// Stage routing: reading is cheap, judgement is not. Inventory and
// blind brief start on Flash-Lite and fall back UP the chain only if
// it is busy; synthesis, critique and repair start on Helium and fall
// back down. A picked model stays a ceiling for every stage: no
// stage may use a model better than the pick, so picking Flash-Lite
// means every stage is Flash-Lite only, picking Flash caps reading
// fallback at Flash. Paid models are never in the allowlist.
const STAGE_START = {
  inventory: 'gemini-3.5-flash-lite',
  brief: 'gemini-3.5-flash-lite',
  synthesis: 'gemini-helium',
  critique: 'gemini-helium',
  repair: 'gemini-helium',
  question: 'gemini-helium',
};
export function stageModelOrder(stageKind, preferModel, startModel = null) {
  const start = startModel && FREE_MODELS.includes(startModel)
    ? startModel : (STAGE_START[stageKind] || 'gemini-helium');
  const startIdx = FREE_MODELS.indexOf(start);
  // Reading stages fall back up (lite, flash, hydrogen, helium);
  // judgement stages fall back down (helium, hydrogen, flash, lite).
  const idx = (stageKind === 'inventory' || stageKind === 'brief')
    ? FREE_MODELS.map((_, i) => i).filter((i) => i <= startIdx).reverse()
    : FREE_MODELS.map((_, i) => i).filter((i) => i >= startIdx);
  const ceilingIdx = FREE_MODELS.indexOf(preferModel);
  return idx.filter((i) => ceilingIdx < 0 || i >= ceilingIdx)
    .map((i) => FREE_MODELS[i]);
}
// Busy backoff: 429/503 means Google capacity, hammering the next
// model immediately makes it worse. Wait, doubling each switch,
// before trying the next model. No cap on the model attempt itself;
// this only spaces attempts out. Shape/parse errors never wait.
export const BUSY_BACKOFF_BASE_MS = 2000;
export function busyBackoffMs(switchIndex, baseMs = BUSY_BACKOFF_BASE_MS) {
  return Math.min(16000, baseMs * 2 ** Math.max(0, switchIndex));
}
export function isBusyError(err) {
  const code = Number(err?.status) || 0;
  return code === 429 || code === 503;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Pocket stagger: inventory starts first, blind brief starts a beat
// later so both pockets do not hit the same free quota in the same
// instant. They still overlap; wall time stays the slower pocket.
export const POCKET_STAGGER_MS = 1500;
// Why a model attempt failed, in plain words for the thinking line.
// Busy, timeout, shape and parse are different problems with different
// owners (Google capacity vs our budget vs our schema vs model output),
// so they must never be collapsed into one vague retry label.
export function stageFailureReason(err, prevModelLabel) {
  const who = prevModelLabel || 'Previous model';
  const triedMs = err?.elapsedMs ?? err?.timeoutMs;
  const tried = Number.isFinite(triedMs) ? ` after ${Math.max(1, Math.round(triedMs / 1000))}s` : '';
  if (err?.shape) return { kind: 'shape', detail: `${who} reply shape invalid${tried}, next model only` };
  if (err?.parse) return { kind: 'parse', detail: `${who} reply was not valid JSON${tried}, next model only` };
  const code = Number(err?.status) || 0;
  const upstreamTimeout = err?.timeout || (code === 504 && /DEADLINE|timed? ?out/i.test(String(err?.raw || '')));
  if (upstreamTimeout) return { kind: 'timeout', detail: `${who} timed out upstream${tried}, next model only` };
  if (code === 503) return { kind: 'busy', detail: `${who} busy (503)${tried}, next model only` };
  if (code === 429) return { kind: 'busy', detail: `${who} quota busy (429)${tried}, next model only` };
  if (code === 504) return { kind: 'network', detail: `${who} network error${tried}, next model only` };
  if (code >= 500) return { kind: 'upstream', detail: `${who} upstream error (${code})${tried}, next model only` };
  if (code) return { kind: 'error', detail: `${who} error (${code})${tried}, next model only` };
  return { kind: 'error', detail: `${who} failed${tried}, next model only` };
}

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
const JOE_THINKING = `${THINKING_METHOD}\n[core rules]\n${PROMPT_BLOCKS.core}`;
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
  if (ctx?.scope === 'Mobile' || ctx?.scope === 'Tablet') extras.push(MOBILE_REPAIR_EXTRA);
  if (ctx?.hasForm) extras.push(FORM_REPAIR_EXTRA);
  return `${REPAIR_BASE}\n${assemblePromptBlocks(ctx)}${extras.length ? '\n' + extras.join('\n') : ''}${promotedPromptBlock(promotedLessons)}`;
}
export function assembleRescorePrompt(ctx) {
  const criticals = gatesForContext(ctx)
    .map((id) => RESCORE_CRITICALS[id]).filter(Boolean);
  return `${RESCORE_BASE}\nCritical issues for this screen type: ${criticals.join('; ')}.\n${assemblePromptBlocks(ctx)}`;
}

const VERDICT_SHAPE = `Return JSON only, no markdown fences, exact shape:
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
FAIL means a real user would hesitate, misread or fail. PASS means one clear action, readable, no competing focal points. ESCALATE means intent is genuinely unclear and a person must decide. Proof values must come from what you can see or the measured facts given, never invented numbers. Plain human copy, no slop, no aphorisms.`;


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
{"is_dashboard":true,"brand":"","industry":"sales operations","scope":"Desktop","inventory":{"app":"","layout":"header, KPI row, chart grid","palette":{"bg":"#hex","surface":"#hex","text":"#hex","muted":"#hex","accent":"#hex"},"charts":3,"tables":1,"regions":[{"name":"KPI row","purpose":"headline metrics","items":["Quarterly Rev Growth -94.34% CRITICAL"]}],"unread":["scatter labels"]}}
Cover Left panel, header, each bento section. Every metric value, table column and row value, filter option, primary action. charts/tables = exact counts. Blurred/cropped goes in unread, never guessed. Inferred purpose labelled inferred.`;
export const BLINDED_BRIEF_SHAPE = `You write a product brief blind. You have NOT seen any UI, screen, copy or layout, and must not invent any. From industry/brand/category alone return JSON only:
{"user":"who uses this in their job","job":"what they are trying to get done","biggest_interest":"what they care about most","current_step":"where they are in the business operation when they open this","desired_next_step":"what they want to do next after getting what they need","likely_interactions":["what they would click, filter, drill into, write or send"],"business_goal":"what the business gains when this works",
"confidence":{"user":"high|medium|low","job":"high|medium|low","biggest_interest":"high|medium|low","current_step":"high|medium|low","desired_next_step":"high|medium|low","business_goal":"high|medium|low"},
"questions":["one question for a human for each low-confidence claim"]}
Confidence is per claim, honest: low when industry/brand alone cannot support it. Low confidence on user, job or desired_next_step means escalate with the question, do not build a verdict on a guess. Plain human language, concrete, no UI words like card, sidebar, chart or button.`;
export const SYNTHESIS_SHAPE = `You synthesise DATA (screen inventory) with CONTEXT (blinded product brief) and judge the submitted screen. Work in order: ideal outcome first, then predicted gaze journey and score from that journey, then keep/fix derived only from the gaze and score you just decided, never before it. Return the verdict JSON shape given plus:
"dissection":{
"brief":{same fields as brief input},
"ideal_outcome":{"status_quo":"problematic situation in one or two plain sentences","happy":"happy situation the user reaches","journey":"concrete path from opening to action"},
"gaze":{"predicted":true,"landing":"PREDICTED, not measured: where eye likely lands first: largest item/text and highest contrast/brightness, F-shape path","journey":[{"point":"what is read at this moment","alertness":"high|medium|low and why","effect":"decision, doubt or trigger from user background, or minimal effect"}],
"objective_action":"solid action user takes at end, or none","time_spent":"estimated time to reach it","subjective":{"energy":"low|medium|high","mood":"plain word","satisfaction":"low|medium|high","willingness":"low|medium|high","clarity":"low|medium|high"},
"alignment":"how far end result is from desired result"},
"score":{"total":0,"breakdown":[{"part":"first landing|decision clarity|data honesty|action path|mental load","points":0,"max":20,"why":"objective cause"}]},
"keep":["objective element that holds the score up, with why"],
"fix":[{"element":"exact element","cause":"why it drags score down","change":"specific change"}],
"human_input":"empty, or where professional human input is needed"}
Score total is sum of breakdown, 0-100, earned from predicted gaze journey alignment, not decoration. The five breakdown parts are the fixed rubric: the repair is rescored on exactly these parts under the same model standard, and only the before/after difference means anything. Gaze, alertness, time and subjective states are predictions, label them as such, never as measurements. If brief confidence is low on user, job or desired_next_step, decision is ESCALATE and focal is the question a human must answer. Keep elements stay in repair. Fix gaps only. Inventory may be empty object here; the stage inventory is canonical and kept for repair. Scope: desktop supplied, desktop only; mobile supplied, mobile only.`;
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
Interaction affordance, mandatory: filters, drilldown and selection show their state: one option selected (aria-selected or aria-pressed true, visibly filled), hover and focus-visible styles in CSS, drilldown rows visibly selectable. There are no scripts, so never fake a working filter: do not claim results updated or filtered; the preview shell labels controls as states only.
Palette contract, mandatory, code contrast-checks your repair and rejects unreadable text: declare :root tokens --bg --surface --text --secondary --muted --accent --danger as hex, use only those tokens for colour, body color from --text and background from --bg. Every heading, number, label, link and list item inherits --text or sets an explicit token, never browser default black or blue. Dark --bg or --surface means --text #ffffff or #f5f5f7 and --muted #c7c7cc or lighter. Headings and numbers at least 7:1, body and secondary at least 4.5:1 against the surface behind them. Avoid gradients and translucent surfaces behind text. Button proportion: a full-width primary button on mobile is 56px tall, radius 20px, label 17px weight 500, never a thin strip; any other primary button is at least 48px tall on mobile. Nested corner radius is concentric, outer radius equals inner radius plus the gap, and the inner element keeps its own proportion first.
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
const WORKBENCH_REPAIR_EXTRA = `Workbench builder mechanics: No paragraph over 12 words inside the dashboard. The brief carries a completeness checklist; every item appears or is marked unread/human-input. Chart-first: preserve original chart and table count, inline SVG or CSS bars with direct labels. Three text roles only: --text ink, --secondary, --muted. Tabular numerals: font-variant-numeric:tabular-nums; never invent thresholds, status words, baselines, rankings or health labels the inventory does not state.`;
const MOBILE_REPAIR_EXTRA = `Mobile builder mechanics: body 17px, meta and caption 16px weight 500, labels/buttons/nav 16px, tap targets at least 44px, full-width primary 56px tall radius 20 label 17 weight 500, no dvh, freeze heights in px.`;
const FORM_REPAIR_EXTRA = `Form builder mechanics: visible label always, placeholder is example only, error next to field with aria-describedby and aria-invalid, focus visible, one primary submit, inputs 44px tall radius 14px, mobile input font at least 16px.`;
// Back-compat export: every block, for tests and inspection. Runtime
// repair uses assembleRepairPrompt(ctx) with only applicable blocks.
const REPAIR_SHAPE = assembleRepairPrompt(
  { scope: 'Mobile', isDashboard: true, hasForm: true, hasMotion: true, hasInventory: true });

function jsonError(status, message) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function isRateLimited(ip) {
  const now = Date.now();
  const fresh = (rateBuckets.get(ip) || []).filter((ts) => now - ts < RATE_WINDOW_MS);
  if (fresh.length >= RATE_MAX_REQUESTS) {
    rateBuckets.set(ip, fresh);
    return true;
  }
  fresh.push(now);
  rateBuckets.set(ip, fresh);
  if (rateBuckets.size > 500) {
    for (const [key, list] of rateBuckets.entries()) {
      if (!list.length || now - list[list.length - 1] > RATE_WINDOW_MS) rateBuckets.delete(key);
    }
  }
  return false;
}

// Dirty shadow detector: a single layer doing all the work with a big
// blur and strong opacity reads as a grey halo on all four sides.
// Layered tokens (hairline, contact, penumbra, ambient) and var()
// references pass. Supporting evidence only, the LLM still judges.
function countDirtyShadows(text) {
  let dirty = 0;
  for (const match of text.matchAll(/box-shadow\s*:\s*([^;}]+)/gi)) {
    const value = match[1].trim().toLowerCase();
    if (value === 'none' || value.includes('var(')) continue;
    let depth = 0; let layers = 1;
    for (const ch of value) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;
      else if (ch === ',' && depth === 0) layers++;
    }
    if (layers > 1) continue;
    const lengths = [...value.matchAll(/(-?\d+(?:\.\d+)?)px/g)].map((m) => Number(m[1]));
    const blur = lengths[2] || 0;
    const alphaMatch = value.match(/(?:rgba|hsla)\([^)]*[,/]\s*(0?\.\d+|1(?:\.0+)?)\s*\)/);
    const alpha = alphaMatch ? Number(alphaMatch[1]) : 1;
    if ((blur >= 16 && alpha >= 0.1) || alpha >= 0.16) dirty++;
  }
  return dirty;
}

export function scanCode(text) {
  const count = (re) => (text.match(re) || []).length;
  return {
    lines: text.split('\n').length,
    buttons: count(/<button|role=["']button|onClick/g),
    inline_styles: count(/style\s*=/g),
    tiny_fonts: count(/font-size\s*:\s*(?:[0-9]|1[01])px/g),
    shadows: count(/box-shadow|shadow-/g),
    dirty_shadows: countDirtyShadows(text),
    dvh: count(/dvh\b/g),
  };
}

export { JOE_THINKING, REPAIR_SHAPE };

// generateContent, not Interactions: image input over Interactions hung
// past 280s in live testing; inlineData here is the route the local
// image-referee already proves. responseMimeType forces JSON verdicts.
async function callGemini(apiKey, model, parts, systemInstruction, maxOutputTokens = 6144) {
  const startedAt = Date.now();
  let response;
  try {
    response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        // No signal, no artificial cap: wait for Gemini to return
        // or error. User stop aborts the client request instead.
        body: JSON.stringify({
          contents: [{ parts }],
          systemInstruction: { parts: [{ text: systemInstruction }] },
          generationConfig: { responseMimeType: 'application/json', maxOutputTokens },
        }),
      }
    );
  } catch (err) {
    throw { status: 504, elapsedMs: Date.now() - startedAt, raw: String(err?.name || err) };
  }
  const raw = await response.text();
  if (!response.ok) throw { status: response.status, elapsedMs: Date.now() - startedAt, raw: raw.slice(0, 400) };
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw { status: 502, elapsedMs: Date.now() - startedAt, raw: 'unparseable Gemini response' };
  }
  const outParts = data?.candidates?.[0]?.content?.parts || [];
  return outParts.map((part) => part.text || '').join('').trim();
}

// fix_html is model output rendered in a sandboxed iframe client-side;
// strip anything executable or external here too, defence in depth.
function sanitizeFixHtml(html) {
  let out = String(html || '')
    .replace(/<script[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<\/?(?:iframe|object|embed|link|base|form)\b[^>]*>/gi, '')
    .replace(/<meta[^>]+http-equiv\s*=\s*["']?refresh[^>]*>/gi, '')
    .replace(/\son\w+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(?:href|src|action|formaction)\s*=\s*(?:"\s*(?:javascript:|data:text\/html|https?:|\/\/)[^"]*"|'\s*(?:javascript:|data:text\/html|https?:|\/\/)[^']*')/gi, '')
    .replace(/@import[^;]+;/gi, '')
    .replace(/url\s*\(\s*["']?\s*(?:https?:|\/\/)[^)]*\)/gi, 'none');
  if (out && !/<!doctype|<html[\s>]/i.test(out)) {
    out = '<!doctype html><html><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<style>body{margin:0;font-family:"Plus Jakarta Sans",system-ui,-apple-system,sans-serif}button,input,textarea,select{font:inherit}</style></head><body>' +
      out + '</body></html>';
  }
  return out.slice(0, 20000);
}

// ---- Repair self-check gate -------------------------------------------
// The After preview must never repeat the failure the critique named.
// Deterministic contrast check over the fix HTML CSS: resolve :root
// tokens, pair text colours with the backgrounds behind them, and
// reject invisible pairs. This is evidence, not taste: the LLM still
// judges, code only refuses unreadable repairs.
const NAMED_COLORS = {
  black: '#000000', white: '#ffffff', red: '#ff0000', blue: '#0000ff',
  green: '#008000', gray: '#808080', grey: '#808080', silver: '#c0c0c0',
  purple: '#800080', orange: '#ffa500', yellow: '#ffff00', pink: '#ffc0cb',
  transparent: null, inherit: null, currentcolor: null, none: null,
};

function parseColorA(value, vars) {
  let v = String(value || '').trim().toLowerCase();
  const varMatch = v.match(/var\(\s*(--[\w-]+)\s*(?:,\s*([^)]+))?\)/);
  if (varMatch) v = (vars[varMatch[1]] || varMatch[2] || '').trim().toLowerCase();
  if (v in NAMED_COLORS) v = NAMED_COLORS[v] || '';
  let m = v.match(/#([0-9a-f]{3,8})\b/);
  if (m) {
    let hex = m[1];
    if (hex.length === 3 || hex.length === 4) {
      const alpha = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1;
      hex = [...hex.slice(0, 3)].map((c) => c + c).join('');
      return [...[0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)), alpha];
    }
    if (hex.length >= 6) {
      const alpha = hex.length >= 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
      return [...[0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)), alpha];
    }
  }
  m = v.match(/rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)(?:\s*[,/]\s*([\d.]+)%?)?/);
  if (m) {
    let alpha = m[4] === undefined ? 1 : Number(m[4]);
    if (alpha > 1) alpha /= 100;
    return [Number(m[1]), Number(m[2]), Number(m[3]), Math.min(1, alpha)];
  }
  return null;
}

function parseColor(value, vars) {
  const c = parseColorA(value, vars);
  return c ? c.slice(0, 3) : null;
}

// Translucent colour over an opaque backdrop.
function composite([r, g, b, a], backdrop) {
  if (a >= 1) return [r, g, b];
  return [r, g, b].map((c, i) => Math.round(c * a + backdrop[i] * (1 - a)));
}

// Every colour stop in a background value: gradients are checked at
// their worst stop, translucent stops composited over the page.
function backgroundStops(value, vars, pageBg) {
  const raw = String(value || '');
  const stops = [];
  for (const m of raw.matchAll(/#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|var\(\s*--[\w-]+[^)]*\)/gi)) {
    const c = parseColorA(m[0], vars);
    if (c) stops.push(composite(c, pageBg || [255, 255, 255]));
  }
  if (!stops.length) {
    const c = parseColorA(raw, vars);
    if (c) stops.push(composite(c, pageBg || [255, 255, 255]));
  }
  return stops;
}

function luminance([r, g, b]) {
  const f = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const rgbHex = ([r, g, b]) =>
  '#' + [r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('');

function checkFixContrast(html) {
  const failures = [];
  const pairs = [];
  if (!html) return { ok: true, failures, pairs };
  const css = [...String(html).matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)]
    .map((m) => m[1]).join('\n');
  const vars = {};
  for (const m of css.matchAll(/(--[\w-]+)\s*:\s*([^;}]+)/g)) vars[m[1]] = m[2].trim();

  const rules = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = m[1].trim().split(',').map((s) => s.trim()).filter(Boolean);
    const decls = {};
    for (const d of m[2].split(';')) {
      const i = d.indexOf(':');
      if (i > 0) decls[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).trim();
    }
    rules.push({ selector, decls });
  }
  // Inline styles count as their own rules.
  for (const m of String(html).matchAll(/\sstyle\s*=\s*"([^"]*)"/gi)) {
    const decls = {};
    for (const d of m[1].split(';')) {
      const i = d.indexOf(':');
      if (i > 0) decls[d.slice(0, i).trim().toLowerCase()] = d.slice(i + 1).trim();
    }
    rules.push({ selector: ['[inline]'], decls });
  }

  const isPageSelector = (s) =>
    /^(html|body|:root|\*|main|\.app|\.container|\.wrap|\.layout|\.screen|\.dashboard)$/i.test(s);

  // Page background first: translucent surfaces composite over it.
  let pageBg = null;
  for (const rule of rules) {
    if (!rule.selector.some(isPageSelector)) continue;
    const stops = backgroundStops(rule.decls['background-color'] || rule.decls.background, vars, [255,255,255]);
    if (stops.length) { pageBg = stops[0]; break; }
  }
  if (!pageBg) pageBg = [255, 255, 255];

  let bodyText = null;
  const backgrounds = []; // {sel, stops, hasColor}
  const textColors = [];  // {sel, fg, ownStops}
  for (const rule of rules) {
    const stops = backgroundStops(rule.decls['background-color'] || rule.decls.background, vars, pageBg);
    const fgA = parseColorA(rule.decls.color, vars);
    const fg = fgA ? composite(fgA, pageBg) : null;
    for (const sel of rule.selector) {
      if (stops.length) backgrounds.push({ sel, stops, hasColor: Boolean(fg) });
      if (fg) {
        textColors.push({ sel, fg, ownStops: stops });
        if (/^(body|html|\*|:root)$/i.test(sel)) bodyText = fg;
      }
    }
  }
  // Text with no explicit colour inherits body colour, else browser black.
  const defaultText = bodyText || [0, 0, 0];
  const worstStop = (fg, stops) =>
    stops.reduce((worst, bg) => contrastRatio(fg, bg) < contrastRatio(fg, worst) ? bg : worst, stops[0]);
  const darkSurfaces = backgrounds.filter(({ stops }) => stops.some((bg) => luminance(bg) < 0.18));
  // A dark surface that sets its own text colour, or whose descendants
  // do, is covered: inherited default text never lands on it. Pairing
  // default text against it anyway was the false-fail source.
  const covered = ({ sel, hasColor }) => hasColor ||
    textColors.some(({ sel: t }) => t === sel || t.startsWith(sel + ' ') || t.startsWith(sel + '>'));

  const record = (label, fg, stops, min) => {
    const bg = worstStop(fg, Array.isArray(stops) ? stops : [stops]);
    const ratio = contrastRatio(fg, bg);
    pairs.push({ label, fg: rgbHex(fg), bg: rgbHex(bg), ratio: Math.round(ratio * 100) / 100 });
    if (ratio < min) {
      failures.push(`${label}: text ${rgbHex(fg)} on background ${rgbHex(bg)} is ${ratio.toFixed(2)}:1, needs ${min}:1`);
    }
  };

  record('default text on page background', defaultText, [pageBg], 4.5);
  for (const surface of darkSurfaces) {
    if (surface.stops.includes(pageBg) || covered(surface)) continue;
    record(`inherited text on ${surface.sel}`, defaultText, surface.stops, 4.5);
  }
  for (const { sel, fg, ownStops } of textColors) {
    if (/^(body|html|\*|:root)$/i.test(sel)) continue;
    if (ownStops.length) {
      record(sel, fg, ownStops, 4.5);
    } else if (contrastRatio(fg, pageBg) < 4.5 &&
               !backgrounds.some(({ stops }) => stops.some((bg) => contrastRatio(fg, bg) >= 4.5))) {
      record(sel, fg, [pageBg], 4.5);
    }
  }
  // Unstyled links render browser blue, invisible on dark surfaces.
  if (/<a[\s>]/i.test(html) && darkSurfaces.length &&
      !textColors.some(({ sel }) => /(^|[\s>+~])a($|[\s.:#\[])/i.test(sel))) {
    record('unstyled link', [0, 0, 238], darkSurfaces[0].stops, 4.5);
  }
  return { ok: failures.length === 0, failures: [...new Set(failures)].slice(0, 6), pairs };
}

function inferScope(message, image, codeText) {
  const m = String(message || '').toLowerCase();
  if (/\b(responsive|mobile and desktop|all screens|every screen)\b/.test(m)) return 'Unknown';
  if (image && image.width && image.height) {
    const ratio = image.width / image.height;
    if (ratio >= 1.15) return 'Desktop';
    if (ratio <= 0.68) return 'Mobile';
    return 'Tablet';
  }
  if (codeText) {
    const mobileMq = /@media[^}]*max-width\s*:\s*(?:[0-9]{3})px/.test(codeText);
    const desktopMq = /@media[^}]*min-width\s*:\s*(?:[0-9]{3,4})px/.test(codeText);
    const sidebar = /sidebar|side-nav|sidenav/i.test(codeText);
    if (sidebar && !mobileMq) return 'Desktop';
    if (mobileMq && !desktopMq && !sidebar) return 'Mobile';
    if (mobileMq && desktopMq) return 'Unknown';
  }
  return 'Unknown';
}

function sanitizeInventory(inv) {
  if (!inv || typeof inv !== 'object') return null;
  const str = (x, n) => String(x || '').slice(0, n);
  const palette = {};
  if (inv.palette && typeof inv.palette === 'object') {
    for (const k of ['bg','surface','text','muted','accent']) {
      if (/^#[0-9a-f]{3,8}$/i.test(String(inv.palette[k] || ''))) palette[k] = String(inv.palette[k]);
    }
  }
  const regions = Array.isArray(inv.regions) ? inv.regions.slice(0, 16).map((r) => ({
    name: str(r?.name, 60), purpose: str(r?.purpose, 240),
    items: Array.isArray(r?.items) ? r.items.slice(0, 20).map((i) => str(i, 200)) : [],
  })).filter((r) => r.name || r.items.length) : [];
  const unread = Array.isArray(inv.unread)
    ? inv.unread.slice(0, 20).map((u) => str(u, 200)).filter(Boolean) : [];
  const count = (x) => Number.isFinite(Number(x)) && x !== null && x !== ''
    ? Math.max(0, Math.min(40, Math.round(Number(x)))) : null;
  return { app: str(inv.app, 80), layout: str(inv.layout, 300), palette, regions, unread,
    charts: count(inv.charts), tables: count(inv.tables) };
}


// ---- Viewport fidelity + deterministic repair gate --------------------
// Submitted W/H/aspect travel with the verdict so repair, retry and
// preview all use the same frame: desktop 1440 wide at the submitted
// ratio (1440x900 default), mobile 390x844. The gate below is evidence
// code, not taste: wrong frame, report copy, missing inventory data,
// dead filter/primary and chart-replaced-by-prose are criticals that
// block a dissection pass and are fed back into the next rebuild.
export function repairViewport(scope, submittedWidth, submittedHeight) {
  const sw = Math.round(Number(submittedWidth) || 0);
  const sh = Math.round(Number(submittedHeight) || 0);
  const valid = sw >= 200 && sh >= 200 && sw <= 12000 && sh <= 12000
    && sw / sh >= 0.2 && sw / sh <= 5;
  const submittedAspect = valid ? Math.round((sw / sh) * 1000) / 1000 : null;
  let frameScope = ['Desktop','Mobile','Tablet'].includes(scope) ? scope
    : valid ? (sw / sh >= 1.15 ? 'Desktop' : sw / sh <= 0.68 ? 'Mobile' : 'Tablet')
    : 'Desktop';
  let width, height;
  if (frameScope === 'Mobile') { width = 390; height = 844; }
  else if (frameScope === 'Tablet') {
    if (valid && sw < sh) { width = 768; height = Math.max(900, Math.min(1180, Math.round(768 * sh / sw))); }
    else { width = 1024; height = valid ? Math.max(640, Math.min(900, Math.round(1024 * sh / sw))) : 768; }
  } else {
    width = 1440;
    height = valid ? Math.max(640, Math.min(1080, Math.round(1440 * sh / sw))) : 900;
  }
  return { scope: frameScope, width, height,
    aspect: Math.round((width / height) * 1000) / 1000,
    submitted_width: valid ? sw : null, submitted_height: valid ? sh : null,
    submitted_aspect: submittedAspect };
}
export function sanitizeViewport(v, scope) {
  if (v && typeof v === 'object') {
    const w = Math.round(Number(v.width) || 0), h = Math.round(Number(v.height) || 0);
    if (w >= 300 && w <= 2000 && h >= 400 && h <= 1600) {
      return { scope: ['Desktop','Mobile','Tablet'].includes(v.scope) ? v.scope : (scope || 'Desktop'),
        width: w, height: h, aspect: Math.round((w / h) * 1000) / 1000,
        submitted_width: Math.round(Number(v.submitted_width) || 0) || null,
        submitted_height: Math.round(Number(v.submitted_height) || 0) || null,
        submitted_aspect: Number(v.submitted_aspect) || null };
    }
    return repairViewport(scope || v.scope, v.submitted_width, v.submitted_height);
  }
  return repairViewport(scope, 0, 0);
}

const normText = (x) => String(x || '')
  .replace(/[−–—]/g, '-').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<')
  .replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#0?39;|&apos;/gi, "'")
  .replace(/&nbsp;/gi, ' ').toLowerCase();
function visibleText(html) {
  return normText(String(html || '')
    .replace(/<style[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}
const STOPWORDS = new Set(['the','and','for','with','from','this','that','per','all','are','was','were','has','have']);
function itemPresent(item, text, tokens) {
  const norm = normText(item).replace(/\s+/g, ' ').trim();
  if (!norm) return true;
  if (text.includes(norm)) return true;
  const nums = norm.match(/-?\d[\d,.]*%?/g) || [];
  const words = (norm.match(/[a-z][a-z-]{2,}/g) || []).filter((w) => !STOPWORDS.has(w));
  const numOk = nums.every((n) => tokens.has(n) || tokens.has(n.replace(/%$/, '')) || text.includes(n));
  if (!words.length) return numOk;
  const hit = words.filter((w) => tokens.has(w) || text.includes(w)).length;
  return numOk && hit >= Math.ceil(words.length / 2);
}
const GENERIC_REGIONS = /^(header|footer|sidebar|left panel|right panel|main|main column|kpi row|metric cards?|metrics?|nav|navigation|top bar|toolbar|content|body|alert banner|banner)$/i;
export function inventoryChecklist(inventory) {
  const inv = inventory || {};
  const lines = [];
  for (const r of inv.regions || []) {
    lines.push(`[${r.name || 'Section'}] ${(r.items || []).join(' | ')}`);
  }
  if ((inv.unread || []).length)
    lines.push(`Unread, placeholder labelled unread/human-input only, never invent: ${inv.unread.join(' | ')}`);
  if (inv.charts != null) lines.push(`Charts to preserve as charts: ${inv.charts}`);
  if (inv.tables != null) lines.push(`Tables to preserve as tables, all columns: ${inv.tables}`);
  return lines;
}
// ---- Grid and alignment gate (Joe rule 25) ------------------------
// Deterministic, evidence only: layout spacing is a multiple of 4,
// alignment columns hold, no stray translate. Optical text padding
// is whitelisted (padding-block formula values, button inline 14/18);
// the exemption never covers margin or gap. Bento gap 14 is a
// portfolio-only exception, allowed only on bento/portfolio selectors.
const OPTICAL_PADDING = new Set([5, 6, 9, 10, 13, 14, 18]);
export function checkGridAlignment(html) {
  const criticals = [];
  const src = String(html || '');
  const css = [...src.matchAll(/<style[^>]*>([\s\S]*?)<\/style\s*>/gi)].map((m) => m[1]).join('\n')
    + '\n' + [...src.matchAll(/style\s*=\s*"([^"]*)"/gi)].map((m) => `.inline{${m[1]}}`).join('\n');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .map((m) => ({ sel: m[1].trim().slice(-80), body: m[2] }));
  const offGrid = [];
  const cardPaddings = new Set();
  for (const { sel, body } of rules) {
    const bento = /bento|portfolio/i.test(sel);
    for (const d of body.matchAll(/(margin(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?|padding(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?|row-gap|column-gap|gap)\s*:\s*([^;}]+)/gi)) {
      const prop = d[1].toLowerCase();
      const vals = [...d[2].matchAll(/(-?\d+(?:\.\d+)?)px/g)].map((v) => Number(v[1]));
      for (const v of vals) {
        if (v === 0 || v % 4 === 0) continue;
        if (prop.startsWith('padding') && OPTICAL_PADDING.has(Math.abs(v))) continue;
        if ((prop === 'gap' || prop.endsWith('-gap')) && (v === 2 || v === 6)) continue;
        if (bento && v === 14) continue;
        offGrid.push(`${sel} ${prop}:${v}px`);
      }
      if (prop === 'padding' && /(^|[\s.#])(card|stat|panel)\b/i.test(sel) && !/card-body|panel-body/i.test(sel))
        cardPaddings.add(d[2].trim().replace(/\s+/g, ' '));
      if ((prop === 'gap' || prop === 'column-gap') && /icon|svg/i.test(sel)
          && vals.length && vals[vals.length - 1] !== 8)
        criticals.push(`Grid alignment: icon gap ${vals[vals.length - 1]}px on "${sel}", fixed 8px gap to label, icons in one fixed-width column.`);
    }
    for (const d of body.matchAll(/transform\s*:\s*([^;}]+)/gi)) {
      if (/:hover|:active|@keyframes|animation/i.test(sel)) continue;
      for (const v of d[1].matchAll(/translate[XY]?\(\s*(-?\d+(?:\.\d+)?)px/g)) {
        if (Number(v[1]) % 4 !== 0)
          criticals.push(`Grid alignment: stray translate ${v[1]}px on "${sel}" pushes it off its column line. Transform is press, reveal and drag only, never layout correction.`);
      }
    }
  }
  if (offGrid.length)
    criticals.push(`Grid spacing: off-grid layout spacing ${[...new Set(offGrid)].slice(0, 6).join('; ')}. Margin and gap are multiples of 4 (bands control 4-12, related 2-8, groups 12-24, sections 32-64); only optical text padding is exempt, bento gap 14 is portfolio only.`);
  if (cardPaddings.size > 1)
    criticals.push(`Grid alignment: sibling cards/panels use ${cardPaddings.size} different paddings (${[...cardPaddings].slice(0, 4).join(' vs ')}). Same type, same size: one padding, one height.`);
  if (/<table\b/i.test(src) && !/text-align\s*:\s*(right|end)/i.test(css)
      && !/align\s*=\s*["']right["']/i.test(src))
    criticals.push('Grid alignment: table numbers have no right-aligned column. Numbers right-align in one tabular column, labels on one line.');
  return [...new Set(criticals)].slice(0, 4);
}

// Gate registry: each deterministic check has an id, the registry
// rules it enforces, an appliesWhen trigger over the classified
// context, and a run function. Dashboard gates fire only when
// inventory classified the screen as a dashboard; mobile gates only
// on mobile/tablet. Contrast runs separately in buildRepair because
// it returns pairs, but it is registered here too.
function gateContext(verdict, ctx) {
  if (ctx) return ctx;
  const inv = verdict?.inventory || {};
  return classifyScreenContext({
    scope: verdict?.scope || 'Unknown', inventory: inv,
    isDashboard: verdict?.dissection ? true
      : (inv.charts > 0 || inv.tables > 0) ? true : null,
    dissection: verdict?.dissection || null,
    hasImage: true,
  });
}
export const GATE_REGISTRY = [
  { id: 'frame', rules: [2, 15], run: ({ src, verdict }) => {
    const vp = sanitizeViewport(verdict?.viewport, verdict?.scope);
    const declared = src.match(/data-viewport\s*=\s*["'](\d{3,4})x(\d{3,4})["']/i);
    if (!declared) return [`Wrong aspect risk: repair frame not declared. Root must declare data-viewport="${vp.width}x${vp.height}" (submitted ${vp.submitted_width || 'unknown'}x${vp.submitted_height || 'unknown'}, aspect ${vp.submitted_aspect || vp.aspect}).`];
    if (Number(declared[1]) !== vp.width || Number(declared[2]) !== vp.height)
      return [`Wrong aspect: repair frame ${declared[1]}x${declared[2]} does not match submitted frame ${vp.width}x${vp.height} (aspect ${vp.aspect}).`];
    return [];
  } },
  { id: 'report-copy', rules: [10, 16], run: ({ src, text }) => {
    const out = [];
    for (const m of src.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
      const words = visibleText(m[1]).split(' ').filter(Boolean);
      if (words.length > 12) {
        out.push(`Report copy: paragraph over 12 words inside dashboard ("${words.slice(0, 8).join(' ')}..."). Copy budget is labels, KPI label/value/delta, chart labels, one short alert line.`);
        break;
      }
    }
    const reportPhrase = text.match(/\b(this shows|this indicates|data suggests|in summary|key insight|overall performance|verdict:|recommendation:|analysis:|validation shows|it is clear that|in conclusion)\b/);
    if (reportPhrase)
      out.push(`Report copy: analysis sentence "${reportPhrase[1]}" as dashboard body copy. Show the decision by ranking, size, position and state.`);
    return out;
  } },
  { id: 'invented-status', rules: [23], run: ({ text, inv }) => {
    const invText = normText(JSON.stringify(inv));
    for (const w of ['healthy','critical','watch','on track','off track','needs attention','at risk','slipping','strong','weak']) {
      if (new RegExp('\\b' + w.replace(' ', '\\s+') + '\\b').test(text) && !invText.includes(w))
        return [`Invented status: "${w}" appears in the repair but no inventory item states it. Status repeats the source only; unknown baselines are human-input, never invented.`];
    }
    return [];
  } },
  { id: 'workbench-weights', rules: [19], run: ({ src }) => {
    const weights = [...src.matchAll(/font-weight\s*:\s*(600|700|800|bold)\b/gi)].map((m) => m[1].toLowerCase());
    const heavy = weights.filter((w) => w !== '600').length;
    const six = weights.filter((w) => w === '600').length;
    if (heavy > 0)
      return [`Workbench weight: ${heavy} declaration(s) at 700/800/bold in a dashboard. Workbench is 400/500, 600 for one main figure only.`];
    if (six > 1)
      return [`Workbench weight: weight 600 declared ${six} times. Workbench is 400/500 with 600 reserved for exactly one main figure.`];
    return [];
  } },
  { id: 'completeness', rules: [17], run: ({ text, tokens, inv }) => {
    const out = [];
    const unreadNorm = (inv.unread || []).map((u) => normText(u));
    const missing = [];
    for (const region of inv.regions || []) {
      const items = (region.items || []).filter((i) =>
        !/unread/i.test(i) && !unreadNorm.some((u) => u && normText(i).includes(u.slice(0, 24))));
      const presentItems = items.filter((i) => itemPresent(i, text, tokens));
      for (const i of items) if (!itemPresent(i, text, tokens)) missing.push(`${region.name}: ${i}`);
      if (items.length && presentItems.length === 0)
        out.push(`Missing section: "${region.name}" and all its data are absent from the repair.`);
      else if (region.name && !GENERIC_REGIONS.test(region.name.trim())
          && !itemPresent(region.name, text, tokens)
          && presentItems.length < Math.ceil(items.length / 2))
        out.push(`Missing section: "${region.name}" is absent from the repair.`);
    }
    if (missing.length)
      out.push(`Missing data: ${missing.slice(0, 8).join('; ')}${missing.length > 8 ? ` and ${missing.length - 8} more` : ''}. Every inventory metric, table column and value must appear or be marked unread/human-input.`);
    return out;
  } },
  { id: 'chart-table', rules: [17], run: ({ src, inv }) => {
    const out = [];
    const regionNames = (inv.regions || []).map((r) => r.name || '');
    const expectedCharts = inv.charts != null ? inv.charts
      : regionNames.filter((n) => /chart|graph|trend|donut|scatter|histogram/i.test(n)).length;
    const expectedTables = inv.tables != null ? inv.tables
      : regionNames.filter((n) => /\btable\b/i.test(n)).length;
    const svgCanvas = (src.match(/<(svg|canvas)\b/gi) || []).length;
    const chartClass = (src.match(/class\s*=\s*["'][^"']*(chart|graph|plot|sparkline|donut|bar-chart)[^"']*["']/gi) || []).length;
    const foundCharts = Math.max(svgCanvas, chartClass);
    if (expectedCharts > 0 && foundCharts < expectedCharts)
      out.push(`Chart replaced by prose or dropped: inventory has ${expectedCharts} chart(s), repair has ${foundCharts}. Preserve chart count, copy never replaces a chart.`);
    const foundTables = (src.match(/<table\b|role\s*=\s*["'](table|grid)["']/gi) || []).length;
    if (expectedTables > 0 && foundTables < expectedTables)
      out.push(`Table replaced by prose or dropped: inventory has ${expectedTables} table(s), repair has ${foundTables}. Preserve tables with all columns.`);
    return out;
  } },
  { id: 'interaction', rules: [18], run: ({ src, text, inv }) => {
    const out = [];
    const hasFilter = /class\s*=\s*["'][^"']*(filter|segment|tabs?|drill)[^"']*["']/i.test(src)
      || /<(button|select)\b[^>]*>[^<]*(filter|year|date range|drill)/i.test(src)
      || (inv.regions || []).some((r) => /filter/i.test(`${r.name} ${r.purpose} ${(r.items || []).join(' ')}`));
    if (hasFilter) {
      const selected = /aria-(selected|pressed)\s*=\s*["']true["']|class\s*=\s*["'][^"']*\b(selected|active|current|is-on)\b[^"']*["']/i.test(src);
      const hoverFocus = /:hover/i.test(src) && /:focus/i.test(src);
      if (!selected || !hoverFocus)
        out.push(`Dead filter: filter/drilldown/selection must show ${!selected ? 'a selected state' : ''}${!selected && !hoverFocus ? ' and ' : ''}${!hoverFocus ? 'hover and focus-visible styles' : ''}. Preview controls show states only, never fake working.`);
    }
    if (/\b(results updated|filter applied|showing filtered|now filtered)\b/i.test(text))
      out.push('Dead filter faked as working: repair claims filtered/updated results but has no scripts. Label preview honestly, show states only.');
    return out;
  } },
  { id: 'dead-primary', rules: [1, 18], run: ({ src }) => {
    const out = [];
    if (/<button\b[^>]*class\s*=\s*["'][^"']*\b(primary|cta)\b[^"']*["'][^>]*\bdisabled\b/i.test(src)
        || /<button\b[^>]*\bdisabled\b[^>]*class\s*=\s*["'][^"']*\b(primary|cta)\b/i.test(src))
      out.push('Dead primary action: the primary button is disabled.');
    if (/<a\b[^>]*href\s*=\s*["']#["']/i.test(src))
      out.push('Dead primary action: a link points at "#" and goes nowhere.');
    return out;
  } },
  { id: 'dirty-shadow', rules: [11], run: ({ src }) => {
    const dirty = countDirtyShadows(src);
    return dirty ? [`Dirty shadow: ${dirty} single-layer big-blur shadow(s) in repair. Flat surfaces get box-shadow:none; floating surfaces use layered tokens only.`] : [];
  } },
  { id: 'dvh', rules: [9], run: ({ src }) =>
    /dvh\b/.test(src)
      ? ['Layout shift: dvh-sized element in mobile repair. Freeze heights in px, no dvh.'] : [] },
  { id: 'grid', rules: [7, 21, 25], run: ({ src }) => checkGridAlignment(src) },
  // Contrast is registered for routing completeness; buildRepair runs
  // it separately because it returns readable pairs, not just failures.
  { id: 'contrast', rules: [8], separate: true, run: ({ src }) => checkFixContrast(src).failures },
];

export function checkRepairDeterministic(html, verdict, ctx = null) {
  const src = String(html || '');
  const text = visibleText(src);
  const tokens = new Set(text.split(/[^a-z0-9%.-]+/).filter(Boolean));
  const inv = verdict?.inventory || {};
  const context = gateContext(verdict, ctx);
  const criticals = [];
  for (const gate of GATE_REGISTRY) {
    if (gate.separate) continue;
    if (!gateApplies(gate.id, context)) continue;
    criticals.push(...gate.run({ src, text, tokens, inv, verdict, ctx: context }));
  }
  return criticals.slice(0, 12);
}

function parseVerdict(text, scopeHint) {
  const cleaned = text.replace(/^```(?:json)?/m, '').replace(/```$/m, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('no JSON verdict in model reply');
  const v = JSON.parse(cleaned.slice(start, end + 1));
  const decision = ['FAIL', 'PASS', 'ESCALATE'].includes(v.decision) ? v.decision : 'ESCALATE';
  const proof = Array.isArray(v.proof)
    ? v.proof.filter((p) => Array.isArray(p) && p.length >= 2)
        .slice(0, 3).map((p) => [String(p[0]).slice(0, 24), String(p[1]).slice(0, 48)])
    : [];
  const scope = ['Desktop','Mobile','Tablet','Unknown'].includes(v.scope)
    ? v.scope : (scopeHint || 'Unknown');
  return {
    decision,
    scope,
    scope_note: String(v.scope_note ||
      (scope === 'Unknown'
        ? 'Scope unclear from the submitted screen. Other screens not submitted, not judged.'
        : `Checked ${scope.toLowerCase()} screen only. Other screens not submitted, not judged.`)).slice(0, 200),
    focal: String(v.focal || 'Check complete.').slice(0, 240),
    proof,
    reasoning: String(v.reasoning || '').slice(0, 1200),
    evidence: Array.isArray(v.evidence)
      ? v.evidence.slice(0, 4).map((e) => String(e).slice(0, 400)) : [],
    fix_text: String(v.fix_text || '').slice(0, 400),
    fix_html: '',
    repair_status: null,
    inventory: sanitizeInventory(v.inventory),
    dissection: sanitizeDissection(v.dissection),
    prompt_version: PROMPT_VERSION,
    signature: 'Standard Joe Tao v1, human approval before repair',
  };
}


export function repairJsonText(text) {
  let t=String(text||'').replace(/^```(?:json)?/m,'').replace(/```\s*$/m,'').trim();
  const a=t.indexOf('{'); if(a<0) return t; t=t.slice(a);
  // Drop trailing prose after the matching close when present.
  let depth=0,inStr=false,esc=false,end=-1;
  for(let i=0;i<t.length;i++){const c=t[i];
    if(inStr){if(esc)esc=false;else if(c==='\\')esc=true;else if(c==='"')inStr=false;continue;}
    if(c==='"')inStr=true;else if(c==='{'||c==='[')depth++;
    else if(c==='}'||c===']'){depth--;if(depth===0){end=i;break;}}}
  if(end>=0) t=t.slice(0,end+1);
  t=t.replace(/,\s*([}\]])/g,'$1'); // trailing commas
  // Truncated output: close open string/brackets locally instead of
  // burning another model call on a shape retry.
  depth=0;inStr=false;esc=false;const stack=[];
  for(let i=0;i<t.length;i++){const c=t[i];
    if(inStr){if(esc)esc=false;else if(c==='\\')esc=true;else if(c==='"')inStr=false;continue;}
    if(c==='"')inStr=true;else if(c==='{'||c==='[')stack.push(c);
    else if(c==='}'||c===']')stack.pop();}
  if(inStr) t+='"';
  t=t.replace(/,\s*$/,'').replace(/:\s*$/,' null');
  while(stack.length) t+=stack.pop()==='{'?'}':']';
  return t;
}
export function parseModelJson(text) {
  const repaired=repairJsonText(text);
  if(!repaired.startsWith('{')) throw new Error('no JSON in model reply');
  return JSON.parse(repaired);
}
// Tolerant inventory coerce: models return regions/sections at top
// level, maps instead of arrays, title/label instead of name, items as
// objects. Accept partial inventory; only a reply with no regions and
// no app/layout at all is shape-invalid.
export function coerceInventoryStage(j) {
  if(!j||typeof j!=='object') return null;
  const inv=(j.inventory&&typeof j.inventory==='object')?j.inventory:j;
  let raw=inv.regions||inv.sections||inv.areas||j.regions||j.sections||[];
  if(raw&&!Array.isArray(raw)&&typeof raw==='object')
    raw=Object.entries(raw).map(([name,v])=>({name,...(v&&typeof v==='object'?v:{items:[v]})}));
  const regions=(Array.isArray(raw)?raw:[]).slice(0,16).map((r)=>{
    if(typeof r==='string') return {name:r.slice(0,60),purpose:'',items:[]};
    const itemsRaw=r?.items||r?.elements||r?.labels||r?.children||[];
    const items=(Array.isArray(itemsRaw)?itemsRaw:[itemsRaw]).slice(0,20).map((i)=>
      typeof i==='string'?i:String(i?.label||i?.name||i?.text||i?.value||'')).filter(Boolean);
    return {name:String(r?.name||r?.title||r?.label||r?.heading||'').slice(0,60),
      purpose:String(r?.purpose||r?.description||r?.function||'').slice(0,240),items};
  }).filter((r)=>r.name||r.items.length);
  const app=String(inv.app||inv.name||inv.title||j.app||'').slice(0,80);
  const layout=String(inv.layout||j.layout||'').slice(0,300);
  if(!regions.length&&!app&&!layout) return null;
  return {is_dashboard:Boolean(j.is_dashboard??inv.is_dashboard),
    brand:String(j.brand||inv.brand||'').slice(0,80),
    industry:String(j.industry||inv.industry||j.category||'').slice(0,160),
    scope:String(j.scope||inv.scope||'Unknown'),
    inventory:{app,layout,palette:(inv.palette&&typeof inv.palette==='object')?inv.palette:{},
      charts:inv.charts??j.charts??null,tables:inv.tables??j.tables??null,
      regions,unread:Array.isArray(inv.unread)?inv.unread:(Array.isArray(j.unread)?j.unread:[])}};
}
const clip=(x,n)=>String(x||'').slice(0,n);
const clipList=(x,n,m)=>Array.isArray(x)?x.slice(0,n).map(v=>clip(v,m)).filter(Boolean):[];
export function sanitizeDissection(d) {
  if(!d||typeof d!=='object') return null;
  const brief=d.brief&&typeof d.brief==='object'?{
    user:clip(d.brief.user,240),job:clip(d.brief.job,300),biggest_interest:clip(d.brief.biggest_interest,240),
    current_step:clip(d.brief.current_step,300),desired_next_step:clip(d.brief.desired_next_step,300),
    likely_interactions:clipList(d.brief.likely_interactions,6,160),business_goal:clip(d.brief.business_goal,240),
    confidence:Object.fromEntries(['user','job','biggest_interest','current_step','desired_next_step','business_goal']
      .map((f)=>[f,['high','medium','low'].includes(String(d.brief.confidence?.[f]||'').toLowerCase())
        ?String(d.brief.confidence[f]).toLowerCase():'medium'])),
    questions:clipList(d.brief.questions,6,240)}:null;
  const ideal=d.ideal_outcome&&typeof d.ideal_outcome==='object'?{
    status_quo:clip(d.ideal_outcome.status_quo,500),happy:clip(d.ideal_outcome.happy,500),journey:clip(d.ideal_outcome.journey,600)}:null;
  const g=d.gaze&&typeof d.gaze==='object'?d.gaze:{};
  const subj=g.subjective&&typeof g.subjective==='object'?g.subjective:{};
  const gaze={predicted:true,landing:clip(g.landing,400),
    journey:Array.isArray(g.journey)?g.journey.slice(0,8).map(j=>({point:clip(j?.point,240),alertness:clip(j?.alertness,120),effect:clip(j?.effect,300)})).filter(j=>j.point):[],
    objective_action:clip(g.objective_action,300),time_spent:clip(g.time_spent,80),
    subjective:{energy:clip(subj.energy,40),mood:clip(subj.mood,60),satisfaction:clip(subj.satisfaction,40),willingness:clip(subj.willingness,40),clarity:clip(subj.clarity,40)},
    alignment:clip(g.alignment,400)};
  const breakdown=Array.isArray(d.score?.breakdown)?d.score.breakdown.slice(0,6).map(x=>({
    part:clip(x?.part,80),points:Math.max(0,Math.min(100,Number(x?.points)||0)),
    max:Math.max(1,Math.min(100,Number(x?.max)||20)),why:clip(x?.why,300)})).filter(x=>x.part):[];
  const total=breakdown.length?Math.round(breakdown.reduce((a,x)=>a+x.points,0))
    :Math.max(0,Math.min(100,Number(d.score?.total)||0));
  return {brief,ideal_outcome:ideal,gaze,score:{total,breakdown},
    keep:clipList(d.keep,8,300),
    fix:Array.isArray(d.fix)?d.fix.slice(0,8).map(f=>typeof f==='string'?{element:clip(f,300),cause:'',change:''}:{element:clip(f?.element,200),cause:clip(f?.cause,300),change:clip(f?.change,300)}).filter(f=>f.element):[],
    human_input:clip(d.human_input,300),
    repair_score:Number.isFinite(Number(d.repair_score))&&d.repair_score!==null?Math.max(0,Math.min(100,Number(d.repair_score))):null,
    repair_iterations:Number(d.repair_iterations)||0,
    critical_issues:clipList(d.critical_issues,8,300),
    repair_breakdown:Array.isArray(d.repair_breakdown)?d.repair_breakdown.slice(0,6).map((x)=>({
      part:clip(x?.part,80),points:Math.max(0,Number(x?.points)||0),
      max:Math.max(1,Number(x?.max)||20),why:clip(x?.why,300)})).filter((x)=>x.part):[],
    score_standard:d.score_standard&&typeof d.score_standard==='object'
      ?{rubric:clipList(d.score_standard.rubric,6,80),model:clip(d.score_standard.model,40),
        rescore_model:clip(d.score_standard.rescore_model,40),model_id:clip(d.score_standard.model_id,60),standard:clip(d.score_standard.standard,80)}:null};
}
// One thinking session: best free model first, fallback only busy/error/timeout.
// Stages are short and structured; a stage that returns invalid shape is
// retried individually once with a reminder, never rerunning the pipeline.
export async function callStage({apiKey,parts,system,status,label,maxTokens=4096,validate=null,coerce=null,preferModel=null,stageKind=null,startModel=null,backoffBaseMs=BUSY_BACKOFF_BASE_MS}) {
  const order = stageKind ? stageModelOrder(stageKind, preferModel, startModel)
    : modelOrder(preferModel);
  // No time cap: each attempt runs until Gemini returns or errors.
  // One attempt per model, no same-model retry.
  let lastErr=null;
  let prevFailure=null;
  for(let i=0;i<order.length;i++){
    const model=order[i];
    const attemptStartedAt=Date.now();
    try{
      status('judging', i===0?`${label} with ${MODEL_LABEL[model]}`:`Retrying ${label.toLowerCase()} with ${MODEL_LABEL[model]}`,
        i===0?'Separate thinking session':prevFailure.detail);
      const text=await callGemini(apiKey,model,parts,system,maxTokens);
      let json;
      try { json=parseModelJson(text); }
      catch (parseErr) { throw Object.assign(parseErr,{parse:true,elapsedMs:Date.now()-attemptStartedAt}); }
      if(coerce){ json=coerce(json); if(!json) throw Object.assign(new Error('stage shape invalid'),{shape:true,elapsedMs:Date.now()-attemptStartedAt}); }
      else if(validate && !validate(json)) throw Object.assign(new Error('stage shape invalid'),{shape:true,elapsedMs:Date.now()-attemptStartedAt});
      return {json,model};
    }catch(err){ lastErr=err;
      prevFailure=stageFailureReason(err,MODEL_LABEL[model]);
      const code=err?.status||0;
      if((code===400||code===401||code===403)&&/API_KEY_INVALID|API key not valid|PERMISSION_DENIED/i.test(String(err?.raw||''))) throw err;
      // Busy: exponential backoff before switching model, so a
      // capacity problem is not hammered. Shape/parse: next model
      // immediately, waiting cannot fix our schema or its output.
      if (isBusyError(err) && i < order.length - 1 && backoffBaseMs > 0) {
        const waitMs = busyBackoffMs(i, backoffBaseMs);
        status('judging', `Waiting ${Math.round(waitMs / 1000)}s, ${MODEL_LABEL[model]} busy`,
          'Backing off before the next model, not hammering free quota');
        await sleep(waitMs);
      }
    }
  }
  throw lastErr||new Error('stage failed');
}

// Separate repair generation: critique model judged and inventoried,
// stronger text model rebuilds the same screen. No artificial time
// cap: attempts run until Gemini returns or errors, heartbeat
// reports elapsed time, user stop aborts. The After must pass the
// critique it answers before Approve exists. If it cannot, no fake
// simplified After is shown.
async function buildRepair({ apiKey, verdict, codeText, status, emit, env, preferModel = null, ctx = null, promotedLessons = [] }) {
  const heartbeatMs = REPAIR_HEARTBEAT_MS;
  const startedAt = Date.now();
  const repairOrder = stageModelOrder('repair', preferModel);
  let currentRepairModel = repairOrder[0];
  const heartbeat = setInterval(() => {
    try {
      emit({
        type: 'heartbeat', stage: 'repair',
        label: `Building repair with ${MODEL_LABEL[currentRepairModel]}`, 
        detail: `${Math.round((Date.now() - startedAt) / 1000)}s elapsed`,
        elapsed_s: Math.round((Date.now() - startedAt) / 1000),
      });
    } catch { /* stream closed */ }
  }, heartbeatMs);
  try {
    status('preparing', `Building repair with ${MODEL_LABEL[repairOrder[0]]}`,
      'Same layout and content, only the failing parts change.');
    verdict.viewport = sanitizeViewport(verdict.viewport, verdict.scope);
    const repairCtx = ctx || classifyScreenContext({
      scope: verdict.scope, inventory: verdict.inventory,
      isDashboard: verdict.dissection ? true : null,
      dissection: verdict.dissection, codeText,
      hasCode: Boolean(codeText), hasImage: !codeText });
    verdict.rule_blocks = promptBlocksForContext(repairCtx);
    const repairSystem = assembleRepairPrompt(repairCtx, promotedLessons);
    const vp = verdict.viewport;
    const repairBrief = [
      `Scope: ${verdict.scope}. ${verdict.scope_note}`,
      `Viewport fidelity: submitted ${vp.submitted_width || 'unknown'}x${vp.submitted_height || 'unknown'}, submitted aspect ${vp.submitted_aspect || 'unknown'}. Repair frame exactly ${vp.width}x${vp.height}, aspect ${vp.aspect}. Root declares data-viewport="${vp.width}x${vp.height}", CSS width ${vp.width}px, min-height ${vp.height}px. Wrong ratio is critical.`,
      'Completeness checklist, every item must appear or be marked unread/human-input:',
      ...inventoryChecklist(verdict.inventory).map((l) => `- ${l}`),
      // Dashboard builder gets checklist/keep/fix only: analysis
      // prose in the brief is how report copy leaks into the repair.
      ...(repairCtx.isDashboard ? [] : [
        `Critique focal: ${verdict.focal}`,
        `Reasoning: ${verdict.reasoning}`,
        'Evidence:', ...(verdict.evidence || []).map((e) => `- ${e}`),
      ]),
      `Main fix: ${verdict.fix_text}`,
      `Inventory of submitted screen: ${JSON.stringify(verdict.inventory || {})}`,
      verdict.dissection ? `Dissection: brief ${JSON.stringify(verdict.dissection.brief||{})} ideal ${JSON.stringify(verdict.dissection.ideal_outcome||{})} keep first ${JSON.stringify(verdict.dissection.keep||[])} then fixes ${JSON.stringify(verdict.dissection.fix||[])} Greyscale lightness only, red error only, brand last.` : '',
      codeText ? `Original code (preserve structure and content, fix only failures):\n${codeText.slice(0, 30000)}` : '',
    ].filter(Boolean).join('\n');
    let failures = [];
    let timedOut = false;
    const maxAttempts = verdict.dissection ? 2 : 3;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const prompt = attempt === 0 ? repairBrief
        : repairBrief + '\n\nYour previous repair failed deterministic checks. Exact failures:\n' +
          failures.map((f) => `- ${f}`).join('\n') +
          '\nRebuild the same screen fixing exactly these failures: exact frame and data-viewport, every checklist item present, chart/table count preserved, no report copy or paragraph over 12 words, filter selected/hover/focus states. Dark surfaces need --text #ffffff or #f5f5f7, --muted #c7c7cc or lighter, every element explicit token colour.';
      let candidate = '';
      let prevRepairFailure = null;
      for (let modelIndex = 0; modelIndex < repairOrder.length; modelIndex++) {
        const model = repairOrder[modelIndex];
        currentRepairModel = model;
        if (attempt > 0 || model !== repairOrder[0]) {
          status('preparing',
            attempt > 0 ? `Rebuilding repair with ${MODEL_LABEL[model]}` : `Building repair with ${MODEL_LABEL[model]}`,
            attempt > 0 ? 'Fixing the exact failures'
              : `${prevRepairFailure ? prevRepairFailure.detail.replace(', next model only', '') : 'Previous model failed'}.`);
        }
        try {
          const repairAttemptStartedAt = Date.now();
          const text = await callGemini(apiKey, model, [{ text: prompt }], repairSystem, 6144);
          let parsed;
          try { parsed = parseModelJson(text); }
          catch (parseErr) { throw Object.assign(parseErr, { parse: true, elapsedMs: Date.now() - repairAttemptStartedAt }); }
          candidate = sanitizeFixHtml(parsed.fix_html);
          if (!candidate) throw Object.assign(new Error('repair shape invalid: no fix_html'), { shape: true, elapsedMs: Date.now() - repairAttemptStartedAt });
          verdict.repair_model = MODEL_LABEL[model]; break;
        } catch (err) {
          prevRepairFailure = stageFailureReason(err, MODEL_LABEL[model]);
          if (stageFailureReason(err, MODEL_LABEL[model]).kind === 'timeout') timedOut = true;
          console.warn(`[OpenUIAgent] repair ${model} failed:`,
            String(err?.status || err).slice(0, 120));
          if (isBusyError(err) && modelIndex < repairOrder.length - 1) {
            const waitMs = busyBackoffMs(modelIndex);
            status('preparing', `Waiting ${Math.round(waitMs / 1000)}s, ${MODEL_LABEL[model]} busy`,
              'Backing off before the next model, not hammering free quota');
            await sleep(waitMs);
          }
        }
      }
      if (!candidate) {
        if (!failures.length) failures = ['repair model returned no HTML'];
        break;
      }
      status('checking', 'Checking repair against critique',
        'Frame ratio, completeness, chart count, report copy, contrast');
      const gate = checkFixContrast(candidate);
      // Deterministic criticals before rescore: presence, aspect,
      // report copy, dead filter/primary, chart replaced by prose.
      const detCriticals = checkRepairDeterministic(candidate, verdict, repairCtx);
      if (gate.ok && verdict.dissection && (!detCriticals.length || attempt >= maxAttempts - 1)) {
        status('checking','Rescoring repair, same rubric','Predicted gaze, same parts and standard as before');
        try {
          const before=verdict.dissection.score?.total;
          const rubric=(verdict.dissection.score?.breakdown||[]).map((x)=>({part:x.part,max:x.max}));
          const rs = await callStage({apiKey,status,label:'Rescoring repair',
            parts:[{text:`Before total ${before}/100. Rubric parts, score exactly these: ${JSON.stringify(rubric)}\nFrame ${vp.width}x${vp.height} aspect ${vp.aspect}, submitted ${vp.submitted_width || 'unknown'}x${vp.submitted_height || 'unknown'}. Deterministic criticals already found: ${JSON.stringify(detCriticals)}\nCompleteness checklist:\n${inventoryChecklist(verdict.inventory).join('\n')}\nIdeal ${JSON.stringify(verdict.dissection.ideal_outcome||{})} Keep ${JSON.stringify(verdict.dissection.keep||[])} Fixes ${JSON.stringify(verdict.dissection.fix||[])} Scope ${verdict.scope} only.\nREPAIR HTML:\n${candidate.slice(0,16000)}`}],
            system:assembleRescorePrompt(repairCtx),maxTokens:900,
            preferModel, stageKind:'synthesis',
            startModel:verdict.dissection.score_standard?.model_id||null,
            validate:(j)=>Array.isArray(j.breakdown)&&j.breakdown.length>0});
          const afterBreakdown=rs.json.breakdown.slice(0,6).map((x)=>({
            part:clip(x?.part,80),points:Math.max(0,Math.min(Number(x?.max)||20,Number(x?.points)||0)),
            max:Math.max(1,Number(x?.max)||20),why:clip(x?.why,300)})).filter((x)=>x.part);
          const score=Math.max(0,Math.min(100,Math.round(afterBreakdown.reduce((a,x)=>a+x.points,0))));
          const critical=[...new Set([...detCriticals, ...clipList(rs.json.critical_issues,8,300)])].slice(0,10);
          verdict.dissection.repair_score=score;
          verdict.dissection.repair_breakdown=afterBreakdown;
          verdict.dissection.critical_issues=critical;
          verdict.dissection.repair_iterations=attempt+1;
          if(verdict.dissection.score_standard) verdict.dissection.score_standard.rescore_model=MODEL_LABEL[rs.model];
          if(rs.json.human_input) verdict.dissection.human_input=clip(rs.json.human_input,300);
          const passes=dissectionRepairPasses(before,score,critical);
          const delta=Number.isFinite(before)?score-before:null;
          status('checking',`Repair score ${score}/100, ${delta>=0?'+':''}${delta} vs before`,
            passes?`Improvement at least ${DISSECTION_MIN_IMPROVEMENT}, no critical issue, final`
              :critical.length?`Critical issue remains: ${critical[0]}`
              :`Improvement under ${DISSECTION_MIN_IMPROVEMENT}, ${attempt<maxAttempts-1?'one more iteration':'human input labelled'}`);
          if(!passes && attempt<maxAttempts-1){
            failures=[...critical,...clipList(rs.json.gaps,6,300)];
            if(!failures.length) failures=[`Repair improvement ${delta} is under ${DISSECTION_MIN_IMPROVEMENT} on the same rubric`];
            continue;
          }
          if(!passes && !verdict.dissection.human_input)
            verdict.dissection.human_input='Repair did not improve by '+DISSECTION_MIN_IMPROVEMENT+' with no critical issue after 2 iterations. A professional designer must decide: '+([...critical,...clipList(rs.json.gaps,3,200)].join('; ')||'remaining hierarchy gaps');
        } catch {
          if (detCriticals.length) {
            verdict.dissection.critical_issues = detCriticals;
            if (!verdict.dissection.human_input)
              verdict.dissection.human_input = 'Deterministic critical issues remain, professional human input needed: ' + detCriticals.join('; ');
          }
          status('checking','Repair rescore unavailable','Contrast gate passed, score not faked');
        }
      }
      const detBlocks = detCriticals.length > 0
        && !(verdict.dissection && attempt >= maxAttempts - 1);
      if (gate.ok && !detBlocks) {
        verdict.fix_html = candidate;
        verdict.repair_status = 'passed';
        status('checking', detCriticals.length
          ? 'Repair shown with critical issues labelled'
          : 'Repair passed its own check',
          detCriticals.length ? detCriticals[0]
            : `${gate.pairs.length} text pairs readable, frame and data complete`);
        break;
      }
      failures = [...detCriticals, ...gate.failures];
      status('checking', 'Repair failed its own check',
        `${failures.length} deterministic failure${failures.length === 1 ? '' : 's'}: ${failures[0] || ''}${attempt < maxAttempts - 1 ? ', rebuilding' : ''}`);
    }
    if (verdict.repair_status !== 'passed') {
      verdict.fix_html = '';
      verdict.repair_status = timedOut ? 'timeout' : 'failed';
      verdict.repair_failures = failures.slice(0, 4);
      status('checking', timedOut ? 'Repair timed out upstream' : 'Repair failed its own check',
        'No repair shown for approval. Try repair again.');
    }
    return verdict;
  } finally {
    clearInterval(heartbeat);
  }
}

// Result cache: same screen + same question + same model ceiling +
// same prompt version returns the stored verdict, no model call.
// Key is a SHA-256 of the attachment bytes, never the image itself
// in the key. Stored in the same KV as episodes, 7 day TTL. Only
// completed verdicts are cached; errors and failed repairs rerun.
export const CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;
export async function cacheKeyFor({ message, imageData, codeText, preferModel, promptVersion }) {
  if (!imageData && !codeText) return null;
  const material = [promptVersion, preferModel || 'auto', message,
    imageData || '', codeText || ''].join('\n');
  const digest = await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(material));
  const hex = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  return `cache:${hex}`;
}

export async function onRequestPost({ request, env }) {
  // Same-origin only: reject cross-origin browser posts outright.
  const origin = request.headers.get('origin');
  if (origin) {
    let originHost = '';
    try { originHost = new URL(origin).host; } catch { /* treated as mismatch */ }
    if (originHost !== new URL(request.url).host) {
      return jsonError(403, 'Cross-origin requests are not allowed.');
    }
  }

  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  if (isRateLimited(ip)) {
    return jsonError(429, 'Too many checks sent quickly. Please wait a moment.');
  }

  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_BYTES) {
    return jsonError(413, 'Attachment too large. Images up to 4MB, code up to 200KB.');
  }
  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return jsonError(400, 'Please send a valid message.');
  }

  const preferModel = resolveModelPreference(body?.model);
  const firstModelLabel = MODEL_LABEL[stageModelOrder('synthesis', preferModel)[0]];
  const message = String(body?.message || 'Check this UI').trim().slice(0, MAX_MESSAGE_CHARS)
    || 'Check this UI';
  const attachments = Array.isArray(body?.attachments) ? body.attachments.slice(0, 4) : [];
  const image = attachments.find((a) => a && a.kind === 'image');
  const codeFiles = attachments.filter((a) => a && a.kind === 'code');

  let imagePart = null;
  if (image) {
    const mime = String(image.mime || '');
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime)) {
      return jsonError(400, 'Use a PNG, JPG or WebP image. HEIC cannot be checked yet.');
    }
    const data = String(image.data_url || '').split(',').pop() || '';
    if (!data || data.length > Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 4) {
      return jsonError(413, 'Image too large. Keep it under 4MB, or screenshot it smaller.');
    }
    imagePart = { inlineData: { mimeType: mime, data } };
  }

  let codeText = '';
  if (codeFiles.length) {
    codeText = codeFiles
      .map((a) => `--- ${String(a.name || 'code').slice(0, 80)} ---\n${String(a.text || '')}`)
      .join('\n\n');
    if (codeText.length > MAX_CODE_CHARS) {
      return jsonError(413, 'Code too large. Keep uploads under 200KB in total.');
    }
  }

  const apiKey = String(env.OPEN_UI_AGENT || env.GEMINI_API_KEY || '').trim();
  if (!apiKey) {
    return jsonError(503, 'Open UI Agent is not configured yet. Please try again later.');
  }

  const promotedLessons = await loadPromotedLessons(env);
  const promptVersion = effectivePromptVersion(promotedLessons);
  const cacheKey = body?.mode === 'repair' ? null : await cacheKeyFor({
    message, imageData: imagePart?.inlineData?.data || '',
    codeText, preferModel, promptVersion });
  // Selective borrowed packs: picked deterministically from the surface,
  // at most three, Joe core rules always win. Whole skills never dumped.
  const scopeForPacks = inferScope(message,
    image ? { width: Number(image.width) || 0, height: Number(image.height) || 0 } : null,
    codeText);
  // Preliminary context for fallback/question only. The authoritative
  // classification happens after inventory settles, below.
  let ctx = classifyScreenContext({ scope: scopeForPacks, message, codeText,
    hasImage: Boolean(imagePart), hasCode: Boolean(codeText) });
  let rulePacks = selectRulePacks({ ctx, message, codeText, hasImage: Boolean(imagePart) });
  const critiqueSystem = (c, packs) =>
    `You are Open UI Agent, an independent UI referee tuned to Joe Tao design thinking.\n${assembleCritiquePrompt(c, promotedLessons, packs)}\n${VERDICT_SHAPE}`;
  let systemInstruction = critiqueSystem(ctx, rulePacks);

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (payload) => controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`));
      const status = (stage, label, detail) =>
        emit({ type: 'status', stage, label, ...(detail ? { detail } : {}) });
      const heartbeat = setInterval(() => {
        try { emit({ type: 'ping' }); } catch { /* stream closed */ }
      }, 15000);
      try {
        // Cache hit: same screen checked before, stored verdict
        // returns instantly, zero model calls, labelled as cached.
        if (cacheKey && env.EPISODES) {
          try {
            const cachedRaw = await env.EPISODES.get(cacheKey);
            const cached = cachedRaw ? JSON.parse(cachedRaw) : null;
            if (cached?.verdict?.decision) {
              status('reading', 'Cached result, same screen',
                'Stored verdict returned, no model call made');
              if (cached.verdict.decision === 'FAIL') {
                emit({ type: 'critique', historyName: cached.historyName,
                  verdict: { ...cached.verdict, fix_html: '', repair_status: 'building' } });
                emit({ type: 'repair', verdict: cached.verdict, historyName: cached.historyName });
              } else {
                emit({ type: 'verdict', verdict: cached.verdict, historyName: cached.historyName });
              }
              emit({ type: 'done' });
              return;
            }
          } catch { /* cache read failure never blocks a check */ }
        }
        // Repair-only retry: critique and inventory already exist,
        // rerun just the bounded repair stage. No re-judging.
        if (body?.mode === 'repair' && body?.verdict?.decision === 'FAIL') {
          const verdict = parseVerdict(JSON.stringify(body.verdict),
            body.verdict.scope || 'Unknown');
          verdict.decision = 'FAIL';
          verdict.inventory = sanitizeInventory(body.verdict.inventory);
          verdict.dissection = sanitizeDissection(body.verdict.dissection);
          verdict.viewport = sanitizeViewport(body.verdict.viewport, verdict.scope);
          verdict.model = String(body.verdict.model || '').slice(0, 40) || undefined;
          verdict.prompt_version = promptVersion;
          verdict.rule_packs = rulePacks.map((p) => p.id);
          verdict.rule_blocks = promptBlocksForContext(ctx);
          await buildRepair({ apiKey, verdict, codeText, status, emit, env, preferModel, promotedLessons });
          emit({ type: 'repair', verdict, historyName: 'Repair retry' });
          emit({ type: 'done' });
          return;
        }
        const names = attachments.map((a) => String(a.name || 'attachment').slice(0, 60)).join(', ');
        status('reading', 'Reading attachment', names || 'No attachment, question only');

        let input;
        let historyName;
        const scopeHint = inferScope(message,
          image ? { width: Number(image.width) || 0, height: Number(image.height) || 0 } : null,
          codeText);
        const scopeLine = scopeHint === 'Unknown'
          ? 'Scope hint: Unknown. Infer Desktop, Mobile or Tablet from layout; if genuinely ambiguous and judgement depends on it, ESCALATE asking which screen this is. Do not assume other screens.'
          : `Scope hint: ${scopeHint}. Judge this ${scopeHint.toLowerCase()} screen only. Other screens were not submitted, do not judge or fail them.`;
        if (imagePart) {
          status('measuring', 'Measuring image', `Scope ${scopeHint.toLowerCase()}, hierarchy and primary actions`);
          status('judging', `Judging the UI with ${firstModelLabel}`, 'LLM thinking, predicted gaze, decision and doubt');
          input = [
            { text: `User question: ${message}\n${scopeLine}\nJudge this UI screen as a first time visitor on a phone. Transcribe visible labels exactly in your evidence. Do not invent contrast numbers you cannot measure; describe unreadable text plainly.` },
            imagePart,
          ];
          historyName = 'Image check';
        } else if (codeText) {
          const scan = scanCode(codeText);
          status('measuring', 'Measuring code',
            `${scan.lines} lines, ${scan.buttons} button-like elements, ${scan.tiny_fonts} tiny fonts, ${scan.shadows} shadows${scan.dirty_shadows ? `, ${scan.dirty_shadows} dirty single-layer` : ''}`);
          status('judging', `Judging the UI with ${firstModelLabel}`, 'LLM thinking, predicted gaze, decision and doubt');
          input = [{ text: `User question: ${message}\n${scopeLine}\nMeasured code facts, trust these numbers: ${JSON.stringify(scan)}\nJudge this UI code as a first time visitor.\n\nCODE:\n${codeText.slice(0, 60000)}` }];
          historyName = String(codeFiles[0]?.name || 'Code check').slice(0, 60);
        } else {
          status('judging', `Judging the question with ${firstModelLabel}`, 'LLM thinking, no attachment to measure');
          input = [{ text: `User asks about their UI, no image or code attached: ${message}\nAnswer plainly and helpfully. If a screen is needed to judge, say what to upload. Use decision ESCALATE, proof empty, evidence empty, fix fields empty.` }];
          historyName = 'Question';
        }

        let verdict = null;
        let lastErr = null;
        try {
          if (imagePart || codeText) {
            // Session 1: inventory sections, no sequence, no judging.
            status('measuring','Reading every section','Left panel, header, each bento section and element purpose');
            // Parallel pockets, independent only: inventory reads the
            // screen, blind brief must NOT see it, so neither consumes
            // the other's output. Brief needs only a category hint
            // from message/file name; confidence labels carry the
            // uncertainty. Everything after this waits for both.
            const hintText=(message+' '+names).toLowerCase();
            const categoryHint=/sales|revenue|commerce/.test(hintText)?'sales operations dashboard'
              :/finance|bank|payment/.test(hintText)?'finance operations dashboard'
              :/health|clinical|patient/.test(hintText)?'health operations dashboard'
              :/property|housing|rent/.test(hintText)?'property operations dashboard'
              :/compliance|factory|quota|regulation/.test(hintText)?'compliance operations dashboard'
              :'business operations dashboard';
            status('judging','Writing blinded product brief','Staggered pocket with inventory, no UI or copy seen');
            // Both pockets settle together: no orphan brief status
            // lines leaking into the fallback if inventory fails first.
            // Slim inventory input: labels and numbers only, the
            // long judging prompt is not re-sent to the reader.
            const inventoryParts = imagePart
              ? [{ text: `Inventory this ${scopeHint} screen. Labels, values, regions only.` }, imagePart]
              : [{ text: `Inventory this UI code. Labels, values, regions only.\n\nCODE:\n${codeText.slice(0, 40000)}` }];
            const [invResult, briefResult] = await Promise.allSettled([
              callStage({apiKey,status,preferModel,stageKind:'inventory',label:'Reading sections',
                parts:inventoryParts, system:INVENTORY_SHAPE, maxTokens:1800,
                coerce:coerceInventoryStage}),
              // Stagger: brief starts a beat after inventory so the
              // pockets do not hit free quota in the same instant.
              (async () => { await sleep(POCKET_STAGGER_MS);
                return callStage({apiKey,status,preferModel,stageKind:'brief',label:'Writing blinded brief',
                  parts:[{text:`Brand: unknown\nIndustry/category: ${categoryHint}\nWrite the blinded product brief.`}],
                  system:BLINDED_BRIEF_SHAPE, maxTokens:700,
                  validate:(j)=>Boolean(j?.user&&j?.job&&j?.confidence)}); })(),
            ]);
            if (invResult.status === 'rejected') throw invResult.reason;
            if (briefResult.status === 'rejected') throw briefResult.reason;
            const invStage = invResult.value;
            const inv = invStage.json;
            const inventory = sanitizeInventory(inv.inventory);
            const briefStage = briefResult.value;
            // Dependent stage: synthesis waits for inventory + brief.
            // Inside it, gaze/score are decided before keep/fix;
            // redesign then waits for keep/fix, rescore for redesign.
            // Classify once from inventory; every later stage
            // (synthesis, repair, rescore, gates) uses this ctx.
            ctx = classifyScreenContext({ scope: inv.scope || scopeHint,
              inventory, isDashboard: Boolean(inv.is_dashboard),
              message, codeText, hasImage: Boolean(imagePart),
              hasCode: Boolean(codeText) });
            rulePacks = selectRulePacks({ ctx, message, codeText, hasImage: Boolean(imagePart) });
            systemInstruction = critiqueSystem(ctx, rulePacks);
            const lowFields=lowConfidenceBriefFields(briefStage.json);
            if(lowFields.length) status('judging','Brief confidence low',`Escalate: ${lowFields.join(', ')} not guessed`);
            status('judging','Synthesising data and context','After inventory and brief: ideal, predicted gaze, score, then keep and fix');
            const synthSystem = `${systemInstruction}\n${SYNTHESIS_SHAPE}`;
            const synth = await callStage({apiKey,status,preferModel,stageKind:'synthesis',label:'Synthesising verdict',
              parts:[{text:`User question: ${message}\n${scopeLine}\nDATA inventory: ${JSON.stringify(inventory)}\nIs dashboard: ${Boolean(inv.is_dashboard)}\nCONTEXT blinded brief: ${JSON.stringify(briefStage.json)}\nJudge only submitted ${scopeHint} surface. If not a dashboard, dissection may be null and normal verdict applies.`}],
              system:synthSystem, maxTokens:3000,
              validate:(j)=>Boolean(j?.decision&&j?.focal)});
            verdict = parseVerdict(JSON.stringify(synth.json), scopeHint);
            if (!verdict.inventory || !verdict.inventory.regions?.length) verdict.inventory = inventory;
            else if (inventory?.unread?.length) verdict.inventory.unread = inventory.unread;
            if (verdict.dissection) {
              verdict.dissection.brief = sanitizeDissection({brief:briefStage.json})?.brief || verdict.dissection.brief;
              verdict.dissection.score_standard = {
                rubric:(verdict.dissection.score?.breakdown||[]).map((x)=>x.part),
                model:MODEL_LABEL[synth.model], model_id:synth.model, rescore_model:'',
                standard:'same rubric parts, same model standard, before/after only'};
            }
            if (lowFields.length && verdict.dissection) {
              verdict.decision = 'ESCALATE';
              const q = briefStage.json.questions?.[0]
                || `Who is this for and what must they do next? Brief confidence is low on ${lowFields.join(', ')}.`;
              verdict.focal = q;
              verdict.dissection.human_input = `Low brief confidence on ${lowFields.join(', ')}. Answer before redesign: ${q}`;
            }
            verdict.model = MODEL_LABEL[synth.model];
            status('preparing','Critique ready', verdict.dissection?`Before score ${verdict.dissection.score.total}/100, same-rubric comparison only`:`Evidence from ${MODEL_LABEL[synth.model]}`);
          } else {
            const stage = await callStage({apiKey,status,preferModel,stageKind:'question',label:'Judging the question',
              parts:input, system:systemInstruction, maxTokens:2500,
              validate:(j)=>Boolean(j?.decision&&j?.focal)});
            verdict = parseVerdict(JSON.stringify(stage.json), scopeHint);
            verdict.model = MODEL_LABEL[stage.model];
          }
          verdict.prompt_version = promptVersion;
          verdict.rule_packs = rulePacks.map((p) => p.id);
          verdict.rule_blocks = promptBlocksForContext(ctx);
        } catch (err) { lastErr = err; console.warn('[OpenUIAgent] dissection failed:', String(err?.status||err).slice(0,160));
          // Critique first fallback: dissection is enrichment, never a
          // gate. One bounded single-call verdict so the user still
          // gets a critique instead of a timeout card.
          if ((imagePart || codeText) && !verdict) {
            try {
              status('judging','Dissection unavailable, judging directly','Critique first, no fake dissection');
              const fb = await callStage({apiKey,status,preferModel,stageKind:'critique',label:'Judging the UI',
                parts:input, system:systemInstruction, maxTokens:2500,
                
                validate:(j)=>Boolean(j?.decision&&j?.focal)});
              verdict = parseVerdict(JSON.stringify(fb.json), scopeHint);
              verdict.model = MODEL_LABEL[fb.model];
              verdict.prompt_version = promptVersion;
              verdict.rule_packs = rulePacks.map((p) => p.id);
          verdict.rule_blocks = promptBlocksForContext(ctx);
              lastErr = null;
            } catch (fbErr) { lastErr = fbErr; }
          }
        }
        if (verdict) verdict.viewport = repairViewport(verdict.scope,
          image ? Number(image.width) || 0 : 0, image ? Number(image.height) || 0 : 0);
        const storeCache = async () => {
          if (!cacheKey || !env.EPISODES || !verdict) return;
          if (verdict.decision === 'FAIL' && verdict.repair_status !== 'passed') return;
          try {
            await env.EPISODES.put(cacheKey,
              JSON.stringify({ verdict, historyName, cached_at: new Date().toISOString() }),
              { expirationTtl: CACHE_TTL_SECONDS });
          } catch { /* cache write failure never blocks a verdict */ }
        };
        if (verdict && verdict.decision === 'FAIL') {
          // Critique first: the verdict is usable now, repair is a
          // separate bounded stage that updates the same card.
          // Inventory stays on the verdict so Try repair again can
          // rerun repair only, without re-judging the screen.
          emit({ type: 'critique', historyName,
            verdict: { ...verdict, fix_html: '', repair_status: 'building' } });
          await buildRepair({ apiKey, verdict, codeText, status, emit, env, preferModel, ctx, promotedLessons });
          await storeCache();
          emit({ type: 'repair', verdict, historyName });
        } else if (verdict) {
          await storeCache();
          emit({ type: 'verdict', verdict, historyName });
        }
        if (!verdict) {
          const code = lastErr?.status || 0;
          emit({
            type: 'error',
            message: code === 429
              ? 'Free model quota is busy right now. Wait a moment and try again. Nothing was faked.'
              : 'Check could not complete. The free model may be busy. Nothing was faked. Try again.',
          });
        }
        emit({ type: 'done' });
      } catch (err) {
        console.error('[OpenUIAgent] error:', String(err?.message || err).slice(0, 240));
        emit({ type: 'error', message: 'Check could not complete. Nothing was faked. Try again.' });
        emit({ type: 'done' });
      } finally {
        clearInterval(heartbeat);
        controller.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    },
  });
}
