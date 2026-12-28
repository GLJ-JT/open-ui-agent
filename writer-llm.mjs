// Writer agent with an LLM. Approval model: human-approval-first by default.
//
// runWriterLoop submits ONCE and returns the referee's verdict + structured
// report (findings, measured values, proposed patches) for the querying
// agent to show its user. It changes nothing. Repair happens only when:
//   - approveRepair() is called with the patch IDs the human approved
//     (all / some / none), or
//   - the user granted opt-in auto-repair (input.auto_repair /
//     permissions.auto_repair / options.auto_repair, optionally scoped e.g.
//     'blockers-only', revocable via referee.revoke_auto_repair).
// The writer never judges its own work: the referee re-measures every
// resubmission from scratch, and each new report stops for approval again
// unless an auto-repair grant is still active.

import { parseJsonLoose } from './llm.mjs';

const SYSTEM = `WRITER_AGENT. You built a UI and an independent referee failed it.
Apply ONLY the repair patches given. Do not redesign, do not add features,
do not change copy or layout beyond what a patch requires. Machine-readable
apply instructions are authoritative. Return the complete edited HTML.
JSON only: {"html":"...","summary":"what you changed, one line"}`;

export async function writerRepair(llm, { html, patches }) {
  if (!llm) throw new Error('writer needs an llm (or use writer-agent.mjs deterministic patches)');
  if (html.length > 200_000) throw new Error('html too large for writer repair (200k ceiling)');
  const res = await llm.call({
    system: SYSTEM,
    user: `Repair patches:\n${JSON.stringify(patches, null, 2)}\n<current_html>${html}</current_html>`,
    maxOutputTokens: undefined,
  });
  const raw = parseJsonLoose(res.text);
  const out = raw?.html;
  if (typeof out !== 'string' || !/<[a-z]/i.test(out)) throw new Error('writer returned no usable html');
  if (out.length > 400_000) throw new Error('writer output exceeds size ceiling');
  return { html: out, summary: String(raw.summary || '').slice(0, 200), model: res.model };
}

// Writer callback in the shape referee.approve_repair / auto-repair expects.
export function llmWriter(llm) {
  return (html, patches) => writerRepair(llm, { html, patches });
}

// Human approved (all / some / none): apply approved patches only, resubmit,
// return the new verdict/report. Approving none changes nothing.
export async function approveRepair({ referee, llm, run_id, approved_patch_ids, approve }) {
  return referee.approve_repair({ run_id, approved_patch_ids, approve, writer: llmWriter(llm) });
}

function autoRepairGranted(input, options) {
  const raw = options.auto_repair ?? input?.permissions?.auto_repair ?? input?.auto_repair;
  return !!raw && raw.enabled !== false;
}

// Default: submit -> report -> STOP (AWAITING_APPROVAL), no writer call.
// Opt-in auto-repair: bounded loop under the granted scope, max 2 loops,
// then the final report stops for a human. ESCALATE always stops.
export async function runWriterLoop({ referee, llm, input, maxLoops = 2, auto_repair } = {}) {
  const granted = autoRepairGranted(input, { auto_repair });
  if (!granted) {
    const record = await referee.submit_for_review(input);
    const outcome = record.verdict === 'PASS' || record.verdict === 'PASS_WITH_WARNINGS'
      ? record.verdict
      : record.verdict === 'ESCALATE' ? 'ESCALATE' : 'AWAITING_APPROVAL';
    return { outcome, loops_used: 0, changes_applied: false,
      history: [{ loop: 0, run_id: record.run_id, verdict: record.verdict,
        findings: record.findings.length, trace: record.trace }],
      record, report: record.report, escalation: record.escalation,
      html: input.artifacts?.dom_css };
  }
  const record = await referee.submit_for_review(input,
    { writer: llmWriter(llm), auto_repair });
  const history = (record.auto_repair?.history || []).map(h => ({
    loop: h.loop - 1, run_id: h.from_run_id, verdict: h.verdict, findings: h.findings,
    applied_patch_ids: h.applied_patch_ids, writer_summary: h.writer_summary,
  }));
  history.push({ loop: record.repair?.loop || 0, run_id: record.run_id,
    verdict: record.verdict, findings: record.findings.length, trace: record.trace });
  const outcome = record.verdict === 'PASS' || record.verdict === 'PASS_WITH_WARNINGS'
    ? record.verdict
    : record.verdict === 'ESCALATE' ? 'ESCALATE'
    : record.changes_applied ? 'FAIL' : 'AWAITING_APPROVAL';
  return { outcome, loops_used: record.repair?.loop || 0,
    changes_applied: !!record.changes_applied, history,
    record, report: record.report, escalation: record.escalation ||
      (outcome === 'FAIL' ? { reason: 'Auto-repair budget or scope exhausted; a human decides next.' } : undefined),
    html: record.html || input.artifacts?.dom_css };
}
