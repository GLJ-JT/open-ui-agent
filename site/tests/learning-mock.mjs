// Local mock test, no secrets, no network: node tests/learning-mock.mjs
import assert from 'node:assert';
{ const { configureProviderLimits } = await import('../functions/_lib/models.mjs');
  configureProviderLimits({ paceMs: 0, breakerBaseMs: 1 }); }
import { runLearning } from '../src/learning.js';
import { selectRulePacks } from '../functions/_lib/rule-packs.mjs';
import { EVAL_CASES, scoreEvalAnswer, summariseEval } from '../functions/_lib/eval-cases.mjs';
import { shouldReflect } from '../functions/_lib/reflection.mjs';

// Selective packs are deltas only: no apple pack (core+mobile cover it),
// desktop dashboard gets Taste, max 3.
assert.deepEqual(selectRulePacks({ scope: 'Mobile', message: 'checkout form' }).map(p => p.id),
  ['impeccable', 'vercel']);
assert.ok(!selectRulePacks({ scope: 'Desktop', message: 'dashboard sidebar' })
  .map(p => p.id).includes('taste')); // taste = landing repair final pass only
assert.ok(selectRulePacks({ scope: 'Mobile', message: 'animation modal form dashboard' }).length <= 3);

// Dirty shadow lives in Joe core rule 11, not duplicated in packs.
assert.ok(!JSON.stringify(selectRulePacks({ scope: 'Desktop', message: 'menu' })).includes('Dirty shadow'));

// Reflection gate: 2 same mistakes no, 3 yes, severe yes.
assert.equal(shouldReflect({ clusters: { counts: { scope: 2 }, total: 2 } }).run, false);
assert.equal(shouldReflect({ clusters: { counts: { scope: 3 }, total: 3 } }).run, true);
assert.equal(shouldReflect({ clusters: { counts: {}, total: 1, severe_repair_contrast: 1 } }).run, true);

// Eval scoring: false PASS is caught.
const bad = scoreEvalAnswer(EVAL_CASES[0], { decision: 'PASS', scope: 'Desktop', focal: 'fine', evidence: [] });
assert.equal(bad.false_pass, true); assert.equal(bad.pass, false);
assert.equal(summariseEval([bad]).score, 0);

// Fake KV with 3 repair_contrast episodes.
const store = new Map();
for (let i = 0; i < 3; i++) {
  const ep = { id: `ep-${i}`, codes: ['repair_contrast'], text: 'text invisible',
    verdict: 'FAIL', scope: 'Desktop', focal: 'Low contrast', evidence: ['dim text'],
    repair_gate: 'passed', prompt_version: 'joe-tao-v1.1', created_at: '2027-01-02T00:00:00Z' };
  store.set(`episode:ep-${i}`, { value: JSON.stringify(ep),
    metadata: { codes: ep.codes, verdict: 'FAIL', scope: 'Desktop', repair_gate: 'passed' } });
}
const kv = {
  async list({ prefix }) {
    return { keys: [...store.entries()].filter(([k]) => k.startsWith(prefix))
      .map(([name, v]) => ({ name, metadata: v.metadata })), list_complete: true };
  },
  async get(k) { return store.get(k)?.value ?? null; },
  async put(k, value) { store.set(k, { value }); },
  async delete(k) { store.delete(k); },
};

// Fake Gemini: reflection first, then one answer per frozen case.
let calls = 0; const models = [];
const fetchImpl = async (url) => {
  models.push(url.match(/models\/([^:]+):/)[1]); calls++;
  const text = calls === 1
    ? JSON.stringify({ lesson_text: 'Dark surface repair text must be white or near white, checked pair by pair.',
        why: 'Three repairs shipped invisible text.', risk: 'Could flatten brand colour.' })
    : JSON.stringify({ decision: EVAL_CASES[calls - 2].expect, scope: EVAL_CASES[calls - 2].scope,
        focal: 'contrast attention decision forecast pay primary desktop screen label shadow', evidence: ['contrast'] });
  return { ok: true, text: async () => JSON.stringify(
    { candidates: [{ content: { parts: [{ text }] } }] }) };
};

const result = await runLearning({ EPISODES: kv, OPEN_UI_AGENT: 'test-key-not-real' }, { fetchImpl });
assert.equal(result.ok, true); assert.equal(result.ran, true);
assert.equal(models[0], 'gemini-helium'); // best free model first
assert.equal(result.candidate.eval.total, EVAL_CASES.length);
assert.equal(result.candidate.eval.false_pass, 0);
assert.ok(store.has('lessons:candidates')); assert.ok(store.has('eval:latest'));
assert.equal(store.has('lessons:promoted'), false); // never self-promotes

// Second run: no new cases, gate stays shut.
const again = await runLearning({ EPISODES: kv, OPEN_UI_AGENT: 'test-key-not-real' }, { fetchImpl });
assert.equal(again.ran, false);

console.log('learning mock tests passed:', {
  candidate: result.candidate.lesson_text,
  eval_score: result.candidate.eval.score, models_used: [...new Set(models)],
});
