// Rendered-DOM checker: same rule book, measured from what a real browser
// actually laid out (computed styles + bounding boxes), not declared CSS.
// Framework-agnostic: React/Vue/plain HTML all arrive here as boxes and
// colours. Input is the measurement set produced by render.mjs extract().
// Pure function, no browser needed — unit-testable with synthetic data.

import { parseColor, composite, contrastRatio, toHex, SPACING_SCALE } from './checker.mjs';

const CAP = 10; // findings per rule per pass; the rest are counted, not listed

export function checkRendered(passes, input = {}) {
  // passes: [{viewport:{name,width,height}, scheme, url, title, elements:[...],
  //           page:{scrollWidth, innerWidth, scrollHeight}}]
  const brief = input.brief || {};
  const contract = input.token_contract || null;
  const findings = [];
  const suppressed = {};
  const seen = new Map(); // dedupe key -> finding (collect viewports)
  let escalation = null;

  const add = (pass, rule_id, severity, element, measured, expected, message, repair_hint, evidence = {}) => {
    const state = pass.state || pass.viewport.name;
    const key = [rule_id, element, measured].join('|');
    if (seen.has(key)) {
      const f = seen.get(key);
      if (!f.evidence.viewports.includes(pass.viewport.name)) f.evidence.viewports.push(pass.viewport.name);
      if (!f.evidence.states.includes(state)) f.evidence.states.push(state);
      return;
    }
    const count = findings.filter(f => f.rule_id === rule_id).length;
    if (count >= CAP) { suppressed[rule_id] = (suppressed[rule_id] || 0) + 1; return; }
    const f = { rule_id, severity, element, measured, expected, message, repair_hint,
      evidence: { ...evidence, viewports: [pass.viewport.name], states: [state], scheme: pass.scheme } };
    seen.set(key, f);
    findings.push(f);
  };

  // token contract palette
  let palette = null;
  if (contract) {
    palette = new Map();
    const collect = obj => {
      for (const [k, v] of Object.entries(obj || {})) {
        if (typeof v === 'string' && parseColor(v)) palette.set(toHex(parseColor(v)), k);
        else if (v && typeof v === 'object') collect(v.$value ? { [k]: v.$value } : v);
      }
    };
    collect(contract.colors || contract);
    if (!palette.size) palette = null;
  }

  const allTypeSizes = new Set();
  let totalElements = 0, uncertainBg = 0;

  for (const pass of passes) {
    const els = pass.elements.filter(e => e.box && e.box.w > 0 && e.box.h > 0);
    totalElements += els.length;
    const ref = e => e.ref;

    // page-level horizontal overflow (the left-clipping / sideways-scroll bug)
    if (pass.page.scrollWidth > pass.page.innerWidth + 2) {
      const offenders = els.filter(e => e.box.x + e.box.w > pass.page.innerWidth + 2 && e.box.x < pass.page.innerWidth)
        .slice(0, 3).map(ref).join(', ');
      add(pass, 'LAY-OVERFLOW', 'major', 'page',
        `content ${pass.page.scrollWidth}px wide in a ${pass.page.innerWidth}px viewport`,
        'no horizontal scroll', `Page scrolls sideways at ${pass.viewport.name} width.${offenders ? ' Widest: ' + offenders + '.' : ''}`,
        'Find the element wider than the viewport; constrain width, allow wrap, clip overflow on the container.',
        { scroll_width: pass.page.scrollWidth, inner_width: pass.page.innerWidth });
    }

    for (const e of els) {
      const text = (e.text || '').trim();
      // contrast, incl. whatever dark/active state actually rendered
      if (text && e.color) {
        if (e.bg_uncertain) uncertainBg++;
        else if (e.bg) {
          const fg = parseColor(e.color);
          let bg = parseColor(e.bg);
          if (fg && bg && e.stack_bg) {
            const stackBg = parseColor(e.stack_bg);
            // paint-stack surface (sliding pill) rescues an apparent failure
            if (stackBg && contrastRatio(fg, stackBg) > contrastRatio(fg, bg)) bg = stackBg;
          }
          if (fg && bg) {
            const ratio = contrastRatio(fg, bg);
            const large = e.font_px >= 24 || (e.font_px >= 18.66 && e.font_weight >= 700);
            const isDisc = text.length <= 2 && (e.radius >= Math.min(e.box.w, e.box.h) / 2 - 1) &&
              e.box.w <= 40 && e.box.h <= 40;
            if (isDisc && ratio < 3) {
              add(pass, 'A11Y-02', 'blocker', ref(e), `${ratio.toFixed(2)}:1`, '>=3:1',
                `Number/badge "${text}" is ${toHex(composite(fg, bg))} on ${toHex(bg)} as rendered — invisible at a glance.`,
                'Make the glyph white on the dark disc, or the disc light with a dark glyph.',
                { fg: toHex(composite(fg, bg)), bg: toHex(bg), ratio: +ratio.toFixed(2), box: e.box });
            } else if (!isDisc && ratio < (large ? 3 : 4.5)) {
              add(pass, 'A11Y-01', 'blocker', ref(e), `${ratio.toFixed(2)}:1`, large ? '>=3:1 (large text)' : '>=4.5:1',
                `Text "${text.slice(0, 40)}" renders ${toHex(composite(fg, bg))} on ${toHex(bg)} (${pass.scheme} scheme).`,
                'Set text to a colour that passes on this surface in this state (white on dark, near-black on light).',
                { fg: toHex(composite(fg, bg)), bg: toHex(bg), ratio: +ratio.toFixed(2), font_px: e.font_px, box: e.box });
            }
          }
        }
        if (e.font_px) allTypeSizes.add(Math.round(e.font_px));
        // eyebrow / dot-metadata
        const tracked = e.letter_spacing_px >= 0.8;
        const eyebrow = /eyebrow|kicker|overline/.test(e.classes || '') ||
          (e.font_px <= 11 && (e.text_transform === 'uppercase' || tracked));
        const dotMeta = e.font_px <= 12 && /\s[·•]\s/.test(text);
        if (eyebrow || dotMeta) {
          add(pass, 'GND-05', 'major', ref(e), `${Math.round(e.font_px)}px${dotMeta ? ', dot-separated' : ', tracked caps'}`,
            'grouping/size carries it', `"${text.slice(0, 40)}" is explanatory tiny text.`,
            'Delete it; use size, weight and grouping, simple contextual copy only.', { box: e.box });
        }
      }

      // target size from the real box
      if (e.interactive && (e.box.h < 24 || e.box.w < 24)) {
        add(pass, 'A11Y-03', 'blocker', ref(e), `${Math.round(e.box.w)}x${Math.round(e.box.h)}px rendered`,
          '>=24x24px (44 preferred)', 'Interactive target renders smaller than the WCAG minimum.',
          'Grow padding/hit area to at least 44px tall on touch.', { box: e.box });
      }

      // focus visible (state walker tabs here; outline none + no shadow = invisible focus)
      if (e.focused && e.outline === 'none' && !e.shadow) {
        add(pass, 'A11Y-04', 'blocker', ref(e), 'no outline or shadow when focused', 'visible focus indicator >=2px',
          'Keyboard focus lands here with nothing to see.', 'Add a focus-visible ring; never outline:none without a replacement.',
          { box: e.box });
      }

      // clipped text: content wider/taller than its box with overflow hidden
      if (text && e.clipped) {
        add(pass, 'LAY-CLIP', 'major', ref(e), `content ${e.scroll_w}x${e.scroll_h} in ${Math.round(e.box.w)}x${Math.round(e.box.h)}px box`,
          'text fully visible or ellipsised', `Text "${text.slice(0, 40)}" is clipped by its container.`,
          'Let it wrap, grow the container, or ellipsise deliberately.', { box: e.box });
      }

      // labels
      if (e.tag === 'input' || e.tag === 'select' || e.tag === 'textarea') {
        if (e.input_type !== 'hidden' && !e.has_label) {
          add(pass, 'A11Y-07', 'major', ref(e), 'placeholder-only or unlabelled', 'visible persistent label',
            'Form field renders with no visible label.', 'Add a label above the field; placeholder becomes an example.',
            { box: e.box });
        }
      }

      // colour drift vs contract
      if (palette) {
        for (const raw of [e.color, e.own_bg]) {
          const c = parseColor(raw);
          if (c && c.a > 0 && !palette.has(toHex(c))) {
            add(pass, 'TOK-03', 'major', ref(e), toHex(c), 'a named token in the contract',
              `Rendered colour ${toHex(c)} has no receipt in the token contract.`,
              'Replace with a contract token, or add the token with a reference receipt.',
              { colour: toHex(c), box: e.box });
          }
        }
      }
    }

    // small-but-legal targets, aggregated (noise control on real sites)
    const smallTargets = els.filter(e => e.interactive && e.box.h >= 24 && e.box.h < 44 && pass.viewport.width <= 480);
    if (smallTargets.length) {
      add(pass, 'A11Y-03', 'minor', `${smallTargets.length} touch targets`,
        `${smallTargets.length} targets 24-43px tall on phone`, '>=44px tall',
        'Legal but fiddly touch targets.', 'Grow hit areas to 44px where they are primary actions.',
        { examples: smallTargets.slice(0, 3).map(ref) });
    }

    // spacing from real sibling gaps
    const gapCounts = new Map();
    const byParent = new Map();
    for (const e of els) {
      if (e.parent_idx === undefined || e.parent_idx === null) continue;
      // only designed spacing: flex/grid siblings. Block-flow gaps are
      // margins + line-height, not a spacing-scale decision.
      if (!/flex|grid/.test(e.parent_display || '')) continue;
      if (!byParent.has(e.parent_idx)) byParent.set(e.parent_idx, []);
      byParent.get(e.parent_idx).push(e);
    }
    for (const sibs of byParent.values()) {
      const sorted = [...sibs].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
      for (let i = 1; i < sorted.length; i++) {
        const a = sorted[i - 1].box, b = sorted[i].box;
        const vGap = Math.round(b.y - (a.y + a.h));
        const hGap = Math.round(b.x - (a.x + a.w));
        const gap = vGap > 1 && Math.abs(a.x - b.x) < 4 ? vGap
          : hGap > 1 && Math.abs(a.y - b.y) < 4 ? hGap : null;
        if (gap !== null && gap > 3 && gap <= 64 && !SPACING_SCALE.includes(gap)) {
          gapCounts.set(gap, (gapCounts.get(gap) || 0) + 1);
        }
      }
    }
    for (const [gap, n] of [...gapCounts].sort((a, b) => b[1] - a[1]).slice(0, 5)) {
      const nearest = SPACING_SCALE.reduce((a, b) => Math.abs(b - gap) < Math.abs(a - gap) ? b : a);
      add(pass, 'TOK-01', 'major', 'layout gaps', `${gap}px gap x${n}`, `scale ${SPACING_SCALE.slice(1).join('/')}`,
        `${gap}px rendered gaps are near-miss spacing.`, `Snap to ${nearest}px.`,
        { value: gap, snap_to: nearest, occurrences: n });
    }

    // overlapping text (non-ancestor pairs)
    const textEls = els.filter(e => (e.text || '').trim() && e.box.w > 8 && e.box.h > 8).slice(0, 400);
    outer: for (let i = 0; i < textEls.length; i++) {
      for (let j = i + 1; j < textEls.length; j++) {
        const a = textEls[i], b = textEls[j];
        if (a.ancestors?.includes(b.idx) || b.ancestors?.includes(a.idx)) continue;
        if (a.tag === 'label' || b.tag === 'label') continue; // label boxes wrap their control
        const ox = Math.min(a.box.x + a.box.w, b.box.x + b.box.w) - Math.max(a.box.x, b.box.x);
        const oy = Math.min(a.box.y + a.box.h, b.box.y + b.box.h) - Math.max(a.box.y, b.box.y);
        if (ox > 4 && oy >= 8 && ox * oy > 0.5 * Math.min(a.box.w * a.box.h, b.box.w * b.box.h)) {
          add(pass, 'LAY-OVERLAP', 'major', `${ref(a)} / ${ref(b)}`,
            `${Math.round(ox)}x${Math.round(oy)}px overlap`, 'no text overlap',
            `"${a.text.slice(0, 24)}" overlaps "${b.text.slice(0, 24)}" as rendered.`,
            'Fix positioning/flow so text blocks cannot collide at this width.',
            { box: a.box, other_box: b.box });
          if (findings.filter(f => f.rule_id === 'LAY-OVERLAP').length >= 5) break outer;
        }
      }
    }

    // primary CTAs: explicit markers decide; filled-button heuristic only warns
    const explicit = els.filter(e => e.data_primary || /(^|\s)(primary|cta-primary)(\s|$)/.test(e.classes || ''));
    if (explicit.length > 1 && !(pass.state || '').includes(':')) {
      const labels = explicit.map(e => (e.all_text || e.text || '').trim()).filter(Boolean);
      const briefPick = brief.primary_cta && labels.find(l => l.toLowerCase() === String(brief.primary_cta).toLowerCase());
      if (briefPick) {
        add(pass, 'GND-04', 'blocker', explicit.map(ref).join(' + '), `${explicit.length} primary CTAs`, 'exactly one',
          `Brief names "${briefPick}" as primary; the others compete with it.`,
          `Demote everything except "${briefPick}" to a quiet secondary.`, { labels, box: explicit[0].box });
      } else if (!escalation) {
        escalation = {
          reason: `${explicit.length} competing primary CTAs (${labels.join(' vs ')}) and the brief does not say which one wins. Referee will not guess.`,
          confidence: 0.48,
          options: labels.map(l => ({ choice: l, effect: `Make "${l}" the one primary; demote the rest.` })),
        };
        add(pass, 'GND-10', 'blocker', explicit.map(ref).join(' + '), `${explicit.length} primary CTAs`,
          'exactly one, or a brief that decides', 'Competing primary actions with no deciding brief.',
          'Human picks the primary; referee re-checks.', { labels, box: explicit[0].box });
      }
    }
    if (!explicit.length) {
      const filled = els.filter(e => e.interactive && e.own_bg && e.box.h >= 40 && e.box.w >= 80 &&
        (e.all_text || '').trim() && !/^(rgb\(255, 255, 255\)|rgba\(0, 0, 0, 0\))$/.test(e.own_bg));
      const inView = filled.filter(e => e.box.y < pass.viewport.height);
      if (inView.length > 2) {
        add(pass, 'GND-04', 'major', 'first viewport', `${inView.length} filled prominent actions`, 'one dominant primary',
          `First screen has ${inView.length} equally loud actions: ${inView.slice(0, 4).map(e => `"${(e.all_text || '').trim().slice(0, 24)}"`).join(', ')}.`,
          'Keep one filled primary; demote the rest to quiet secondaries.', { box: inView[0].box });
      }
    }

    // charts (DOM bars; canvas/SVG charts are noted, not measured)
    for (const chart of els.filter(e => e.data_chart || /(^|\s)chart(\s|$)/.test(e.classes || ''))) {
      const inside = els.filter(e => e.ancestors?.includes(chart.idx));
      const bars = inside.filter(e => /(^|\s)bar(\s|$)/.test(e.classes || ''));
      const hasBaseline = inside.some(e => e.data_baseline || /(^|\s)baseline(\s|$)/.test(e.classes || ''));
      const valueLabels = inside.filter(e => e.data_value_label || /(^|\s)value-label(\s|$)/.test(e.classes || ''));
      const threshold = inside.find(e => /(^|\s)threshold(\s|$)/.test(e.classes || '') || e.data_threshold);
      const thresholdLabel = inside.some(e => /(^|\s)threshold-label(\s|$)/.test(e.classes || ''));
      const problems = [];
      if (bars.length && !hasBaseline) problems.push('bars float with no baseline');
      if (bars.length && valueLabels.length < bars.length) problems.push(`only ${valueLabels.length}/${bars.length} bars labelled at the data`);
      if (threshold && !thresholdLabel) problems.push('threshold line unlabelled');
      if (problems.length) {
        add(pass, 'GND-08', 'major', ref(chart), problems.join('; '),
          'baseline, value above each bar, threshold labelled clear of data',
          'Chart cannot be read where the data is.',
          'Add a shared baseline, label values above bars, label the limit clear of the bars.',
          { box: chart.box, bars: bars.length, value_labels: valueLabels.length, baseline: hasBaseline });
      }
    }

    // decorative shadows, aggregated
    const shadowed = els.filter(e => e.shadow);
    if (shadowed.length > 3) {
      add(pass, 'GND-06', 'minor', `${shadowed.length} shadowed elements`, `${shadowed.length} box-shadows rendered`,
        'flat unless elevation matters', 'Shadows used as decoration across the page.',
        'Separate by surface lightness and gap instead.', { examples: shadowed.slice(0, 3).map(ref) });
    }
  }

  if (allTypeSizes.size > 5) {
    add(passes[0], 'TOK-02', 'major', 'view',
      `${allTypeSizes.size} type sizes (${[...allTypeSizes].sort((a, b) => a - b).join(', ')}px)`, '<=5 sizes',
      'Too many rendered type sizes; hierarchy dissolves.',
      'Demote secondary text, keep one dominant size.', { sizes: [...allTypeSizes].sort((a, b) => a - b) });
  }

  const blockers = findings.filter(f => f.severity === 'blocker').length;
  const majors = findings.filter(f => f.severity === 'major').length;
  const minors = findings.filter(f => f.severity === 'minor').length;
  const confidence = escalation ? escalation.confidence
    : Math.min(0.97, 0.65 + Math.min(totalElements, 200) / 1000 - (uncertainBg ? 0.05 : 0));
  const verdict = escalation ? 'ESCALATE'
    : (blockers > 0 || majors >= 3) ? 'FAIL'
    : (majors > 0 || minors > 0) ? 'PASS_WITH_WARNINGS' : 'PASS';

  return {
    verdict, confidence: +confidence.toFixed(2), findings,
    stats: { elements: totalElements, blockers, majors, minors,
      type_sizes: [...allTypeSizes].sort((a, b) => a - b),
      suppressed, text_over_image_unmeasured: uncertainBg,
      passes: passes.map(p => ({ viewport: p.viewport.name, scheme: p.scheme, url: p.url, title: p.title })) },
    ...(escalation ? { escalation } : {}),
  };
}
