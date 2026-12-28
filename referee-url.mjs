#!/usr/bin/env node
// CLI: render-and-measure review of any URL (React, Vue, plain HTML — it
// measures rendered output, never source).
//
//   node referee-url.mjs <url> [--cta "Apply"] [--contract tokens.json]
//                              [--out dir] [--json] [--no-dark]
//
// Renders phone 390 + desktop 1440 (+ phone dark scheme), prints verdict and
// measured findings, saves screenshots (clean + pinned), findings.json and
// the signed trace to the out dir. Exit code: 0 PASS, 1 FAIL, 2 ESCALATE.
// Report-only: URL mode always stops at the structured report for human
// approval; proposed patches are for the querier to apply in its source.

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createReferee, verifyTrace } from './referee.mjs';
import { reviewUrl, walkUrlStates, DEFAULT_PASSES } from './render.mjs';
import { createFailureDataset } from './dataset.mjs';
import { createRegressionStore } from './regression.mjs';

const args = process.argv.slice(2);
const url = args.find(a => !a.startsWith('--'));
const flag = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
if (!url) {
  console.error('usage: node referee-url.mjs <url> [--cta "Label"] [--contract tokens.json] [--out dir] [--json] [--no-dark]');
  process.exit(64);
}
const target = /^[a-z]+:\/\//i.test(url) ? url : 'https://' + url;
const contract = flag('--contract') ? JSON.parse(await readFile(flag('--contract'), 'utf8')) : null;
const input = {
  url: target,
  brief: { primary_cta: flag('--cta') || undefined },
  token_contract: contract,
  standard: 'joe-tao-v1',
};
const passes = args.includes('--no-dark') ? DEFAULT_PASSES.filter(p => p.scheme === 'light') : DEFAULT_PASSES;

const dataset = createFailureDataset(process.env.REFEREE_DATASET || 'referee-data/failures.jsonl');
const referee = await createReferee({ recordSink: r => dataset.record(r) });
let screenshots = [], chrome, result, statesWalked = null;
if (args.includes('--walk')) {
  ({ chrome, states_walked: statesWalked, ...result } = await walkUrlStates(target, input));
} else {
  const measured = await reviewUrl(target, input, { passes });
  ({ screenshots, chrome, ...result } = measured);
}
const record = await referee.submit_measured(input, result);
let regression = null;
if (!args.includes('--no-regression')) {
  const store = createRegressionStore(process.env.REFEREE_REGRESSION || 'referee-data/regression.jsonl');
  regression = await store.record(record, flag('--build') || target);
}
const verification = await verifyTrace(record.trace, referee.public_key_jwk);

const outDir = flag('--out') || join('referee-out',
  new URL(target).hostname.replace(/[^\w.-]/g, '_') + '-' + record.run_id);
await mkdir(outDir, { recursive: true });
for (const shot of screenshots) {
  await writeFile(join(outDir, `${shot.viewport}.png`), Buffer.from(shot.png_base64, 'base64'));
  if (shot.annotated_png_base64) {
    await writeFile(join(outDir, `${shot.viewport}-pinned.png`),
      Buffer.from(shot.annotated_png_base64, 'base64'));
  }
}
await writeFile(join(outDir, 'findings.json'), JSON.stringify({
  url: target, run_id: record.run_id, status: record.status, verdict: record.verdict, confidence: record.confidence,
  stats: record.stats, findings: record.findings, proposed_patches: record.proposed_patches,
  report: record.report, report_text: record.report_text, approval: record.approval,
  changes_applied: record.changes_applied, escalation: record.escalation || null,
  states_walked: statesWalked, regression,
  pins: Object.fromEntries(screenshots.map(s => [s.viewport, s.pins])),
  trace: record.trace, trace_valid: verification.valid,
}, null, 2));

if (args.includes('--json')) {
  console.log(JSON.stringify({ ...record, screenshots: screenshots.map(({ png_base64, annotated_png_base64, ...s }) => s), out_dir: outDir }, null, 2));
} else {
  console.log(`\n${record.verdict}  confidence ${record.confidence}  ${target}`);
  console.log(`${record.stats.blockers} blockers, ${record.stats.majors} major, ${record.stats.minors} minor ` +
    `(${record.stats.elements} rendered elements, ${record.stats.passes.map(p => p.viewport).join(' + ')}, chrome: ${chrome})`);
  if (record.escalation) console.log(`\nESCALATE: ${record.escalation.reason}`);
  record.findings.forEach((f, i) => {
    console.log(`\n${i + 1}. [${f.severity}] ${f.rule_id} ${f.element} (${f.evidence.viewports.join(', ')})`);
    console.log(`   measured ${f.measured}, expected ${f.expected} [states: ${(f.evidence.states || []).join(', ')}]`);
    console.log(`   ${f.message}`);
    console.log(`   proposed ${record.proposed_patches[i]?.patch_id}: ${f.repair_hint}`);
  });
  const suppressed = Object.entries(record.stats.suppressed || {});
  if (suppressed.length) console.log(`\n(+ ${suppressed.map(([k, v]) => `${v} more ${k}`).join(', ')} suppressed)`);
  if (statesWalked) console.log(`\nstates walked (${statesWalked.length}): ${statesWalked.join(' | ')}`);
  if (regression) {
    const d = regression.diff;
    console.log(`regression vs previous (${d.previous_verdict || 'none'} -> ${d.verdict}): ` +
      `${d.new.length} new, ${d.regressed.length} regressed, ${d.fixed.length} fixed, ${d.still_failing.length} still failing ` +
      `(snapshot ${regression.snapshot_bytes} bytes)`);
  }
  if (record.status === 'awaiting_approval') {
    console.log('\nAwaiting human approval: nothing has been changed. Approve patches (all/some/none) ' +
      'via approve_repair, apply approved only in your source, then resubmit.');
  }
  console.log(`\nscreenshots + findings.json + signed trace (valid: ${verification.valid}) in ${outDir}/`);
}
process.exit(record.verdict === 'FAIL' ? 1 : record.verdict === 'ESCALATE' ? 2 : 0);
