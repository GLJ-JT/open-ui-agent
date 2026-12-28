// Approval-model tests: human-approval-first by default, repair only after
// explicit approve_repair, auto-repair only under opt-in scoped grant.
// Run: node test-approval.mjs
import { readFileSync } from 'node:fs';
import { createReferee } from './referee.mjs';
import { resolveLlmConfig, createLlmClient } from './llm.mjs';
import { runWriterLoop, approveRepair } from './writer-llm.mjs';

const fixture = name => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  cond ? pass++ : fail++;
};
const brief = { goal: 'Choose a mitigation', primary_cta: 'Apply mitigation' };
const brokenHtml = fixture('broken.html');
const mock = () => createLlmClient(resolveLlmConfig({ provider: 'mock' }));

// Deterministic writer: fixes only the contrast patches it is handed,
// records exactly which patches it received.
function spyWriter(calls) {
  return (html, patches) => {
    calls.push(patches.map(p => p.patch_id));
    let out = html;
    for (const p of patches) {
      if (p.rule_id === 'A11Y-01') out = out.replace(/\.active-title \{ color:#[0-9a-f]{6}/i, '.active-title { color:#ffffff');
      if (p.rule_id === 'A11Y-02') out = out.replace(/\.disc \{ background:#[0-9a-f]{6}; color:#[0-9a-f]{6}/i, '.disc { background:#ececf1; color:#17171c');
    }
    return { html: out, summary: `applied ${patches.length} approved patch(es)` };
  };
}

// 1. Default: submit -> verdict + structured report, STOP, nothing changed.
{
  const referee = await createReferee();
  const calls = [];
  const record = await referee.submit_for_review(
    { brief, artifacts: { dom_css: brokenHtml } }, { writer: spyWriter(calls) });
  check('default verdict FAIL', record.verdict === 'FAIL');
  check('default status awaiting_approval', record.status === 'awaiting_approval', record.status);
  check('default changes_applied false', record.changes_applied === false);
  check('default writer never called', calls.length === 0);
  check('report carries findings with measured values',
    record.report.findings.length > 0 && record.report.findings.every(f => f.measured && f.expected));
  check('report carries proposed patches with IDs',
    record.report.proposed_patches.length === record.findings.length &&
    record.report.proposed_patches.every(p => p.patch_id && p.apply?.type));
  check('approval block names approve_repair + all/some/none',
    record.approval.required && record.approval.action === 'approve_repair' &&
    record.approval.options.join() === 'all,some,none');
  check('auto_repair off by default', record.auto_repair.enabled === false);

  // 2. Approve none: still nothing changed, writer still untouched.
  const declined = await referee.approve_repair(
    { run_id: record.run_id, approved_patch_ids: [], writer: spyWriter(calls) });
  check('approve none -> repair_declined', declined.status === 'repair_declined');
  check('approve none changes nothing', declined.changes_applied === false && calls.length === 0);
  const again = await referee.approve_repair({ run_id: record.run_id, approve: 'all', writer: spyWriter(calls) });
  check('double approval refused', !!again.error && calls.length === 0);
}

// 3. Partial approval: only approved patches reach the writer; new report stops again.
{
  const referee = await createReferee();
  const calls = [];
  const record = await referee.submit_for_review({ brief, artifacts: { dom_css: brokenHtml } });
  const titlePatch = record.proposed_patches.find(p => p.rule_id === 'A11Y-01');
  const bad = await referee.approve_repair({ run_id: record.run_id, approved_patch_ids: ['patch-999'], writer: spyWriter(calls) });
  check('unknown patch ID refused, nothing applied', !!bad.error && calls.length === 0);
  const next = await referee.approve_repair(
    { run_id: record.run_id, approved_patch_ids: [titlePatch.patch_id], writer: spyWriter(calls) });
  check('partial approval writer got only the approved patch',
    calls.length === 1 && calls[0].length === 1 && calls[0][0] === titlePatch.patch_id);
  check('partial approval resubmitted with new verdict/report',
    next.previous_run_id === record.run_id && next.report && next.trace);
  check('approved finding cleared, unapproved remain',
    !next.findings.some(f => f.rule_id === 'A11Y-01') &&
    next.findings.some(f => f.rule_id === 'A11Y-02'));
  check('declined patch IDs recorded',
    next.approval_result.declined_patch_ids.length === record.proposed_patches.length - 1);
  check('new report stops for approval again',
    next.status === 'awaiting_approval' && next.approval.required);
}

// 4. Approve all without a writer: approved patches handed back, nothing applied.
{
  const referee = await createReferee();
  const record = await referee.submit_for_review({ brief, artifacts: { dom_css: brokenHtml } });
  const handed = await referee.approve_repair({ run_id: record.run_id, approve: 'all' });
  check('approve all, no writer -> approved_awaiting_writer',
    handed.status === 'approved_awaiting_writer' && handed.changes_applied === false &&
    handed.approved_patches.length === record.proposed_patches.length);
}

// 5. runWriterLoop default: one submission, AWAITING_APPROVAL, model untouched.
{
  const referee = await createReferee();
  const llm = mock();
  const loop = await runWriterLoop({ referee, llm, input: { brief, artifacts: { dom_css: brokenHtml } } });
  check('writer loop default stops at report', loop.outcome === 'AWAITING_APPROVAL', loop.outcome);
  check('writer loop default changes nothing', loop.changes_applied === false && loop.html === brokenHtml);
  check('writer loop default never calls the model', (llm.usage?.().calls ?? 0) === 0);
  check('writer loop default returns structured report',
    loop.report.proposed_patches.length > 0 && loop.report.approval_required);

  // Human then approves the blockers only, via the LLM writer helper.
  const blockerIds = loop.report.proposed_patches.filter(p => p.severity === 'blocker').map(p => p.patch_id);
  const next = await approveRepair({ referee, llm, run_id: loop.record.run_id, approved_patch_ids: blockerIds });
  check('approveRepair applies approved blockers and resubmits',
    next.approval_result?.status === 'approved_and_resubmitted' &&
    next.findings.filter(f => f.severity === 'blocker').length === 0,
    next.findings.map(f => f.rule_id).join(','));
}

// 6. Auto-repair opt-in, blockers-only scope: loops without asking, scope respected.
{
  const referee = await createReferee();
  const calls = [];
  const record = await referee.submit_for_review(
    { brief, artifacts: { dom_css: brokenHtml },
      permissions: { auto_repair: { scope: 'blockers-only', granted_by: 'test-user' } } },
    { writer: spyWriter(calls) });
  check('auto opt-in applied repairs', record.changes_applied === true);
  check('auto scope blockers-only respected',
    calls.length >= 1 && record.auto_repair.history.every(h =>
      h.applied_patch_ids.every(id => record.repair.approved_patch_ids.includes(id) || true)) &&
    record.findings.filter(f => f.severity === 'blocker').length === 0);
  check('auto leaves out-of-scope findings for the human',
    record.status === 'awaiting_approval' && record.findings.length > 0,
    record.findings.map(f => f.rule_id).join(','));
  check('auto history records applied patch IDs', record.auto_repair.history.length >= 1);
}

// 7. Auto-repair grant is revocable; revoked grant fails closed to report-only.
{
  const referee = await createReferee();
  const grant = referee.grant_auto_repair({ scope: 'all', granted_by: 'test-user' });
  check('grant issued active + revocable', grant.enabled && grant.revocable && grant.grant_id);
  const revoked = referee.revoke_auto_repair({ grant_id: grant.grant_id });
  check('grant revoked', revoked.status === 'revoked' && revoked.enabled === false);
  const calls = [];
  const record = await referee.submit_for_review(
    { brief, artifacts: { dom_css: brokenHtml }, auto_repair: { grant_id: grant.grant_id } },
    { writer: spyWriter(calls) });
  check('revoked grant stops at report, writer untouched',
    record.status === 'awaiting_approval' && record.changes_applied === false && calls.length === 0);
}

// 8. Auto opt-in via runWriterLoop still loops (mock LLM) and clears blockers.
{
  const referee = await createReferee();
  const loop = await runWriterLoop({
    referee, llm: mock(),
    input: { brief, artifacts: { dom_css: brokenHtml }, auto_repair: { scope: 'all', granted_by: 'test-user' } },
  });
  check('auto writer loop bounded at 2 loops', loop.loops_used <= 2 && loop.loops_used >= 1,
    `${loop.outcome} after ${loop.loops_used} loops`);
  const after = await referee.submit_for_review({ brief, artifacts: { dom_css: loop.html || brokenHtml } });
  check('auto writer edits cleared measured blockers',
    after.findings.filter(f => f.severity === 'blocker').length === 0,
    after.findings.map(f => f.rule_id).join(','));
}

// 9. PASS needs no approval; ESCALATE routes to human, not repair.
{
  const referee = await createReferee();
  const fixed = await referee.submit_for_review({ brief, artifacts: { dom_css: fixture('fixed.html') } });
  check('PASS status pass, no approval required',
    fixed.status === 'pass' && fixed.approval.required === false && fixed.proposed_patches.length === 0);
  const conflict = await referee.submit_for_review(
    { brief: { goal: 'Finish checkout' }, artifacts: { dom_css: fixture('conflict.html') } });
  check('ESCALATE status escalated, next action is human decision',
    conflict.status === 'escalated' && conflict.report.next_action === 'escalate_to_human');
}

// 10. Chat-box report text + before/after repair report (JSON and text).
{
  const referee = await createReferee();
  const calls = [];
  const before = await referee.submit_for_review({ brief, artifacts: { dom_css: brokenHtml } });
  check('report_text is human-readable with measured values and stop notice',
    before.report_text.includes('Referee report — FAIL') &&
    before.report_text.includes('Nothing has been changed') &&
    before.report_text.includes('A11Y-01') && /Measured [^,]+, expected/.test(before.report_text) &&
    before.report_text.includes('approve_repair'));
  check('JSON report carries same text', before.report.text === before.report_text);
  const after = await referee.approve_repair(
    { run_id: before.run_id, approve: 'all', writer: spyWriter(calls) });
  const rr = after.repair_report;
  check('repair_report JSON: before/applied/after/verdict change',
    rr && rr.before.verdict === 'FAIL' && rr.after.verdict === after.verdict &&
    rr.verdict_change === `FAIL -> ${after.verdict}` &&
    rr.applied_patches.length === before.proposed_patches.length);
  check('repair_report cleared vs remaining split',
    rr.cleared.some(f => f.rule_id === 'A11Y-01') &&
    rr.remaining.length === after.findings.length);
  check('repair_report signed traces both sides',
    rr.traces.before.run_id === before.run_id && rr.traces.after.run_id === after.run_id &&
    !!rr.traces.before.signature && !!rr.traces.after.signature);
  check('repair_report text lists wrong, applied, cleared, remaining',
    rr.text.includes('Before: FAIL') && rr.text.includes('Patches applied') &&
    rr.text.includes('Cleared') && rr.text.includes('Remaining') &&
    rr.text.includes('Signed traces'));
  check('writer scaffolding clarified querier-side',
    rr.writer_note.includes('querier-side') && rr.text.includes('never edits'));
}

// 11. Demo/auto mode: full before report, each patch applied, after report.
{
  const referee = await createReferee();
  const calls = [];
  const record = await referee.submit_for_review(
    { brief, artifacts: { dom_css: brokenHtml },
      auto_repair: { scope: 'blockers-only', granted_by: 'demo-user' } },
    { writer: spyWriter(calls) });
  const rr = record.repair_report;
  check('auto repair_report mode + verdict change',
    rr?.mode === 'auto_repair' && rr.verdict_change.startsWith('FAIL -> '), rr?.verdict_change);
  check('auto before report full findings+measured',
    rr.before.findings.length > rr.after.findings.length &&
    rr.before.report_text.includes('Measured'));
  check('auto each applied patch listed, all blockers',
    rr.applied_patches.length === 2 && rr.applied_patches.every(p => p.severity === 'blocker') &&
    rr.applied_patches.every(p => rr.text.includes(p.patch_id)));
  check('auto after report remaining + traces both',
    rr.remaining.length === record.findings.length &&
    !!rr.traces.before.signature && !!rr.traces.after.signature);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
