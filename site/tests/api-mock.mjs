// Local mock, no secrets, no network: node tests/api-mock.mjs
import assert from 'node:assert';
import { onRequestPost as chat, scanCode, JOE_THINKING, REPAIR_SHAPE, INVENTORY_SHAPE, BLINDED_BRIEF_SHAPE, SYNTHESIS_SHAPE, RESCORE_SHAPE, sanitizeDissection, DISSECTION_MIN_IMPROVEMENT, dissectionRepairPasses, lowConfidenceBriefFields } from '../functions/api/chat.js';
import {
  onRequestGet as feedbackGet,
  onRequestPost as feedbackPost,
} from '../functions/api/feedback.js';

const base = 'https://open-ui-agent.example.workers.dev';
const req = (path, opts = {}) => new Request(base + path, opts);

// Chat: cross-origin rejected, missing secret is a clean 503.
let res = await chat({ request: req('/api/chat', {
  method: 'POST', headers: { origin: 'https://evil.example' }, body: '{}',
}), env: {} });
assert.equal(res.status, 403);
res = await chat({ request: req('/api/chat', {
  method: 'POST', headers: { origin: base }, body: '{"message":"check"}',
}), env: {} });
assert.equal(res.status, 503);

// Feedback: no KV yet reports not_configured, never fakes storage.
res = await feedbackGet({ request: req('/api/feedback'), env: {} });
assert.equal(res.status, 200);
assert.equal((await res.json()).storage, 'not_configured');
res = await feedbackPost({ request: req('/api/feedback', {
  method: 'POST', headers: { origin: base },
  body: JSON.stringify({ codes: ['scope'], verdict: 'FAIL', scope: 'Desktop' }),
}), env: {} });
assert.equal(res.status, 503);

// Admin view with KV bound but no admin key: 403.
const kv = {
  async list() { return { keys: [], list_complete: true }; },
  async get() { return null; },
  async put() {}, async delete() {},
};
res = await feedbackGet({
  request: req('/api/feedback?view=admin'), env: { EPISODES: kv },
});
assert.equal(res.status, 403);

// Worker routing: API dispatch, static assets, scheduled handler.
const worker = (await import('../src/index.js')).default;
const assets = {
  async fetch(request) {
    const path = new URL(request.url).pathname;
    return new Response('asset:' + path, { status: 200 });
  },
};
res = await worker.fetch(req('/'), { ASSETS: assets });
assert.equal(res.status, 200); assert.equal(await res.text(), 'asset:/');
res = await worker.fetch(req('/admin/'), { ASSETS: assets });
assert.equal(await res.text(), 'asset:/admin/');
res = await worker.fetch(req('/api/feedback'), {});
assert.equal((await res.json()).storage, 'not_configured');
res = await worker.fetch(req('/api/chat'), {});
assert.equal(res.status, 405);
res = await worker.fetch(req('/api/nope', { method: 'POST' }), {});
assert.equal(res.status, 404);
res = await worker.fetch(req('/api/learning/run', { method: 'POST' }), {});
assert.equal(res.status, 403); // manual trigger needs admin key
res = await worker.fetch(req('/'), {});
assert.equal(res.status, 404); // no assets binding, clean error

// Scheduled handler: no KV bound, run reports and resolves, no throw.
let scheduledPromise = null;
await worker.scheduled({}, {}, { waitUntil(p) { scheduledPromise = p; } });
await scheduledPromise;

// Shadow rule: dirty single layer detected, layered token and none pass.
assert.equal(scanCode('.m{box-shadow:0 12px 32px rgba(17,17,19,.16)}').dirty_shadows, 1);
assert.equal(scanCode('.m{box-shadow:0 0 0 1px rgba(17,17,19,.05),0 1px 2px rgba(17,17,19,.04),0 12px 24px -6px rgba(17,17,19,.035)}').dirty_shadows, 0);
assert.equal(scanCode('.c{box-shadow:none}.x{box-shadow:var(--shadow-menu)}').dirty_shadows, 0);
assert.ok(JOE_THINKING.includes('dirty shadow'));
assert.ok(REPAIR_SHAPE.includes('--shadow-menu') && REPAIR_SHAPE.includes('box-shadow:none'));


// Dashboard dissection honesty amendments.
assert.ok(INVENTORY_SHAPE.includes('Left panel') && INVENTORY_SHAPE.includes('bento'));
assert.ok(INVENTORY_SHAPE.includes('unread') && INVENTORY_SHAPE.includes('never guessed'));
assert.ok(BLINDED_BRIEF_SHAPE.includes('NOT seen any UI'));
assert.ok(BLINDED_BRIEF_SHAPE.includes('"confidence"') && BLINDED_BRIEF_SHAPE.includes('escalate'));
assert.ok(SYNTHESIS_SHAPE.includes('F-shape') && SYNTHESIS_SHAPE.includes('status_quo'));
assert.ok(SYNTHESIS_SHAPE.includes('PREDICTED, not measured'));
assert.ok(RESCORE_SHAPE.includes('SAME rubric') && RESCORE_SHAPE.includes('critical_issues'));
assert.ok(!RESCORE_SHAPE.includes('75+'));
assert.equal(DISSECTION_MIN_IMPROVEMENT, 15);
assert.equal(dissectionRepairPasses(40, 56, []), true);
assert.equal(dissectionRepairPasses(40, 54, []), false);
assert.equal(dissectionRepairPasses(40, 80, ['unreadable text']), false);
assert.equal(dissectionRepairPasses(80, 82, []), false);
assert.deepEqual(lowConfidenceBriefFields({confidence:{user:'low',job:'high',desired_next_step:'medium'}}), ['user']);
assert.deepEqual(lowConfidenceBriefFields({confidence:{user:'high',job:'high',desired_next_step:'high'}}), []);
assert.ok(REPAIR_SHAPE.includes('greyscale-first') && REPAIR_SHAPE.includes('brand colour is applied last'));
const dis=sanitizeDissection({brief:{user:'Ops lead',confidence:{user:'low'},questions:['Who owns this?']},
 ideal_outcome:{status_quo:'lost',happy:'clear'},
 gaze:{landing:'big red number',journey:[{point:'KPI',alertness:'high',effect:'acts'}],subjective:{clarity:'low'}},
 score:{breakdown:[{part:'landing',points:8,max:20,why:'purple flood'}]},keep:['donut'],
 fix:[{element:'list',cause:'no focal',change:'rank'}],critical_issues:['no primary action']});
assert.equal(dis.score.total,8); assert.equal(dis.keep[0],'donut'); assert.equal(dis.fix[0].element,'list');
assert.equal(dis.gaze.predicted,true);
assert.equal(dis.brief.confidence.user,'low'); assert.equal(dis.brief.questions[0],'Who owns this?');
assert.equal(dis.critical_issues[0],'no primary action');
console.log('api mock tests passed');

// Dissection timeout fix: tolerant coerce, local JSON repair, one
// attempt per model, stage budget reserves Flash-Lite slice.
const { coerceInventoryStage, parseModelJson, callStage } =
  await import('../functions/api/chat.js');
// Top-level regions, title/label/items-as-objects: accepted partial.
const coerced = coerceInventoryStage({ industry:'sales', sections:{
  Header:{description:'title and filter', elements:[{label:'Sales Dashboard'}]},
  KPIs:{items:['-94.34% quarterly']}}});
assert.equal(coerced.inventory.regions.length, 2);
assert.equal(coerced.inventory.regions[0].name, 'Header');
assert.equal(coerced.inventory.regions[0].items[0], 'Sales Dashboard');
// No regions/app/layout at all: genuinely invalid.
assert.equal(coerceInventoryStage({hello:'world'}), null);
assert.equal(coerceInventoryStage(null), null);
// Truncated JSON repaired locally, trailing commas dropped.
assert.equal(parseModelJson('{"a":[1,2,],"b":"cut off').b, 'cut off');
assert.deepEqual(parseModelJson('prose {"a":1} trailing'), {a:1});
// Invalid shape on model 1 -> next model immediately, no same-model
// retry burn: exactly 2 calls, second (partial shape) accepted.
let fetchCalls = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async () => {
  fetchCalls++;
  const text = fetchCalls === 1 ? '{"hello":"world"}'
    : '{"regions":[{"title":"KPI row","items":[{"label":"-94.34%"}]}]}';
  return new Response(JSON.stringify({candidates:[{content:{parts:[{text}]}}]}),
    {status:200, headers:{'content-type':'application/json'}});
};
try {
  const stage = await callStage({apiKey:'test', parts:[{text:'x'}], system:'s',
    status:()=>{}, label:'Reading sections', maxTokens:1600,
    caps:[20000,14000,9000,12000], totalMs:50000, coerce:coerceInventoryStage});
  assert.equal(fetchCalls, 2);
  assert.equal(stage.json.inventory.regions[0].name, 'KPI row');
  // All models invalid shape: 4 calls max, never 8, fast fail.
  fetchCalls = 0;
  globalThis.fetch = async () => { fetchCalls++;
    return new Response(JSON.stringify({candidates:[{content:{parts:[{text:'{"nope":1}'}]}}]}),
      {status:200, headers:{'content-type':'application/json'}}); };
  const t0 = Date.now();
  await assert.rejects(callStage({apiKey:'test', parts:[{text:'x'}], system:'s',
    status:()=>{}, label:'Reading sections', totalMs:50000,
    coerce:coerceInventoryStage}));
  assert.equal(fetchCalls, 4);
  assert.ok(Date.now() - t0 < 5000, 'shape failures must not burn budget');
} finally { globalThis.fetch = realFetch; }
console.log('dissection timeout tests passed');

// Model selection: auto/invalid = best first, picked free model first
// then fallback chain, paid/unknown can never be selected.
const { resolveModelPreference, modelOrder } =
  await import('../functions/api/chat.js');
assert.equal(resolveModelPreference('auto'), null);
assert.equal(resolveModelPreference(''), null);
assert.equal(resolveModelPreference('gemini-3.5-flash-lite'), 'gemini-3.5-flash-lite');
assert.equal(resolveModelPreference('some-paid-model'), null);
assert.deepEqual(modelOrder(null),
  ['gemini-helium','gemini-4-hydrogen','gemini-3.8-flash','gemini-3.5-flash-lite']);
assert.deepEqual(modelOrder('gemini-3.8-flash'),
  ['gemini-3.8-flash','gemini-helium','gemini-4-hydrogen','gemini-3.5-flash-lite']);
// Selected model is actually called first, label names it.
{
  const urls = []; const labels = [];
  const rf = globalThis.fetch;
  globalThis.fetch = async (url) => { urls.push(String(url));
    return new Response(JSON.stringify({candidates:[{content:{parts:[{text:'{"decision":"PASS","focal":"ok"}'}]}}]}),
      {status:200, headers:{'content-type':'application/json'}}); };
  try {
    const st = await callStage({apiKey:'test', parts:[{text:'x'}], system:'s',
      status:(s,l)=>labels.push(l), label:'Judging the UI',
      preferModel: resolveModelPreference('gemini-3.5-flash-lite'),
      validate:(j)=>Boolean(j?.decision)});
    assert.equal(st.model, 'gemini-3.5-flash-lite');
    assert.ok(urls[0].includes('gemini-3.5-flash-lite'));
    assert.ok(labels[0].includes('Flash-Lite'));
  } finally { globalThis.fetch = rf; }
}
console.log('model selection tests passed');
