// LLM layer tests. Mock mode only: no key, no network, deterministic.
// Live providers are exercised only when a real key is supplied at runtime.
import { readFile } from 'node:fs/promises';
import { createReferee, verifyTrace } from './referee.mjs';
import { resolveLlmConfig, createLlmClient } from './llm.mjs';
import { validateTasteFindings, mergeVerdicts } from './taste-judge.mjs';
import { runWriterLoop } from './writer-llm.mjs';

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  cond ? pass++ : fail++;
};
const fixture = n => readFile(new URL(`fixtures/${n}.html`, import.meta.url), 'utf8');
const mock = () => createLlmClient(resolveLlmConfig({ provider: 'mock' }));

// 1. No key anywhere -> measured-only, no crash.
delete process.env.GEMINI_API_KEY; delete process.env.JoeGPT;
delete process.env.OPENAI_API_KEY; delete process.env.ANTHROPIC_API_KEY; delete process.env.OPENROUTER_API_KEY;
check('no key resolves to null (measured-only fallback)', resolveLlmConfig({}) === null);
check('mock resolves without a key', resolveLlmConfig({ provider: 'mock' }).provider === 'mock');
check('explicit key resolves its provider', resolveLlmConfig({ provider: 'gemini', apiKey: 'x' }).provider === 'gemini');

// 2. Taste adds, never overrides: broken stays FAIL, taste finding appended.
const referee = await createReferee();
const broken = await fixture('broken');
const r1 = await referee.submit_with_taste(
  { brief: { primary_cta: 'Apply mitigation' }, artifacts: { dom_css: broken } }, { llm: mock() });
check('broken + taste still FAIL', r1.verdict === 'FAIL', r1.verdict);
check('taste finding appended, labelled source=taste',
  r1.findings.some(f => f.source === 'taste' && f.rule_id === 'GND-07'));
check('measured blockers untouched by model',
  r1.findings.filter(f => f.severity === 'blocker').length >= 2);
check('trace verifies with taste findings inside', (await verifyTrace(r1.trace, referee.public_key_jwk)).valid);
check('no key material in record', !JSON.stringify(r1).includes('apiKey'));

// 3. Fixed + taste major -> downgraded to PASS_WITH_WARNINGS, not FAIL.
const fixed = await fixture('fixed');
const r2 = await referee.submit_with_taste(
  { brief: { primary_cta: 'Apply mitigation' }, artifacts: { dom_css: fixed } }, { llm: mock() });
check('fixed + one taste major = PASS_WITH_WARNINGS', r2.verdict === 'PASS_WITH_WARNINGS', r2.verdict);

// 4. Ungrounded claims rejected, grounded kept.
const r3 = await referee.submit_with_taste(
  { brief: { primary_cta: 'Apply mitigation' }, artifacts: { dom_css: fixed } },
  { llm: mock(), markers: 'MOCK:UNGROUNDED' });
check('ungrounded taste claim rejected', r3.taste.rejected === 1 && r3.taste.accepted === 1,
  JSON.stringify(r3.taste));

// 5. Low confidence escalates with two human options.
const r4 = await referee.submit_with_taste(
  { brief: { primary_cta: 'Apply mitigation' }, artifacts: { dom_css: fixed } },
  { llm: mock(), markers: 'MOCK:LOWCONF' });
check('confidence 0.48 escalates', r4.verdict === 'ESCALATE', r4.verdict);
check('escalation has exactly two options with consequences',
  r4.escalation.options.length === 2 && r4.escalation.options.every(o => o.label && o.consequence));

// 6. Validator: blocker severity from a model is rejected outright.
const v = validateTasteFindings({ findings: [
  { rule_id: 'GND-07', severity: 'blocker', element: 'h1', confidence: 0.9, message: 'm', repair_hint: 'r' },
  { rule_id: 'A11Y-01', severity: 'major', element: 'h1', confidence: 0.9, message: 'm', repair_hint: 'r' },
] });
check('model cannot mint blockers or measured rules', v.accepted.length === 0 && v.rejected.length === 2);

// 7. Merge floor: measured FAIL + zero taste stays FAIL; ESCALATE preserved.
const m = mergeVerdicts({ verdict: 'FAIL', findings: [], confidence: 1 }, { accepted: [], rejected: [] });
check('merge never upgrades FAIL', m.verdict === 'FAIL');

// 8. Writer loop default is human-approval-first: report only, no edits.
//    Auto-repair loops only under explicit opt-in permission.
const stopped = await runWriterLoop({
  referee, llm: mock(),
  input: { brief: { primary_cta: 'Apply mitigation' }, artifacts: { dom_css: broken } },
});
check('writer loop default stops at report for approval',
  stopped.outcome === 'AWAITING_APPROVAL' && stopped.changes_applied === false &&
  stopped.report.proposed_patches.length > 0, stopped.outcome);
const loop = await runWriterLoop({
  referee, llm: mock(),
  input: { brief: { primary_cta: 'Apply mitigation' }, artifacts: { dom_css: broken },
    auto_repair: { scope: 'all', granted_by: 'test-user' } },
});
check('writer loop bounded at 2 repair loops', loop.loops_used <= 2 && loop.history.length <= 3,
  `${loop.outcome} after ${loop.loops_used} loops, findings ${loop.history.map(h => h.findings).join('->')}`);
const after = await referee.submit_for_review(
  { brief: { primary_cta: 'Apply mitigation' }, artifacts: { dom_css: loop.html || broken } });
check('writer edits cleared measured blockers',
  after.findings.filter(f => f.severity === 'blocker').length === 0,
  after.findings.map(f => f.rule_id).join(','));

// 9. Ceilings: call budget enforced.
const capped = createLlmClient(resolveLlmConfig({ provider: 'mock' }), { maxCalls: 1 });
await capped.call({ system: 'x', user: 'y' });
let ceilingHit = false;
try { await capped.call({ system: 'x', user: 'y' }); } catch (e) { ceilingHit = /ceiling/.test(e.message); }
check('llm call ceiling enforced', ceilingHit);

// 10. Sanitized provider error: key never in message, body never returned.
const leaky = createLlmClient(
  { provider: 'openai', model: 'gpt-5-mini', apiKey: 'sk-SECRETKEY' },
  { fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: 'bad key sk-SECRETKEY' }) }) });
let errMsg = '';
try { await leaky.call({ system: 'x', user: 'y' }); } catch (e) { errMsg = e.message; }
check('provider error sanitized, key absent', errMsg.includes('401') && !errMsg.includes('SECRETKEY'), errMsg);

// 11. Hardcoded host: request goes to provider host regardless of input.
let seenUrl = '';
const probe = createLlmClient(
  { provider: 'gemini', model: 'gemini-3.5-flash-lite', apiKey: 'k' },
  { fetchImpl: async url => { seenUrl = url; return { ok: true, json: async () => ({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] }) }; } });
await probe.call({ system: 'x', user: 'y' });
check('gemini host hardcoded, key not in URL',
  seenUrl.startsWith('https://generativelanguage.googleapis.com/') && !seenUrl.includes('key='));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
