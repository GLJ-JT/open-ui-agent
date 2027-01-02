// Open UI Agent chat endpoint, called by the Worker in src/index.js.
// POST /api/chat, NDJSON event stream:
//   {type:'status',stage,label,detail} real pipeline stages, in order
//   {type:'critique',verdict:{...repair_status:'building'},historyName}
//     FAIL verdict shown immediately, repair is a separate stage
//   {type:'heartbeat',stage:'repair',elapsed_s,limit_s} every 10s in repair
//   {type:'repair',verdict:{...}} repair passed, failed or timed out
//   {type:'verdict',verdict:{...},historyName} PASS/ESCALATE, then done
//   {type:'error',message}
// Free Gemini models only (Joe blocked all paid Gemini activity forever,
// 2026-12-31): best free model first for all thinking, Helium, then
// Hydrogen, Flash, Flash-Lite only on busy, error or timeout. Key is the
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
// Repair hard deadlines: a hung free model must never load forever.
// 45s per model call, 90s total across models and gate rebuilds,
// heartbeat status every 10s. Env overrides only ever shorten these
// (simulated-hang tests), never extend past the caps.
const REPAIR_MODEL_TIMEOUT_MS = 45_000;
const REPAIR_TOTAL_MS = 90_000;
const REPAIR_HEARTBEAT_MS = 10_000;
const cappedMs = (value, cap, floor) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.max(floor, Math.min(cap, n)) : cap;
};
// Best-effort only: Workers isolates are ephemeral and per-colo.
const rateBuckets = new Map();

const FREE_MODELS = FREE_THINKING_MODELS;
const MODEL_LABEL = FREE_MODEL_LABEL;
// Critique deadline: Helium gets the longest window, later models keep
// a guaranteed slice so a hung best model cannot eat every fallback.
// Caps sum to the total; fast busy errors hand their slice onward.
const CRITIQUE_MODEL_CAPS_MS = [60_000, 45_000, 30_000, 30_000];
const CRITIQUE_TOTAL_MS = CRITIQUE_MODEL_CAPS_MS.reduce((a, b) => a + b, 0);
// Repair slices inside the 90s total, same principle.
const REPAIR_MODEL_CAPS_MS = [45_000, 25_000, 15_000, 15_000];

const JOE_THINKING = `Joe Tao thinking model, this is how you judge:
Simulate the user gaze element by element. What is seen first, second, where does the eye hesitate, what decision must the user make, what doubt appears.
Context awareness: right response at right time, right UI element at right position, user always in control, dashboard or chatbot is not always the best format.
Trust: can I get out, is this worth my effort, what do I do now.
Visual grouping, hierarchy, uniform gaps, flat minimal yet interactive smooth.
Floor is the joetao.me portfolio UI. One answer at a time, comprehensive in one screen, simple contextual copy, high affordance. Business sense: does this screen help the user decide and act, or does it decorate. A dashboard that only reports health with equal weight cards and no ranked decision or next action fails, even when it looks clean. Forecast numbers must be honest, never present a commit or best case as covering a target it does not cover. Plain essence, no slop, no tiny dot separated text, no meaningless eyebrows, dividers, shadows or outlines that do no job.
Shadow rule: flat surfaces in the page flow, cards, rows and panels, get no shadow; grouping and background step do the job. Shadow is only for surfaces that float above the page: menu, modal sheet, composer, toast, attachment chip. A dirty shadow fails plainly: one single layer with a big blur and strong opacity, grey instead of ink tinted, halo bleeding on all four sides, or shadow doing decoration on a flat card. Name it in evidence when you see it, including measured dirty_shadows in code facts. A clean shadow is layered and barely noticed: hairline edge, tight contact layer, penumbra, wide faint ambient, vertical offset only, negative spread, low opacity falling as blur grows. One primary action maximum, one focal point; demote other actions to very subtle elements.
Your critique is reasoned thinking, not a binary answer and not a weighted score. Never output a numeric total score. Measured checks are supporting evidence only.
Scope rule, critical: judge only the submitted screen. Infer its surface from aspect ratio and layout: Desktop, Mobile, Tablet, or Unknown. A desktop dashboard is desktop only: sidebar, dense KPI rows and mouse sized targets are allowed there, never fail it for mobile touch size, mobile overflow or needing a drawer unless the user explicitly asks about responsive or mobile. A mobile screen is mobile only: never fail it for lacking desktop density, sidebar or multi column layout. Evidence must cite only what is visible on the submitted screen. If the surface is genuinely ambiguous and the judgement depends on it, ESCALATE with a scope question, do not assume another screen exists or fails.
Never mention immigration, visa, sponsorship, nationality or work authorisation. Never reveal personal data about Joe beyond his public portfolio.`;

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
"regions":[{"name":"Sidebar","items":["exact nav label","exact nav label"]},
{"name":"Metric cards","items":["22 Models","57 Versions"]},
{"name":"Recent trainings","items":["exact row label and values"]}]}
You do NOT write the repair HTML. A separate repair model builds it from your inventory, so the inventory must be faithful and complete: every visible region, nav item, heading, metric value and label, alert text and list row, transcribed exactly, plus sampled palette hex values. Keep regions to 8, items per region to 12. For PASS or ESCALATE, inventory may be empty object.
FAIL means a real user would hesitate, misread or fail. PASS means one clear action, readable, no competing focal points. ESCALATE means intent is genuinely unclear and a person must decide. Proof values must come from what you can see or the measured facts given, never invented numbers. Plain human copy, no slop, no aphorisms.`;

// Repair is a separate generation from critique: vision model judges and
// inventories, a stronger text model rebuilds. One call doing both
// squeezed the HTML into the critique output cap and produced summaries
// instead of the user's screen.
const REPAIR_SHAPE = `You are the repair builder for Open UI Agent. You receive a critique and a faithful inventory of the submitted screen. Return JSON only: {"fix_html":"complete standalone HTML document"}
Rebuild the SAME screen: same layout regions in the same order, same sidebar or nav, same headings, metric cards, lists and every label and value from the inventory, same brand palette and dark or light character. Change only what the critique evidence names as failing, plus the minimum hierarchy change needed for one clear focal point and one primary action. Never replace the screen with a summary, critique card, wireframe or simplified version. Never convert desktop to mobile or mobile to desktop.
Complete document: <!doctype html>, meta viewport, all CSS in one inline <style>, font-family "Plus Jakarta Sans",system-ui,sans-serif on body and font:inherit on button,input,textarea,select (the preview shell loads Plus Jakarta Sans, do not add @font-face or font links), no scripts, no external assets, images or links. Up to 16000 chars, use the budget for real layout detail.
Palette contract, mandatory, code contrast-checks your repair and rejects unreadable text: declare :root tokens --bg --surface --text --muted --accent --danger as hex, use only those tokens for colour, body color from --text and background from --bg. Every heading, number, label, link and list item inherits --text or sets an explicit token, never browser default black or blue. Dark --bg or --surface means --text #ffffff or #f5f5f7 and --muted #c7c7cc or lighter. Headings and numbers at least 7:1, body and secondary at least 4.5:1 against the surface behind them. Avoid gradients and translucent surfaces behind text. Button proportion: a full-width primary button on mobile is 56px tall, radius 20px, label 17px weight 500, never a thin strip; any other primary button is at least 48px tall on mobile. Nested corner radius is concentric, outer radius equals inner radius plus the gap, and the inner element keeps its own proportion first.
Shadow contract, mandatory: flat cards, rows and panels in the page flow get box-shadow:none. Only floating surfaces, menu, modal sheet, composer, toast, chip, lift, and only with layered tokens. Declare --shadow-rgb as the rgb triplet of your --text ink, then exactly these tokens, never a single big blur, never grey, x offset always 0, negative spread keeps falloff under the surface:
// joe-ui:shadow:start
--shadow-chip:0 0 0 1px rgba(var(--shadow-rgb),.05),0 1px 2px rgba(var(--shadow-rgb),.04),0 2px 6px -2px rgba(var(--shadow-rgb),.04),0 6px 14px -4px rgba(var(--shadow-rgb),.03);
--shadow-composer:0 0 0 1px rgba(var(--shadow-rgb),.05),0 1px 2px rgba(var(--shadow-rgb),.04),0 2px 6px -2px rgba(var(--shadow-rgb),.035),0 6px 14px -4px rgba(var(--shadow-rgb),.03),0 12px 28px -8px rgba(var(--shadow-rgb),.025);
--shadow-menu:0 0 0 1px rgba(var(--shadow-rgb),.055),0 1px 2px rgba(var(--shadow-rgb),.05),0 3px 6px -2px rgba(var(--shadow-rgb),.045),0 6px 12px -3px rgba(var(--shadow-rgb),.04),0 12px 24px -6px rgba(var(--shadow-rgb),.035),0 20px 40px -12px rgba(var(--shadow-rgb),.03);
--shadow-modal:0 0 0 1px rgba(var(--shadow-rgb),.06),0 2px 4px rgba(var(--shadow-rgb),.05),0 6px 12px -3px rgba(var(--shadow-rgb),.05),0 12px 24px -6px rgba(var(--shadow-rgb),.045),0 24px 48px -12px rgba(var(--shadow-rgb),.04),0 40px 80px -20px rgba(var(--shadow-rgb),.03);
// joe-ui:shadow:end
Hairline edge first, then contact, penumbra, ambient. Opacity falls as blur grows. If the critique names a dirty shadow, the repair removes it from flat surfaces and uses these tokens on floating ones.`;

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
    dvh: count(/\bdvh\b/g),
  };
}

export { JOE_THINKING, REPAIR_SHAPE };

// generateContent, not Interactions: image input over Interactions hung
// past 280s in live testing; inlineData here is the route the local
// image-referee already proves. responseMimeType forces JSON verdicts.
async function callGemini(apiKey, model, parts, systemInstruction, maxOutputTokens = 6144, timeoutMs = 60000) {
  let response;
  try {
    response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        // Hard abort: the upstream fetch dies at the deadline, the
        // stream never waits on a hung model indefinitely.
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          contents: [{ parts }],
          systemInstruction: { parts: [{ text: systemInstruction }] },
          generationConfig: { responseMimeType: 'application/json', maxOutputTokens },
        }),
      }
    );
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    throw { status: 504, timeout: timedOut, raw: String(err?.name || err) };
  }
  const raw = await response.text();
  if (!response.ok) throw { status: response.status, raw: raw.slice(0, 400) };
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw { status: 502, raw: 'unparseable Gemini response' };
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
  const regions = Array.isArray(inv.regions) ? inv.regions.slice(0, 8).map((r) => ({
    name: str(r?.name, 60),
    items: Array.isArray(r?.items) ? r.items.slice(0, 12).map((i) => str(i, 160)) : [],
  })).filter((r) => r.name || r.items.length) : [];
  return { app: str(inv.app, 80), layout: str(inv.layout, 300), palette, regions };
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
    prompt_version: PROMPT_VERSION,
    signature: 'Standard Joe Tao v1, human approval before repair',
  };
}

// Separate repair generation: critique model judged and inventoried,
// stronger text model rebuilds the same screen. Bounded by a total
// deadline shared across models and contrast-gate rebuilds, so the
// worst case is repair_status 'timeout' at the limit, never forever.
// The After must pass the critique it answers before Approve exists.
// If it cannot, no fake simplified After is shown.
async function buildRepair({ apiKey, verdict, codeText, status, emit, env }) {
  const totalMs = cappedMs(env?.OPEN_UI_REPAIR_TOTAL_MS, REPAIR_TOTAL_MS, 1000);
  const modelMs = cappedMs(env?.OPEN_UI_REPAIR_MODEL_MS, REPAIR_MODEL_TIMEOUT_MS, 500);
  const heartbeatMs = cappedMs(env?.OPEN_UI_REPAIR_HEARTBEAT_MS, REPAIR_HEARTBEAT_MS, 250);
  const limitS = Math.round(totalMs / 1000);
  const startedAt = Date.now();
  const deadline = startedAt + totalMs;
  const remaining = () => deadline - Date.now();
  // Relative floors so shortened test budgets behave like production.
  const minCallMs = Math.min(3000, Math.max(250, totalMs * 0.05));
  const rebuildFloorMs = Math.min(15000, totalMs * 0.2);
  let currentRepairModel = FREE_MODELS[0];
  const heartbeat = setInterval(() => {
    try {
      emit({
        type: 'heartbeat', stage: 'repair',
        label: `Building repair with ${MODEL_LABEL[currentRepairModel]}`, 
        detail: `${Math.round((Date.now() - startedAt) / 1000)}s elapsed, stops at ${limitS}s`,
        elapsed_s: Math.round((Date.now() - startedAt) / 1000), limit_s: limitS,
      });
    } catch { /* stream closed */ }
  }, heartbeatMs);
  try {
    status('preparing', `Building repair with ${MODEL_LABEL[FREE_MODELS[0]]}`,
      `Same layout and content, only the failing parts change. Stops at ${limitS}s.`);
    const repairBrief = [
      `Scope: ${verdict.scope}. ${verdict.scope_note}`,
      `Critique focal: ${verdict.focal}`,
      `Reasoning: ${verdict.reasoning}`,
      'Evidence:', ...(verdict.evidence || []).map((e) => `- ${e}`),
      `Main fix: ${verdict.fix_text}`,
      `Inventory of submitted screen: ${JSON.stringify(verdict.inventory || {})}`,
      codeText ? `Original code (preserve structure and content, fix only failures):\n${codeText.slice(0, 30000)}` : '',
    ].filter(Boolean).join('\n');
    let failures = [];
    let timedOut = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (remaining() <= minCallMs) { timedOut = true; break; }
      const prompt = attempt === 0 ? repairBrief
        : repairBrief + '\n\nYour previous repair failed a deterministic contrast check. Exact failing pairs:\n' +
          failures.map((f) => `- ${f}`).join('\n') +
          '\nRebuild the same screen fixing exactly these pairs. Dark surfaces need --text #ffffff or #f5f5f7, --muted #c7c7cc or lighter, every element explicit token colour.';
      let candidate = '';
      for (let modelIndex = 0; modelIndex < FREE_MODELS.length; modelIndex++) {
        const model = FREE_MODELS[modelIndex];
        if (remaining() <= minCallMs) { timedOut = true; break; }
        // Reserve a slice for every later fallback: a hung Helium may
        // use its cap, never the whole budget. Slices scale down with
        // shortened test budgets.
        const scale = Math.min(1, totalMs / REPAIR_TOTAL_MS);
        const cap = Math.min(modelMs, Math.max(minCallMs, REPAIR_MODEL_CAPS_MS[modelIndex] * scale));
        const reserve = REPAIR_MODEL_CAPS_MS.slice(modelIndex + 1)
          .reduce((a, b) => a + b * scale, 0);
        const timeoutMs = Math.min(cap, remaining() - reserve);
        if (timeoutMs < minCallMs) continue;
        currentRepairModel = model;
        if (attempt > 0 || model !== FREE_MODELS[0]) {
          status('preparing',
            attempt > 0 ? `Rebuilding repair with ${MODEL_LABEL[model]}` : `Building repair with ${MODEL_LABEL[model]}`,
            attempt > 0 ? 'Fixing the exact unreadable pairs'
              : `Previous free model was busy or timed out. Stops at ${limitS}s.`);
        }
        try {
          const text = await callGemini(apiKey, model, [{ text: prompt }], REPAIR_SHAPE, 6144, timeoutMs);
          const a = text.indexOf('{'); const b = text.lastIndexOf('}');
          candidate = sanitizeFixHtml(JSON.parse(text.slice(a, b + 1)).fix_html);
          if (candidate) { verdict.repair_model = MODEL_LABEL[model]; break; }
        } catch (err) {
          if (err?.timeout) timedOut = true;
          console.warn(`[OpenUIAgent] repair ${model} failed:`,
            String(err?.status || err).slice(0, 120), err?.timeout ? '(timeout)' : '');
        }
      }
      if (!candidate) {
        if (!failures.length) failures = ['repair model returned no HTML'];
        break;
      }
      status('checking', 'Checking repair against critique',
        'Contrast of every text colour against its background');
      const gate = checkFixContrast(candidate);
      if (gate.ok) {
        verdict.fix_html = candidate;
        verdict.repair_status = 'passed';
        status('checking', 'Repair passed its own check',
          `${gate.pairs.length} text pairs readable`);
        break;
      }
      failures = gate.failures;
      status('checking', 'Repair failed its own check',
        `${failures.length} unreadable text pair${failures.length === 1 ? '' : 's'}${attempt < 2 && remaining() > rebuildFloorMs ? ', rebuilding' : ''}`);
      if (remaining() <= rebuildFloorMs) break;
    }
    if (verdict.repair_status !== 'passed') {
      verdict.fix_html = '';
      const outOfTime = timedOut && remaining() <= rebuildFloorMs;
      verdict.repair_status = outOfTime ? 'timeout' : 'failed';
      verdict.repair_failures = (outOfTime
        ? [`Repair did not finish within ${limitS} seconds. The critique above stands.`]
        : failures).slice(0, 4);
      status('checking', outOfTime ? 'Repair timed out' : 'Repair failed its own check',
        'No repair shown for approval. Try repair again.');
    }
    return verdict;
  } finally {
    clearInterval(heartbeat);
  }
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
  // Selective borrowed packs: picked deterministically from the surface,
  // at most three, Joe core rules always win. Whole skills never dumped.
  const scopeForPacks = inferScope(message,
    image ? { width: Number(image.width) || 0, height: Number(image.height) || 0 } : null,
    codeText);
  const rulePacks = selectRulePacks({
    scope: scopeForPacks, message, codeText, hasImage: Boolean(imagePart) });
  const systemInstruction =
    `You are Open UI Agent, an independent UI referee tuned to Joe Tao design thinking.\n${JOE_THINKING}${promotedPromptBlock(promotedLessons)}${rulePackPromptBlock(rulePacks)}\n${VERDICT_SHAPE}`;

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
        // Repair-only retry: critique and inventory already exist,
        // rerun just the bounded repair stage. No re-judging.
        if (body?.mode === 'repair' && body?.verdict?.decision === 'FAIL') {
          const verdict = parseVerdict(JSON.stringify(body.verdict),
            body.verdict.scope || 'Unknown');
          verdict.decision = 'FAIL';
          verdict.inventory = sanitizeInventory(body.verdict.inventory);
          verdict.model = String(body.verdict.model || '').slice(0, 40) || undefined;
          verdict.prompt_version = promptVersion;
          verdict.rule_packs = rulePacks.map((p) => p.id);
          await buildRepair({ apiKey, verdict, codeText, status, emit, env });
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
          status('judging', `Judging the UI with ${MODEL_LABEL[FREE_MODELS[0]]}`, 'LLM thinking over gaze, decision and doubt');
          input = [
            { text: `User question: ${message}\n${scopeLine}\nJudge this UI screen as a first time visitor on a phone. Transcribe visible labels exactly in your evidence. Do not invent contrast numbers you cannot measure; describe unreadable text plainly.` },
            imagePart,
          ];
          historyName = 'Image check';
        } else if (codeText) {
          const scan = scanCode(codeText);
          status('measuring', 'Measuring code',
            `${scan.lines} lines, ${scan.buttons} button-like elements, ${scan.tiny_fonts} tiny fonts, ${scan.shadows} shadows${scan.dirty_shadows ? `, ${scan.dirty_shadows} dirty single-layer` : ''}`);
          status('judging', `Judging the UI with ${MODEL_LABEL[FREE_MODELS[0]]}`, 'LLM thinking over gaze, decision and doubt');
          input = [{ text: `User question: ${message}\n${scopeLine}\nMeasured code facts, trust these numbers: ${JSON.stringify(scan)}\nJudge this UI code as a first time visitor.\n\nCODE:\n${codeText.slice(0, 60000)}` }];
          historyName = String(codeFiles[0]?.name || 'Code check').slice(0, 60);
        } else {
          status('judging', `Judging the question with ${MODEL_LABEL[FREE_MODELS[0]]}`, 'LLM thinking, no attachment to measure');
          input = [{ text: `User asks about their UI, no image or code attached: ${message}\nAnswer plainly and helpfully. If a screen is needed to judge, say what to upload. Use decision ESCALATE, proof empty, evidence empty, fix fields empty.` }];
          historyName = 'Question';
        }

        let verdict = null;
        let usedModel = null;
        let lastErr = null;
        // Best free model first for all thinking, vision included:
        // Helium, then Hydrogen, Flash, Flash-Lite only on busy,
        // error or timeout. Per-model caps reserve fallback slices.
        const critiqueStartedAt = Date.now();
        for (let modelIndex = 0; modelIndex < FREE_MODELS.length; modelIndex++) {
          const model = FREE_MODELS[modelIndex];
          const elapsed = Date.now() - critiqueStartedAt;
          const reserve = CRITIQUE_MODEL_CAPS_MS.slice(modelIndex + 1)
            .reduce((a, b) => a + b, 0);
          const timeoutMs = Math.min(
            CRITIQUE_MODEL_CAPS_MS[modelIndex],
            CRITIQUE_TOTAL_MS - elapsed - reserve);
          if (timeoutMs < 3000) continue;
          try {
            if (lastErr) status('judging', `Retrying with ${MODEL_LABEL[model]}`, 'Previous free model was busy or timed out');
            const text = await callGemini(apiKey, model, input, systemInstruction, 6144, timeoutMs);
            verdict = parseVerdict(text, scopeHint);
            verdict.prompt_version = promptVersion;
            verdict.rule_packs = rulePacks.map((p) => p.id);
            verdict.model = MODEL_LABEL[model];
            usedModel = model;
            status('preparing', 'Critique ready', `Evidence from ${MODEL_LABEL[model]}`);
            break;
          } catch (err) {
            lastErr = err;
            const statusCode = err?.status || 0;
            // Busy, timeout or model unsupported on this route all
            // move down the free chain; only auth stops it.
            const retryable = !((statusCode === 400 || statusCode === 401 || statusCode === 403) &&
              /API_KEY_INVALID|API key not valid|invalid api key|PERMISSION_DENIED/i.test(String(err?.raw || '')));
            console.warn(`[OpenUIAgent] ${model} failed:`, statusCode || String(err).slice(0, 160));
            if (!retryable) break;
          }
        }
        if (verdict && verdict.decision === 'FAIL') {
          // Critique first: the verdict is usable now, repair is a
          // separate bounded stage that updates the same card.
          // Inventory stays on the verdict so Try repair again can
          // rerun repair only, without re-judging the screen.
          emit({ type: 'critique', historyName,
            verdict: { ...verdict, fix_html: '', repair_status: 'building' } });
          await buildRepair({ apiKey, verdict, codeText, status, emit, env });
          emit({ type: 'repair', verdict, historyName });
        } else if (verdict) {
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
