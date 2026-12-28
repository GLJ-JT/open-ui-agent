// Referee deterministic checker — runs identically in Node and the browser.
// Input is HTML (with <style> and/or inline styles). It parses the markup,
// resolves a deliberately small but real slice of CSS (tag/class/id/descendant
// selectors, specificity, inline styles, inheritance for text properties),
// then measures: contrast, target size, spacing scale, type sizes, eyebrows,
// primary CTAs, labels, chart labelling, colour drift vs a token contract.
// No LLM, no network, no dependencies. Same input -> same findings.

export const RULEBOOK_VERSION = '1.0.0';
export const SPACING_SCALE = [0, 4, 8, 12, 16, 24, 32, 48, 64];

const NAMED = {
  black: [0,0,0,1], white: [255,255,255,1], red: [255,0,0,1], green: [0,128,0,1],
  blue: [0,0,255,1], gray: [128,128,128,1], grey: [128,128,128,1],
  transparent: [0,0,0,0], inherit: null, currentcolor: null,
};

export function parseColor(raw) {
  if (!raw) return null;
  const s = String(raw).trim().toLowerCase();
  if (s in NAMED) return NAMED[s] ? { r: NAMED[s][0], g: NAMED[s][1], b: NAMED[s][2], a: NAMED[s][3] } : null;
  let m = s.match(/^#([0-9a-f]{3,8})$/);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = [...h].map(c => c + c).join('');
    if (h.length === 6) h += 'ff';
    if (h.length !== 8) return null;
    return { r: parseInt(h.slice(0,2),16), g: parseInt(h.slice(2,4),16), b: parseInt(h.slice(4,6),16), a: parseInt(h.slice(6,8),16)/255 };
  }
  m = s.match(/^rgba?\(([^)]+)\)$/);
  if (m) {
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    if (p.length < 3 || p.some(Number.isNaN)) return null;
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  }
  return null;
}

export function composite(fg, bg) {
  if (!fg) return bg;
  if (fg.a >= 1) return fg;
  return {
    r: Math.round(fg.r * fg.a + bg.r * (1 - fg.a)),
    g: Math.round(fg.g * fg.a + bg.g * (1 - fg.a)),
    b: Math.round(fg.b * fg.a + bg.b * (1 - fg.a)),
    a: 1,
  };
}

function luminance({ r, g, b }) {
  const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function contrastRatio(fg, bg) {
  const a = luminance(composite(fg, bg)), b = luminance(bg);
  const [hi, lo] = a > b ? [a, b] : [b, a];
  return (hi + 0.05) / (lo + 0.05);
}

export const toHex = c => '#' + [c.r, c.g, c.b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('');

// ---------- tiny HTML parser ----------
const VOID = new Set(['area','base','br','col','embed','hr','img','input','link','meta','source','track','wbr']);

export function parseHtml(html) {
  const root = { tag: '#root', attrs: {}, children: [], parent: null, text: '' };
  let cur = root, idx = 0;
  const re = /<!--[\s\S]*?-->|<!doctype[^>]*>|<\/?[a-zA-Z][^>]*>|[^<]+/gi;
  let m;
  while ((m = re.exec(html))) {
    const tok = m[0];
    if (tok.startsWith('<!--') || /^<!doctype/i.test(tok)) continue;
    if (!tok.startsWith('<')) { cur.text += tok; continue; }
    const close = tok.startsWith('</');
    const tag = (tok.match(/^<\/?([a-zA-Z][\w-]*)/) || [])[1]?.toLowerCase();
    if (!tag) continue;
    if (close) {
      let n = cur;
      while (n !== root && n.tag !== tag) n = n.parent;
      if (n !== root) cur = n.parent;
      continue;
    }
    const attrs = {};
    const attrSrc = tok.slice(tag.length + 1, -1);
    for (const a of attrSrc.matchAll(/([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      attrs[a[1].toLowerCase()] = a[2] ?? a[3] ?? a[4] ?? '';
    }
    const el = { tag, attrs, children: [], parent: cur, text: '', idx: idx++ };
    cur.children.push(el);
    if (tag === 'style' || tag === 'script') {
      const end = html.toLowerCase().indexOf(`</${tag}>`, re.lastIndex);
      el.text = end === -1 ? html.slice(re.lastIndex) : html.slice(re.lastIndex, end);
      re.lastIndex = end === -1 ? html.length : end + tag.length + 3;
      continue;
    }
    if (!VOID.has(tag) && !tok.endsWith('/>')) cur = el;
  }
  return root;
}

function walk(el, out = []) {
  for (const c of el.children) { out.push(c); walk(c, out); }
  return out;
}
const classes = el => (el.attrs.class || '').split(/\s+/).filter(Boolean);
const directText = el => el.text.replace(/\s+/g, ' ').trim();
const allText = el => (directText(el) + ' ' + el.children.map(allText).join(' ')).replace(/\s+/g, ' ').trim();
export const elementRef = el =>
  el.tag + (el.attrs.id ? '#' + el.attrs.id : '') +
  (classes(el).length ? '.' + classes(el).join('.') : '') +
  (directText(el) ? ` "${directText(el).slice(0, 40)}"` : '');

// ---------- tiny CSS ----------
function parseDecls(src) {
  const out = {};
  for (const part of String(src || '').split(';')) {
    const i = part.indexOf(':');
    if (i > 0) out[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim().replace(/!important$/, '').trim();
  }
  return out;
}

function parseCss(css) {
  const rules = [];
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]+\{([\s\S]*?)\}\s*\}/g, '$1');
  for (const m of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decls = parseDecls(m[2]);
    for (const sel of m[1].split(',').map(s => s.trim()).filter(Boolean)) rules.push({ sel, decls });
  }
  return rules;
}

function matchSimple(el, simple) {
  if (simple === '*') return true;
  const m = simple.match(/^([a-zA-Z][\w-]*)?((?:[.#][\w-]+)*)$/);
  if (!m) return false;
  if (m[1] && el.tag !== m[1].toLowerCase()) return false;
  for (const part of (m[2] || '').matchAll(/([.#])([\w-]+)/g)) {
    if (part[1] === '.' && !classes(el).includes(part[2])) return false;
    if (part[1] === '#' && el.attrs.id !== part[2]) return false;
  }
  return true;
}

function matches(el, sel) {
  const base = sel.replace(/::?[a-z-]+(\([^)]*\))?/gi, '').trim();
  if (!base) return false;
  const parts = base.split(/\s+/);
  if (!matchSimple(el, parts[parts.length - 1])) return false;
  let anc = el.parent;
  for (let i = parts.length - 2; i >= 0; i--) {
    while (anc && anc.tag !== '#root' && !matchSimple(anc, parts[i])) anc = anc.parent;
    if (!anc || anc.tag === '#root') return false;
    anc = anc.parent;
  }
  return true;
}

const specificity = sel =>
  (sel.match(/#/g) || []).length * 100 + (sel.match(/\./g) || []).length * 10 + (/^[a-z]/i.test(sel.trim()) ? 1 : 0);

function computedStyle(el, rules) {
  if (el._style) return el._style;
  const style = {};
  const applicable = rules
    .filter(r => !/:(hover|focus|active|disabled|visited)/.test(r.sel) && matches(el, r.sel))
    .sort((a, b) => specificity(a.sel) - specificity(b.sel));
  for (const r of applicable) Object.assign(style, r.decls);
  Object.assign(style, parseDecls(el.attrs.style));
  // inheritance for text properties
  const parent = el.parent && el.parent.tag !== '#root' ? computedStyle(el.parent, rules) : {};
  for (const prop of ['color', 'font-size', 'font-weight', 'letter-spacing', 'text-transform', 'font-family']) {
    if (style[prop] === undefined && parent[prop] !== undefined) style[prop] = parent[prop];
  }
  el._style = style;
  return style;
}

function backgroundOf(el, rules) {
  let n = el;
  while (n && n.tag !== '#root') {
    const s = computedStyle(n, rules);
    const c = parseColor(s['background-color'] || (s.background || '').split(/\s+/).find(t => parseColor(t)));
    if (c && c.a > 0) {
      // composite over whatever is behind it
      const behind = n.parent && n.parent.tag !== '#root' ? backgroundOf(n.parent, rules) : { r: 255, g: 255, b: 255, a: 1 };
      return composite(c, behind);
    }
    n = n.parent;
  }
  return { r: 255, g: 255, b: 255, a: 1 };
}

const px = v => {
  if (v === undefined) return null;
  const m = String(v).trim().match(/^(-?[\d.]+)(px|rem|em)?$/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  return m[2] === 'rem' || m[2] === 'em' ? n * 16 : n;
};

// ---------- the checks ----------
export function checkSubmission(input) {
  const html = input?.artifacts?.dom_css || input?.html || '';
  const brief = input?.brief || {};
  const contract = input?.token_contract || null;
  const findings = [];
  const add = (rule_id, severity, element, measured, expected, message, repair_hint, evidence = {}) =>
    findings.push({ rule_id, severity, element, measured, expected, message, repair_hint, evidence });

  if (!html.trim()) {
    return { verdict: 'ESCALATE', confidence: 0, findings: [], stats: {},
      escalation: { reason: 'No HTML/CSS submitted; nothing measurable to judge.', confidence: 0, options: [] } };
  }

  const root = parseHtml(html);
  const elements = walk(root);
  const cssText = elements.filter(e => e.tag === 'style').map(e => e.text).join('\n');
  const rules = parseCss(cssText);
  const visible = elements.filter(e => {
    const s = computedStyle(e, rules);
    return s.display !== 'none' && s.visibility !== 'hidden' && !['style','script','head','meta','link','title'].includes(e.tag);
  });

  // A11Y-01 / A11Y-02 contrast (incl. active/dark states: whatever colours the
  // submitted state actually carries are what gets measured)
  for (const el of visible) {
    const text = directText(el);
    if (!text) continue;
    const s = computedStyle(el, rules);
    const fg = parseColor(s.color) || { r: 0, g: 0, b: 0, a: 1 };
    const bg = backgroundOf(el, rules);
    const ratio = contrastRatio(fg, bg);
    const size = px(s['font-size']) ?? 16;
    const weight = parseInt(s['font-weight']) || (s['font-weight'] === 'bold' ? 700 : 400);
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const isDisc = text.length <= 2 && (/50%|999/.test(s['border-radius'] || '') || classes(el).some(c => /disc|badge|dot|pill-num/.test(c)));
    if (isDisc) {
      if (ratio < 3) add('A11Y-02', 'blocker', elementRef(el), `${ratio.toFixed(2)}:1`, '>=3:1',
        `Number/badge "${text}" is ${toHex(composite(fg, bg))} on ${toHex(bg)} — invisible at a glance.`,
        'Make the glyph white on the dark disc, or the disc light with a dark glyph.',
        { fg: toHex(composite(fg, bg)), bg: toHex(bg), ratio: +ratio.toFixed(2), idx: el.idx });
    } else if (ratio < (large ? 3 : 4.5)) {
      add('A11Y-01', 'blocker', elementRef(el), `${ratio.toFixed(2)}:1`, large ? '>=3:1 (large text)' : '>=4.5:1',
        `Text "${text.slice(0, 40)}" is ${toHex(composite(fg, bg))} on ${toHex(bg)}.`,
        'Set text to a colour that passes on this surface (white on dark, near-black on light).',
        { fg: toHex(composite(fg, bg)), bg: toHex(bg), ratio: +ratio.toFixed(2), font_px: size, idx: el.idx });
    }
  }

  // A11Y-03 target size
  for (const el of visible.filter(e => ['button','a','input','select','textarea'].includes(e.tag) || e.attrs.role === 'button')) {
    const s = computedStyle(el, rules);
    const pad = (s.padding || '').split(/\s+/).map(px);
    const padY = px(s['padding-top']) ?? (pad.length ? pad[0] : null);
    const padB = px(s['padding-bottom']) ?? (pad.length > 2 ? pad[2] : padY);
    const font = px(s['font-size']) ?? 16;
    const height = px(s.height) ?? px(s['min-height']) ?? (padY !== null ? font * 1.2 + padY + (padB ?? padY) : null);
    const width = px(s.width) ?? px(s['min-width']);
    if ((height !== null && height < 24) || (width !== null && width < 24)) {
      add('A11Y-03', 'blocker', elementRef(el), `${width ? Math.round(width) + 'x' : ''}${height ? Math.round(height) : '?'}px`, '>=24x24px (44 preferred)',
        'Interactive target is smaller than the WCAG minimum.', 'Grow padding/hit area to at least 44px tall on touch.',
        { idx: el.idx, height, width });
    }
  }

  // A11Y-04 focus visible
  const killsOutline = rules.some(r => /^(none|0)/.test(r.decls.outline || ''));
  const hasFocus = rules.some(r => /:focus/.test(r.sel) && (r.decls.outline || r.decls['box-shadow'] || r.decls.border));
  if (killsOutline && !hasFocus) {
    add('A11Y-04', 'blocker', 'stylesheet', 'outline:none, no :focus rule', 'visible focus indicator',
      'Focus outline removed with no replacement.', 'Add a :focus-visible ring.', {});
  }

  // A11Y-07 visible labels
  const labelFors = new Set(elements.filter(e => e.tag === 'label' && e.attrs.for).map(e => e.attrs.for));
  for (const el of visible.filter(e => ['input','select','textarea'].includes(e.tag) && e.attrs.type !== 'hidden')) {
    let wrapped = false, n = el.parent;
    while (n && n.tag !== '#root') { if (n.tag === 'label') wrapped = true; n = n.parent; }
    if (!wrapped && !(el.attrs.id && labelFors.has(el.attrs.id)) && !el.attrs['aria-label']) {
      add('A11Y-07', 'major', elementRef(el), 'placeholder-only or unlabelled', 'visible persistent label',
        'Form field has no visible label.', 'Add a label above the field; placeholder becomes an example.',
        { idx: el.idx });
    }
  }

  // TOK-01 spacing scale (stylesheet + inline)
  const spacingProps = ['margin','margin-top','margin-right','margin-bottom','margin-left',
    'padding','padding-top','padding-right','padding-bottom','padding-left','gap','row-gap','column-gap'];
  const seenSpacing = new Set();
  const checkSpacing = (decls, where) => {
    for (const prop of spacingProps) {
      if (!decls[prop]) continue;
      for (const tok of decls[prop].split(/\s+/)) {
        const v = px(tok);
        if (v === null || v === 0) continue;
        if (!SPACING_SCALE.includes(Math.abs(v)) && !seenSpacing.has(prop + v)) {
          seenSpacing.add(prop + v);
          const nearest = SPACING_SCALE.reduce((a, b) => Math.abs(b - Math.abs(v)) < Math.abs(a - Math.abs(v)) ? b : a);
          add('TOK-01', 'major', where, `${prop}: ${v}px`, `scale ${SPACING_SCALE.slice(1).join('/')}`,
            `${v}px is a near-miss spacing value.`, `Snap to ${nearest}px.`, { property: prop, value: v, snap_to: nearest });
        }
      }
    }
  };
  for (const r of rules) checkSpacing(r.decls, r.sel);
  for (const el of visible) checkSpacing(parseDecls(el.attrs.style), elementRef(el));

  // TOK-02 type sizes
  const sizes = new Set();
  for (const el of visible) { const v = px(computedStyle(el, rules)['font-size']); if (v) sizes.add(v); }
  if (sizes.size > 5) {
    add('TOK-02', 'major', 'view', `${sizes.size} type sizes (${[...sizes].sort((a,b)=>a-b).join(', ')}px)`, '<=5 sizes',
      'Too many type sizes; hierarchy dissolves.', 'Demote secondary text, keep one dominant size.', { sizes: [...sizes] });
  }

  // TOK-03 / GND-01 colour drift vs token contract (evidence receipts)
  if (contract) {
    const palette = new Map();
    const collect = obj => {
      for (const [k, v] of Object.entries(obj || {})) {
        if (typeof v === 'string' && parseColor(v)) palette.set(toHex(parseColor(v)), k);
        else if (v && typeof v === 'object') collect(v.$value ? { [k]: v.$value } : v);
      }
    };
    collect(contract.colors || contract);
    if (palette.size) {
      const stray = new Map();
      for (const el of visible) {
        const s = computedStyle(el, rules);
        const bgShorthand = (s.background || '').split(/\s+/).find(t => parseColor(t));
        for (const raw of [s.color, s['background-color'], bgShorthand]) {
          const c = parseColor(raw);
          if (c && c.a > 0 && !palette.has(toHex(c))) stray.set(toHex(c), elementRef(el));
        }
      }
      for (const [hex, where] of [...stray].slice(0, 5)) {
        add('TOK-03', 'major', where, hex, 'a named token in the contract',
          `Colour ${hex} has no receipt in the token contract.`,
          'Replace with a contract token, or add the token with a reference receipt.', { colour: hex });
      }
    }
  }

  // GND-04 / GND-10 primary CTA
  const primaries = visible.filter(el =>
    el.attrs['data-primary'] === 'true' || classes(el).some(c => c === 'primary' || c === 'cta-primary'));
  let escalation = null;
  if (primaries.length > 1) {
    const labels = primaries.map(el => allText(el));
    const briefPick = brief.primary_cta && labels.find(l => l.toLowerCase() === String(brief.primary_cta).toLowerCase());
    if (briefPick) {
      add('GND-04', 'blocker', primaries.map(elementRef).join(' + '), `${primaries.length} primary CTAs`, 'exactly one',
        `Brief names "${briefPick}" as primary; the others compete with it.`,
        `Demote everything except "${briefPick}" to a quiet secondary.`, { labels });
    } else {
      escalation = {
        reason: `${primaries.length} competing primary CTAs (${labels.join(' vs ')}) and the brief does not say which one wins. Referee will not guess.`,
        confidence: 0.48,
        options: labels.map(l => ({ choice: l, effect: `Make "${l}" the one primary; demote the rest.` })),
      };
      add('GND-10', 'blocker', primaries.map(elementRef).join(' + '), `${primaries.length} primary CTAs`, 'exactly one, or a brief that decides',
        'Competing primary actions with no deciding brief.', 'Human picks the primary; referee re-checks.', { labels });
    }
  }

  // GND-05 tiny eyebrow / dot-metadata
  for (const el of visible) {
    const text = directText(el);
    if (!text) continue;
    const s = computedStyle(el, rules);
    const size = px(s['font-size']) ?? 16;
    const tracked = parseFloat(s['letter-spacing']) >= 0.08 || /0\.\d+em/.test(s['letter-spacing'] || '');
    const eyebrow = classes(el).some(c => /eyebrow|kicker|overline/.test(c)) ||
      (size <= 11 && (s['text-transform'] === 'uppercase' || tracked));
    const dotMeta = size <= 12 && /\s[·•]\s/.test(text);
    if (eyebrow || dotMeta) {
      add('GND-05', 'major', elementRef(el), `${size}px${dotMeta ? ', dot-separated' : ', tracked caps'}`, 'grouping/size carries it',
        `"${text.slice(0, 40)}" is explanatory tiny text.`,
        'Delete it; use size, weight and grouping, simple contextual copy only.', { idx: el.idx });
    }
  }

  // GND-06 meaningless chrome
  const shadowed = rules.filter(r => r.decls['box-shadow'] && r.decls['box-shadow'] !== 'none');
  if (shadowed.length) {
    add('GND-06', 'minor', shadowed.map(r => r.sel).join(', '), `${shadowed.length} shadow rule(s)`, 'flat unless elevation matters',
      'Shadows used as decoration.', 'Separate by surface lightness and gap instead.', {});
  }

  // GND-08 chart labelling
  for (const chart of visible.filter(el => el.attrs['data-chart'] !== undefined || classes(el).includes('chart'))) {
    const inside = walk(chart);
    const hasBaseline = inside.some(e => e.attrs['data-baseline'] !== undefined || classes(e).includes('baseline'));
    const bars = inside.filter(e => classes(e).includes('bar'));
    const valueLabels = inside.filter(e => e.attrs['data-value-label'] !== undefined || classes(e).includes('value-label'));
    const threshold = inside.find(e => classes(e).includes('threshold') || e.attrs['data-threshold'] !== undefined);
    const thresholdLabel = inside.some(e => classes(e).includes('threshold-label'));
    const problems = [];
    if (bars.length && !hasBaseline) problems.push('bars float with no baseline');
    if (bars.length && valueLabels.length < bars.length) problems.push(`only ${valueLabels.length}/${bars.length} bars labelled at the data`);
    if (threshold && !thresholdLabel) problems.push('threshold line unlabelled');
    if (problems.length) {
      add('GND-08', 'major', elementRef(chart), problems.join('; '), 'baseline, value above each bar, threshold labelled clear of data',
        'Chart cannot be read where the data is.', 'Add a shared baseline, label values above bars, label the limit clear of the bars.',
        { idx: chart.idx, bars: bars.length, value_labels: valueLabels.length, baseline: hasBaseline });
    }
  }

  const blockers = findings.filter(f => f.severity === 'blocker').length;
  const majors = findings.filter(f => f.severity === 'major').length;
  const minors = findings.filter(f => f.severity === 'minor').length;
  const confidence = escalation ? escalation.confidence
    : Math.min(0.98, 0.6 + Math.min(visible.length, 40) / 100);
  const verdict = escalation ? 'ESCALATE'
    : (blockers > 0 || majors >= 3) ? 'FAIL'
    : (majors > 0 || minors > 0) ? 'PASS_WITH_WARNINGS' : 'PASS';

  return {
    verdict, confidence: +confidence.toFixed(2), findings,
    stats: { elements: visible.length, blockers, majors, minors, type_sizes: [...sizes].sort((a,b)=>a-b) },
    ...(escalation ? { escalation } : {}),
  };
}
