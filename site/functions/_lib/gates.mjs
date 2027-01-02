// Deterministic repair gates and screen measurement: dirty shadow,
// code scan, fix sanitising, contrast, scope/inventory/viewport
// normalising, completeness checklist, grid alignment and the gate
// registry. Evidence only; the LLM still judges.
import { gateApplies, classifyScreenContext } from './rule-registry.mjs';

// Dirty shadow detector: a single layer doing all the work with a big
// blur and strong opacity reads as a grey halo on all four sides.
// Layered tokens (hairline, contact, penumbra, ambient) and var()
// references pass. Supporting evidence only, the LLM still judges.
export function countDirtyShadows(text) {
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


export function sanitizeFixHtml(html) {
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

// Deterministic repair CSS contract, injected server-side after
// sanitising so a weak repair model cannot omit it: interactive
// hover/focus-visible states, badge/trend contrast token pairs, and
// no dead "#" links (converted to honest preview buttons). Live run
// 2027-01-02 failed all five: dead filter, badge padding 2px grid,
// dead # link, badge white-on-light 1.04:1, trend green 3.13:1.
export const REPAIR_CSS_CONTRACT = `:root{--positive:#067647;--negative:#b42318;--badge-bg:#111113;--badge-text:#ffffff;--shadow-rgb:17,17,19;--shadow-chip:0 0 0 1px rgba(var(--shadow-rgb),.05),0 1px 2px rgba(var(--shadow-rgb),.04),0 2px 6px -2px rgba(var(--shadow-rgb),.04),0 6px 14px -4px rgba(var(--shadow-rgb),.03);--shadow-composer:0 0 0 1px rgba(var(--shadow-rgb),.05),0 1px 2px rgba(var(--shadow-rgb),.04),0 2px 6px -2px rgba(var(--shadow-rgb),.035),0 6px 14px -4px rgba(var(--shadow-rgb),.03),0 12px 28px -8px rgba(var(--shadow-rgb),.025);--shadow-menu:0 0 0 1px rgba(var(--shadow-rgb),.055),0 1px 2px rgba(var(--shadow-rgb),.05),0 3px 6px -2px rgba(var(--shadow-rgb),.045),0 6px 12px -3px rgba(var(--shadow-rgb),.04),0 12px 24px -6px rgba(var(--shadow-rgb),.035),0 20px 40px -12px rgba(var(--shadow-rgb),.03);--shadow-modal:0 0 0 1px rgba(var(--shadow-rgb),.06),0 2px 4px rgba(var(--shadow-rgb),.05),0 6px 12px -3px rgba(var(--shadow-rgb),.05),0 12px 24px -6px rgba(var(--shadow-rgb),.045),0 24px 48px -12px rgba(var(--shadow-rgb),.04),0 40px 80px -20px rgba(var(--shadow-rgb),.03)}
body{font-family:"Plus Jakarta Sans",system-ui,-apple-system,sans-serif}
button,input,textarea,select{font:inherit}
.chip,.tag,.pill{padding:4px 10px;display:inline-flex;align-items:center;justify-content:center}
:where(button,a,[role="button"],select,input,textarea,[tabindex]):hover{filter:brightness(.97)}
:where(button,a,[role="button"],select,input,textarea,[tabindex]):focus-visible{outline:2px solid var(--text,#111113);outline-offset:2px}
.badge,.count-badge,[class*="badge"]{background:var(--badge-bg)!important;color:var(--badge-text)!important;padding:2px 8px!important;min-height:20px;display:inline-flex;align-items:center;justify-content:center}
.metric-trend.positive,.trend.positive,.delta.positive,.positive-delta,.trend-up{color:var(--positive)!important}
.metric-trend.negative,.trend.negative,.delta.negative,.negative-delta,.trend-down{color:var(--negative)!important}`;
// Workbench weight discipline, deterministic: dashboards are 400/500
// with 600 for exactly one main figure. Weak models repeat 600/700
// declarations and fail the gate every rebuild, so normalise before
// the gate: 700/800/bold -> 500, 600 kept only on the main-figure
// selector (or first 600 declaration), the rest -> 500.
function normalizeWorkbenchWeights(html) {
  let out = String(html || '');
  // Which 600 survives: a main-figure-ish selector if present.
  const decls = [...out.matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  let keepSel = null;
  for (const m of decls) {
    if (!/font-weight\s*:\s*600\b/i.test(m[2]) && !/font\s*:[^;}]*\b600\b/i.test(m[2])) continue;
    if (/main-figure|hero|kpi-value|metric-value|primary-figure|big-number|headline-number/i.test(m[1])) { keepSel = m[1]; break; }
    if (!keepSel) keepSel = m[1];
  }
  let kept600 = false;
  const fixWeight = (sel) => (m, pre, w) => {
    const weight = String(w).toLowerCase();
    if (weight === '600') {
      if (sel === keepSel && !kept600) { kept600 = true; return m; }
      return pre + '500';
    }
    return pre + '500'; // 700 / 800 / bold
  };
  out = out.replace(/([^{}]+)\{([^{}]*)\}/g, (whole, sel, body) => {
    let b = body.replace(/(font-weight\s*:\s*)(600|700|800|bold)\b/gi, fixWeight(sel));
    b = b.replace(/(font\s*:[^;}]*?\b)(600|700|800|bold)(?=\s+\d)/gi, fixWeight(sel));
    return sel + '{' + b + '}';
  });
  // Inline styles: no main figure there, heavy weights -> 500,
  // 600 -> 500 unless nothing kept yet.
  out = out.replace(/style\s*=\s*"([^"]*)"/gi, (whole, body) => {
    let b = body.replace(/(font-weight\s*:\s*)(600|700|800|bold)\b/gi, fixWeight('[inline]'));
    return 'style="' + b + '"';
  });
  return out;
}
export function normalizeRepairHtml(html, ctx = null) {
  let out = String(html || '');
  if (!out) return out;
  if (ctx?.isDashboard) out = normalizeWorkbenchWeights(out);
  // Dead placeholder links become honest preview buttons, never "#".
  out = out.replace(/<a\b([^>]*)\shref\s*=\s*(?:"#\s*"|'#\s*'|""|'')([^>]*)>([\s\S]*?)<\/a\s*>/gi,
    (m, before, after, inner) => `<button type="button"${before}${after}>${inner}</button>`);
  // Viewport meta is mechanics, not design: inject when missing.
  if (/<head[\s>]/i.test(out) && !/name\s*=\s*["']viewport["']/i.test(out)) {
    out = out.replace(/<head([^>]*)>/i,
      '<head$1><meta name="viewport" content="width=device-width,initial-scale=1">');
  }
  if (!out.includes('data-joe-repair-contract')) {
    const weightCss = ctx?.isDashboard
      ? '\nb,strong{font-weight:500}' : '';
    const style = `<style data-joe-repair-contract>${REPAIR_CSS_CONTRACT}${weightCss}</style>`;
    out = /<\/head\s*>/i.test(out) ? out.replace(/<\/head\s*>/i, style + '</head>')
      : style + out;
  }
  return out;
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

export function checkFixContrast(html) {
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
  const textColors = [];  // {sel, fg, ownStops, index}
  const overrides = []; // later !important colour/background rules
  rules.forEach((rule, index) => {
    const stops = backgroundStops(rule.decls['background-color'] || rule.decls.background, vars, pageBg);
    const fgA = parseColorA(rule.decls.color, vars);
    const fg = fgA ? composite(fgA, pageBg) : null;
    for (const sel of rule.selector) {
      if (stops.length) backgrounds.push({ sel, stops, hasColor: Boolean(fg) });
      if (fg) {
        textColors.push({ sel, fg, ownStops: stops, index });
        if (/^(body|html|\*|:root)$/i.test(sel)) bodyText = fg;
      }
    }
    const imp = (v) => /!important/i.test(String(v || ''));
    if (imp(rule.decls.color) || imp(rule.decls['background-color']) || imp(rule.decls.background))
      for (const sel of rule.selector)
        overrides.push({ index, classes: new Set([...sel.matchAll(/\.([\w-]+)/g)].map((x) => x[1])) });
  });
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
  for (const { sel, fg, ownStops, index } of textColors) {
    if (/^(body|html|\*|:root)$/i.test(sel)) continue;
    // A later !important contract rule on the same class wins the
    // cascade in the browser; pairing the overridden declaration
    // anyway was a false fail (badge white-on-light, trend green).
    const selClasses = new Set([...sel.matchAll(/\.([\w-]+)/g)].map((x) => x[1]));
    if (overrides.some((o) => o.index > index && [...o.classes].some((c) => selClasses.has(c)))) continue;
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

export function inferScope(message, image, codeText) {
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

export function sanitizeInventory(inv) {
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
        // Badge/chip/tag padding is an optical text inset (2px 8px
        // contract), related-items band, not layout spacing.
        if (prop.startsWith('padding') && /badge|chip|tag|pill|count/i.test(sel)
            && [1, 2, 6, 7].includes(Math.abs(v))) continue;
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
    if (/<a\b[^>]*href\s*=\s*(?:"#\s*"|'#\s*'|""|''|"#")/i.test(src)
        || /<a\b[^>]*href\s*=\s*["']\s*javascript:/i.test(src))
      out.push('Dead primary action: a link points at "#" and goes nowhere. Use a button or a real section anchor.');
    return out;
  } },
  { id: 'dirty-shadow', rules: [11], run: ({ src }) => {
    const dirty = countDirtyShadows(src);
    return dirty ? [`Dirty shadow: ${dirty} single-layer big-blur shadow(s) in repair. Flat surfaces get box-shadow:none; floating surfaces use layered tokens only.`] : [];
  } },
  { id: 'dvh', rules: [9], run: ({ src }) =>
    /dvh\b/.test(src)
      ? ['Layout shift: dvh-sized element in mobile repair. Freeze heights in px, no dvh.'] : [] },
  { id: 'font', rules: [5, 26], run: ({ src }) => {
    const out = [];
    if (!/font-family\s*:[^;}]*Plus Jakarta Sans/i.test(src))
      out.push('Font: repair does not declare Plus Jakarta Sans. Jakarta only (rule 5), verified loaded before any craft claim (rule 26).');
    if (/font-family\s*:[^;}]*(-apple-system|BlinkMacSystemFont|Segoe UI|Roboto)/i.test(src)
        && !/font-family\s*:[^;}]*Plus Jakarta Sans/i.test(src))
      out.push('Font: system stack presented as the design font. Embed or self-host Jakarta; fallback letterforms are not the design.');
    if (/@font-face[^}]*url\(\s*["']?https?:/i.test(src))
      out.push('Font: remote @font-face. Self-host or embed the woff2 so screenshots and preview cannot silently fall back.');
    return out;
  } },
  { id: 'grid', rules: [7, 21, 25, 28], run: ({ src }) => checkGridAlignment(src) },
  // Contrast is registered for routing completeness; buildRepair runs
  // it separately because it returns readable pairs, not just failures.
  { id: 'landing-brand', rules: [31], run: ({ src }) => {
    // Landing repair must carry brand colour: a greyscale landing
    // is the dashboard path leaking into marketing. Any saturated
    // hex/hsl in CSS counts; neutrals alone fail.
    const hexes = [...src.matchAll(/#([0-9a-f]{6})\b/gi)].map(m => m[1]);
    const sat = hexes.some(h => {
      const [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
      return Math.max(r, g, b) - Math.min(r, g, b) > 40;
    }) || /hsl\(\s*\d+\s*,\s*(?:[4-9]\d|100)%/i.test(src);
    return sat ? [] : ['Landing brand: repair is greyscale. Landing sector expects brand colour: one hue family, accent on primary action and key proof only (rule 31).'];
  } },
  { id: 'landing-claims', rules: [33], run: ({ text }) => {
    const out = [];
    const fake = text.match(/loved by [\d,]+\+?|\b99\.9%|\b\d+x (?:faster|more|better)\b|trusted by [\d,]+\+?/i);
    if (fake && !/source|based on|measured|survey|as of/i.test(text))
      out.push(`Landing honesty: unsubstantiated proof "${fake[0]}" with no source, period or basis beside it. Substantiate, cut, or flag unverified (rule 33).`);
    return out;
  } },
  { id: 'landing-slop', rules: [34], run: ({ src, text }) => {
    // Rule 34 surface budgets, synthesised 2027-01-02 from upstream
    // mechanisms (see standard Sources): depth, container,
    // reassurance. Gate measures edges only; judgement stays LLM.
    const out = [];
    // CSS rules with selectors, so focus rings and floating tokens
    // are exempt while static-surface shadow is not.
    const cssRules = [...src.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .map(m => ({ sel: m[1].trim(), body: m[2] }));
    for (const { sel, body } of cssRules) {
      const sh = body.match(/box-shadow\s*:\s*([^;}]+)/i);
      if (sh && !/^none$/i.test(sh[1].trim())
          && !/var\(\s*--shadow-/i.test(sh[1])
          && !/:focus/i.test(sel)
          && !/^\s*inset\b[^,]*$/i.test(sh[1].trim()))
        out.push('Landing depth budget: shadow/glow on a static landing surface. One separation only, hairline or surface step, box-shadow:none; layered tokens are for genuinely floating layers, coloured blur is glow (rule 34).');
      if (/background(?:-clip)?\s*:[^;}]*text/i.test(body) && /gradient/i.test(body))
        out.push('Landing chrome budget: gradient text. Chrome stays solid; gradient belongs to content or material, never headline text (rule 34).');
      if (/(primary|cta|btn)/i.test(sel) && /background[^;}]*gradient/i.test(body))
        out.push('Landing chrome budget: gradient primary action. Solid brand colour carries the action; gradient spends it on atmosphere (rule 34).');
    }
    // Container budget: 3+ repeated elements, any class name, given
    // a filled rounded padded box. Real controls and real-state
    // chips are content, exempt by class vocabulary.
    const counts = {};
    for (const m of src.matchAll(/class\s*=\s*["']([^"']+)["']/gi))
      for (const c of m[1].split(/\s+/)) counts[c] = (counts[c] || 0) + 1;
    for (const [cls, n] of Object.entries(counts)) {
      if (n < 3 || /(btn|button|chip|badge|tag|pill|avatar|logo|mark|input|field|tab|nav|link)/i.test(cls)) continue;
      const rule = cssRules.find(r => new RegExp('(^|[\\s,>+~])\\.' + cls + '($|[\\s,>+~:{])').test(r.sel));
      if (rule && /background/.test(rule.body) && /border-radius/.test(rule.body) && /padding/.test(rule.body))
        out.push(`Landing container budget: nested mini-boxes (.${cls} x${n}). One card surface per visual; sequence and proof in type, lightness and spacing, at most a hairline divider (rule 34).`);
    }
    // Reassurance budget: tick rows outside pricing tables, and
    // small-print classes outside the footer. One plain true
    // sentence with the action is judgement, not gated.
    const noTable = src.replace(/<table[\s\S]*?<\/table>/gi, ' ')
      .replace(/<section[^>]*(?:id|class)\s*=\s*["'][^"']*pricing[^"']*["'][\s\S]*?<\/section>/gi, ' ');
    const ticks = (noTable.match(/[\u2713\u2714]/g) || []).length;
    const noFooter = src.replace(/<footer[\s\S]*?<\/footer>/gi, ' ');
    if (ticks >= 2 || (ticks >= 1 && /class\s*=\s*["'][^"']*\b(terms|smallprint|small-print|microcopy|tick-list|checklist|reassurance)\b/i.test(noFooter))
        || /class\s*=\s*["'][^"']*\b(terms|smallprint|small-print|microcopy|tick-list|checklist)\b/i.test(noFooter))
      out.push('Landing reassurance budget: tick list or small-print microcopy stacked under the primary action. Terms live in the button label or pricing; at most one plain true sentence, no tick repeating it; missing price is flagged in the verdict (rule 34).');
    return [...new Set(out)];
  } },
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
