// Local mock, no secrets, no network: node tests/api-mock.mjs
import assert from 'node:assert';
import { onRequestPost as chat, scanCode, JOE_THINKING, REPAIR_SHAPE, INVENTORY_SHAPE, BLINDED_BRIEF_SHAPE, SYNTHESIS_SHAPE, RESCORE_SHAPE, sanitizeDissection, DISSECTION_MIN_IMPROVEMENT, dissectionRepairPasses, lowConfidenceBriefFields } from '../functions/api/chat.js';
import {
  onRequestGet as feedbackGet,
  onRequestPost as feedbackPost,
} from '../functions/api/feedback.js';

const base = 'https://open-ui-agent.example.workers.dev';
// Anti-429 limiter: pacing off in mocks (real pace tested below
// with explicit small values), breaker reset between blocks.
{
  const { configureProviderLimits } = await import('../functions/api/chat.js');
  configureProviderLimits({ paceMs: 0, breakerBaseMs: 1 });
}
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
assert.ok(REPAIR_SHAPE.includes('designer stage') && !REPAIR_SHAPE.includes('--shadow-menu'), 'shadow mechanics in code, not designer prompt');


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
assert.ok(REPAIR_SHAPE.includes('grey lightness reading order') && !REPAIR_SHAPE.includes('greyscale-first'));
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
// Picked model is a ceiling: earlier better models are skipped
// entirely, fallback only goes down the chain from the pick.
assert.deepEqual(modelOrder('gemini-3.8-flash'),
  ['gemini-3.8-flash','gemini-3.5-flash-lite']);
assert.deepEqual(modelOrder('gemini-3.5-flash-lite'), ['gemini-3.5-flash-lite']);
assert.deepEqual(modelOrder('gemini-helium'),
  ['gemini-helium','gemini-4-hydrogen','gemini-3.8-flash','gemini-3.5-flash-lite']);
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

// Manifest/rules/prompt defects: viewport fidelity, workbench not
// report, copy budget, preserve all data, chart-first, honest filter
// states, rescore criticals, raised inventory cap.
const { repairViewport, sanitizeViewport, checkRepairDeterministic,
  inventoryChecklist } = await import('../functions/api/chat.js');
// Desktop frame 1440 at submitted ratio; default 1440x900; mobile fixed.
assert.deepEqual(
  (({width,height,submitted_aspect})=>({width,height,submitted_aspect}))(repairViewport('Desktop',1920,1080)),
  {width:1440,height:810,submitted_aspect:1.778});
assert.equal(repairViewport('Desktop',0,0).height,900);
assert.deepEqual([repairViewport('Mobile',1170,2532).width,repairViewport('Mobile',1170,2532).height],[390,844]);
assert.equal(sanitizeViewport({width:1440,height:810,submitted_width:1920,submitted_height:1080},'Desktop').height,810);
assert.ok(REPAIR_SHAPE.includes('dashboard workbench') && REPAIR_SHAPE.includes('no report copy'));
assert.ok(REPAIR_SHAPE.includes('data-viewport'));
assert.ok(REPAIR_SHAPE.includes('Preserve every fact'));
for (const phrase of ['wrong aspect','report copy','missing section','dead primary','dead filter','chart or table replaced by prose'])
  assert.ok(RESCORE_SHAPE.toLowerCase().includes(phrase), phrase);
assert.ok(INVENTORY_SHAPE.includes('max 14 regions, max 16 items'));
assert.ok(INVENTORY_SHAPE.includes('"charts"') && INVENTORY_SHAPE.includes('table column'));
// Raised cap survives coerce: 14 regions x 16 items kept, counts kept.
const big = coerceInventoryStage({is_dashboard:true,inventory:{app:'Sales',charts:3,tables:1,
  regions:Array.from({length:14},(_,r)=>({name:'Region '+r,
    items:Array.from({length:16},(_,i)=>`Metric ${r}-${i} ${i}`)}))}});
assert.equal(big.inventory.regions.length,14);
assert.equal(big.inventory.regions[0].items.length,16);
assert.equal(big.inventory.charts,3); assert.equal(big.inventory.tables,1);

const dashVerdict = { scope:'Desktop', dissection:{},
  viewport:repairViewport('Desktop',1920,1080),
  inventory:{app:'Sales Analysis Dashboard',charts:2,tables:1,unread:['scatter labels unread'],
    regions:[
      {name:'Header',purpose:'title and year filter',items:['Sales Analysis Dashboard','Filter by year 2011-2016']},
      {name:'KPI row',purpose:'metrics',items:['Quarterly Rev Growth -94.34% CRITICAL','Total Revenue 12.4M']},
      {name:'Revenue table',purpose:'table',items:['Region','Revenue','Growth','North 4.2M']}]}};
assert.ok(inventoryChecklist(dashVerdict.inventory).join('\n').includes('Quarterly Rev Growth'));
const goodRepair = `<!doctype html><html><head><style>
  body{font-family:"Plus Jakarta Sans",system-ui,sans-serif}.app{width:1440px;min-height:810px}button:hover{background:#eee}button:focus-visible{outline:2px solid #111}td{text-align:right}
  </style></head><body><main class="app" data-viewport="1440x810">
  <header><h1>Sales Analysis Dashboard</h1>
  <div class="filter"><button aria-pressed="true">Filter by year 2011-2016</button><button>2017</button></div></header>
  <section><div>Quarterly Rev Growth</div><b>-94.34%</b><span>CRITICAL</span>
  <div>Total Revenue</div><b>12.4M</b></section>
  <svg role="img" aria-label="Revenue chart"></svg><svg role="img" aria-label="Growth chart"></svg>
  <table><tr><th>Region</th><th>Revenue</th><th>Growth</th></tr>
  <tr><td>North</td><td>4.2M</td><td>3%</td></tr></table>
  <p>Scatter labels unread, human input needed.</p>
  </main></body></html>`;
assert.deepEqual(checkRepairDeterministic(goodRepair, dashVerdict), []);
// Wrong ratio, report copy, missing data, chart dropped, dead filter.
const badRepair = `<!doctype html><html><body><main class="app" data-viewport="960x600">
  <h1>Sales Analysis Dashboard</h1>
  <p>This shows that overall performance is clearly declining across every region and needs urgent attention from the whole leadership team today.</p>
  <div class="filter"><button>Filter by year</button></div>
  <button class="primary" disabled>Export</button>
  </main></body></html>`;
const bad = checkRepairDeterministic(badRepair, dashVerdict).join('\n');
assert.ok(bad.includes('Wrong aspect'), bad);
assert.ok(bad.includes('Report copy'), bad);
assert.ok(bad.includes('Missing'), bad);
assert.ok(bad.includes('Chart replaced by prose'), bad);
assert.ok(bad.includes('Table replaced by prose'), bad);
assert.ok(bad.includes('Dead filter'), bad);
assert.ok(bad.includes('Dead primary'), bad);
// Undeclared frame is critical, faked live filter is critical.
assert.ok(checkRepairDeterministic('<main>Sales Analysis Dashboard</main>', dashVerdict)
  .join('\n').includes('frame not declared'));
assert.ok(checkRepairDeterministic(goodRepair.replace('CRITICAL','CRITICAL results updated'), dashVerdict)
  .join('\n').includes('faked as working'));
// Preview frame: submitted aspect, honest label, no hardcoded 960x600.
const { readFileSync } = await import('node:fs');
const indexHtml = (readFileSync(new URL('../public/index.html', import.meta.url), 'utf8') + readFileSync(new URL('../public/app.js', import.meta.url), 'utf8') + readFileSync(new URL('../public/app.css', import.meta.url), 'utf8'));
assert.ok(!indexHtml.includes('960, 600') && !indexHtml.includes('[390, 640]'));
assert.ok(indexHtml.includes('frameSize(scope, viewport)') && indexHtml.includes('[1440, 900]'));
assert.ok(indexHtml.includes('controls show states, not live'));
assert.ok(indexHtml.includes('Preview.register(v.fix_html, beforeImg, v.scope || this.beforeScope, v.viewport'));
console.log('viewport/workbench/completeness gate tests passed');
// Epoch v3 craft + honesty synthesis (own words; unslop CC BY 4.0,
// anti-slop MIT credited in origin rules): workbench weights,
// main-chart dominance, density/tracking tokens, invented status.
for (const phrase of ['weights 400/500 with one 600 figure','tabular numerals','never invent proof'])
  assert.ok(REPAIR_SHAPE.includes(phrase), phrase);
for (const phrase of ['invented threshold','workbench weight','main chart under two thirds'])
  assert.ok(RESCORE_SHAPE.toLowerCase().includes(phrase), phrase);
// Invented status word absent from inventory is critical; the same
// word stated by inventory (CRITICAL in goodRepair) passes above.
assert.ok(checkRepairDeterministic(goodRepair.replace('CRITICAL','HEALTHY'), dashVerdict)
  .join('\n').includes('Invented status'), 'invented healthy');
// 700 in a dashboard and repeated 600 declarations are shouting.
assert.ok(checkRepairDeterministic(goodRepair.replace('</style>','.x{font-weight:700}</style>'), dashVerdict)
  .join('\n').includes('Workbench weight'), '700 dashboard');
assert.ok(checkRepairDeterministic(goodRepair.replace('</style>',
  '.a{font-weight:600}.b{font-weight:600}.c{font-weight:600}</style>'), dashVerdict)
  .join('\n').includes('Workbench weight'), '600 repeated');
// One 600 main figure is allowed.
assert.deepEqual(checkRepairDeterministic(
  goodRepair.replace('</style>','.main-figure{font-weight:600}</style>'), dashVerdict), []);
console.log('workbench craft/honesty gate tests passed');
// Grid and alignment epoch (Joe rule 25; unslop CC BY 4.0 credited
// in origin): 4px layout spacing, bands, padding density, same type
// same size, alignment columns, no stray translate, optical
// whitelist, bento 14 portfolio exception, icon gap fixed 8.
assert.ok(!REPAIR_SHAPE.includes('Grid and alignment, mandatory'), 'grid mechanics gated in code, not designer prompt');
assert.ok(RESCORE_SHAPE.toLowerCase().includes('grid misalignment'));
const { checkGridAlignment } = await import('../functions/api/chat.js');
// On-grid, optical padding, related gap 2/6, bento exception pass.
assert.deepEqual(checkGridAlignment(`<style>.app{padding:24px}.row{display:flex;gap:16px;margin:0 0 12px}.label{gap:6px}.nav{gap:2px}.chip{padding:5px 10px}.btn{padding:10px 18px}.bento{gap:14px}.card{padding:20px}td{text-align:right}</style><table><tr><td>1</td></tr></table>`), []);
// Off-grid margin/gap is critical.
assert.ok(checkGridAlignment('<style>.x{margin:7px;gap:18px}</style>').join('\n').includes('Grid spacing'));
// Stray translate off the column line is critical; press scale is not.
assert.ok(checkGridAlignment('<style>.x{transform:translateX(3px)}</style>').join('\n').includes('stray translate'));
assert.deepEqual(checkGridAlignment('<style>.x:active{transform:scale(.985)}</style>'), []);
// Table numbers with no right-aligned column are critical.
assert.ok(checkGridAlignment('<table><tr><td>4.2M</td></tr></table>').join('\n').includes('right-aligned'));
// Icon gap not fixed 8 is critical.
assert.ok(checkGridAlignment('<style>.icon-row{display:flex;gap:12px}</style>').join('\n').includes('icon gap 12px'));
assert.deepEqual(checkGridAlignment('<style>.icon-row{display:flex;gap:8px}</style>'), []);
// Sibling cards with mismatched padding are critical.
assert.ok(checkGridAlignment('<style>.card{padding:20px}.stat-card{padding:16px}</style>').join('\n').includes('different paddings'));
// Gate is wired into the deterministic repair check.
assert.ok(checkRepairDeterministic(goodRepair.replace('</style>','.x{margin:7px}</style>'), dashVerdict)
  .join('\n').includes('Grid spacing'), 'grid wired into gate');
console.log('grid alignment gate tests passed');


// Retry labels distinguish failure kinds; parallel pockets are
// independent only (inventory + blind brief), dependent stages wait.
const { stageFailureReason } = await import('../functions/api/chat.js');
assert.equal(stageFailureReason({status:503},'Helium').kind,'busy');
assert.ok(stageFailureReason({status:503},'Helium').detail.includes('Helium busy (503)'));
assert.equal(stageFailureReason({status:429},'Hydrogen').kind,'busy');
assert.ok(stageFailureReason({status:429},'Hydrogen').detail.includes('quota busy (429)'));
assert.equal(stageFailureReason({timeout:true,elapsedMs:20000},'Helium').kind,'timeout');
assert.ok(stageFailureReason({timeout:true,elapsedMs:20000},'Helium').detail.includes('timed out upstream after 20s'));
assert.equal(stageFailureReason({shape:true},'Flash').kind,'shape');
assert.ok(stageFailureReason({shape:true},'Flash').detail.includes('shape invalid'));
assert.equal(stageFailureReason({parse:true},'Flash').kind,'parse');
assert.ok(stageFailureReason({parse:true},'Flash').detail.includes('not valid JSON'));
assert.equal(stageFailureReason({status:504,timeout:false},'Helium').kind,'network');
assert.equal(stageFailureReason({status:500},'Helium').kind,'upstream');
// Thinking detail names the exact previous failure, never the vague
// combined label. Busy 503 on Helium, then Hydrogen answers.
{
  const details = []; let n = 0;
  const rf = globalThis.fetch;
  globalThis.fetch = async () => { n++;
    if (n === 1) return new Response('busy', {status:503});
    return new Response(JSON.stringify({candidates:[{content:{parts:[{text:'{"decision":"PASS","focal":"ok"}'}]}}]}),
      {status:200, headers:{'content-type':'application/json'}}); };
  try {
    const st = await callStage({apiKey:'test', parts:[{text:'x'}], system:'s',
      status:(s,l,d)=>details.push(d), label:'Reading sections',
      validate:(j)=>Boolean(j?.decision)});
    assert.equal(st.model,'gemini-4-hydrogen');
    assert.ok(details.join(' | ').includes('Helium busy (503)'), details.join(' | '));
    assert.ok(details.join(' | ').includes('Backing off'), details.join(' | '));
    assert.ok(!details.join(' ').includes('busy, timed out or shape invalid'));
  } finally { globalThis.fetch = rf; }
}
// Parse error is labelled parse, not shape.
{
  const details = []; let n = 0;
  const rf = globalThis.fetch;
  globalThis.fetch = async () => { n++;
    const text = n === 1 ? 'no json here at all' : '{"decision":"PASS","focal":"ok"}';
    return new Response(JSON.stringify({candidates:[{content:{parts:[{text}]}}]}),
      {status:200, headers:{'content-type':'application/json'}}); };
  try {
    await callStage({apiKey:'test', parts:[{text:'x'}], system:'s',
      status:(s,l,d)=>details.push(d), label:'Reading sections',
      validate:(j)=>Boolean(j?.decision)});
    assert.ok(details.join(' | ').includes('not valid JSON'), details.join(' | '));
  } finally { globalThis.fetch = rf; }
}
// Chosen Flash-Lite skips every earlier model even when it fails:
// no Helium/Hydrogen/Flash attempt; busy retries the same model
// with backoff (3 attempts) instead of dying on the first 503.
{
  const urls = [];
  const rf = globalThis.fetch;
  globalThis.fetch = async (url) => { urls.push(String(url));
    return new Response('busy', {status:503}); };
  try {
    await assert.rejects(callStage({apiKey:'test', parts:[{text:'x'}], system:'s',
      status:()=>{}, label:'Reading sections',
      preferModel:'gemini-3.5-flash-lite', backoffBaseMs:1, validate:()=>true}));
    assert.equal(urls.length,3);
    assert.ok(urls.every((u)=>u.includes('gemini-3.5-flash-lite')));
  } finally { globalThis.fetch = rf; }
}
// Dependency graph in source: pockets settle in parallel, synthesis
// after both, gaze before keep/fix, no vague retry label anywhere.
{
  const { readFileSync } = await import('node:fs');
  const chatSrc = ['../functions/api/chat.js','../functions/_lib/models.mjs','../functions/_lib/prompts.mjs','../functions/_lib/gates.mjs','../functions/_lib/stages.mjs'].map((f)=>readFileSync(new URL(f, import.meta.url),'utf8')).join('\n');
  assert.ok(chatSrc.includes('Promise.allSettled'));
  assert.ok(chatSrc.includes('Parallel pockets, independent only'));
  assert.ok(chatSrc.includes('gaze/synthesis after inventory+brief, keep/fix after gaze, redesign'));
  assert.ok(!chatSrc.includes('busy, timed out or shape invalid'));
  assert.ok(!chatSrc.includes('was busy or timed out'));
}
console.log('retry label / parallel pocket tests passed');

// No artificial time cap (Joe, 2027-01-02): attempts run until
// Gemini returns or errors; labels report elapsed tried time.
{
  assert.equal(stageFailureReason({status:503,elapsedMs:137000},'Helium').detail,
    'Helium busy (503) after 137s, next model only');
  assert.equal(stageFailureReason({shape:true,elapsedMs:42000},'Hydrogen').detail,
    'Hydrogen reply shape invalid after 42s, next model only');
  { const { resetProviderLimits } = await import('../functions/api/chat.js');
    resetProviderLimits(); }
  const details = []; const rf = globalThis.fetch; let seenSignal = 'unset';
  globalThis.fetch = async (url, opts) => { seenSignal = opts?.signal;
    return new Response(JSON.stringify(
    {candidates:[{content:{parts:[{text:'{"decision":"PASS","focal":"ok"}'}]}}]}),
    {status:200, headers:{'content-type':'application/json'}}); };
  try {
    await callStage({apiKey:'test', parts:[{text:'x'}], system:'s',
      status:(s,l,d)=>details.push(d), label:'Reading sections',
      preferModel:'gemini-3.5-flash-lite', validate:(j)=>Boolean(j?.decision)});
    assert.equal(details[0], 'Separate thinking session');
    assert.ok(!details.join(' | ').includes('up to'), details.join(' | '));
    assert.equal(seenSignal, undefined);
  } finally { globalThis.fetch = rf; }
  const { readFileSync } = await import('node:fs');
  const chatSrc = ['../functions/api/chat.js','../functions/_lib/models.mjs','../functions/_lib/prompts.mjs','../functions/_lib/gates.mjs','../functions/_lib/stages.mjs'].map((f)=>readFileSync(new URL(f, import.meta.url),'utf8')).join('\n');
  const learningSrc = readFileSync(new URL('../src/learning.js', import.meta.url), 'utf8');
  const indexHtml = (readFileSync(new URL('../public/index.html', import.meta.url), 'utf8') + readFileSync(new URL('../public/app.js', import.meta.url), 'utf8') + readFileSync(new URL('../public/app.css', import.meta.url), 'utf8'));
  assert.ok(!chatSrc.includes('AbortSignal.timeout'));
  assert.ok(!learningSrc.includes('AbortSignal.timeout'));
  assert.ok(!indexHtml.includes('615000') && !indexHtml.includes('735000'));
  assert.ok(!indexHtml.includes('Stops at'));
  assert.ok(indexHtml.includes('No client watchdog'));
}
console.log('no artificial time cap tests passed');

// Model response fixes (Joe, 2027-01-02): stage routing, pocket
// stagger, busy backoff, slim inventory, result cache, server job.
{
  const { stageModelOrder, busyBackoffMs, isBusyError, cacheKeyFor,
    POCKET_STAGGER_MS } = await import('../functions/api/chat.js');
  // Reading starts Flash-Lite, falls back up; judgement Helium down.
  assert.deepEqual(stageModelOrder('inventory', null),
    ['gemini-3.5-flash-lite','gemini-3.8-flash','gemini-4-hydrogen','gemini-helium']);
  assert.deepEqual(stageModelOrder('brief', null)[0], 'gemini-3.5-flash-lite');
  assert.deepEqual(stageModelOrder('synthesis', null),
    ['gemini-helium','gemini-4-hydrogen','gemini-3.8-flash','gemini-3.5-flash-lite']);
  assert.deepEqual(stageModelOrder('repair', null)[0], 'gemini-helium');
  // Picked ceiling holds every stage: lite pick = lite everywhere,
  // flash pick caps reading fallback at flash, synthesis at flash.
  assert.deepEqual(stageModelOrder('inventory', 'gemini-3.5-flash-lite'), ['gemini-3.5-flash-lite']);
  assert.deepEqual(stageModelOrder('synthesis', 'gemini-3.5-flash-lite'), ['gemini-3.5-flash-lite']);
  assert.deepEqual(stageModelOrder('inventory', 'gemini-3.8-flash'),
    ['gemini-3.5-flash-lite','gemini-3.8-flash']);
  assert.deepEqual(stageModelOrder('synthesis', 'gemini-3.8-flash'),
    ['gemini-3.8-flash','gemini-3.5-flash-lite']);
  // Paid can never enter: every routed model is in the free list.
  for (const kind of ['inventory','brief','synthesis','repair','critique','question'])
    for (const m of stageModelOrder(kind, null))
      assert.ok(m.startsWith('gemini-') && !m.includes('paid'));
  // Busy backoff doubles, caps, only busy errors wait.
  assert.equal(busyBackoffMs(0), 2000);
  assert.equal(busyBackoffMs(1), 4000);
  assert.equal(busyBackoffMs(2), 8000);
  assert.equal(busyBackoffMs(9), 16000);
  assert.equal(isBusyError({status:503}), true);
  assert.equal(isBusyError({status:429}), true);
  assert.equal(isBusyError({shape:true}), false);
  assert.equal(POCKET_STAGGER_MS, 0, 'slot serialises pockets, no stagger');
  // Inventory stage actually calls Flash-Lite first in Auto.
  const urls = []; const rf = globalThis.fetch;
  globalThis.fetch = async (url) => { urls.push(String(url));
    return new Response(JSON.stringify({candidates:[{content:{parts:[{text:'{"regions":[{"name":"KPI","items":["72%"]}]}'}]}}]}),
      {status:200, headers:{'content-type':'application/json'}}); };
  try {
    const st = await callStage({apiKey:'test', parts:[{text:'x'}], system:'s',
      status:()=>{}, label:'Reading sections', stageKind:'inventory',
      coerce:coerceInventoryStage});
    assert.equal(st.model, 'gemini-3.5-flash-lite');
    assert.ok(urls[0].includes('gemini-3.5-flash-lite'));
  } finally { globalThis.fetch = rf; }
  // Cache key: stable same screen, changes with question/model,
  // null without attachment.
  const k1 = await cacheKeyFor({message:'check', imageData:'abc', codeText:'', preferModel:null, promptVersion:'v1'});
  const k2 = await cacheKeyFor({message:'check', imageData:'abc', codeText:'', preferModel:null, promptVersion:'v1'});
  const k3 = await cacheKeyFor({message:'other', imageData:'abc', codeText:'', preferModel:null, promptVersion:'v1'});
  assert.equal(k1, k2); assert.notEqual(k1, k3);
  assert.ok(k1.startsWith('cache:') && !k1.includes('abc'));
  assert.equal(await cacheKeyFor({message:'q', imageData:'', codeText:'', preferModel:null, promptVersion:'v1'}), null);
  // Slim inventory prompt: no long judging prose, still complete.
  assert.ok(INVENTORY_SHAPE.length < 900, String(INVENTORY_SHAPE.length));
  const { readFileSync } = await import('node:fs');
  const chatSrc = ['../functions/api/chat.js','../functions/_lib/models.mjs','../functions/_lib/prompts.mjs','../functions/_lib/gates.mjs','../functions/_lib/stages.mjs'].map((f)=>readFileSync(new URL(f, import.meta.url),'utf8')).join('\n');
  assert.ok(chatSrc.includes("stageKind:'inventory'") && chatSrc.includes("stageKind:'brief'"));
  assert.ok(chatSrc.includes("stageKind:'synthesis'") && chatSrc.includes('POCKET_STAGGER_MS'));
  assert.ok(chatSrc.includes('Cached result, same screen'));
  const indexHtml = (readFileSync(new URL('../public/index.html', import.meta.url), 'utf8') + readFileSync(new URL('../public/app.js', import.meta.url), 'utf8') + readFileSync(new URL('../public/app.css', import.meta.url), 'utf8'));
  assert.ok(indexHtml.includes('/api/jobs') && indexHtml.includes('pollJob'));
  assert.ok(indexHtml.includes('result-cache') && indexHtml.includes('loadJob'));
}
console.log('model response routing/backoff/cache tests passed');

// Server job: create, background run, poll, cancel, stale interrupt.
{
  const store = new Map();
  const jobKv = {
    async get(k) { return store.get(k) ?? null; },
    async put(k, v) { store.set(k, v); },
    async delete(k) { store.delete(k); },
    async list() { return { keys: [], list_complete: true }; },
  };
  const { publicJob, JOB_STALE_MS } = await import('../src/jobs.js');
  assert.equal(publicJob({id:'x',status:'running',events:[],updated_at:0}, JOB_STALE_MS + 1).status, 'interrupted');
  assert.equal(publicJob({id:'x',status:'done',events:[],updated_at:0}, JOB_STALE_MS + 1).status, 'done');
  // No KV: clean 503, frontend falls back to direct stream.
  res = await worker.fetch(req('/api/jobs', { method:'POST', body:'{}' }), {});
  assert.equal(res.status, 503);
  // Create job with mocked Gemini: text question, Flash-Lite ceiling
  // pick so exactly the picked model answers synthesis.
  const rf = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify(
    {candidates:[{content:{parts:[{text:'{"decision":"ESCALATE","scope":"Unknown","focal":"Upload a screen","proof":[],"reasoning":"No screen","evidence":[],"fix_text":""}'}]}}]}),
    {status:200, headers:{'content-type':'application/json'}});
  try {
    let waited = null;
    const ctx = { waitUntil(p) { waited = p; } };
    res = await worker.fetch(req('/api/jobs', { method:'POST',
      headers:{ origin: base, 'content-type':'application/json' },
      body: JSON.stringify({ message:'check', model:'gemini-3.5-flash-lite' }) }),
      { EPISODES: jobKv, OPEN_UI_AGENT: 'test-key' }, ctx);
    assert.equal(res.status, 202);
    const { id } = await res.json();
    assert.ok(/^[0-9a-f-]{36}$/.test(id));
    await waited;
    res = await worker.fetch(req('/api/jobs/' + id), { EPISODES: jobKv });
    const job = await res.json();
    assert.equal(job.status, 'done');
    assert.ok(job.events.some(ev => ev.type === 'verdict'));
    assert.ok(![...store.keys()].some(k => k.startsWith('jobpayload:')), 'payload deleted');
    // Unknown and malformed ids 404.
    res = await worker.fetch(req('/api/jobs/00000000-0000-0000-0000-000000000000'), { EPISODES: jobKv });
    assert.equal(res.status, 404);
    // Cancel marks record.
    res = await worker.fetch(req('/api/jobs/' + id, { method:'DELETE' }), { EPISODES: jobKv });
    assert.equal((await res.json()).status, 'cancelled');
  } finally { globalThis.fetch = rf; }
}
console.log('server job tests passed');

// Rule registry routing: MD intention + tokens + registry trigger.
// Right rule, right screen, right stage, gate and test.
{
  const { classifyScreenContext, promptBlocksForContext, gatesForContext,
    gateApplies, GATE_REGISTRY_META } =
    await import('../functions/_lib/rule-registry.mjs');
  const { assembleCritiquePrompt, assembleRepairPrompt, assembleRescorePrompt,
    GATE_REGISTRY } = await import('../functions/api/chat.js');
  const { selectRulePacks, RULE_PACKS } = await import('../functions/_lib/rule-packs.mjs');
  const { EVAL_CASES } = await import('../functions/_lib/eval-cases.mjs');
  // Registry covers all 33 rules, each with tokens, blocks, tests.
  const RULE_REGISTRY = JSON.parse(readFileSync(['../../rules/registry.json','../../open-ui-agent-origin/rules/registry.json'].map((f)=>new URL(f, import.meta.url)).find((u)=>{try{readFileSync(u);return true}catch{return false}}), 'utf8')).rules;
  assert.equal(RULE_REGISTRY.length, 36);
  for (const r of RULE_REGISTRY) {
    assert.ok(r.tokens.length && r.promptBlocks.length && r.tests.length, r.id);
    if (r.gate) assert.ok(GATE_REGISTRY_META[r.gate.id || r.gate], r.id);
  }
  // Gate registry ids match registry.json metadata exactly.
  assert.deepEqual(GATE_REGISTRY.map(g => g.id).sort(),
    Object.keys(GATE_REGISTRY_META).sort());
  // Trigger matrix.
  const dash = classifyScreenContext({ scope:'Desktop', isDashboard:true,
    inventory:{regions:[{name:'KPI',items:['72%']}],charts:1,tables:0}, hasImage:true });
  assert.deepEqual(promptBlocksForContext(dash), ['core','workbench']);
  assert.ok(gatesForContext(dash).includes('report-copy'));
  assert.ok(!gatesForContext(dash).includes('dvh'));
  const mobileForm = classifyScreenContext({ scope:'Mobile', isDashboard:false,
    message:'checkout form pay', hasImage:true,
    inventory:{regions:[{name:'Form',items:['Pay']}],charts:0,tables:0} });
  assert.deepEqual(promptBlocksForContext(mobileForm), ['core','mobile','form']);
  assert.ok(gatesForContext(mobileForm).includes('dvh'));
  assert.ok(!gatesForContext(mobileForm).includes('report-copy'));
  const landing = classifyScreenContext({ scope:'Desktop', isDashboard:false,
    message:'landing hero pricing', hasImage:true,
    inventory:{regions:[{name:'Hero',items:['Start']}],charts:0,tables:0} });
  assert.equal(landing.screenType, 'landing');
  assert.equal(landing.path, 'landing');
  assert.deepEqual(promptBlocksForContext(landing), ['core','landing']);
  assert.ok(gatesForContext(landing).includes('landing-brand'));
  assert.ok(!gatesForContext(landing).includes('report-copy'));
  assert.ok(!gatesForContext(dash).includes('landing-brand'));
  // Sign-up CTA does not divert landing into form sector.
  const landingSignup = classifyScreenContext({ scope:'Desktop', isDashboard:false,
    message:'landing hero sign up free pricing', hasImage:true,
    inventory:{regions:[{name:'Hero',items:['Sign up free']}],charts:0,tables:0} });
  assert.equal(landingSignup.screenType, 'landing');
  // Inventory is_landing authoritative over keywords.
  const invLanding = classifyScreenContext({ scope:'Desktop', isDashboard:false,
    isLanding:true, message:'check this', hasImage:true,
    inventory:{regions:[{name:'Hero',items:['Start']}],charts:0,tables:0} });
  assert.ok(promptBlocksForContext(invLanding).includes('landing'));
  const question = classifyScreenContext({ scope:'Unknown', message:'why is my UI confusing?' });
  assert.equal(question.screenType, 'question');
  assert.deepEqual(promptBlocksForContext(question), ['core']);
  assert.equal(gateApplies('grid', question), false);
  const motion = classifyScreenContext({ scope:'Desktop', isDashboard:false,
    message:'modal animation', hasImage:true,
    inventory:{regions:[{name:'Modal',items:['Close']}],charts:0,tables:0} });
  assert.ok(promptBlocksForContext(motion).includes('motion'));
  // Taste is landing repair only, last step: never in critique packs,
  // never on dashboard repair, always closing a landing repair prompt.
  assert.ok(!selectRulePacks({ ctx: landing }).map(p => p.id).includes('taste'));
  assert.ok(!selectRulePacks({ ctx: dash }).map(p => p.id).includes('taste'));
  assert.ok(assembleRepairPrompt(landing).includes('never greyscale'));
  assert.ok(assembleRepairPrompt(landing).includes('Designer discipline, taste'));
  assert.ok(!assembleRepairPrompt(dash).includes('Designer discipline, taste'));
  assert.ok(!assembleCritiquePrompt(landing).includes('Designer discipline, taste'));
  // Taste contradiction deleted everywhere.
  assert.ok(!JSON.stringify(RULE_PACKS).includes('first sentence is the decision'));
  // Conditional assembly: landing critique has no workbench block,
  // dashboard repair has workbench, promoted lessons reach repair.
  assert.ok(!assembleCritiquePrompt(landing).includes('Dashboard sector'));
  assert.ok(assembleCritiquePrompt(dash).includes('Dashboard sector'));
  const promoted = [{ promoted:true, lesson_text:'Repair text on dark must be near white.' }];
  assert.ok(!assembleRepairPrompt(dash, promoted).includes('near white'), 'lessons out of designer');
  assert.ok(assembleCritiquePrompt(dash, promoted).includes('near white'));
  assert.ok(!assembleRepairPrompt(landing).includes('dashboard workbench'));
  assert.ok(assembleRepairPrompt(landing).includes('never greyscale'));
  assert.ok(!assembleRepairPrompt(dash).includes('taste and art direction'));
  // Landing gates: greyscale repair fails brand, fake proof fails claims.
  const greyLanding = '<main data-viewport="1440x900"><style>body{background:#fff;color:#111}</style><h1>Hi</h1></main>';
  assert.ok(checkRepairDeterministic(greyLanding, {scope:'Desktop',viewport:{width:1440,height:900},inventory:{regions:[{name:'Hero',items:[]}],charts:0,tables:0}}, landing)
    .join('\n').includes('Landing brand'));
  const fakeProof = '<main data-viewport="1440x900"><style>.a{color:#6d28d9}</style><p>Loved by 10,000+ teams, 99.9% uptime</p></main>';
  assert.ok(checkRepairDeterministic(fakeProof, {scope:'Desktop',viewport:{width:1440,height:900},inventory:{regions:[{name:'Hero',items:[]}],charts:0,tables:0}}, landing)
    .join('\n').includes('Landing honesty'));
  // Landing slop gate: glow shadow, nested boxes, small print (rule 34).
  assert.ok(gatesForContext(landing).includes('landing-slop'));
  assert.ok(!gatesForContext(dash).includes('landing-slop'));
  const slopLanding = '<main data-viewport="1440x900"><style>.card{background:#fff;box-shadow:0 32px 64px rgba(109,40,168,.12)}.step{background:#faf6ef;border-radius:16px;padding:12px}</style><div class="card"><div class="step">Day 7</div><div class="step">Day 14</div><div class="step">Paid</div></div><p class="terms">Free for 14 days. Confirm price.</p></main>';
  const slopHits = checkRepairDeterministic(slopLanding, {scope:'Desktop',viewport:{width:1440,height:900},inventory:{regions:[{name:'Hero',items:[]}],charts:0,tables:0}}, landing).join('\n');
  assert.ok(slopHits.includes('depth budget'), slopHits);
  assert.ok(slopHits.includes('container budget'), slopHits);
  assert.ok(slopHits.includes('reassurance budget'), slopHits);
  const flatLanding = '<main data-viewport="1440x900"><style>.card{background:#fff;border:1px solid #e3d5ee;box-shadow:none}.a{color:#6d28a8}</style><h1>Late invoices, chased for you.</h1><div class="card"><p>Day 7 gentle reminder. Paid, chasing stops.</p></div></main>';
  assert.ok(!checkRepairDeterministic(flatLanding, {scope:'Desktop',viewport:{width:1440,height:900},inventory:{regions:[{name:'Hero',items:[]}],charts:0,tables:0}}, landing).join('\n').includes('Landing slop'));
  // Rule 34 budgets: exemptions are content, not loopholes.
  const exemptLanding = '<main data-viewport="1440x900"><style>.card{background:#fff;border:1px solid #e3d5ee;box-shadow:none}.a{color:#6d28a8}:focus-visible{box-shadow:0 0 0 3px #6d28a8}.menu{box-shadow:var(--shadow-menu)}.chip{background:#f2f2f5;border-radius:999px;padding:4px 10px}</style><div class="card"><span class="chip">Paid</span><span class="chip">Due</span><span class="chip">Overdue</span></div><table><tr><td>\u2713</td><td>\u2713</td></tr></table><footer><p class="terms">Legal terms.</p></footer></main>';
  assert.ok(!checkRepairDeterministic(exemptLanding, {scope:'Desktop',viewport:{width:1440,height:900},inventory:{regions:[{name:'Hero',items:[]}],charts:0,tables:0}}, landing).join('\n').includes('budget'));
  const gradLanding = '<main data-viewport="1440x900"><style>.primary{background:linear-gradient(90deg,#6d28a8,#2563eb)}h1{background:linear-gradient(90deg,#6d28a8,#2563eb);background-clip:text}</style><h1>Hi</h1></main>';
  assert.ok(checkRepairDeterministic(gradLanding, {scope:'Desktop',viewport:{width:1440,height:900},inventory:{regions:[{name:'Hero',items:[]}],charts:0,tables:0}}, landing).join('\n').includes('chrome budget'));
  assert.ok(assembleRescorePrompt(landing).includes('container budget'));
  assert.ok(assembleRescorePrompt(dash).includes('report copy'));
  assert.ok(!assembleRescorePrompt(landing).includes('report copy'));
  // Gate triggers in action: report copy only dashboard, dvh only mobile.
  const reportHtml = '<main data-viewport="1440x900"><p>This shows that overall performance is clearly declining across every region and needs urgent attention from the whole leadership team today.</p></main>';
  const landingVerdict = { scope:'Desktop', viewport:{width:1440,height:900},
    inventory:{regions:[{name:'Hero',items:[]}],charts:0,tables:0} };
  assert.ok(!checkRepairDeterministic(reportHtml, landingVerdict, landing)
    .join('\n').includes('Report copy'));
  const dvhHtml = '<main data-viewport="390x844"><style>.x{height:100dvh}</style></main>';
  const mobileVerdict = { scope:'Mobile', viewport:{width:390,height:844},
    inventory:{regions:[{name:'Form',items:[]}],charts:0,tables:0} };
  assert.ok(checkRepairDeterministic(dvhHtml, mobileVerdict, mobileForm)
    .join('\n').includes('dvh'));
  assert.ok(!checkRepairDeterministic(dvhHtml, landingVerdict, landing)
    .join('\n').includes('dvh'));
  // Dirty shadow gate fires on repair HTML.
  const dirtyHtml = '<main data-viewport="1440x900"><style>.card{box-shadow:0 12px 32px rgba(0,0,0,.16)}</style></main>';
  assert.ok(checkRepairDeterministic(dirtyHtml, landingVerdict, landing)
    .join('\n').includes('Dirty shadow'));
  // Eval cases classify to sane contexts (trigger eval, no model).
  for (const c of EVAL_CASES) {
    const cctx = classifyScreenContext({ scope:c.scope, message:c.screen, hasImage:true });
    assert.ok(promptBlocksForContext(cctx).includes('core'), c.id);
    if (/dashboard|console/i.test(c.screen) && c.scope === 'Desktop')
      assert.ok(cctx.isDashboard, c.id);
    if (c.id === 'form-placeholder-only') assert.ok(cctx.hasForm, c.id);
  }
}
console.log('rule registry trigger/gate/eval tests passed');
// Craft rules 26-29 + font gate (2027-01-02): Jakarta must be
// declared and embedded/self-hosted, craft judged on the render.
{
  const { assembleCritiquePrompt: acp } = await import('../functions/api/chat.js');
  const landingCtx = { scope:'Desktop', isDashboard:false, screenType:'landing',
    hasForm:false, hasMotion:false, hasInventory:true };
  const prompt = acp(landingCtx);
  // Craft rules 26-29 live in standard/registry + gates; slim
  // critique carries judgement distillation only (token diet).
  assert.ok(prompt.includes('Landing sector') && prompt.length < 4000,
    'slim critique, craft mechanics gated in code');
  const noFont = '<main data-viewport="1440x900"><style>body{font-family:-apple-system,sans-serif}</style><h1>Hi</h1></main>';
  const lv = { scope:'Desktop', viewport:{width:1440,height:900},
    inventory:{regions:[{name:'Hero',items:[]}],charts:0,tables:0} };
  assert.ok(checkRepairDeterministic(noFont, lv, landingCtx).join('\n').includes('Font:'),
    'font gate fires on system stack');
  const remoteFont = '<main data-viewport="1440x900"><style>@font-face{font-family:"Plus Jakarta Sans";src:url(https://example.com/j.woff2)}body{font-family:"Plus Jakarta Sans"}</style></main>';
  assert.ok(checkRepairDeterministic(remoteFont, lv, landingCtx).join('\n').includes('remote @font-face'),
    'font gate fires on remote font');
  const embedded = '<main data-viewport="1440x900"><style>body{font-family:"Plus Jakarta Sans",system-ui,sans-serif}</style></main>';
  assert.ok(!checkRepairDeterministic(embedded, lv, landingCtx).join('\n').includes('Font:'),
    'font gate passes declared Jakarta');
  const css = readFileSync(new URL('../public/app.css', import.meta.url), 'utf8');
  assert.ok(css.includes('data:font/woff2;base64,'), 'site Jakarta embedded');
  assert.ok(!css.includes('joetao.me/assets/brand/fonts'), 'no remote Jakarta');
}
console.log('craft rules 26-29 and font gate tests passed');


// Background interrupted fix: heartbeat, direct default, stage cache, 429 jump.
{
  const fs = await import('node:fs');
  const jobsSrc = fs.readFileSync(new URL('../src/jobs.js', import.meta.url), 'utf8');
  const appSrc = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const chatSrc2 = fs.readFileSync(new URL('../functions/api/chat.js', import.meta.url), 'utf8');
  const stagesSrc = fs.readFileSync(new URL('../functions/_lib/stages.mjs', import.meta.url), 'utf8');
  assert.ok(jobsSrc.includes('JOB_HEARTBEAT_MS') && jobsSrc.includes('setInterval'), 'job heartbeat interval');
  assert.ok(jobsSrc.includes('180 * 1000'), 'stale window beyond heartbeat');
  assert.ok(appSrc.includes('yield* this.checkDirect(payload, signal)'), 'direct stream default');
  assert.ok(chatSrc2.includes('stage:${cacheKey.slice(6)}'), 'stage cache key');
  assert.ok(!stagesSrc.includes('going straight to Flash-Lite'), 'no jump back into cooling provider');
  assert.ok(stagesSrc.includes('All providers busy'), 'both-cooling wait once');
  console.log('background interrupted fix tests passed');
}

// Live repair failures 2027-01-02: dead filter hover/focus, badge
// padding 2px grid, dead # link, badge contrast 1.04, trend 3.13.
// Deterministic CSS contract injection must fix all five; raw model
// output must still fail (gate accurate, not weakened).
{
  const { normalizeRepairHtml, checkFixContrast, REPAIR_CSS_CONTRACT } =
    await import('../functions/api/chat.js');
  for (const phrase of ['--positive:#067647','--badge-bg:#111113','padding:2px 8px','--shadow-menu','Plus Jakarta Sans',':focus-visible'])
    assert.ok(REPAIR_CSS_CONTRACT.includes(phrase) || REPAIR_SHAPE.includes(phrase), phrase);
  const liveBad = goodRepair
    .replace('button:hover{background:#eee}button:focus-visible{outline:2px solid #111}', '')
    .replace('</style>', `.badge{padding:2px}.nav-item.active .badge{color:#ffffff;background:#f9fafd}.metric-trend.positive{color:#16a34a}</style>`)
    .replace('<button>2017</button>', '<button>2017</button><a href="#">View pipeline</a><span class="badge">2</span><span class="metric-trend positive">+10.5 pts</span>');
  const rawFails = [...checkRepairDeterministic(liveBad, dashVerdict),
    ...checkFixContrast(liveBad).failures].join('\n');
  assert.ok(rawFails.includes('Dead filter'), rawFails);
  assert.ok(rawFails.includes('Dead primary'), rawFails);
  assert.ok(rawFails.includes('1.04:1') || rawFails.includes('badge'), rawFails);
  assert.ok(rawFails.includes('3.13:1') || rawFails.includes('metric-trend'), rawFails);
  const fixed = normalizeRepairHtml(liveBad);
  assert.ok(!fixed.includes('href="#"'), 'dead link converted');
  assert.ok(fixed.includes('<button type="button">View pipeline</button>'), fixed.slice(-400));
  assert.ok(fixed.includes(':hover') && fixed.includes(':focus-visible'));
  assert.deepEqual(checkRepairDeterministic(fixed, dashVerdict), [],
    checkRepairDeterministic(fixed, dashVerdict).join('\n'));
  assert.equal(checkFixContrast(fixed).ok, true,
    checkFixContrast(fixed).failures.join('\n'));
  // Badge padding alone is optical whitelist, other off-grid still fails.
  assert.deepEqual(checkGridAlignment('<style>.badge{padding:2px 8px}.chip{padding:2px 6px}</style>'), []);
  assert.ok(checkGridAlignment('<style>.panel{padding:2px}</style>').join('\n').includes('Grid spacing'));
  // Idempotent: normalising twice injects once.
  assert.equal(normalizeRepairHtml(fixed), fixed);
  console.log('repair CSS contract live-failure tests passed');
}

// Workbench weight repeated failures: deterministic normalisation
// before the gate, dashboard only. Raw still fails the gate.
{
  const { normalizeRepairHtml } = await import('../functions/api/chat.js');
  const heavy = goodRepair.replace('</style>',
    '.a{font-weight:700}.b{font-weight:800}.c{font-weight:bold}' +
    '.d{font-weight:600}.main-figure{font-weight:600}.e{font:600 20px sans-serif}</style>')
    .replace('<b>-94.34%</b>', '<b class="main-figure">-94.34%</b>');
  assert.ok(checkRepairDeterministic(heavy, dashVerdict).join('\n')
    .includes('Workbench weight'), 'raw heavy fails');
  const fixedW = normalizeRepairHtml(heavy, { isDashboard: true });
  assert.ok(!/font-weight\s*:\s*(700|800|bold)\b/i.test(fixedW), fixedW.slice(0, 600));
  assert.equal((fixedW.match(/font-weight\s*:\s*600\b/gi) || []).length, 1,
    'exactly one surviving 600 declaration');
  assert.ok(fixedW.includes('.main-figure{font-weight:600}'));
  assert.deepEqual(checkRepairDeterministic(fixedW, dashVerdict), [],
    checkRepairDeterministic(fixedW, dashVerdict).join('\n'));
  // No main-figure selector: first 600 survives, rest demoted.
  const noMain = normalizeRepairHtml(
    goodRepair.replace('</style>', '.a{font-weight:600}.b{font-weight:600}</style>'),
    { isDashboard: true });
  assert.deepEqual(checkRepairDeterministic(noMain, dashVerdict), []);
  // Non-dashboard keeps brand weights: normalisation is dashboard-only.
  const brand = normalizeRepairHtml('<style>.hero{font-weight:700}</style><h1>x</h1>');
  assert.ok(brand.includes('font-weight:700'), 'non-dashboard untouched');
  console.log('workbench weight normalisation tests passed');
}

// Flash-Lite check did not run 2027-01-02: sleep was used for the
// brief stagger in chat.js but never imported, so the brief pocket
// threw instantly (no brief thinking line), dissection died, and the
// single-model fallback failure hid behind a generic message.
{
  const fs = await import('node:fs');
  const chatSrc = fs.readFileSync(new URL('../functions/api/chat.js', import.meta.url), 'utf8');
  assert.ok(/POCKET_STAGGER_MS, sleep,/.test(chatSrc), 'sleep imported for brief stagger');
  const { checkErrorMessage } = await import('../functions/api/chat.js');
  // Exact error: stage, model, kind, status, attempts, never "may be busy".
  const msg = checkErrorMessage({ status: 429, elapsedMs: 3000, attempts: 3,
    stageLabel: 'Judging the UI', modelLabel: 'Flash-Lite',
    raw: JSON.stringify({ error: { message: 'Quota exceeded for metric' } }) });
  assert.ok(msg.includes('Judging the UI: Flash-Lite quota busy (429) after 3s, 3 attempts'), msg);
  assert.ok(msg.includes('Quota exceeded'), msg);
  assert.ok(!msg.includes('may be busy'), msg);
  assert.ok(checkErrorMessage({ shape: true, stageLabel: 'Reading sections',
    modelLabel: 'Flash-Lite' }).includes('reply shape invalid'));

  // Chosen ceiling single model: busy retries same model with
  // backoff, shape retries once with reminder, then succeeds.
  const rf = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    if (calls < 3) return new Response('{"error":{"message":"busy"}}', { status: 503 });
    return new Response(JSON.stringify({ candidates: [{ content: { parts:
      [{ text: '{"decision":"PASS","focal":"ok"}' }] } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const labels = [];
    const st = await callStage({ apiKey: 'test', parts: [{ text: 'x' }], system: 's',
      status: (s, l) => labels.push(l), label: 'Judging the UI',
      preferModel: 'gemini-3.5-flash-lite', stageKind: 'critique',
      backoffBaseMs: 1, validate: (j) => Boolean(j?.decision) });
    assert.equal(calls, 3, 'single model busy retried same model');
    assert.equal(st.model, 'gemini-3.5-flash-lite');
    assert.ok(labels.some((l) => l.includes('retrying same model') || l.includes('Waiting')), labels.join('|'));
    calls = 0;
    globalThis.fetch = async () => {
      calls++;
      const text = calls === 1 ? '{"nope":1}' : '{"decision":"PASS","focal":"ok"}';
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const st2 = await callStage({ apiKey: 'test', parts: [{ text: 'x' }], system: 's',
      status: () => {}, label: 'Judging the UI',
      preferModel: 'gemini-3.5-flash-lite', stageKind: 'critique',
      backoffBaseMs: 1, validate: (j) => Boolean(j?.decision) });
    assert.equal(calls, 2, 'single model shape retried same model');
    assert.equal(st2.json.decision, 'PASS');
  } finally { globalThis.fetch = rf; }

  // Partial pocket: brief shape-fails twice, inventory ok, synthesis
  // still verdicts, brief line present, inventory stage-cached alone.
  const store = new Map();
  const kv2 = {
    async get(k) { return store.get(k) || null; },
    async put(k, v) { store.set(k, v); },
    async delete(k) { store.delete(k); },
    async list() { return { keys: [], list_complete: true }; },
  };
  globalThis.fetch = async (url, opts) => {
    const sys = JSON.parse(opts.body).systemInstruction.parts[0].text;
    const reply = (text) => new Response(JSON.stringify(
      { candidates: [{ content: { parts: [{ text }] } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } });
    if (sys.startsWith('Inventory only')) return reply(JSON.stringify({
      is_dashboard: true, scope: 'Desktop',
      inventory: { app: 'Northstar', layout: 'sidebar, KPI row', charts: 1, tables: 0,
        regions: [{ name: 'KPI row', purpose: 'quota', items: ['72% quota'] }], unread: [] } }));
    if (sys.startsWith('You write a product brief blind')) return reply('{"nope":1}');
    return reply(JSON.stringify({ decision: 'PASS', scope: 'Desktop',
      focal: 'Quota decision is clear.', proof: [], reasoning: 'ok', evidence: [] }));
  };
  try {
    const res2 = await chat({ request: req('/api/chat', {
      method: 'POST', headers: { origin: base },
      body: JSON.stringify({ model: 'gemini-3.5-flash-lite', message: 'Check this UI',
        attachments: [{ kind: 'image', name: 'image.png', mime: 'image/png',
          width: 1440, height: 900, data_url: 'data:image/png;base64,iVBORw0KGgo=' }] }),
    }), env: { EPISODES: kv2, OPEN_UI_AGENT: 'test-key' } });
    const events = (await res2.text()).trim().split('\n').map((l) => JSON.parse(l));
    const labels = events.filter((e) => e.type === 'status').map((e) => e.label);
    assert.ok(labels.some((l) => l.includes('Writing blinded brief with Flash-Lite')), labels.join('|'));
    assert.ok(labels.some((l) => l.includes('Blinded brief unavailable')), labels.join('|'));
    assert.ok(!labels.some((l) => l.includes('Dissection unavailable')), labels.join('|'));
    assert.ok(events.some((e) => e.type === 'verdict'), JSON.stringify(events).slice(0, 400));
    // Interim output: early read lands after inventory, before the
    // final verdict, honest label, no decision invented.
    const interimAt = events.findIndex((e) => e.type === 'interim');
    const verdictAt = events.findIndex((e) => e.type === 'verdict');
    assert.ok(interimAt >= 0 && interimAt < verdictAt, 'interim before final verdict');
    assert.equal(events[interimAt].interim.label, 'Early read');
    assert.ok(events[interimAt].interim.focal.includes('Northstar'), 'interim focal from inventory');
    assert.ok(events[interimAt].interim.focal.includes('Judgement still running'));
    assert.ok(events[interimAt].interim.evidence.some((e) => e.includes('KPI row')));
    assert.ok(!('decision' in events[interimAt].interim), 'interim carries no decision');
    assert.ok(events[interimAt].interim.note.includes('Final verdict replaces this'));
    assert.ok([...store.keys()].some((k) => k.endsWith(':inv')), 'inventory cached alone');
    assert.ok(![...store.keys()].some((k) => k.endsWith(':brief')), 'failed brief not cached');
  } finally { globalThis.fetch = rf; }
  console.log('flash-lite brief pocket / exact error / same-model retry tests passed');
}

// GLM fallback (2027-01-02): second provider, free Flash only.
{ const { resetProviderLimits, configureProviderLimits } =
    await import('../functions/api/chat.js');
  resetProviderLimits(); configureProviderLimits({ paceMs: 0, breakerBaseMs: 1 }); }
// Attempted after a busy/quota Gemini chain, never after shape
// failures, never without OPEN_UI_AGENT_GLM. Picking GLM means GLM only:
// vision model with an image part, text model without.
{
  const { stageQueue, glmModelForParts, GLM_ENDPOINT, resetProviderLimits } =
    await import('../functions/api/chat.js');
  assert.equal(resolveModelPreference('glm'), 'glm');
  assert.equal(resolveModelPreference('glm-5'), null, 'paid GLM never selectable');
  assert.deepEqual(modelOrder('glm'), ['glm']);
  assert.deepEqual(stageQueue('synthesis', null, null, { apiKey: 'k', glmKey: 'z' }),
    ['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'glm']);
  assert.deepEqual(stageQueue('synthesis', null, null, { apiKey: 'k', glmKey: null }),
    ['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'],
    'no ZAI key, no GLM tail');
  assert.deepEqual(stageQueue('inventory', 'glm', null, { apiKey: 'k', glmKey: 'z' }), ['glm']);
  assert.deepEqual(stageQueue('inventory', 'glm', null, { apiKey: 'k', glmKey: null }), []);
  assert.deepEqual(stageQueue('synthesis', null, null, { apiKey: '', glmKey: 'z' }), ['glm']);
  assert.equal(glmModelForParts([{ text: 'x' }]), 'glm-4.7-flash');
  assert.equal(glmModelForParts([{ text: 'x' },
    { inlineData: { mimeType: 'image/png', data: 'AA==' } }]), 'glm-4.6v-flash');

  const rf = globalThis.fetch;
  const geminiBusy = () => new Response(JSON.stringify(
    { error: { message: 'quota exceeded' } }),
    { status: 429, headers: { 'content-type': 'application/json' } });
  const glmOk = (text) => new Response(JSON.stringify(
    { choices: [{ message: { content: text } }] }),
    { status: 200, headers: { 'content-type': 'application/json' } });
  try {
    // Whole Gemini chain quota-busy -> GLM answers, labels name it,
    // request hits the z.ai endpoint with the free text model.
    const urls = []; const labels = []; let glmBody = null; let glmAuth = '';
    globalThis.fetch = async (url, opts) => {
      urls.push(String(url));
      if (String(url) === GLM_ENDPOINT) {
        glmBody = JSON.parse(opts.body); glmAuth = opts.headers.Authorization;
        return glmOk('{"decision":"PASS","focal":"ok"}');
      }
      return geminiBusy();
    };
    const st = await callStage({ apiKey: 'test', glmKey: 'zai-test',
      parts: [{ text: 'x' }], system: 's',
      status: (s, l) => labels.push(l), label: 'Synthesising verdict',
      stageKind: 'synthesis', backoffBaseMs: 1,
      validate: (j) => Boolean(j?.decision) });
    assert.equal(st.model, 'glm-4.7-flash');
    assert.equal(urls.filter((u) => u.includes('generativelanguage')).length, 1,
      '429 trips Gemini breaker, rest of chain skipped, straight to GLM');
    assert.ok(labels.filter((l) => l.includes('cooling down')).length <= 1,
      labels.join('|'));
    assert.equal(labels.filter((l) => l.includes('trying GLM')).length, 1,
      'one provider switch line: ' + labels.join('|'));
    assert.equal(urls[urls.length - 1], GLM_ENDPOINT);
    assert.equal(glmBody.model, 'glm-4.7-flash');
    assert.equal(glmAuth, 'Bearer zai-test');
    assert.ok(labels.some((l) => l.includes('trying GLM')), labels.join('|'));
    assert.ok(labels.some((l) => l.includes('with GLM')), labels.join('|'));

    // Shape failures never open the GLM tail. Reset breaker first:
    // the busy test above tripped Gemini cooldown, and a cooling
    // provider is legitimately skipped to GLM, which would mask
    // the shape gate (flaky when cooldown had not yet expired).
    resetProviderLimits();
    let glmCalls = 0;
    globalThis.fetch = async (url) => {
      if (String(url) === GLM_ENDPOINT) { glmCalls++; return glmOk('{"decision":"PASS"}'); }
      return new Response(JSON.stringify(
        { candidates: [{ content: { parts: [{ text: '{"nope":1}' }] } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } });
    };
    await assert.rejects(callStage({ apiKey: 'test', glmKey: 'zai-test',
      parts: [{ text: 'x' }], system: 's', status: () => {},
      label: 'Synthesising verdict', stageKind: 'synthesis', backoffBaseMs: 1,
      validate: (j) => Boolean(j?.decision) }));
    assert.equal(glmCalls, 0, 'shape failure must not fall through to GLM');

    // Picked GLM with an image: GLM only, vision model, image_url part.
    const glmUrls = []; let visionBody = null;
    globalThis.fetch = async (url, opts) => {
      glmUrls.push(String(url));
      visionBody = JSON.parse(opts.body);
      return glmOk('{"decision":"FAIL","focal":"x"}');
    };
    const vst = await callStage({ apiKey: 'test', glmKey: 'zai-test',
      parts: [{ text: 'judge' },
        { inlineData: { mimeType: 'image/png', data: 'AA==' } }],
      system: 's', status: () => {}, label: 'Judging the UI',
      preferModel: 'glm', stageKind: 'critique', backoffBaseMs: 1,
      validate: (j) => Boolean(j?.decision) });
    assert.equal(vst.model, 'glm-4.6v-flash');
    assert.deepEqual(glmUrls, [GLM_ENDPOINT], 'picked GLM never touches Gemini');
    assert.equal(visionBody.model, 'glm-4.6v-flash');
    assert.equal(visionBody.messages[1].content[1].type, 'image_url');
    assert.ok(visionBody.messages[1].content[1].image_url.url
      .startsWith('data:image/png;base64,'));

    // Picked GLM without a key: exact config error, zero fetch calls.
    let anyCalls = 0;
    globalThis.fetch = async () => { anyCalls++; return glmOk('{}'); };
    await assert.rejects(callStage({ apiKey: 'test', glmKey: null,
      parts: [{ text: 'x' }], system: 's', status: () => {},
      label: 'Judging the UI', preferModel: 'glm', stageKind: 'critique' }),
      /OPEN_UI_AGENT_GLM/);
    assert.equal(anyCalls, 0);
  } finally { globalThis.fetch = rf; }
  console.log('glm fallback tests passed');
}

// Anti-429 (2027-01-02): concurrency 1 per provider, pacing,
// circuit breaker skip, Retry-After, jitter. No provider can be
// made 429-proof on a free tier; this stops us causing it.
{
  const { withProviderSlot, providerCooldownRemainingMs, noteProviderBusy,
    resetProviderLimits, configureProviderLimits, parseRetryAfterMs,
    busyBackoffMs } = await import('../functions/api/chat.js');
  const rf = globalThis.fetch;
  try {
    resetProviderLimits(); configureProviderLimits({ paceMs: 60, breakerBaseMs: 30000 });
    // Concurrency 1 + pacing: three parallel GLM calls serialise,
    // starts at least paceMs apart, never overlap.
    let active = 0, maxActive = 0; const starts = [];
    await Promise.all([1, 2, 3].map(() => withProviderSlot('glm', async () => {
      starts.push(Date.now()); active++; maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 10)); active--;
    })));
    assert.equal(maxActive, 1, 'provider concurrency is 1');
    assert.ok(starts[1] - starts[0] >= 55 && starts[2] - starts[1] >= 55,
      'starts paced: ' + JSON.stringify(starts));
    configureProviderLimits({ paceMs: 0, breakerBaseMs: 30000 });
    // Different providers still run in parallel with each other.
    let both = 0, bothMax = 0;
    await Promise.all(['gemini', 'glm'].map((prov) =>
      withProviderSlot(prov, async () => {
        both++; bothMax = Math.max(bothMax, both);
        await new Promise((r) => setTimeout(r, 20)); both--;
      })));
    assert.equal(bothMax, 2, 'providers do not block each other');
    // Retry-After respected, else doubling cooldown.
    resetProviderLimits(); configureProviderLimits({ paceMs: 0, breakerBaseMs: 30000 });
    assert.equal(parseRetryAfterMs(new Headers({ 'retry-after': '7' }), ''), 7000);
    assert.equal(parseRetryAfterMs(new Headers(),
      '{"error":{"details":[{"retryDelay":"13s"}]}}'), 13000);
    noteProviderBusy('gemini', { status: 429, retryAfterMs: 5000 });
    const left = providerCooldownRemainingMs('gemini');
    assert.ok(left > 4000 && left <= 5000, 'retry-after cooldown ' + left);
    resetProviderLimits(); configureProviderLimits({ paceMs: 0, breakerBaseMs: 30000 });
    noteProviderBusy('glm', { status: 429 });
    assert.ok(providerCooldownRemainingMs('glm') > 25000, 'base cooldown 30s');
    noteProviderBusy('glm', { status: 503 });
    assert.ok(providerCooldownRemainingMs('glm') > 55000, 'cooldown doubles');
    // Jitter only adds, bounded.
    assert.equal(busyBackoffMs(0, 2000, 0), 2000);
    assert.ok(busyBackoffMs(0, 2000, 0.25) === 2500);
    // Breaker skip: Gemini cooling, Auto stage goes straight to
    // GLM with zero Gemini fetches.
    resetProviderLimits(); configureProviderLimits({ paceMs: 0 });
    noteProviderBusy('gemini', { status: 429, retryAfterMs: 60000 });
    const urls = []; const labels = [];
    globalThis.fetch = async (url) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ choices: [{ message: {
        content: '{"decision":"PASS"}' } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } });
    };
    const st = await callStage({ apiKey: 'test', glmKey: 'zai-test',
      parts: [{ text: 'x' }], system: 's',
      status: (stage, label) => labels.push(label),
      label: 'Synthesising verdict', stageKind: 'synthesis',
      backoffBaseMs: 1, validate: (j) => Boolean(j?.decision) });
    assert.equal(st.model, 'glm-4.7-flash');
    assert.ok(urls.every((u) => u.includes('api.z.ai')),
      'cooling Gemini never fetched: ' + urls.join(','));
    assert.ok(labels.filter((l) => l.includes('cooling down')).length === 1,
      labels.join('|'));
    // Serial pockets on GLM: inventory+brief style parallel
    // callStage(GLM) never overlap at the provider.
    resetProviderLimits(); configureProviderLimits({ paceMs: 0 });
    let glmActive = 0, glmMax = 0;
    globalThis.fetch = async () => {
      glmActive++; glmMax = Math.max(glmMax, glmActive);
      await new Promise((r) => setTimeout(r, 15)); glmActive--;
      return new Response(JSON.stringify({ choices: [{ message: {
        content: '{"decision":"PASS"}' } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } });
    };
    await Promise.all([0, 1].map(() => callStage({ apiKey: 'test',
      glmKey: 'zai-test', parts: [{ text: 'x' }], system: 's',
      status: () => {}, label: 'Reading sections', preferModel: 'glm',
      stageKind: 'inventory', backoffBaseMs: 1,
      validate: (j) => Boolean(j?.decision) })));
    assert.equal(glmMax, 1, 'GLM pockets serial, no concurrent 429');
    // Cooldown loop regression (2027-01-02 screenshots): Gemini
    // cooling emits ONE provider line, not one per Gemini model,
    // and GLM is tried once.
    resetProviderLimits(); configureProviderLimits({ paceMs: 0 });
    noteProviderBusy('gemini', { status: 429, retryAfterMs: 60000 });
    const loopLabels = []; let loopFetches = 0;
    globalThis.fetch = async () => {
      loopFetches++;
      return new Response(JSON.stringify({ choices: [{ message: {
        content: '{"decision":"PASS"}' } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } });
    };
    await callStage({ apiKey: 'test', glmKey: 'zai-test',
      parts: [{ text: 'x' }], system: 's',
      status: (stage, label) => loopLabels.push(label),
      label: 'Synthesising verdict', stageKind: 'synthesis',
      backoffBaseMs: 1, validate: (j) => Boolean(j?.decision) });
    assert.equal(loopLabels.filter((l) => l.includes('cooling down')).length, 1,
      'one provider cooling line: ' + loopLabels.join('|'));
    assert.equal(loopFetches, 1, 'GLM tried once');
    // Both providers cooling: wait the shortest once, try that
    // provider once, stop. No second wait, no retry loop.
    resetProviderLimits(); configureProviderLimits({ paceMs: 0 });
    noteProviderBusy('gemini', { status: 429, retryAfterMs: 60000 });
    noteProviderBusy('glm', { status: 429, retryAfterMs: 40 });
    const bothLabels = []; let bothFetches = 0;
    globalThis.fetch = async (url) => {
      bothFetches++;
      assert.ok(String(url).includes('api.z.ai'), 'shortest cooldown provider tried');
      return new Response(JSON.stringify(
        { error: { message: 'overloaded' } }), { status: 429 });
    };
    await assert.rejects(callStage({ apiKey: 'test', glmKey: 'zai-test',
      parts: [{ text: 'x' }], system: 's',
      status: (stage, label) => bothLabels.push(label),
      label: 'Synthesising verdict', stageKind: 'synthesis',
      backoffBaseMs: 1, validate: (j) => Boolean(j?.decision) }));
    assert.equal(bothFetches, 1, 'both cooling: one try then stop');
    assert.equal(bothLabels.filter((l) => l.includes('All providers busy')).length, 1,
      bothLabels.join('|'));
    assert.ok(!bothLabels.some((l) => /Helium|Hydrogen|Flash/.test(l)
      && l.includes('cooling')), 'no per-model cooling lines');
    // Thinking dedupe wiring: server breaker lines once per check,
    // frontend retry rows collapse in place.
    const fs2 = await import('node:fs');
    const chatSrc3 = fs2.readFileSync(new URL('../functions/api/chat.js', import.meta.url), 'utf8');
    const appSrc2 = fs2.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
    assert.ok(chatSrc3.includes('seenBreakerLines'), 'server breaker dedupe');
    assert.ok(appSrc2.includes('t.lastKey === key'), 'frontend retry collapse');
  } finally {
    globalThis.fetch = rf;
    const { resetProviderLimits: reset, configureProviderLimits: cfg } =
      await import('../functions/api/chat.js');
    reset(); cfg({ paceMs: 0, breakerBaseMs: 1 });
  }
  console.log('anti-429 limiter tests passed');
}

// Verdict format validation (2027-01-02 live ESCALATE): brief wrong,
// unread invented, ideal=current, generic keep/fix, report wall.
// Same pass for FAIL, PASS and ESCALATE.
{
  const { validateVerdictAgainstInventory, validateUnread } =
    await import('../functions/api/chat.js');
  const inv = { app: 'Northstar Enterprise Sales', layout: 'sidebar KPI row forecast',
    unread: ['scatter labels', 'Forecast axis values blurred'],
    regions: [
      { name: 'Sidebar', purpose: 'nav', items: ['Overview', 'Pipeline', 'Renewals 2'] },
      { name: 'KPI row', purpose: 'quota', items: ['72% Quota attainment', '3.1x Pipeline coverage'] },
      { name: 'Forecast', purpose: 'chart', items: ['W8 commit $1.84M'] }] };
  assert.deepEqual(validateUnread(inv.unread, inv), ['Forecast axis values blurred'],
    'invented scatter unread dropped, real region unread kept');
  const mk = (decision) => ({ decision, scope: 'Desktop',
    focal: 'What specific phase of the workflow is the user in?',
    evidence: ['Four KPI cards equal weight'], fix_text: 'Make 72% quota dominant',
    inventory: JSON.parse(JSON.stringify(inv)),
    dissection: {
      brief: { user: 'Operations Manager', job: 'Monitor daily business performance metrics',
        desired_next_step: 'Investigate bottlenecks',
        confidence: { user: 'medium', job: 'medium', desired_next_step: 'low' },
        questions: ['What specific phase of the workflow is the user in when they first open the dashboard?'] },
      ideal_outcome: { status_quo: 'Manager instantly spots pipeline bottlenecks.',
        happy: 'The manager sees scattered metrics and competing filters without an obvious path.',
        journey: 'Open, scan Forecast, act.' },
      keep: ['Comprehensive sidebar team attainment list', '72% Quota attainment card readable'],
      fix: [{ element: 'KPI row', cause: 'equal weight', change: 'Establish one dominant card' },
            { element: '72% Quota attainment', cause: 'competes with 3.1x', change: 'Make quota the one dominant figure' }],
      human_input: 'Low brief confidence on desired_next_step. Answer before redesign: workflow?' } });
  for (const decision of ['FAIL', 'PASS', 'ESCALATE']) {
    const v = validateVerdictAgainstInventory(mk(decision), inv,
      { brand: 'Northstar', industry: 'enterprise sales' });
    assert.ok(v.dissection.brief.user.includes('Sales manager'), decision + ' brief corrected');
    assert.equal(v.dissection.brief.corrected_from_inventory, true);
    assert.deepEqual(v.dissection.brief.questions, [], decision + ' generic question dropped');
    assert.deepEqual(v.inventory.unread, ['Forecast axis values blurred']);
    assert.ok(v.dissection.ideal_outcome.status_quo.includes('scattered'), decision + ' ideal unswapped');
    assert.ok(v.dissection.ideal_outcome.happy.includes('instantly spots'));
    assert.ok(!v.dissection.keep.some((k) => k.startsWith('Comprehensive')), decision + ' generic keep dropped');
    assert.ok(v.dissection.fix.some((f) => f.element.includes('72%')), decision + ' specific fix kept');
    assert.equal(v.dissection.human_input, '', decision + ' non-blocking human input cleared');
  }
  const esc = validateVerdictAgainstInventory(mk('ESCALATE'), inv, {});
  assert.equal(esc.decision, 'FAIL', 'readable screen judged, not parked on brief question');
  assert.equal(esc.focal, 'Make 72% quota dominant');
  // Genuinely blocking escalate survives: unknown scope, no inventory.
  const blocked = validateVerdictAgainstInventory(
    { decision: 'ESCALATE', scope: 'Unknown', focal: 'Which screen is this?',
      evidence: [], fix_text: '', inventory: { regions: [], unread: [] }, dissection: null },
    { regions: [] }, {});
  assert.equal(blocked.decision, 'ESCALATE');
  // Prompt contracts + collapsed rendering, no grey report wall.
  assert.ok(!INVENTORY_SHAPE.includes('"scatter labels"'), 'shape example no longer primes scatter');
  assert.ok(SYNTHESIS_SHAPE.includes('Inventory wins over brief'));
  assert.ok(SYNTHESIS_SHAPE.includes('Low brief confidence alone NEVER escalates'));
  const { readFileSync } = await import('node:fs');
  const appJs = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const appCss = readFileSync(new URL('../public/app.css', import.meta.url), 'utf8');
  assert.ok(appJs.includes('<details class="dmore">'), 'brief/gaze/score collapsed');
  assert.ok(appJs.includes('keepfix'), 'keep/fix block');
  // Focal sequence: verdict+scope row, focal, proof, why, single-column
  // Fix/Keep, preview/action, collapsed details. Evidence that repeats
  // the Fix list is suppressed so the eye reads one linear path.
  assert.ok(appCss.includes('.keepfix{display:grid;grid-template-columns:1fr;gap:16px}'), 'fix/keep single column, no gaze split');
  assert.ok(appJs.indexOf('class="focal"') < appJs.indexOf('this.proof(v.proof)'), 'proof supports focal before why');
  assert.ok(appJs.includes('hasFixList'), 'duplicate evidence suppressed when fix list present');
  assert.ok(!appCss.includes('.verdictrow'), 'no small meta row above focal');
  assert.ok(appJs.includes('<span class="verdictword ${cls}">${v.decision}.</span>'), 'decision word plain inside focal sentence');
  assert.ok(appJs.indexOf('${extra}${v.scope_note') > appJs.indexOf('class="focal"'), 'scope note demoted after action');
  assert.ok(!/\.dsec\{[^}]*background:#f2f2f5/.test(appCss), 'no grey wall cards');
  // Verdict text alignment/size vs Joe standard (rules 5, 6, 22, 25):
  // desktop meta13/body16, mobile body17/24 meta16/500/22, weights
  // 500 button 600 title/label/number (no 700), plain evidence and
  // Fix/Keep lists with no numbered circles or dot bullets,
  // spacing multiples of 4, mobile full-width primary 56/r20/17-500.
  assert.ok(appCss.includes('.verdictword{font-weight:600}'), 'decision word inherits focal size, no tiny eyebrow');
  assert.ok(appCss.includes('.scopenote{font-size:16px;line-height:22px;font-weight:500}'), 'mobile meta 16/500/22');
  assert.ok(appCss.includes('.body{font-size:17px;line-height:24px}'), 'mobile body 17/24');
  assert.ok(appCss.includes('.evrow{color:#111113;font-size:16px;line-height:24px}'), 'evidence plain list, no numbered circle');
  assert.ok(appCss.includes('.dsec li{padding-left:0}'), 'fix/keep plain list under clear headings');
  assert.ok(!appCss.includes('.dsec li::before'), 'no ambiguous dot bullets');
  assert.ok(!appJs.includes('<div class="evrow"><b>${i + 1}</b>'), 'no numbered evidence circles');
  assert.ok(appJs.includes('>Contrast</button>') && appJs.includes('>Tap target</button>'), 'sample evidence pins labelled in words');
  assert.ok(appCss.includes('.primary{flex:1 1 100%;height:56px;border-radius:20px;font-size:17px;font-weight:500}'), 'mobile primary full width 56/r20/17-500');
  // Desktop action buttons equal width: one grid, every column 1fr,
  // primary no longer stretches while ghosts shrink to label width.
  assert.ok(appCss.includes('.actions{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:8px;margin-top:20px}'), 'desktop actions equal-width grid');
  assert.ok(appCss.includes('.actions>*{width:100%;min-width:0;white-space:nowrap}'), 'action buttons fill equal columns');
  assert.ok(!appCss.includes('.primary{flex:1;min-width:160px'), 'primary does not stretch past ghosts');
  assert.ok(appCss.includes('.actions .ghost{flex:1 1 0;height:56px;min-height:56px;border-radius:20px'), 'mobile secondary same 56/r20 as primary');
  // Secondary actions stay visible but subtle: thin outline, white fill,
  // solid primary keeps the one focal action.
  assert.ok(appCss.includes('.actions .ghost{border:1px solid #d9d9de;background:#fff;color:#3a3a40}'), 'secondary thin outline visible');
  assert.ok(appCss.includes('.actions .ghost:hover{border-color:#c7c7ce;background:#f2f2f5;color:#111113}'), 'secondary hover stays subtle');
  assert.ok(appCss.includes('.primary{height:48px;border:0;border-radius:999px;background:#111113;color:#fff'), 'desktop primary 48 pill solid');
  assert.ok(appCss.includes('.ghost{border:0;background:transparent;color:#5b5b62;font-size:14px;font-weight:500;height:48px;min-height:48px'), 'desktop secondary same 48 height');
  assert.ok(appCss.includes('.modalsheet .ghost{border:1px solid #d9d9de;background:#fff;color:#3a3a40}'), 'lessons modal secondary thin outline');
  for (const sel of ['.modelopt{','.plusitem{','.histrow{']) assert.ok(new RegExp(sel.replace('.','\\.')+'[^}]*height:48px;min-height:48px;[^}]*border-radius:14px').test(appCss), sel+' uniform 48/r14 row');
  assert.ok(appCss.includes('.lessonpill{border:0;background:#eaeaef;color:#111113;border-radius:999px;height:48px;min-height:48px'), 'lesson pills uniform 48');
  assert.ok(appCss.includes('.modalclose{flex:none;width:48px;height:48px'), 'modal close uniform 48 icon');
  const indexOnly = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.ok(indexOnly.includes('class="newcheckicon"') && indexOnly.includes('M21 15a3.5 3.5') && indexOnly.includes('m15.6 6.4 2 2-5.4 5.4'), 'new check icon is bubble plus pen');
  assert.ok(!indexOnly.includes('M12 20h9'), 'new check icon no longer pen only');
  assert.ok(appCss.includes('.topbar .newcheckicon{width:48px;height:48px;min-width:48px;min-height:48px;flex:none;display:grid;place-items:center;border:0;border-radius:50%;background:transparent;color:#3a3a40;padding:0}'), 'new check icon only, no outline or button background, 48 target');
  assert.ok(!/\.newcheckicon\{[^}]*(border:1px|background:#fff)/.test(appCss), 'new check no outline button fill');
  assert.ok(appCss.includes('.topbar .ghost,.topbar .newcheckicon{background:transparent;border:0;box-shadow:none;outline:none;-webkit-tap-highlight-color:transparent;appearance:none}'), 'history/new check hitbox invisible');
  assert.ok(appCss.includes('.topbar .ghost:hover,.topbar .ghost:active,.topbar .ghost:focus,.topbar .ghost:focus-visible,.topbar .newcheckicon:hover'), 'history/new check no hover press focus box');
  assert.ok(appJs.includes("this.recordHistory(run, { decision: 'RUNNING' })"), 'history saved at send, not verdict only');
  assert.ok(appJs.includes("decision: 'FAILED'") && appJs.includes("decision: 'STOPPED'"), 'failed/stopped checks stay in history');
  assert.ok(appJs.includes('Check did not finish.'), 'unfinished history opens with saved message');
  assert.ok(appCss.includes('.side .brandrow{padding:0 12px') && appCss.includes('.histtitle{font-size:13px;font-weight:600;color:#5b5b62;padding:0 12px'), 'panel one left text column');
  assert.ok(indexOnly.includes('class="newcheckicon"') && indexOnly.includes('<svg width="20" height="20"'), 'new check icon fits brand line height, 48 touch box');
  assert.ok(!appCss.includes('margin-left:-12px'), 'no off-grid ghost indent');
  // Stats group with the focal, body reads after a clear gap; brief,
  // gaze and score use greyscale text, no fill, so expanded evidence
  // stays behind the verdict body.
  assert.ok(appCss.includes('.proof{display:flex;flex-wrap:wrap;gap:8px 24px;margin:16px 0 0}'), 'stats grouped under focal');
  assert.ok(appCss.includes('.proof+.why{margin-top:24px}'), 'stats separated from body');
  assert.ok(appCss.includes('.dmore{margin-top:20px;color:#5b5b62}'), 'brief/gaze greyscale text, no fill');
  assert.ok(appCss.includes('.dmore .dsec p,.dmore .dsec li,.dmore .scorerow{color:#5b5b62}'), 'brief/gaze body text greyscale');
  assert.ok(!/\.dmore\{[^}]*background/.test(appCss), 'brief/gaze no background fill');
  assert.ok(appCss.includes('.dmore .dsec+.dsec{margin-top:20px}'), 'brief/gaze sections spaced');
  assert.ok(appCss.includes('.previewhead{display:flex;align-items:center;gap:8px;margin-bottom:12px}'), 'verdict preview gap on 4px grid');
  assert.ok(appCss.includes('.seg{display:flex;background:#eaeaef;border-radius:999px;padding:4px}'), 'verdict seg padding on 4px grid');
  assert.ok(appCss.includes('.proof div{display:grid;grid-template-columns:64px 1fr;gap:8px;align-items:baseline}'), 'mobile stat labels share one column');
  assert.ok(appJs.includes('<div class="keepfix">'), 'keepfix plain, no decision weight change');
  assert.ok(!appCss.includes('.keepfix.pass'), 'PASS Keep weight change reverted');
  assert.ok(!/\.(verdictword|focal|proof b|dsec h3)\{[^}]*font-weight:700/.test(appCss), 'no 700 in verdict type');
  // Chat history drawer on mobile, modal exit animation, equal
  // onboarding upload buttons, brand left-aligned without matrix.
  assert.ok(appJs.includes("data-action=\"open-history-item\""), 'history rows open stored verdict');
  assert.ok(appJs.includes('slimVerdict(ev.verdict)'), 'history stores slim verdict snapshot');
  assert.ok(appCss.includes('body.drawer-open .side{transform:none}'), 'mobile history drawer slides in');
  assert.ok(appCss.includes('transition:transform 320ms cubic-bezier(.22,1,.36,1)'), 'drawer smooth transition');
  assert.ok(appCss.includes('.modaloverlay.closing .modalsheet{animation:sheetout 220ms'), 'modal exit animation');
  assert.ok(appJs.includes("closeAnimated($('#lessonsModal'))"), 'lessons modal closes animated');
  assert.ok(appCss.includes('.dropzone .ghost{flex:none;width:100%;font-size:16px;height:56px;min-height:56px'), 'onboard secondary same 56 height as primary');
  assert.ok(appCss.includes('.headmatrix{width:0;'), 'brand left aligned when no thinking icon');
  assert.ok(appCss.includes('body.busy .headmatrix{width:11px;'), 'matrix expands smoothly when busy');
  assert.ok(appJs.includes('backgroundProne()'), 'mobile background detection');
  assert.ok(appJs.includes("fetch('/api/jobs'"), 'mobile defaults to server job');
  assert.ok(appJs.includes("document.addEventListener('visibilitychange'"), 'visibility resume poll');
  assert.ok(appJs.includes("decision: 'RUNNING'"), 'history shows running check');
  assert.ok(appJs.includes('Controller.resumeJob(Persistence.loadJob())'), 'history/load restores running check');
  assert.ok(appJs.includes('resumedJobIds.has(job.id)'), 'job resume deduped one active per page');
  assert.ok(appJs.includes('pruneStaleRunning'), 'stale RUNNING records cleared');
  assert.ok(appJs.includes('latest.id !== job.id'), 'restore only latest job, older RUNNING never replayed');
  // History user bubble exact: original text, filename, thumbnail
  // metadata saved and restored, never generic Question/Image check.
  assert.ok(appJs.includes('buildUserMeta(item.text, item.usable)'), 'user meta built from original message');
  assert.ok(appJs.includes('thumb: await thumbnail(a.dataUrl)'), 'image thumbnail saved in history meta');
  assert.ok(appJs.includes('width: a.width || 0, height: a.height || 0'), 'image dimensions saved');
  assert.ok(appJs.includes('Persistence.saveJob({ id, name, at: Date.now(), user })'), 'saved job carries user meta');
  assert.ok(appJs.includes('user: run?.user || null'), 'history record carries user meta');
  assert.ok(appJs.includes('Render.user(job.user.text, restoreAttachments(job.user))'), 'resume restores exact bubble');
  assert.ok(appJs.includes('Render.user(h.user.text, restoreAttachments(h.user))'), 'history open restores exact bubble');
  assert.ok(!appJs.includes("? 'Image check' : 'Question'"), 'no generic history label');
  const { userHistoryName } = await import('../functions/api/chat.js');
  assert.equal(userHistoryName('Why is checkout broken?'), 'Why is checkout broken?');
  assert.equal(userHistoryName('Check this UI', 'IMG_7282.webp'), 'IMG_7282.webp');
  assert.equal(userHistoryName('Check this dashboard', 'IMG_7282.webp'), 'Check this dashboard');
  assert.equal(userHistoryName('[User interrupted the previous check to send this now. Prioritise this message.]\n\nCheck nav'), 'Check nav');
  // Interim UI: thinking stays, muted Early read card below it,
  // focal + evidence, no actions until final, final replaces it.
  assert.ok(appJs.includes("if (ev.type === 'interim')"), 'interim event handled');
  assert.ok(appJs.includes('Render.interim(ev.interim || {})'), 'interim card rendered below thinking');
  assert.ok(appJs.includes('class="interimlabel"'), 'muted Early read label');
  assert.ok(appJs.includes('interimfocal'), 'interim focal draft');
  assert.ok(!/interim\(it\)[\s\S]{0,900}data-action/.test(appJs), 'no actions on interim card');
  assert.ok(appJs.includes('Render.verdict(ev.verdict, beforeImg, Render.interimEl || null)'), 'final verdict replaces interim in place');
  assert.ok(appJs.includes('Render.clearInterim()'), 'abort clears interim, never left standing');
  assert.ok(appCss.includes('.interimlabel{color:#5b5b62;'), 'interim label muted greyscale text');
  assert.ok(appCss.includes('.interimfocal{font-size:20px;line-height:28px;color:#3a3a40}'), 'interim focal below final focal weight');
  // Interim animation: breathing outline, pulse dot, sheen/shine,
  // final settle, reduced motion static. Lightness only.
  assert.ok(appJs.includes('class="interimdot" aria-hidden="true"'), 'interim pulse dot, decorative');
  assert.ok(appJs.includes('class="interimtext"'), 'interim label shine span');
  assert.ok(appCss.includes('@keyframes interimbreathe'), 'interim border breathes');
  assert.ok(appCss.includes('outline:1px solid rgba(17,17,19,.10);outline-offset:-1px'), 'breathing outline, no layout shift');
  assert.ok(appCss.includes('@keyframes interimpulse') && appCss.includes('@keyframes interimring'), 'pulse dot with ring');
  assert.ok(appCss.includes('@keyframes interimsheen'), 'slow greyscale sheen');
  assert.ok(appCss.includes('.interimlabel .interimtext{') && appCss.includes('animation:shine 2.4s'), 'label shine');
  assert.ok(appCss.includes('@keyframes finalsettle') && appCss.includes('.msg.settled .card{'), 'final card settles, breathing stops');
  assert.ok(appJs.includes("d.classList.add('settled')"), 'replacing interim marks final settled');
  assert.ok(appJs.includes("el.classList.remove('settled')"), 'refreshed interim keeps breathing, not settled');
  assert.ok(appCss.includes('@media(prefers-reduced-motion:reduce){.msg.interim .card,.msg.settled .card{animation:none}'), 'reduced motion: interim and settle static');
  assert.ok(appCss.includes('.interimdot{animation:none;opacity:1;transform:none}'), 'reduced motion: solid static dot still reads interim');
  const { buildInterim } = await import('../functions/api/chat.js');
  const early = buildInterim({ app: '', regions: [{ name: 'Header', purpose: 'nav', items: ['Home'] }],
    unread: ['axis values blurred'] }, { scope: 'Mobile' });
  assert.equal(early.label, 'Early read');
  assert.ok(early.focal.includes('Header') && early.focal.includes('Judgement still running'));
  assert.ok(early.evidence.some((e) => e.includes('Unread, not invented')));
  assert.ok(!('decision' in early), 'buildInterim never decides');
  console.log('verdict format validation tests passed');

// Scroll jank: thinking lines reserve height, animate transform/
// opacity only, autoscroll batched in rAF and only near bottom.
assert.ok(appCss.includes('.stepsin{overflow:hidden;min-height:96px;'), 'thinking height reserved');
assert.ok(appCss.includes('.step{color:#5b5b62;min-height:44px;opacity:0;transform:translateY(6px)'), 'step reserved height transform opacity');
assert.ok(!appCss.includes('.step{display:grid;grid-template-rows:0fr'), 'no per-step layout animation');
assert.ok(appCss.includes('overflow-anchor:none'), 'scroll anchoring off');
assert.ok(appJs.includes('nearBottom()'), 'autoscroll only near bottom');
assert.ok(appJs.includes('if (!force && !this.nearBottom()) return;'), 'reader scrolled up not yanked');
assert.ok(appJs.includes('this._scrollRaf = requestAnimationFrame'), 'scroll batched in rAF');
assert.ok(!appJs.includes('void row.offsetHeight'), 'no forced reflow per thinking line');
assert.ok(!appJs.includes('void t.el.offsetHeight'), 'no forced reflow on collapse');
console.log('scroll jank assertions passed');
}

// BYOK: visitor key per request, local only client-side, never
// stored/logged server-side, publisher fallback when absent.
{
  const { parseByok, providerSlotName, resetProviderLimits } =
    await import('../functions/api/chat.js');
  resetProviderLimits();
  assert.deepEqual(parseByok(null),
    { keys: {}, models: {}, customEndpoint: null, customAuth: 'bearer' });
  assert.deepEqual(parseByok({ gemini: ' visitor-gemini-key-123 ' }).keys,
    { gemini: 'visitor-gemini-key-123' });
  assert.equal(parseByok({ gemini: 'has spaces in it ok' }), null);
  assert.equal(parseByok({ glm: 'short' }), null);
  assert.equal(parseByok('nope'), null);
  const slot = providerSlotName('gemini', 'visitor-gemini-key-123');
  assert.ok(slot.startsWith('gemini:byok:') && !slot.includes('visitor'),
    'slot name carries hash only, never the key');
  assert.notEqual(slot, providerSlotName('gemini', 'other-visitor-key-456'));
  assert.equal(providerSlotName('gemini', null), 'gemini');

  const seen = [];
  const rf = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    seen.push({ url: String(url), headers: opts.headers || {} });
    const text = '{"decision":"PASS","focal":"ok"}';
    if (String(url).includes('z.ai')) {
      return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const env = { OPEN_UI_AGENT: 'publisher-gemini-key', OPEN_UI_AGENT_GLM: 'publisher-glm-key' };
  const post = (body, e = env) => chat({ request: req('/api/chat', {
    method: 'POST', headers: { origin: base, 'content-type': 'application/json' },
    body: JSON.stringify(body) }), env: e });
  try {
    // Visitor Gemini key wins over publisher; key never in output.
    let r = await post({ message: 'Is this clear?', byok: { gemini: 'visitor-gemini-key-123' } });
    let out = await r.text();
    assert.equal(seen.at(-1).headers['x-goog-api-key'], 'visitor-gemini-key-123',
      'visitor Gemini key sent to Google');
    assert.ok(out.includes('Using your Gemini key'), 'thinking names BYOK');
    assert.ok(!out.includes('visitor-gemini-key-123'), 'key never echoed in stream');
    // No BYOK: publisher fallback.
    r = await post({ message: 'Is this clear?' });
    out = await r.text();
    assert.equal(seen.at(-1).headers['x-goog-api-key'], 'publisher-gemini-key',
      'publisher fallback when no visitor key');
    assert.ok(!out.includes('Using your'), 'no BYOK line without visitor key');
    // Visitor GLM key alone, no publisher GLM configured.
    r = await post({ message: 'Is this clear?', model: 'glm',
      byok: { glm: 'visitor-glm-key-123' } }, { OPEN_UI_AGENT: 'publisher-gemini-key' });
    out = await r.text();
    assert.equal(seen.at(-1).headers.Authorization, 'Bearer visitor-glm-key-123',
      'visitor GLM key sent to Z.ai');
    assert.ok(!out.includes('visitor-glm-key-123'), 'GLM key never echoed');
    // Invalid format: 400, no model call, key not echoed.
    const before = seen.length;
    r = await post({ message: 'x', byok: { gemini: 'bad key with spaces' } });
    assert.equal(r.status, 400);
    assert.equal(seen.length, before, 'invalid BYOK never reaches a model');
    assert.ok(!(await r.text()).includes('bad key'), 'invalid key not echoed');
    // Background job: key stripped before KV, rejoins in memory only.
    const { createJob } = await import('../src/jobs.js');
    const store = new Map();
    const kv = { get: async (k) => store.get(k) ?? null,
      put: async (k, v) => { store.set(k, v); },
      delete: async (k) => { store.delete(k); } };
    let jobRun = null;
    const jr = await createJob({ request: req('/api/jobs', {
      method: 'POST', headers: { origin: base, 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'Is this clear?',
        byok: { gemini: 'visitor-gemini-key-123' } }) }),
      env: { ...env, EPISODES: kv }, ctx: { waitUntil: (p) => { jobRun = p; } } });
    assert.equal(jr.status, 202);
    for (const v of store.values()) {
      assert.ok(!String(v).includes('visitor-gemini-key-123'),
        'visitor key never written to KV job payload');
    }
    await jobRun;
    assert.equal(seen.at(-1).headers['x-goog-api-key'], 'visitor-gemini-key-123',
      'job run still uses visitor key from memory');
    for (const v of store.values()) {
      assert.ok(!String(v).includes('visitor-gemini-key-123'),
        'visitor key absent from stored job events');
    }
  } finally { globalThis.fetch = rf; resetProviderLimits(); }

  // Client: local-only storage, modal, wire-only injection.
  const fs = await import('node:fs');
  const appJs = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const indexHtml = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.ok(appJs.includes("BYOK_KEY: 'open-ui-agent.byok.v1'"), 'key stored in this browser only');
  assert.ok(appJs.includes('const wire = byok ? { ...payload, byok } : payload;'),
    'key joins at the wire, payload/history stay clean');
  assert.ok(appJs.includes("Bus.on('show-byok', openByok)"), 'BYOK modal opens');
  assert.ok(appJs.includes("Bus.on('save-byok'"), 'BYOK save wired');
  assert.ok(appJs.includes("Bus.on('remove-byok'"), 'BYOK remove wired');
  assert.ok(appJs.includes("'Use your own API key'"), 'model menu BYOK entry');
  assert.ok(indexHtml.includes('id="byokModal"'), 'BYOK modal in page');
  assert.ok(indexHtml.includes('id="byokProvider"'), 'provider picker in modal');
  assert.ok(indexHtml.includes('id="byokKey" type="password"'), 'key password input');
  assert.ok(indexHtml.includes('id="byokModel"'), 'optional model override input');
  assert.ok(indexHtml.includes('id="byokEndpoint"'), 'custom endpoint input');
  assert.ok(appJs.includes("id: 'anthropic'") && appJs.includes("id: 'custom'"),
    'client provider list mirrors registry');
  assert.ok(indexHtml.includes('never stored or logged on the server'), 'modal states the deal plainly');
  assert.ok(indexHtml.includes('data-action="show-byok"'), 'sidebar BYOK entry');
  const manifest = JSON.parse(fs.readFileSync(
    new URL('../public/agent-manifest.json', import.meta.url), 'utf8'));
  assert.equal(manifest.deployment.direct_byok, true, 'manifest declares BYOK');
  console.log('byok tests passed');
}

// BYOK all providers: registry transports, vision parts, ordering,
// picker, custom endpoint SSRF guard, auth stop, no key leakage.
{
  const { parseByok, validateCustomEndpoint, PROVIDERS, stageQueue,
    resolveModelPreference, resetProviderLimits } =
    await import('../functions/api/chat.js');
  resetProviderLimits();
  // Validation: unknown provider/model/field and partial custom die.
  assert.equal(parseByok({ nope: 'visitor-key-123456' }), null);
  assert.equal(parseByok({ openai: 'visitor-key-123456', extra: 1 }), null);
  assert.equal(parseByok({ openai: 'visitor-key-123456',
    models: { openai: 'bad model!' } }), null);
  assert.equal(parseByok({ custom: 'visitor-key-123456' }), null,
    'custom without endpoint and model rejected');
  assert.equal(parseByok({ custom: 'visitor-key-123456',
    models: { custom: 'my-model' },
    customEndpoint: 'http://api.example.com/v1' }), null, 'http rejected');
  for (const bad of ['https://localhost/v1', 'https://127.0.0.1/v1',
    'https://10.0.0.5/v1', 'https://192.168.1.1/v1',
    'https://169.254.169.254/latest', 'https://172.16.0.1/v1',
    'https://[::1]/v1', 'https://host.internal/v1',
    'https://user:pass@api.example.com/v1']) {
    assert.equal(validateCustomEndpoint(bad), null, bad);
  }
  assert.equal(validateCustomEndpoint('https://api.example.com/v1'),
    'https://api.example.com/v1/chat/completions');
  assert.equal(validateCustomEndpoint('https://api.example.com'),
    'https://api.example.com/v1/chat/completions');
  assert.equal(
    validateCustomEndpoint('https://r.openai.azure.com/openai/deployments/gpt-4o/chat/completions?api-version=2024-10-21'),
    'https://r.openai.azure.com/openai/deployments/gpt-4o/chat/completions?api-version=2024-10-21',
    'full Azure URL untouched');
  // Queue: visitor providers primary in Auto, alone when picked.
  assert.deepEqual(stageQueue('synthesis', null, null,
    { apiKey: 'k', glmKey: 'z', visitorProviders: ['openai', 'anthropic'] }),
    ['byok:openai', 'byok:anthropic', 'gemini-helium', 'gemini-4-hydrogen',
     'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'glm']);
  assert.deepEqual(stageQueue('synthesis', 'byok:openai', null,
    { apiKey: 'k', glmKey: 'z', visitorProviders: ['openai'] }), ['byok:openai']);
  assert.deepEqual(stageQueue('synthesis', 'byok:openai', null,
    { apiKey: 'k', glmKey: 'z', visitorProviders: [] }), []);
  assert.equal(resolveModelPreference('byok:anthropic'), 'byok:anthropic');
  assert.equal(resolveModelPreference('byok:../../etc'), null);

  const seen = [];
  const rf = globalThis.fetch;
  let failNext = null;
  globalThis.fetch = async (url, opts = {}) => {
    const body = JSON.parse(opts.body || '{}');
    seen.push({ url: String(url), headers: opts.headers || {}, body,
      redirect: opts.redirect });
    if (failNext) {
      const status = failNext; failNext = null;
      return new Response(JSON.stringify({ error: { message: 'nope' } }),
        { status, headers: { 'content-type': 'application/json' } });
    }
    const text = '{"decision":"PASS","focal":"ok"}';
    if (String(url).includes('anthropic.com')) {
      return new Response(JSON.stringify({ content: [{ type: 'text', text }] }),
        { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (String(url).includes('cohere.com')) {
      return new Response(JSON.stringify(
        { message: { content: [{ type: 'text', text }] } }),
        { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (String(url).includes('generativelanguage')) {
      return new Response(JSON.stringify(
        { candidates: [{ content: { parts: [{ text }] } }] }),
        { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify(
      { choices: [{ message: { content: text } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const env = { OPEN_UI_AGENT: 'publisher-gemini-key',
    OPEN_UI_AGENT_GLM: 'publisher-glm-key' };
  let ipN = 0;
  const post = (body, e = env) => chat({ request: req('/api/chat', {
    method: 'POST', headers: { origin: base, 'content-type': 'application/json',
      'cf-connecting-ip': `198.51.100.${++ipN}` },
    body: JSON.stringify(body) }), env: e });
  const img = { kind: 'image', mime: 'image/png', name: 's.png',
    width: 390, height: 844,
    data_url: 'data:image/png;base64,iVBORw0KGgo=' };
  try {
    // Every registry provider: endpoint, auth header, vision model,
    // image part shape. Gemini/GLM covered above; custom below.
    for (const p of PROVIDERS) {
      if (['gemini', 'glm', 'custom'].includes(p.id)) continue;
      seen.length = 0;
      const key = `visitor-${p.id}-key-123`;
      const r = await post({ message: 'Check this UI', attachments: [img],
        model: `byok:${p.id}`, byok: { [p.id]: key } });
      const out = await r.text();
      assert.ok(seen.length >= 1, `${p.id} called`);
      const first = seen[0];
      assert.equal(first.url, p.endpoint, `${p.id} endpoint`);
      assert.equal(first.body.model, p.vision, `${p.id} vision model`);
      if (p.id === 'anthropic') {
        assert.equal(first.headers['x-api-key'], key);
        assert.equal(first.headers['anthropic-version'], '2023-06-01');
        const imgPart = first.body.messages[0].content
          .find((c) => c.type === 'image');
        assert.equal(imgPart.source.media_type, 'image/png');
        assert.ok(first.body.system.length > 0, 'anthropic system top-level');
      } else {
        assert.equal(first.headers.Authorization, `Bearer ${key}`, p.id);
        const userMsg = first.body.messages.find((m) => m.role === 'user');
        const imgPart = userMsg.content.find((c) => c.type === 'image_url');
        assert.ok(imgPart.image_url.url.startsWith('data:image/png;base64,'),
          `${p.id} image part`);
      }
      assert.ok(!out.includes(key), `${p.id} key never echoed`);
      assert.ok(out.includes(`Using your ${p.label} key`), `${p.id} named`);
    }
    // Model override wins over the default.
    seen.length = 0;
    let r = await post({ message: 'Is this clear?', model: 'byok:openai',
      byok: { openai: 'visitor-openai-key-123',
        models: { openai: 'gpt-4o-mini' } } });
    await r.text();
    assert.equal(seen[0].body.model, 'gpt-4o-mini', 'model override used');
    assert.equal(seen[0].body.max_completion_tokens > 0, true,
      'OpenAI max_completion_tokens field');
    assert.equal(seen[0].body.response_format.type, 'json_object');
    // Auto: visitor provider first, publisher Gemini untouched.
    seen.length = 0;
    r = await post({ message: 'Is this clear?',
      byok: { anthropic: 'visitor-anthropic-key-123' } });
    await r.text();
    assert.ok(seen.every((c) => c.url.includes('anthropic.com')),
      'Auto runs visitor provider, not publisher quota');
    // Visitor busy: falls back to publisher Gemini, labelled.
    seen.length = 0;
    failNext = 429;
    r = await post({ message: 'Is this clear?',
      byok: { openai: 'visitor-openai-key-123' } });
    let out = await r.text();
    assert.ok(seen[0].url.includes('openai.com'), 'visitor tried first');
    assert.ok(seen.some((c) => c.url.includes('generativelanguage')),
      'busy visitor falls back to publisher Gemini');
    assert.ok(out.includes('OpenAI busy, trying Helium')
      || out.includes('OpenAI cooling down, trying Gemini')
      || out.includes('OpenAI quota busy (429)'),
      'fallback named in thinking');
    resetProviderLimits();
    // Wrong visitor key: 401 stops, publisher quota never burned.
    seen.length = 0;
    failNext = 401;
    r = await post({ message: 'Is this clear?',
      byok: { openai: 'visitor-openai-key-123' } });
    out = await r.text();
    assert.equal(seen.length, 1, 'auth failure stops the stage');
    assert.ok(out.includes('401'), 'auth failure named plainly');
    assert.ok(!out.includes('visitor-openai-key-123'), 'key not echoed');
    resetProviderLimits();
    // Picked provider without its key: plain 503, no model call.
    seen.length = 0;
    r = await post({ message: 'Is this clear?', model: 'byok:mistral' });
    assert.equal(r.status, 503);
    assert.equal(seen.length, 0);
    assert.ok((await r.text()).includes('Mistral key is not added'));
    // Custom endpoint: completed base URL, api-key header, no redirect.
    seen.length = 0;
    r = await post({ message: 'Is this clear?', model: 'byok:custom',
      byok: { custom: 'visitor-custom-key-123',
        models: { custom: 'my-vision-model' },
        customEndpoint: 'https://gateway.example.com/v1',
        customAuth: 'api-key' } });
    out = await r.text();
    assert.equal(seen[0].url, 'https://gateway.example.com/v1/chat/completions');
    assert.equal(seen[0].headers['api-key'], 'visitor-custom-key-123');
    assert.equal(seen[0].body.model, 'my-vision-model');
    assert.equal(seen[0].redirect, 'manual', 'custom redirects not followed');
    assert.ok(!out.includes('visitor-custom-key-123'), 'custom key not echoed');
    // Custom SSRF attempt: 400 before any fetch.
    seen.length = 0;
    r = await post({ message: 'x', byok: { custom: 'visitor-custom-key-123',
      models: { custom: 'm' }, customEndpoint: 'https://127.0.0.1/v1' } });
    assert.equal(r.status, 400);
    assert.equal(seen.length, 0, 'SSRF endpoint never fetched');
  } finally { globalThis.fetch = rf; resetProviderLimits(); }
  console.log('byok all-providers tests passed');
}

// Repair on a visitor provider, and buildRepair keySlots wiring.
{
  const { buildRepair } = await import('../functions/_lib/stages.mjs');
  const { resetProviderLimits } = await import('../functions/api/chat.js');
  resetProviderLimits();
  const rf = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, opts = {}) => {
    seen.push({ url: String(url), headers: opts.headers || {} });
    const fix = '<main data-viewport="390x844"><style>'
      + 'body{background:#ffffff;color:#111113}h1{color:#111113}'
      + 'button{background:#111113;color:#ffffff}</style>'
      + '<h1>Checkout</h1><button>Pay now</button></main>';
    return new Response(JSON.stringify({ choices: [{ message: {
      content: JSON.stringify({ fix_html: fix }) } }] }),
      { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const verdict = { decision: 'FAIL', scope: 'Mobile',
      scope_note: 'Checked mobile screen only.', focal: 'x',
      reasoning: 'y', evidence: [], fix_text: 'One primary action.',
      inventory: { regions: [], unread: [] }, dissection: null };
    const out = await buildRepair({
      apiKey: 'publisher-gemini-key', glmKey: null,
      providers: { keys: { openai: 'visitor-openai-key-123' }, models: {},
        visitorProviders: ['openai'] },
      keySlots: { openai: 'openai:byok:test' },
      verdict, codeText: '', status: () => {}, emit: () => {},
      env: {}, preferModel: 'byok:openai' });
    assert.equal(out.repair_status, 'passed', 'visitor repair passes gates');
    assert.equal(out.repair_model, 'OpenAI');
    assert.ok(seen.every((c) => c.url.includes('openai.com')),
      'repair ran only on visitor provider');
    assert.equal(seen[0].headers.Authorization,
      'Bearer visitor-openai-key-123');
  } finally { globalThis.fetch = rf; resetProviderLimits(); }
  console.log('byok repair tests passed');
}

// UI-fix manifest (rule 35): dense packet, sector designer, referee after.
{
  const { buildDensePacket, renderDesignerBrief, sectorForContext,
    landingRouteForIntent, landingCreativityDials } =
    await import('../functions/_lib/ui-fix-manifest.mjs');
  const { classifyScreenContext } =
    await import('../functions/_lib/rule-registry.mjs');
  const { assembleRepairPrompt } = await import('../functions/api/chat.js');
  const verdict = { scope: 'Desktop', fix_text: 'Review 12 candidates',
    viewport: { width: 1440, height: 900 },
    inventory: { app: 'Admin', layout: 'bento card grid, chart row',
      palette: { accent: '#b45309' }, charts: 2, tables: 0,
      regions: [{ name: 'Queue', purpose: 'decision', items: ['12 candidates'] }],
      unread: ['footer totals'] },
    dissection: { brief: { user: 'sole operator', job: 'decide what needs me',
        desired_next_step: 'review candidates', confidence: { user: 'high' } },
      ideal_outcome: { status_quo: 'now', happy: 'ideal' },
      keep: ['12 candidates'], fix: [{ element: '12 candidates', cause: 'buried' }],
      human_input: '' } };
  const dashCtx = classifyScreenContext({ scope: 'Desktop', isDashboard: true,
    inventory: verdict.inventory, hasImage: true });
  const packet = buildDensePacket(verdict, dashCtx);
  assert.equal(packet.sector, 'dashboard');
  assert.equal(packet.prescribed_solution, null);
  assert.ok(!('layout' in packet.inventory), 'previous arrangement not handed over');
  assert.ok(packet.missing_inputs.join(' ').includes('Unread, not invented'));
  assert.ok(packet.honesty_limits.join(' ').includes('No invented proof'));
  assert.equal(packet.mental_model.decision, 'Review 12 candidates');
  const briefText = renderDesignerBrief(packet);
  assert.ok(briefText.includes('composition, sequence'));
  assert.ok(briefText.includes('your decision'));
  assert.ok(briefText.includes('referee checks'));
  assert.ok(!/use a (card|bento|bar chart|donut)/i.test(briefText),
    'packet brief prescribes no container or chart technique');
  const landingCtx = classifyScreenContext({ scope: 'Desktop', isDashboard: false,
    isLanding: true, inventory: { regions: [{ name: 'Hero', items: ['Start'] }], charts: 0, tables: 0 },
    hasImage: true });
  assert.equal(sectorForContext(landingCtx), 'landing');
  assert.ok(renderDesignerBrief(buildDensePacket(verdict, landingCtx))
    .includes('never greyscale'));
  assert.ok(assembleRepairPrompt(landingCtx).includes('Designer discipline, taste'));
  assert.ok(!assembleRepairPrompt(landingCtx).includes('Final taste pass'));
  assert.ok(!assembleRepairPrompt(dashCtx).includes('Designer discipline, taste'));
  // Landing attention workflow (rule 36): packet fields, route by
  // traffic intent, unknown stays unknown, never workbench.
  assert.equal(landingRouteForIntent('cold social scroll'), 'colour-field');
  assert.equal(landingRouteForIntent(''), 'colour-field');
  assert.equal(landingRouteForIntent('search problem comparison'), 'editorial');
  assert.equal(landingRouteForIntent('premium referral partner'), 'minimal-premium');
  const landingVerdict = { scope:'Desktop', fix_text:'Start free',
    viewport:{ width:1280, height:1000 },
    inventory:{ app:'Duebird', palette:{ accent:'#6d28a8' }, charts:0,
      tables:0, unread:[],
      regions:[{ name:'Hero', purpose:'hook',
        items:['Late invoices, chased for you','Connect Stripe free 14 days'] }] },
    dissection:{ brief:{ user:'freelancer', job:'get paid',
        desired_next_step:'connect Stripe', confidence:{ user:'high' } },
      ideal_outcome:{ status_quo:'chasing at 11pm',
        happy:'invoices chased for you' },
      keep:[], fix:[], human_input:'' } };
  const lp = buildDensePacket(landingVerdict, landingCtx);
  assert.equal(lp.sector, 'landing');
  assert.equal(lp.prescribed_solution, null);
  for (const f of ['traffic_source_intent','first_3_seconds_hook',
      'category','status_quo_enemy','transformation_desire',
      'fear_doubt','proof','offer_terms','brand_character',
      'visual_asset','scroll_sequence','art_direction_route'])
    assert.ok(f in lp.landing, 'landing packet field ' + f);
  assert.equal(lp.landing.art_direction_route, 'colour-field');
  assert.equal(lp.landing.fear_doubt, 'unknown');
  assert.ok(lp.missing_inputs.join(' ').includes('fear_doubt unknown'));
  assert.ok(lp.landing.offer_terms.includes('free 14 days'));
  assert.ok(Array.isArray(lp.landing.scroll_sequence)
    && lp.landing.scroll_sequence.length >= 5);
  const lBrief = renderDesignerBrief(lp);
  assert.ok(lBrief.includes('attention audit first'));
  assert.ok(lBrief.includes('Art-direction route: colour-field'));
  assert.ok(lBrief.includes('illustrative label before sample'));
  assert.ok(lBrief.includes('nav Sign up never solid'));
  assert.ok(lBrief.includes('Never greyscale, never workbench'));
  assert.ok(!lBrief.includes('decision sentence first'),
    'landing brief is not workbench discipline');
  const searchPacket = buildDensePacket({ ...landingVerdict,
    landing:{ traffic_source_intent:'search problem aware' } }, landingCtx);
  assert.equal(searchPacket.landing.art_direction_route, 'editorial');
  // Creativity dials deterministic; buyer/product gaps flagged.
  assert.equal(lp.landing.creativity_dials.variance, 8);
  assert.equal(lp.landing.creativity_dials.colour_field_share_pct, 45);
  assert.equal(landingCreativityDials('editorial','unknown').variance, 6);
  assert.equal(landingCreativityDials('minimal-premium','unknown')
    .colour_field_share_pct, 10);
  const risky = landingCreativityDials('colour-field','regulated finance');
  assert.equal(risky.variance, 5);
  assert.equal(risky.motion, 'none');
  assert.ok(lp.landing.product_understanding_gaps.includes('fear_doubt'));
  assert.ok(lp.landing.product_understanding_gaps.includes('proof'));
  assert.ok(lp.landing.product_understanding.integrations
    .includes('Stripe'));
  assert.equal(lp.landing.buyer_mental_model.buyer_segment, 'freelancer');
  assert.ok(lBrief.includes('memorable device'));
  assert.ok(lBrief.includes('Banned average'));
  assert.ok(lBrief.includes('centred headline'));
  assert.ok(lBrief.includes('fear-visual'));
  // Round2: dials carry numeric display ranges + mobile floor,
  // device required on every route including premium, placeholder
  // brand stays placeholder, tone is judgement not a gate.
  assert.equal(lp.landing.creativity_dials.display_mobile_min_px, 44);
  assert.equal(landingCreativityDials('minimal-premium','unknown')
    .device_required, true);
  assert.equal(landingCreativityDials('editorial','unknown')
    .display_desktop_px, '56-72');
  const placeholderPacket = buildDensePacket({ ...landingVerdict,
    inventory: { ...landingVerdict.inventory, app: 'Your app' } },
    landingCtx);
  assert.equal(placeholderPacket.landing.brand_name, 'Your app');
  assert.equal(placeholderPacket.landing.brand_is_placeholder, true);
  assert.ok(placeholderPacket.landing.product_understanding_gaps
    .includes('brand_confidence'));
  assert.ok(renderDesignerBrief(placeholderPacket)
    .includes('placeholder brand name'));
  assert.ok(lBrief.includes('mobile display type obeys the dial floor'));
  assert.ok(lBrief.includes('Tone risk'));
  console.log('ui-fix manifest tests passed');
}

// Token diet + designer isolation (2027-01-02, local staged):
// prompt budgets, designer leak test, sector routing, normaliser
// mechanics, gates still catch bad repairs.
{
  const { assembleCritiquePrompt, assembleRepairPrompt, assembleRescorePrompt,
    normalizeRepairHtml, checkRepairDeterministic } =
    await import('../functions/api/chat.js');
  const ctxs = {
    dashboard: { scope:'Desktop', isDashboard:true, hasInventory:true },
    landing: { scope:'Desktop', isLanding:true, hasInventory:true },
    mobile: { scope:'Mobile', screenType:'app', hasInventory:true },
  };
  for (const [name, ctx] of Object.entries(ctxs)) {
    assert.ok(assembleCritiquePrompt(ctx).length < 4000, name + ' critique budget');
    assert.ok(assembleRepairPrompt(ctx).length < 2500, name + ' designer budget');
    assert.ok(assembleRescorePrompt(ctx).length < 3000, name + ' rescore budget');
    const designer = assembleRepairPrompt(ctx,
      [{ promoted:true, lesson_text:'secret lesson text' }]);
    for (const leak of ['secret lesson text', '[core rules]', '[workbench rules]',
        '[landing rules]', 'Grid and alignment, mandatory', '--shadow-menu',
        'landing-slop', 'report-copy', 'deterministic gate', 'REPAIR_BASE'])
      assert.ok(!designer.includes(leak), name + ' designer leak: ' + leak);
  }
  assert.ok(assembleRepairPrompt(ctxs.dashboard).includes('dashboard workbench'));
  assert.ok(assembleRepairPrompt(ctxs.landing).includes('taste and art direction'));
  assert.ok(assembleRepairPrompt(ctxs.mobile).includes('mobile app'));
  assert.ok(!assembleRepairPrompt(ctxs.dashboard).includes('taste and art direction'));
  // Normaliser mechanics: Jakarta, viewport meta, shadow tokens,
  // badge centring, dead links, workbench weights.
  const raw = '<!doctype html><html><head><style>body{font-family:Arial}.x{font-weight:700}</style></head>' +
    '<body><main data-viewport="1440x900"><a href="#">Go</a><span class="badge">2</span></main></body></html>';
  const fixed = normalizeRepairHtml(raw, ctxs.dashboard);
  assert.ok(fixed.includes('Plus Jakarta Sans') && fixed.includes('font:inherit'));
  assert.ok(fixed.includes('name="viewport"'));
  assert.ok(fixed.includes('--shadow-menu') && fixed.includes('padding:2px 8px'));
  assert.ok(!fixed.includes('href="#"') && fixed.includes('<button type="button">Go</button>'));
  assert.ok(!fixed.includes('font-weight:700'), 'workbench weight normalised');
  // Gates still fail a bad repair (not weakened by the diet).
  const bad = '<main data-viewport="960x600"><style>.c{box-shadow:0 32px 64px rgba(0,0,0,.2)}</style><p>Hi</p></main>';
  const verdict = { scope:'Desktop', viewport:{width:1440,height:900},
    inventory:{regions:[{name:'Hero',items:['Start']}],charts:0,tables:0} };
  assert.ok(checkRepairDeterministic(bad, verdict, ctxs.landing).length > 0,
    'gates still catch bad repair');
  console.log('token diet / designer isolation tests passed');
}
