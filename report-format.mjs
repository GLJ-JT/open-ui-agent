// Human-readable, chat-box-friendly rendering of referee reports.
// The JSON report is the machine contract; this text is what a querying
// agent can paste straight into its user's chat so the human sees exactly
// what was wrong, what was (or was not) changed, and what remains.

export const WRITER_NOTE =
  'The writer that applies patches is querier-side: in this demo/hosted copy it is ' +
  'scaffolding supplied with the submission. In real use the querying agent applies ' +
  'approved patches in its own codebase and resubmits; the referee never edits the ' +
  "querier's build itself.";

function counts(findings) {
  const c = { blocker: 0, major: 0, minor: 0 };
  for (const f of findings || []) if (f.severity in c) c[f.severity]++;
  return c;
}
function findingKey(f) { return `${f.rule_id}|${f.element}`; }

export function summarizeRecord(record) {
  if (!record) return null;
  return {
    run_id: record.run_id,
    verdict: record.verdict,
    confidence: record.confidence,
    status: record.status,
    findings: record.findings || [],
    proposed_patches: record.proposed_patches || [],
    trace: record.trace,
    report_text: record.report_text,
  };
}

export function formatReportText(record) {
  const findings = record.findings || [];
  const patches = record.proposed_patches || [];
  const c = counts(findings);
  const lines = [];
  lines.push(`Referee report — ${record.verdict} (confidence ${record.confidence})`);
  lines.push(`Run ${record.run_id} · standard ${record.trace?.standard || 'joe-tao-v1'} ${record.trace?.standard_version || ''}`.trim());
  if (record.status === 'awaiting_approval') {
    lines.push('Nothing has been changed. This report stops here for human approval.');
  } else if (record.status === 'escalated') {
    lines.push('Nothing has been changed. The referee is escalating to a human instead of guessing.');
  } else if (record.changes_applied) {
    lines.push('Changes were applied under an approved/auto-repair permission; see the repair report.');
  } else {
    lines.push('Nothing needed changing.');
  }
  lines.push('');
  lines.push(`Findings: ${c.blocker} blocker, ${c.major} major, ${c.minor} minor`);
  if (!findings.length) lines.push('  None. This screen can ship.');
  findings.forEach((f, i) => {
    const patch = patches[i];
    lines.push(`${i + 1}. [${f.severity}] ${f.rule_id} ${f.element}`);
    lines.push(`   Measured ${f.measured}, expected ${f.expected}. ${f.message}`);
    if (patch) lines.push(`   Proposed ${patch.patch_id}: ${patch.change}`);
  });
  if (record.escalation) {
    lines.push('');
    lines.push(`Escalation: ${record.escalation.reason}`);
    for (const o of record.escalation.options || []) {
      lines.push(`  - ${o.choice || o.label}${o.consequence ? ` — ${o.consequence}` : ''}`);
    }
  }
  lines.push('');
  if (record.status === 'awaiting_approval') {
    lines.push('Next: human approves patches (all, some, or none) via approve_repair. ' +
      'Only approved patches are applied, then the screen is resubmitted for a new report.');
  } else if (record.status === 'escalated') {
    lines.push('Next: human picks an option; resubmit with the decision in the brief.');
  }
  if (record.trace) {
    lines.push(`Signed trace: ${record.trace.run_id}, input ${String(record.trace.input_hash).slice(0, 12)}…, ` +
      `findings ${String(record.trace.findings_hash).slice(0, 12)}…, rulebook ${record.trace.rulebook_version}.`);
  }
  return lines.join('\n');
}

export function buildRepairReport({ before, after, appliedPatches = [], declinedPatchIds = [], mode = 'human_approval' }) {
  const beforeFindings = before?.findings || [];
  const afterFindings = after?.findings || [];
  const afterKeys = new Set(afterFindings.map(findingKey));
  const beforeKeys = new Set(beforeFindings.map(findingKey));
  const cleared = beforeFindings.filter(f => !afterKeys.has(findingKey(f)));
  const remaining = afterFindings.filter(f => beforeKeys.has(findingKey(f)));
  const introduced = afterFindings.filter(f => !beforeKeys.has(findingKey(f)));
  const verdictChange = `${before?.verdict} -> ${after?.verdict}`;

  const lines = [];
  lines.push(mode === 'auto_repair'
    ? 'Repair report — auto-repair (opt-in/demo permission)'
    : 'Repair report — human-approved patches');
  lines.push(`Verdict: ${verdictChange}`);
  lines.push('');
  lines.push(`Before: ${before?.verdict} (run ${before?.run_id})`);
  if (!beforeFindings.length) lines.push('  No findings.');
  beforeFindings.forEach((f, i) => {
    lines.push(`${i + 1}. [${f.severity}] ${f.rule_id} ${f.element} — measured ${f.measured}, expected ${f.expected}. ${f.message}`);
  });
  lines.push('');
  lines.push(`Patches applied (${appliedPatches.length}):`);
  if (!appliedPatches.length) lines.push('  None.');
  for (const p of appliedPatches) {
    lines.push(`  - ${p.patch_id} [${p.severity}] ${p.rule_id} ${p.element}: ${p.change}`);
  }
  if (declinedPatchIds.length) {
    lines.push(`Not applied (declined or out of granted scope): ${declinedPatchIds.join(', ')}`);
  }
  lines.push('');
  lines.push(`After: ${after?.verdict} (run ${after?.run_id})`);
  lines.push(`Cleared (${cleared.length}): ${cleared.map(f => `${f.rule_id} ${f.element}`).join('; ') || 'none'}`);
  lines.push(`Remaining (${remaining.length}): ${remaining.map(f => `${f.rule_id} ${f.element} — measured ${f.measured}`).join('; ') || 'none'}`);
  if (introduced.length) {
    lines.push(`New findings introduced (${introduced.length}): ${introduced.map(f => `${f.rule_id} ${f.element}`).join('; ')}`);
  }
  lines.push('');
  lines.push(`Signed traces: before ${before?.trace?.run_id} (${before?.verdict}), after ${after?.trace?.run_id} (${after?.verdict}).`);
  lines.push(WRITER_NOTE);
  if (after?.status === 'awaiting_approval') {
    lines.push('Remaining patches stop here for human approval; nothing further has been changed.');
  }

  return {
    mode,
    verdict_change: verdictChange,
    before,
    applied_patches: appliedPatches,
    declined_patch_ids: declinedPatchIds,
    after,
    cleared,
    remaining,
    introduced,
    traces: { before: before?.trace, after: after?.trace },
    writer_note: WRITER_NOTE,
    text: lines.join('\n'),
  };
}
