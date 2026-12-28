// Referee agent: manifest actions (submit_for_review, get_findings,
// escalate_to_human, repair_handoff, approve_repair), signed verdict traces,
// and a running tally of what submitted UIs actually fail — the part that
// only exists because other agents query it. Browser + Node, no dependencies.
//
// Approval model (default): human-approval-first. A submission returns a
// verdict + structured report with proposed patches and STOPS. Nothing is
// changed. Repair happens only after approve_repair with explicit patch IDs
// (all / some / none), or under an opt-in auto_repair permission grant that
// the querying agent's user gave (scoped, revocable — see grant_auto_repair).

import { checkSubmission, RULEBOOK_VERSION } from './checker.mjs';
import { runTasteJudge, mergeVerdicts, phraseEscalation } from './taste-judge.mjs';
import { formatReportText, buildRepairReport, summarizeRecord, WRITER_NOTE } from './report-format.mjs';

export { formatReportText, buildRepairReport, WRITER_NOTE };

const enc = new TextEncoder();
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

export function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// ECDSA P-256 via WebCrypto — identical in Node 20+ and browsers.
// The private key never leaves this process/page. The public key travels in
// every trace; pin it (publish it next to the manifest) and a verdict becomes
// attributable to this referee, not just internally consistent.
export const STANDARD = { id: 'joe-tao-v1', version: '1.0.0', document: 'JOE-TAO-V1.md', machine_readable: 'standard.json' };

export const AUTO_REPAIR_SCOPES = ['blockers-only', 'major-and-above', 'all'];
const MAX_REPAIR_LOOPS = 2;

function normalizeScope(scope) {
  const s = String(scope || 'all').toLowerCase().replace(/_/g, '-');
  if (['blockers-only', 'blockers', 'blocker'].includes(s)) return 'blockers-only';
  if (['major-and-above', 'major', 'majors'].includes(s)) return 'major-and-above';
  return 'all';
}
function scopeAllows(scope, severity) {
  if (scope === 'blockers-only') return severity === 'blocker';
  if (scope === 'major-and-above') return severity === 'blocker' || severity === 'major';
  return true;
}
function clonePlain(value) {
  try { return structuredClone(value); } catch { return value && typeof value === 'object' ? { ...value } : value; }
}
// Stored submission context must never carry key material.
function cleanInput(input) {
  const clean = clonePlain(input || {});
  if (clean && typeof clean === 'object') {
    delete clean.llm; delete clean.llm_key; delete clean.apiKey; delete clean.api_key;
  }
  return clean;
}

export async function createReferee({ keyPair, recordSink = null } = {}) {
  const keys = keyPair || await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const publicJwk = await crypto.subtle.exportKey('jwk', keys.publicKey);
  const runs = new Map();      // run_id -> public record
  const contexts = new Map();  // run_id -> {input, patches, loop, decision, resubmit}
  const grants = new Map();    // grant_id -> auto-repair permission grant
  const tally = { submissions: 0, verdicts: {}, rule_failures: {} };
  let seq = 0, grantSeq = 0;

  async function signTrace(payload) {
    const sig = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, enc.encode(canonical(payload)));
    return { ...payload, public_key_jwk: publicJwk, signature: b64(sig) };
  }

  // --- Auto-repair permission -------------------------------------------------
  // Opt-in only. The querying agent may set auto_repair ONLY when its user
  // granted that permission; scope bounds what may be applied without asking
  // again (e.g. 'blockers-only'). Grants are revocable at any time and are
  // re-checked before every repair loop, so revocation stops the loop.
  function grant_auto_repair({ scope = 'all', granted_by = 'querier-user', max_loops = MAX_REPAIR_LOOPS } = {}) {
    const grant = {
      grant_id: `grant-${++grantSeq}`,
      enabled: true,
      scope: normalizeScope(scope),
      granted_by,
      max_loops: Math.min(Math.max(1, max_loops | 0), MAX_REPAIR_LOOPS),
      revocable: true,
      status: 'active',
      granted_at: new Date().toISOString(),
    };
    grants.set(grant.grant_id, grant);
    return { ...grant };
  }
  function revoke_auto_repair({ grant_id } = {}) {
    const grant = grants.get(grant_id);
    if (!grant) return { error: `unknown grant_id ${grant_id}` };
    grant.enabled = false;
    grant.status = 'revoked';
    grant.revoked_at = new Date().toISOString();
    return { grant_id, enabled: false, status: 'revoked', note: 'Auto-repair permission revoked; further submissions stop at the report for human approval.' };
  }
  function grantActive(auto) {
    if (!auto?.enabled) return false;
    if (!auto.grant_id) return true; // per-submission opt-in
    const grant = grants.get(auto.grant_id);
    return !!grant && grant.enabled && grant.status === 'active';
  }
  // Resolve the permission for a submission. Fail closed: an unknown or
  // revoked grant means human-approval-first, never silent auto-repair.
  function resolveAutoRepair(input, options = {}) {
    const raw = options.auto_repair ?? input?.permissions?.auto_repair ?? input?.auto_repair;
    const disabled = { enabled: false, scope: null, grant_id: null, revocable: true,
      note: 'No auto-repair permission. Report only; repair needs approve_repair.' };
    if (!raw) return disabled;
    if (typeof raw === 'object' && raw.grant_id) {
      const grant = grants.get(raw.grant_id);
      if (!grant || !grant.enabled) {
        return { ...disabled, grant_id: raw.grant_id, status: 'revoked_or_unknown',
          note: 'Auto-repair grant is revoked or unknown; stopping at the report for human approval.' };
      }
      return { enabled: true, scope: grant.scope, grant_id: grant.grant_id,
        granted_by: grant.granted_by, max_loops: grant.max_loops, revocable: true, status: 'active' };
    }
    if (raw === true || (typeof raw === 'object' && raw.enabled !== false)) {
      return { enabled: true,
        scope: normalizeScope(typeof raw === 'object' ? raw.scope : options.auto_repair_scope),
        grant_id: null,
        granted_by: (typeof raw === 'object' && raw.granted_by) || 'querier-user',
        max_loops: Math.min((typeof raw === 'object' && raw.max_loops) || MAX_REPAIR_LOOPS, MAX_REPAIR_LOOPS),
        revocable: true, status: 'active',
        note: 'Per-submission opt-in. The querying agent must only set this when its user granted auto-repair.' };
    }
    return disabled;
  }

  // --- Proposed patches -------------------------------------------------------
  // Bounded, targeted, rule-referenced. Each patch carries a stable patch_id
  // (scoped to its run) and a machine-readable `apply`. Patches are proposals:
  // generating them changes nothing.
  function buildPatches(findings) {
    return (findings || []).map((f, i) => {
      const base = { patch_id: `patch-${i + 1}`, rule_id: f.rule_id, severity: f.severity,
        source: f.source || 'measured', element: f.element, change: f.repair_hint,
        measured: f.measured, expected: f.expected };
      switch (f.rule_id) {
        case 'A11Y-01': case 'A11Y-02': {
          const darkSurface = f.evidence?.bg && parseInt(f.evidence.bg.slice(1, 3), 16) < 128;
          return { ...base, apply: { type: 'set-text-colour', to: darkSurface ? '#ffffff' : '#17171c', from: f.evidence?.fg } };
        }
        case 'TOK-01': return { ...base, apply: { type: 'snap-spacing', property: f.evidence?.property, from_px: f.evidence?.value, to_px: f.evidence?.snap_to } };
        case 'GND-05': return { ...base, apply: { type: 'remove-element' } };
        case 'GND-08': return { ...base, apply: { type: 'fix-chart', add: ['baseline', 'value-label-above-each-bar', 'threshold-label-clear-of-data'] } };
        case 'GND-06': return { ...base, apply: { type: 'remove-shadow' } };
        case 'A11Y-03': return { ...base, apply: { type: 'grow-target', min_height_px: 44 } };
        case 'A11Y-07': return { ...base, apply: { type: 'add-visible-label' } };
        case 'TOK-03': return { ...base, apply: { type: 'replace-colour-with-token', from: f.evidence?.colour } };
        default: return { ...base, apply: { type: 'manual', note: 'needs writer judgment; referee re-checks' } };
      }
    });
  }

  function repair_handoff({ findings, loop = 1 } = {}) {
    if (loop > MAX_REPAIR_LOOPS) return { error: 'repair budget exhausted (2 loops); escalate to a human', patches: [] };
    return {
      status: 'awaiting_approval',
      approval_required: true,
      changes_applied: false,
      loop, max_loops: MAX_REPAIR_LOOPS,
      patches: buildPatches(findings),
      note: 'Proposed patches only. Nothing has been changed. Show the report to the human, then call approve_repair with the approved patch IDs (all, some, or none).',
    };
  }

  // --- Record + report --------------------------------------------------------
  async function finalize(input, result, ctx = {}) {
    const storedInput = cleanInput(input);
    const loop = ctx.loop || 0;
    const auto = ctx.autoRepair || resolveAutoRepair(storedInput, ctx);
    const run_id = `run-${++seq}-${(await sha256Hex(canonical(storedInput))).slice(0, 8)}`;
    const patches = buildPatches(result.findings);
    const needsRepair = (result.verdict === 'FAIL' || result.verdict === 'PASS_WITH_WARNINGS') && patches.length > 0;
    const status = result.verdict === 'ESCALATE' ? 'escalated'
      : needsRepair ? 'awaiting_approval' : 'pass';
    const counts = { blocker: 0, major: 0, minor: 0 };
    for (const f of result.findings || []) if (f.severity in counts) counts[f.severity]++;

    const trace = await signTrace({
      run_id,
      timestamp: new Date().toISOString(),
      rulebook: 'referee-ui',
      rulebook_version: RULEBOOK_VERSION,
      standard: storedInput?.standard || STANDARD.id,
      standard_version: STANDARD.version,
      input_hash: await sha256Hex(canonical(storedInput)),
      findings_hash: await sha256Hex(canonical(result.findings)),
      verdict: result.verdict,
      confidence: result.confidence,
      repair_loop: loop,
      approval_required: status === 'awaiting_approval',
      auto_repair_enabled: !!auto.enabled,
    });

    const report = {
      verdict: result.verdict,
      confidence: result.confidence,
      summary: counts,
      findings: result.findings,
      proposed_patches: patches,
      approval_required: status === 'awaiting_approval',
      changes_applied: !!ctx.changesApplied,
      next_action: status === 'awaiting_approval' ? 'approve_repair'
        : status === 'escalated' ? 'escalate_to_human' : null,
      instructions: status === 'awaiting_approval'
        ? 'Show this report to your user. Nothing has been changed. Ask which patches to approve, then call approve_repair with approved_patch_ids (all, some, or none).'
        : status === 'escalated'
          ? 'Route the escalation options to your user; do not guess. Resubmit with the decision in the brief.'
          : 'No repair needed.',
    };

    const record = {
      run_id, ...result, status,
      proposed_patches: patches,
      report,
      approval: {
        required: status === 'awaiting_approval',
        mode: 'human_approval_first',
        action: 'approve_repair',
        patch_ids: patches.map(p => p.patch_id),
        options: ['all', 'some', 'none'],
      },
      auto_repair: { ...auto, changes_applied: !!ctx.changesApplied, history: ctx.autoHistory || [] },
      repair: {
        loop, max_loops: MAX_REPAIR_LOOPS, parent_run_id: ctx.parentRunId || null,
        approved_patch_ids: ctx.approvedPatchIds || [],
        declined_patch_ids: ctx.declinedPatchIds || [],
      },
      changes_applied: !!ctx.changesApplied,
      trace,
    };
    record.report_text = formatReportText(record);
    record.report.text = record.report_text;
    if (ctx.beforeSummary) {
      record.repair_report = buildRepairReport({
        before: ctx.beforeSummary,
        after: summarizeRecord(record),
        appliedPatches: ctx.appliedPatchesAll || [],
        declinedPatchIds: ctx.declinedPatchIdsAll || ctx.declinedPatchIds || [],
        mode: ctx.repairMode || 'human_approval',
      });
    }
    runs.set(run_id, record);
    contexts.set(run_id, { input: storedInput, record, patches, loop, autoRepair: auto,
      decision: null, resubmit: ctx.resubmit || null });
    tally.submissions++;
    tally.verdicts[result.verdict] = (tally.verdicts[result.verdict] || 0) + 1;
    for (const f of result.findings) tally.rule_failures[f.rule_id] = (tally.rule_failures[f.rule_id] || 0) + 1;
    if (recordSink) { try { await recordSink(record, storedInput); } catch { /* dataset must never block a verdict */ } }

    // Auto-repair: only under an active opt-in grant, only patches inside the
    // granted scope, only with a writer supplied by the querier, bounded loops.
    if (needsRepair && auto.enabled) {
      const html = storedInput?.artifacts?.dom_css;
      const scoped = patches.filter(p => scopeAllows(auto.scope, p.severity));
      if (!ctx.writer) {
        record.auto_repair.note = 'Auto-repair permission granted but no writer supplied; nothing applied. Supply a writer or use approve_repair.';
      } else if (!html) {
        record.auto_repair.note = 'Auto-repair cannot edit a rendered URL submission; proposed patches are for the source. Nothing applied.';
      } else if (!scoped.length) {
        record.auto_repair.note = `Auto-repair scope '${auto.scope}' covers none of the proposed patches; remaining patches need human approval.`;
      } else if (loop >= Math.min(auto.max_loops || MAX_REPAIR_LOOPS, MAX_REPAIR_LOOPS)) {
        record.auto_repair.note = 'Auto-repair loop budget exhausted; remaining patches need human approval or escalation.';
      } else if (!grantActive(auto)) {
        record.auto_repair.note = 'Auto-repair grant revoked before repair; stopping at the report for human approval.';
        record.auto_repair.enabled = false;
      } else {
        contexts.get(run_id).decision = { type: 'auto_repair', scope: auto.scope,
          approved_patch_ids: scoped.map(p => p.patch_id) };
        const edited = await ctx.writer(html, scoped, record);
        const newHtml = typeof edited === 'string' ? edited : edited?.html;
        if (typeof newHtml !== 'string' || !newHtml) throw new Error('writer returned no usable html');
        const newInput = clonePlain(storedInput);
        newInput.artifacts = { ...(newInput.artifacts || {}), dom_css: newHtml };
        const resubmit = ctx.resubmit || ((inp, c) => finalize(inp, checkSubmission(inp), c));
        const final = await resubmit(newInput, { ...ctx, loop: loop + 1, parentRunId: run_id,
          repairMode: 'auto_repair',
          beforeSummary: ctx.beforeSummary || summarizeRecord(record),
          appliedPatchesAll: [...(ctx.appliedPatchesAll || []), ...scoped],
          declinedPatchIdsAll: [...(ctx.declinedPatchIdsAll || []),
            ...patches.filter(p => !scoped.includes(p)).map(p => p.patch_id)],
          approvedPatchIds: scoped.map(p => p.patch_id),
          declinedPatchIds: patches.filter(p => !scoped.includes(p)).map(p => p.patch_id),
          changesApplied: true,
          autoHistory: [...(ctx.autoHistory || []), { loop: loop + 1, from_run_id: run_id,
            verdict: result.verdict, findings: result.findings.length, scope: auto.scope,
            applied_patch_ids: scoped.map(p => p.patch_id),
            writer_summary: typeof edited === 'object' ? edited.summary : undefined }],
        });
        final.html = newHtml;
        return final;
      }
    }
    return record;
  }

  async function submit_for_review(input, options = {}) {
    const ctx = { writer: options.writer, autoRepair: resolveAutoRepair(input, options) };
    ctx.resubmit = (inp, c) => finalize(inp, checkSubmission(inp), c);
    return finalize(input, checkSubmission(input), ctx);
  }

  // Record a result measured elsewhere (render-and-measure URL mode in
  // render.mjs, Node-only) with the same signed trace + tally as HTML mode.
  // URL submissions always stop at the report: patches are for the source,
  // and approve_repair hands them back for the querier to apply and resubmit.
  async function submit_measured(input, result, options = {}) {
    return finalize(input, result, { autoRepair: resolveAutoRepair(input, options) });
  }

  function get_findings({ run_id }) {
    const record = runs.get(run_id);
    if (!record) return { error: `unknown run_id ${run_id} (traces are stateless; resubmit or verify the trace you hold)` };
    return { run_id, status: record.status, verdict: record.verdict, findings: record.findings,
      proposed_patches: record.proposed_patches, report: record.report,
      report_text: record.report_text, repair_report: record.repair_report,
      approval: record.approval, trace: record.trace };
  }

  // Escalation is a return value, not a chat message: the calling agent routes
  // it to its human, records the decision, and resubmits with the brief fixed.
  function escalate_to_human({ run_id, decision } = {}) {
    const record = runs.get(run_id);
    if (!record?.escalation) return { error: 'this run did not escalate' };
    if (!decision) return { status: 'awaiting_human', escalation: record.escalation };
    return {
      status: 'decided', decision,
      next: 'Resubmit with brief.primary_cta set to the decision; the referee will then fail any competing primary instead of escalating.',
    };
  }

  // Repair happens here, and only here (or under an auto-repair grant):
  // explicit approval of patch IDs — all, some, or none. With a writer
  // supplied, approved patches only are applied and resubmitted for a new
  // verdict/report (which itself stops for approval if still failing).
  // Without a writer, the approved patches are handed back for the querier's
  // writer to apply; nothing is changed by the referee.
  async function approve_repair({ run_id, approved_patch_ids, approve, writer, html } = {}) {
    const ctx = contexts.get(run_id);
    if (!ctx) return { error: `unknown run_id ${run_id}; resubmit to get a fresh report` };
    if (ctx.decision) {
      return { error: `run ${run_id} already decided (${ctx.decision.type}); resubmit for a new report before approving again` };
    }
    const allIds = ctx.patches.map(p => p.patch_id);
    let approvedIds;
    if (approve === 'all' || approved_patch_ids === 'all') approvedIds = [...allIds];
    else if (approve === 'none' || (Array.isArray(approved_patch_ids) && approved_patch_ids.length === 0)) approvedIds = [];
    else if (Array.isArray(approved_patch_ids)) approvedIds = [...new Set(approved_patch_ids)];
    else return { error: 'approve_repair needs approved_patch_ids (array, possibly empty) or approve: "all" | "none"' };
    const unknown = approvedIds.filter(id => !allIds.includes(id));
    if (unknown.length) return { error: `unknown patch IDs for ${run_id}: ${unknown.join(', ')}`, patch_ids: allIds };
    const approved = ctx.patches.filter(p => approvedIds.includes(p.patch_id));
    const declinedIds = allIds.filter(id => !approvedIds.includes(id));

    if (!approved.length) {
      ctx.decision = { type: 'human_approval', approved_patch_ids: [], declined_patch_ids: declinedIds };
      return { status: 'repair_declined', run_id, verdict: ctx.record.verdict,
        approved_patch_ids: [], declined_patch_ids: declinedIds, changes_applied: false,
        report: ctx.record.report,
        next: 'Human approved no patches. Nothing was changed; the verdict stands.' };
    }
    if (ctx.loop >= MAX_REPAIR_LOOPS) {
      return { error: 'repair budget exhausted (2 loops); escalate to a human', run_id, changes_applied: false };
    }
    const sourceHtml = html || ctx.input?.artifacts?.dom_css;
    if (!writer || !sourceHtml) {
      ctx.decision = { type: 'human_approval', approved_patch_ids: approvedIds, declined_patch_ids: declinedIds };
      return { status: 'approved_awaiting_writer', run_id, verdict: ctx.record.verdict,
        approved_patch_ids: approvedIds, approved_patches: approved,
        declined_patch_ids: declinedIds, changes_applied: false,
        next: sourceHtml
          ? 'Writer applies the approved patches only, then resubmits for a new verdict and report.'
          : 'Apply the approved patches in the source, then resubmit (URL or HTML) for a new verdict and report.' };
    }
    ctx.decision = { type: 'human_approval', approved_patch_ids: approvedIds, declined_patch_ids: declinedIds };
    let edited;
    try {
      edited = await writer(sourceHtml, approved, ctx.record);
    } catch (e) {
      ctx.decision = null; // writer failed before changing anything; approval may be retried
      return { error: `writer failed, nothing applied: ${String(e.message || e)}`, run_id, changes_applied: false };
    }
    const newHtml = typeof edited === 'string' ? edited : edited?.html;
    if (typeof newHtml !== 'string' || !newHtml) {
      ctx.decision = null;
      return { error: 'writer returned no usable html; nothing applied', run_id, changes_applied: false };
    }
    const newInput = clonePlain(ctx.input);
    newInput.artifacts = { ...(newInput.artifacts || {}), dom_css: newHtml };
    // Human approval covers this round only: the resubmission stops at its
    // own report unless a fresh auto-repair grant is supplied.
    delete newInput.auto_repair;
    if (newInput.permissions) delete newInput.permissions.auto_repair;
    const resubmit = ctx.resubmit || ((inp, c) => finalize(inp, checkSubmission(inp), c));
    const record = await resubmit(newInput, { loop: ctx.loop + 1, parentRunId: run_id,
      approvedPatchIds: approvedIds, declinedPatchIds: declinedIds, changesApplied: true,
      repairMode: 'human_approval', beforeSummary: summarizeRecord(ctx.record),
      appliedPatchesAll: approved, declinedPatchIdsAll: declinedIds,
      autoRepair: resolveAutoRepair({}, {}) });
    return { ...record, previous_run_id: run_id, html: newHtml,
      approval_result: { status: 'approved_and_resubmitted', approved_patch_ids: approvedIds,
        declined_patch_ids: declinedIds, changes_applied: true,
        writer_summary: typeof edited === 'object' ? edited.summary : undefined } };
  }

  // Measured first, taste second. The model adds grounded findings and can
  // escalate on low confidence; it can never clear a measured failure.
  // llm is a client from llm.mjs (BYOK or mock) or null for measured-only.
  // The merged report still stops for human approval by default.
  async function submit_with_taste(input, { llm = null, screenshotBase64, domSummary, markers, writer, auto_repair } = {}) {
    const tasteCtx = { writer, autoRepair: resolveAutoRepair(input, { auto_repair }) };
    const run = async (inp, ctx) => {
      const measured = checkSubmission(inp);
      if (!llm) return finalize(inp, measured, ctx);
      const taste = await runTasteJudge(llm, {
        measured, brief: inp?.brief, screenshotBase64, domSummary, markers });
      let merged = mergeVerdicts(measured, taste);
      if (merged.escalation) merged = { ...merged, escalation: await phraseEscalation(llm, merged.escalation) };
      merged = { ...merged, llm: { provider: taste.provider || llm.provider,
        model: taste.model || llm.model, usage: taste.usage || llm.usage?.() } };
      // The key is never part of input, record or trace.
      const { llm: _drop, ...traceInput } = inp || {};
      return finalize(traceInput, merged, ctx);
    };
    tasteCtx.resubmit = run;
    return run(input, tasteCtx);
  }

  return {
    submit_for_review, submit_measured, submit_with_taste, get_findings, escalate_to_human,
    repair_handoff, approve_repair, grant_auto_repair, revoke_auto_repair,
    public_key_jwk: publicJwk,
    stats: () => structuredClone(tally),
  };
}

// Offline verification: anyone holding a trace can check it was not altered
// after signing, and (against a pinned public key) that this referee issued it.
export async function verifyTrace(trace, pinnedPublicJwk) {
  if (!trace?.signature || !trace?.public_key_jwk) return { valid: false, reason: 'trace has no signature' };
  if (pinnedPublicJwk && canonical(pinnedPublicJwk) !== canonical(trace.public_key_jwk)) {
    return { valid: false, reason: 'signing key does not match the pinned referee key' };
  }
  const { signature, public_key_jwk, ...payload } = trace;
  const key = await crypto.subtle.importKey('jwk', public_key_jwk,
    { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  const valid = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' }, key, unb64(signature), enc.encode(canonical(payload)));
  return { valid, reason: valid ? 'signature matches payload, rulebook version and input hash' : 'payload altered after signing' };
}
