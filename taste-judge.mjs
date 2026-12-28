// Taste judge: the LLM layer. It ADDS findings; it never overrides measured
// code. A measured FAIL stays FAIL whatever the model says; a measured PASS
// can be downgraded by grounded taste findings; low confidence escalates
// instead of guessing.
//
// Grounding contract: every taste finding must cite an element reference or
// a screenshot region, a rule from the taste set, and a confidence. Anything
// else is rejected by the validator and counted, not shown as a finding.

import { parseJsonLoose } from './llm.mjs';

export const TASTE_RULES = {
  'GND-04': 'One dominant primary action per view; competing primaries split the decision.',
  'GND-05': 'No tiny eyebrow text or dot-separated metadata where grouping/hierarchy can carry it.',
  'GND-06': 'Flat: no decorative shadow, outline or divider where spacing/grouping does the job.',
  'GND-07': 'Linear gaze: one first answer, hierarchy from grouping, size, weight and colour; comprehensive in one screen.',
  'GND-08': 'Data labelled directly at the data; chart baseline present; threshold labelled clear of the data.',
  'GND-11': 'Plain contextual copy that aids the decision; no filler, no jargon walls.',
  'TOK-06': 'Proximity grouping: related items closer than unrelated; uniform gaps from the scale.',
  'A11Y-07': 'Visible labels for inputs and actions; placeholder is not a label.',
};

export const ESCALATE_BELOW = 0.6;

const SYSTEM = `TASTE_JUDGE. You are the taste layer of an independent UI referee.
Measured code checks have already run; you cannot override them and must not
repeat them. Judge only what code cannot measure, against this standard
(Joe Tao, rule book v1.0):
${Object.entries(TASTE_RULES).map(([id, d]) => `- ${id}: ${d}`).join('\n')}
Flat layout, grouping and hierarchy carry meaning, normal contemporary app
scale, simple contextual copy, high affordance, gaze guided linearly one
answer at a time.
Every finding MUST cite the element (selector or visible label) or a
screenshot region {x,y,w,h} in CSS pixels, a rule_id from the list above,
severity major|minor (never blocker: blockers are measured), and your
confidence 0..1. If the brief and the visual conflict, or you cannot tell,
say so with low confidence instead of guessing.
Reply with JSON only:
{"findings":[{"rule_id","severity","element","region","confidence","message","repair_hint"}],"overall_confidence":0..1}
No findings is a valid answer: {"findings":[],"overall_confidence":0.9}`;

export function validateTasteFindings(raw) {
  const accepted = [], rejected = [];
  const list = Array.isArray(raw?.findings) ? raw.findings : [];
  for (const f of list.slice(0, 12)) {
    const reasons = [];
    if (!TASTE_RULES[f?.rule_id]) reasons.push('rule_id not in taste set');
    if (!['major', 'minor'].includes(f?.severity)) reasons.push('severity must be major|minor (blockers are measured)');
    const hasElement = typeof f?.element === 'string' && f.element.trim().length > 1;
    const r = f?.region;
    const hasRegion = r && [r.x, r.y, r.w, r.h].every(v => Number.isFinite(v) && v >= 0) && r.w > 0 && r.h > 0;
    if (!hasElement && !hasRegion) reasons.push('ungrounded: no element or region cited');
    if (!(typeof f?.confidence === 'number' && f.confidence >= 0 && f.confidence <= 1)) reasons.push('confidence missing');
    if (!f?.message || !f?.repair_hint) reasons.push('message/repair_hint missing');
    if (reasons.length) { rejected.push({ finding: f, reasons }); continue; }
    accepted.push({
      rule_id: f.rule_id, severity: f.severity, source: 'taste',
      element: hasElement ? f.element.trim() : `region(${r.x},${r.y},${r.w}x${r.h})`,
      region: hasRegion ? r : null,
      confidence: f.confidence, message: String(f.message).slice(0, 400),
      repair_hint: String(f.repair_hint).slice(0, 400),
      evidence: { judged_by: 'llm', grounded: hasElement ? 'element' : 'region' },
    });
  }
  return { accepted, rejected };
}

// Merge measured + taste. Measured verdict is the floor.
export function mergeVerdicts(measured, taste) {
  const findings = [...measured.findings, ...taste.accepted];
  const lowConf = taste.accepted.filter(f => f.confidence < ESCALATE_BELOW);
  let verdict = measured.verdict;
  let escalation = measured.escalation || null;
  if (verdict !== 'FAIL' && verdict !== 'ESCALATE') {
    const majors = taste.accepted.filter(f => f.severity === 'major' && f.confidence >= ESCALATE_BELOW).length;
    if (majors >= 3) verdict = 'FAIL';
    else if (taste.accepted.length) verdict = 'PASS_WITH_WARNINGS';
  }
  if (verdict !== 'FAIL' && lowConf.length && !escalation) {
    verdict = 'ESCALATE';
    escalation = {
      reason: 'Taste judge confidence below 0.6; a human decides instead of the model guessing.',
      findings: lowConf.map(f => ({ rule_id: f.rule_id, element: f.element, confidence: f.confidence, message: f.message })),
      options: buildEscalationOptions(lowConf),
    };
  }
  return { ...measured, verdict, findings, escalation,
    taste: { accepted: taste.accepted.length, rejected: taste.rejected.length,
      overall_confidence: taste.overall_confidence ?? null } };
}

export function buildEscalationOptions(findings) {
  const f = findings[0];
  return [
    { id: 'A', label: `Accept the finding on ${f.element}`, consequence: f.repair_hint },
    { id: 'B', label: 'Override: keep as designed', consequence: 'Recorded as a human decision in the trace; referee re-checks everything else.' },
  ];
}

export async function runTasteJudge(llm, { measured, brief, screenshotBase64, domSummary, markers = '' }) {
  if (!llm) return { accepted: [], rejected: [], overall_confidence: null, skipped: 'no llm configured' };
  const user = [
    markers,
    `Brief: ${JSON.stringify(brief || {})}`,
    `Measured verdict (cannot be overridden): ${measured.verdict}`,
    `Measured findings already reported (do not repeat): ${JSON.stringify(measured.findings.map(f => f.rule_id + ' ' + f.element))}`,
    domSummary ? `Rendered elements:\n${domSummary.slice(0, 6000)}` : '',
    screenshotBase64 ? 'Screenshot attached.' : 'No screenshot; judge from element summary only, lower confidence accordingly.',
  ].join('\n');
  const res = await llm.call({ system: SYSTEM, user, imageBase64: screenshotBase64 || undefined });
  const raw = parseJsonLoose(res.text);
  if (!raw) return { accepted: [], rejected: [{ finding: null, reasons: ['model output was not valid JSON'] }],
    overall_confidence: null, model: res.model, provider: res.provider };
  const { accepted, rejected } = validateTasteFindings(raw);
  return { accepted, rejected, overall_confidence: raw.overall_confidence ?? null,
    model: res.model, provider: res.provider, usage: res.usage };
}

// Escalation phrasing: two clear human options with evidence. Deterministic
// fallback if no LLM; model only rewords, never invents a third option.
export async function phraseEscalation(llm, escalation) {
  if (!llm || !escalation) return escalation;
  try {
    const res = await llm.call({
      system: 'ESCALATION_WRITER. Turn this UI conflict into exactly two clear options a human can decide in five seconds. JSON only: {"options":[{"id":"A","label","consequence"},{"id":"B","label","consequence"}]}',
      user: JSON.stringify(escalation),
    });
    const raw = parseJsonLoose(res.text);
    if (Array.isArray(raw?.options) && raw.options.length === 2 &&
        raw.options.every(o => o.label && o.consequence)) {
      return { ...escalation, options: raw.options.map((o, i) => ({ id: i ? 'B' : 'A', label: String(o.label).slice(0, 120), consequence: String(o.consequence).slice(0, 240) })) };
    }
  } catch { /* deterministic options stand */ }
  return escalation;
}
