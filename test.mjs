// Run: node test.mjs  (exit 1 on any failure)
import { readFileSync } from 'node:fs';
import { createReferee, verifyTrace } from './referee.mjs';
import { contrastRatio, parseColor } from './checker.mjs';
import { checkRendered } from './rendered.mjs';

const fixture = name => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
let failures = 0;
const check = (name, cond, detail = '') => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
  if (!cond) failures++;
};

// contrast maths against known values
check('contrast black/white = 21:1', Math.abs(contrastRatio(parseColor('#000'), parseColor('#fff')) - 21) < 0.01);
check('contrast #767676/white ≈ 4.54:1', Math.abs(contrastRatio(parseColor('#767676'), parseColor('#fff')) - 4.54) < 0.02);

const referee = await createReferee();
const brief = { goal: 'Choose a mitigation', primary_cta: 'Apply mitigation' };

// 1. broken fixture must FAIL with the right rule IDs
const broken = await referee.submit_for_review({ brief, artifacts: { dom_css: fixture('broken.html') } });
const ids = broken.findings.map(f => f.rule_id);
console.log('\nbroken:', broken.verdict, JSON.stringify(broken.stats));
for (const f of broken.findings) console.log(`  [${f.severity}] ${f.rule_id} ${f.element} — ${f.measured} (expected ${f.expected})`);
check('broken verdict FAIL', broken.verdict === 'FAIL');
check('broken catches black-on-dark active title (A11Y-01)', ids.includes('A11Y-01'));
check('broken catches invisible nav disc (A11Y-02)', ids.includes('A11Y-02'));
check('broken catches floating unlabelled chart (GND-08)', ids.includes('GND-08'));
check('broken catches tiny eyebrow (GND-05)', ids.includes('GND-05'));
check('broken catches near-miss spacing (TOK-01)', ids.includes('TOK-01'));
const title = broken.findings.find(f => f.rule_id === 'A11Y-01');
check('active title measured ~1.1:1', title && title.evidence.ratio < 1.3, title && `${title.evidence.ratio}:1`);

// 2. fixed fixture must PASS clean
const fixed = await referee.submit_for_review({ brief, artifacts: { dom_css: fixture('fixed.html') } });
console.log('\nfixed:', fixed.verdict, JSON.stringify(fixed.stats));
for (const f of fixed.findings) console.log(`  [${f.severity}] ${f.rule_id} ${f.element} — ${f.measured}`);
check('fixed verdict PASS', fixed.verdict === 'PASS', fixed.verdict);
check('fixed has zero findings', fixed.findings.length === 0);

// 3. conflicting CTAs must ESCALATE, then resolve when the brief decides
const contract = { colors: { ink: '#17171c', paper: '#ffffff', muted: '#3f3f46', focus: '#3b82f6' } };
const conflict = await referee.submit_for_review({
  brief: { goal: 'Finish checkout' }, artifacts: { dom_css: fixture('conflict.html') }, token_contract: contract,
});
console.log('\nconflict:', conflict.verdict, conflict.escalation?.reason);
check('conflict verdict ESCALATE', conflict.verdict === 'ESCALATE');
check('conflict offers both options', conflict.escalation?.options.length === 2);
check('conflict flags off-contract purple (TOK-03)', conflict.findings.some(f => f.rule_id === 'TOK-03'));
const decided = referee.escalate_to_human({ run_id: conflict.run_id, decision: 'Pay now' });
check('escalation records human decision', decided.status === 'decided');
const afterDecision = await referee.submit_for_review({
  brief: { goal: 'Finish checkout', primary_cta: 'Pay now' }, artifacts: { dom_css: fixture('conflict.html') },
});
check('after decision, competing CTA is a FAIL not a guess', afterDecision.verdict === 'FAIL' &&
  afterDecision.findings.some(f => f.rule_id === 'GND-04'));

// 4. signed trace verifies, tampering is caught, wrong key is caught
const good = await verifyTrace(broken.trace, referee.public_key_jwk);
check('trace signature verifies against pinned key', good.valid, good.reason);
const tampered = { ...broken.trace, verdict: 'PASS' };
check('tampered verdict fails verification', !(await verifyTrace(tampered)).valid);
const other = await createReferee();
check('trace from another referee fails pinned-key check',
  !(await verifyTrace(broken.trace, other.public_key_jwk)).valid);

// 5. get_findings + repair budget
check('get_findings returns the run', referee.get_findings({ run_id: broken.run_id }).verdict === 'FAIL');
const repair = referee.repair_handoff({ findings: broken.findings, loop: 1 });
check('repair handoff gives bounded patches', repair.patches.length === broken.findings.length &&
  repair.patches.every(p => p.rule_id && p.apply?.type));
check('repair budget stops at 2 loops', !!referee.repair_handoff({ findings: [], loop: 3 }).error);

// 6. labels + target size on a small synthetic case
const form = await referee.submit_for_review({ brief: {}, artifacts: { dom_css:
  '<body style="background:#ffffff"><input placeholder="Email"><button style="height:18px;padding:0 8px;font-size:14px;background:#17171c;color:#ffffff">Go</button></body>' } });
check('unlabelled input flagged (A11Y-07)', form.findings.some(f => f.rule_id === 'A11Y-07'));
check('tiny target flagged (A11Y-03)', form.findings.some(f => f.rule_id === 'A11Y-03'));

// 7. rendered-DOM checker on synthetic measurements (no Chrome needed):
// black-on-dark title, sideways page, clipped text, tiny target
const el = (over) => ({ idx: 0, parent_idx: null, ancestors: [], tag: 'p', ref: 'p', classes: '',
  text: '', all_text: '', box: { x: 0, y: 0, w: 200, h: 24, vx: 0, vy: 0 }, color: 'rgb(0,0,0)',
  bg: 'rgb(255,255,255)', font_px: 16, font_weight: 400, letter_spacing_px: 0,
  text_transform: 'none', radius: 0, shadow: false, interactive: false, ...over });
const rendered = checkRendered([{
  viewport: { name: 'phone', width: 390, height: 844 }, scheme: 'dark', url: 'x', title: 'x',
  page: { scrollWidth: 430, innerWidth: 390, scrollHeight: 900 },
  elements: [
    el({ idx: 1, ref: 'p.active-title "Reduce output"', text: 'Reduce output',
         color: 'rgb(16,16,20)', bg: 'rgb(23,23,28)' }),
    el({ idx: 2, ref: 'span.pill "Incomplet"', text: 'Incomplet', clipped: true,
         scroll_w: 90, scroll_h: 20, box: { x: 0, y: 40, w: 60, h: 20, vx: 0, vy: 40 } }),
    el({ idx: 3, tag: 'button', ref: 'button "Go"', text: 'Go', interactive: true,
         box: { x: 0, y: 80, w: 40, h: 18, vx: 0, vy: 80 } }),
    el({ idx: 4, ref: 'p.over-photo "Sale"', text: 'Sale', color: 'rgb(255,255,255)',
         bg: 'rgb(255,255,255)', bg_uncertain: true,
         box: { x: 0, y: 120, w: 200, h: 24, vx: 0, vy: 120 } }),
  ],
}], {});
const rids = rendered.findings.map(f => f.rule_id);
check('rendered black-on-dark flagged (A11Y-01)', rids.includes('A11Y-01'));
check('rendered sideways page flagged (LAY-OVERFLOW)', rids.includes('LAY-OVERFLOW'));
check('rendered clipped text flagged (LAY-CLIP)', rids.includes('LAY-CLIP'));
check('rendered tiny target flagged (A11Y-03)', rids.includes('A11Y-03'));
check('text over imagery not false-flagged', !rendered.findings.some(f => f.element.includes('over-photo')));
check('rendered verdict FAIL', rendered.verdict === 'FAIL');

console.log('\ntally:', JSON.stringify(referee.stats()));
console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL TESTS PASSED');
process.exit(failures ? 1 : 0);
