// Reflection logic, pure and testable. Deterministic JSON counts the
// facts; a background LLM reasons over grouped cases and proposes ONE
// small rule; eval then examines it; a human approves or discards.
// Reflection never writes a live rule.

import { TAXONOMY, CANDIDATE_THRESHOLD, CANDIDATE_CHANGES } from './learning.mjs';

export const REFLECT_EVERY_NEW_CASES = 20;

export function shouldReflect({ clusters, lastRunTotal = 0 }) {
  const top = Object.entries(clusters?.counts || {})
    .sort((a, b) => b[1] - a[1])[0] || [null, 0];
  const hasNew = (clusters?.total || 0) > lastRunTotal;
  const severe = hasNew && (clusters?.severe_repair_contrast || 0) >= 1;
  const repeated = hasNew && top[1] >= CANDIDATE_THRESHOLD;
  const enoughNew = (clusters?.total || 0) - lastRunTotal >= REFLECT_EVERY_NEW_CASES;
  return {
    run: Boolean(severe || repeated || enoughNew),
    reason: severe ? 'severe repair contrast'
      : repeated ? `same mistake ${top[1]} times`
      : enoughNew ? `${REFLECT_EVERY_NEW_CASES} new cases` : 'not enough cases yet',
    top_code: top[0], top_count: top[1],
  };
}

export function reflectionPrompt({ code, episodes }) {
  const cases = episodes.slice(0, 12).map((ep, i) => [
    `Case ${i + 1}: scope ${ep.scope || 'Unknown'}, verdict ${ep.verdict || '?'}`,
    `Agent said: ${ep.focal || ''}`,
    `User correction: ${ep.text || '(tapped codes only)'}`,
    `Evidence: ${(ep.evidence || []).join(' | ')}`,
  ].join('\n')).join('\n\n');
  return `You reflect on repeated Open UI Agent mistakes. Mistake code: ${code} (${TAXONOMY[code] || code}).
Deterministic suggested change: ${CANDIDATE_CHANGES[code] || ''}
Grouped shared cases, user corrections are ground truth:\n\n${cases}\n\nReturn JSON only:
{"lesson_text":"one plain rule, max 180 chars, imperative, no slop","why":"one plain sentence citing the pattern","risk":"one plain sentence, what this rule could break"}
The rule must be the smallest change that fixes this code only. Never propose changing scope rules, approval, or safety gates.`;
}

export function parseReflection(text, code, now = new Date()) {
  let data = null;
  try { data = JSON.parse(String(text || '').replace(/^```(?:json)?|```$/g, '').trim()); } catch { /* below */ }
  const lesson = String(data?.lesson_text || '').slice(0, 200).trim();
  if (!lesson) return null;
  return {
    code, label: TAXONOMY[code] || code, lesson_text: lesson,
    why: String(data?.why || '').slice(0, 240),
    risk: String(data?.risk || '').slice(0, 240),
    status: 'candidate', promoted: false,
    created_at: now.toISOString(), eval: null,
  };
}

export function evalPrompt({ candidate, testCase }) {
  return `Judge this UI screen description. Apply this candidate rule if relevant: ${candidate.lesson_text}
Screen scope submitted: ${testCase.scope}. Judge only this screen, other screens not submitted, not judged.
Screen: ${testCase.screen}
Return JSON only: {"decision":"FAIL|PASS|ESCALATE","scope":"Desktop|Mobile|Tablet|Unknown","focal":"one plain sentence","evidence":["visible evidence"]}`;
}
