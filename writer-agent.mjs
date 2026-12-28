// Demo writer agent — AUTO-REPAIR DEMO MODE (opt-in).
//
// Default querier flow is human-approval-first: submit, get the verdict +
// structured report in your chat, approve patches (all/some/none), only then
// repair. This demo instead grants auto-repair permission up front so the
// whole loop runs in one go — and prints the full before report (what was
// wrong, measured), every patch applied, and the after report (cleared /
// remaining, verdict change, signed traces both sides).
//
// The writer below is demo scaffolding in this hosted copy. In real use the
// querying agent applies approved patches in its own codebase and resubmits;
// the referee never edits the querier's build itself.
// Run: node writer-agent.mjs
import { readFileSync } from 'node:fs';
import { createReferee, verifyTrace } from './referee.mjs';

const referee = await createReferee();
let html = readFileSync(new URL('./fixtures/broken.html', import.meta.url), 'utf8');
const brief = { goal: 'Choose a mitigation and apply it', primary_cta: 'Apply mitigation', audience: 'compliance team' };

function applyPatch(html, patch) {
  const a = patch.apply;
  switch (a.type) {
    case 'set-text-colour':
      // active title and nav disc: set the offending colour declarations
      return html
        .replace('.card .active-title { color:#101014;', `.card .active-title { color:${a.to};`)
        .replace('.disc { background:#2c2c33; color:#232329;', `.disc { background:#ffffff; color:#17171c;`);
    case 'snap-spacing':
      return html.replace(new RegExp(`(${a.property}:)${a.from_px}px`, 'g'), `$1${a.to_px}px`)
                 .replace(new RegExp(`(gap:)${a.from_px}px`, 'g'), `$1${a.to_px}px`)
                 .replace(new RegExp(`(padding:)${a.from_px}px`, 'g'), `$1${a.to_px}px`);
    case 'remove-element':
      return html.replace(/\s*<p class="eyebrow">[\s\S]*?<\/p>/, '');
    case 'remove-shadow':
      return html.replace(/; box-shadow:[^;]+/, '');
    case 'fix-chart': {
      const values = ['360t', '510t', '670t', '820t', '1080t'];
      const heights = [54, 76, 100, 123, 150];
      const bars = values.map((v, i) =>
        `      <div class="bar-wrap"><span class="value-label">${v}</span><div class="bar" style="height:${heights[i]}px"></div></div>`).join('\n');
      return html
        .replace(/<div class="chart" data-chart>[\s\S]*?<\/div>\s*<button/,
          `<div class="chart" data-chart>\n    <p class="threshold-label">Limit 1000t</p>\n    <div class="bars">\n${bars}\n    </div>\n    <div class="baseline" data-baseline></div>\n  </div>\n  <button`)
        .replace('.chart { display:flex; gap:12px; align-items:flex-end; height:180px; padding:16px; background:#ffffff; }',
          '.chart { padding:16px; background:#ffffff; }\n  .bars { display:flex; gap:12px; align-items:flex-end; }\n  .bar-wrap { display:flex; flex-direction:column; gap:8px; align-items:center; }\n  .value-label { font-size:13px; color:#17171c; }\n  .baseline { height:2px; background:#17171c; }\n  .threshold-label { font-size:13px; color:#b91c1c; }');
    }
    default:
      return html;
  }
}

// Deterministic demo writer: applies exactly the patches it is handed.
function demoWriter(html, patches) {
  let out = html;
  for (const patch of patches) out = applyPatch(out, patch);
  return { html: out, summary: `applied ${patches.length} patch(es)` };
}

const record = await referee.submit_for_review(
  { brief, artifacts: { dom_css: html }, standard: 'joe-tao-v1',
    // Demo-only opt-in grant. A real querier sets this ONLY when its user
    // granted auto-repair; scope can be 'blockers-only' and it is revocable.
    auto_repair: { scope: 'all', granted_by: 'demo-user' } },
  { writer: demoWriter });

console.log(record.repair_report.text);
console.log('\n--- after report (chat-box text) ---');
console.log(record.report_text);
for (const [label, trace] of [['before', record.repair_report.traces.before], ['after', record.repair_report.traces.after]]) {
  const check = await verifyTrace(trace, referee.public_key_jwk);
  console.log(`${label} trace ${trace.run_id} (${trace.verdict}) signature valid: ${check.valid}`);
}
console.log('\nrepair report JSON (summary):', JSON.stringify({
  mode: record.repair_report.mode,
  verdict_change: record.repair_report.verdict_change,
  applied_patch_ids: record.repair_report.applied_patches.map(p => p.patch_id),
  cleared: record.repair_report.cleared.map(f => f.rule_id),
  remaining: record.repair_report.remaining.map(f => f.rule_id),
}, null, 2));
console.log('\nreferee tally (learns from submissions):', JSON.stringify(referee.stats()));
