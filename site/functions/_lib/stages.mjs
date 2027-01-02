// Thinking stages: model reply parsing/coercion, one stage call with
// model fallback and busy backoff, and the repair build/rescore loop.
import { REPAIR_HEARTBEAT_MS, stageQueue,
  GLM_PICK, glmModelForParts,
  BUSY_BACKOFF_BASE_MS, busyBackoffMs, isBusyError, sleep, jitterFraction,
  providerForModel, providerCooldownRemainingMs,
  stageFailureReason, callGemini } from './models.mjs';
import { PROVIDER_LABEL, labelForModel, callByokProvider,
  providerModelFor } from './providers.mjs';
import { assembleRepairPrompt, assembleRescorePrompt,
  dissectionRepairPasses, DISSECTION_MIN_IMPROVEMENT } from './prompts.mjs';
import { sanitizeFixHtml, normalizeRepairHtml, checkFixContrast, sanitizeInventory,
  sanitizeViewport, inventoryChecklist, checkRepairDeterministic }
  from './gates.mjs';
import { PROMPT_VERSION } from './learning.mjs';
import { classifyScreenContext, promptBlocksForContext }
  from './rule-registry.mjs';
import { buildDensePacket, renderDesignerBrief }
  from './ui-fix-manifest.mjs';

export function parseVerdict(text, scopeHint) {
  const cleaned = text.replace(/^```(?:json)?/m, '').replace(/```$/m, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('no JSON verdict in model reply');
  const v = JSON.parse(cleaned.slice(start, end + 1));
  const decision = ['FAIL', 'PASS', 'ESCALATE'].includes(v.decision) ? v.decision : 'ESCALATE';
  const proof = Array.isArray(v.proof)
    ? v.proof.filter((p) => Array.isArray(p) && p.length >= 2)
        .slice(0, 3).map((p) => [String(p[0]).slice(0, 24), String(p[1]).slice(0, 48)])
    : [];
  const scope = ['Desktop','Mobile','Tablet','Unknown'].includes(v.scope)
    ? v.scope : (scopeHint || 'Unknown');
  return {
    decision,
    scope,
    scope_note: String(v.scope_note ||
      (scope === 'Unknown'
        ? 'Scope unclear from the submitted screen. Other screens not submitted, not judged.'
        : `Checked ${scope.toLowerCase()} screen only. Other screens not submitted, not judged.`)).slice(0, 200),
    focal: String(v.focal || 'Check complete.').slice(0, 240),
    proof,
    reasoning: String(v.reasoning || '').slice(0, 1200),
    evidence: Array.isArray(v.evidence)
      ? v.evidence.slice(0, 4).map((e) => String(e).slice(0, 400)) : [],
    fix_text: String(v.fix_text || '').slice(0, 400),
    fix_html: '',
    repair_status: null,
    inventory: sanitizeInventory(v.inventory),
    dissection: sanitizeDissection(v.dissection),
    prompt_version: PROMPT_VERSION,
    signature: 'Standard Joe Tao v1, human approval before repair',
  };
}


export function repairJsonText(text) {
  let t=String(text||'').replace(/^```(?:json)?/m,'').replace(/```\s*$/m,'').trim();
  const a=t.indexOf('{'); if(a<0) return t; t=t.slice(a);
  // Drop trailing prose after the matching close when present.
  let depth=0,inStr=false,esc=false,end=-1;
  for(let i=0;i<t.length;i++){const c=t[i];
    if(inStr){if(esc)esc=false;else if(c==='\\')esc=true;else if(c==='"')inStr=false;continue;}
    if(c==='"')inStr=true;else if(c==='{'||c==='[')depth++;
    else if(c==='}'||c===']'){depth--;if(depth===0){end=i;break;}}}
  if(end>=0) t=t.slice(0,end+1);
  t=t.replace(/,\s*([}\]])/g,'$1'); // trailing commas
  // Truncated output: close open string/brackets locally instead of
  // burning another model call on a shape retry.
  depth=0;inStr=false;esc=false;const stack=[];
  for(let i=0;i<t.length;i++){const c=t[i];
    if(inStr){if(esc)esc=false;else if(c==='\\')esc=true;else if(c==='"')inStr=false;continue;}
    if(c==='"')inStr=true;else if(c==='{'||c==='[')stack.push(c);
    else if(c==='}'||c===']')stack.pop();}
  if(inStr) t+='"';
  t=t.replace(/,\s*$/,'').replace(/:\s*$/,' null');
  while(stack.length) t+=stack.pop()==='{'?'}':']';
  return t;
}
export function parseModelJson(text) {
  const repaired=repairJsonText(text);
  if(!repaired.startsWith('{')) throw new Error('no JSON in model reply');
  return JSON.parse(repaired);
}
// Tolerant inventory coerce: models return regions/sections at top
// level, maps instead of arrays, title/label instead of name, items as
// objects. Accept partial inventory; only a reply with no regions and
// no app/layout at all is shape-invalid.
export function coerceInventoryStage(j) {
  if(!j||typeof j!=='object') return null;
  const inv=(j.inventory&&typeof j.inventory==='object')?j.inventory:j;
  let raw=inv.regions||inv.sections||inv.areas||j.regions||j.sections||[];
  if(raw&&!Array.isArray(raw)&&typeof raw==='object')
    raw=Object.entries(raw).map(([name,v])=>({name,...(v&&typeof v==='object'?v:{items:[v]})}));
  const regions=(Array.isArray(raw)?raw:[]).slice(0,16).map((r)=>{
    if(typeof r==='string') return {name:r.slice(0,60),purpose:'',items:[]};
    const itemsRaw=r?.items||r?.elements||r?.labels||r?.children||[];
    const items=(Array.isArray(itemsRaw)?itemsRaw:[itemsRaw]).slice(0,20).map((i)=>
      typeof i==='string'?i:String(i?.label||i?.name||i?.text||i?.value||'')).filter(Boolean);
    return {name:String(r?.name||r?.title||r?.label||r?.heading||'').slice(0,60),
      purpose:String(r?.purpose||r?.description||r?.function||'').slice(0,240),items};
  }).filter((r)=>r.name||r.items.length);
  const app=String(inv.app||inv.name||inv.title||j.app||'').slice(0,80);
  const layout=String(inv.layout||j.layout||'').slice(0,300);
  if(!regions.length&&!app&&!layout) return null;
  return {is_dashboard:Boolean(j.is_dashboard??inv.is_dashboard),
    is_landing:Boolean(j.is_landing??inv.is_landing),
    brand:String(j.brand||inv.brand||'').slice(0,80),
    industry:String(j.industry||inv.industry||j.category||'').slice(0,160),
    scope:String(j.scope||inv.scope||'Unknown'),
    inventory:{app,layout,palette:(inv.palette&&typeof inv.palette==='object')?inv.palette:{},
      charts:inv.charts??j.charts??null,tables:inv.tables??j.tables??null,
      regions,unread:Array.isArray(inv.unread)?inv.unread:(Array.isArray(j.unread)?j.unread:[])}};
}
const clip=(x,n)=>String(x||'').slice(0,n);
const clipList=(x,n,m)=>Array.isArray(x)?x.slice(0,n).map(v=>clip(v,m)).filter(Boolean):[];
export function sanitizeDissection(d) {
  if(!d||typeof d!=='object') return null;
  const brief=d.brief&&typeof d.brief==='object'?{
    user:clip(d.brief.user,240),job:clip(d.brief.job,300),biggest_interest:clip(d.brief.biggest_interest,240),
    current_step:clip(d.brief.current_step,300),desired_next_step:clip(d.brief.desired_next_step,300),
    likely_interactions:clipList(d.brief.likely_interactions,6,160),business_goal:clip(d.brief.business_goal,240),
    confidence:Object.fromEntries(['user','job','biggest_interest','current_step','desired_next_step','business_goal']
      .map((f)=>[f,['high','medium','low'].includes(String(d.brief.confidence?.[f]||'').toLowerCase())
        ?String(d.brief.confidence[f]).toLowerCase():'medium'])),
    questions:clipList(d.brief.questions,6,240)}:null;
  const ideal=d.ideal_outcome&&typeof d.ideal_outcome==='object'?{
    status_quo:clip(d.ideal_outcome.status_quo,500),happy:clip(d.ideal_outcome.happy,500),journey:clip(d.ideal_outcome.journey,600)}:null;
  const g=d.gaze&&typeof d.gaze==='object'?d.gaze:{};
  const subj=g.subjective&&typeof g.subjective==='object'?g.subjective:{};
  const gaze={predicted:true,landing:clip(g.landing,400),
    journey:Array.isArray(g.journey)?g.journey.slice(0,8).map(j=>({point:clip(j?.point,240),alertness:clip(j?.alertness,120),effect:clip(j?.effect,300)})).filter(j=>j.point):[],
    objective_action:clip(g.objective_action,300),time_spent:clip(g.time_spent,80),
    subjective:{energy:clip(subj.energy,40),mood:clip(subj.mood,60),satisfaction:clip(subj.satisfaction,40),willingness:clip(subj.willingness,40),clarity:clip(subj.clarity,40)},
    alignment:clip(g.alignment,400)};
  const breakdown=Array.isArray(d.score?.breakdown)?d.score.breakdown.slice(0,6).map(x=>({
    part:clip(x?.part,80),points:Math.max(0,Math.min(100,Number(x?.points)||0)),
    max:Math.max(1,Math.min(100,Number(x?.max)||20)),why:clip(x?.why,300)})).filter(x=>x.part):[];
  const total=breakdown.length?Math.round(breakdown.reduce((a,x)=>a+x.points,0))
    :Math.max(0,Math.min(100,Number(d.score?.total)||0));
  return {brief,ideal_outcome:ideal,gaze,score:{total,breakdown},
    keep:clipList(d.keep,8,300),
    fix:Array.isArray(d.fix)?d.fix.slice(0,8).map(f=>typeof f==='string'?{element:clip(f,300),cause:'',change:''}:{element:clip(f?.element,200),cause:clip(f?.cause,300),change:clip(f?.change,300)}).filter(f=>f.element):[],
    human_input:clip(d.human_input,300),
    repair_score:Number.isFinite(Number(d.repair_score))&&d.repair_score!==null?Math.max(0,Math.min(100,Number(d.repair_score))):null,
    repair_iterations:Number(d.repair_iterations)||0,
    critical_issues:clipList(d.critical_issues,8,300),
    repair_breakdown:Array.isArray(d.repair_breakdown)?d.repair_breakdown.slice(0,6).map((x)=>({
      part:clip(x?.part,80),points:Math.max(0,Number(x?.points)||0),
      max:Math.max(1,Number(x?.max)||20),why:clip(x?.why,300)})).filter((x)=>x.part):[],
    score_standard:d.score_standard&&typeof d.score_standard==='object'
      ?{rubric:clipList(d.score_standard.rubric,6,80),model:clip(d.score_standard.model,40),
        rescore_model:clip(d.score_standard.rescore_model,40),model_id:clip(d.score_standard.model_id,60),standard:clip(d.score_standard.standard,80)}:null};
}

// Deterministic verdict validation against inventory (2027-01-02
// live ESCALATE): blinded brief guessed Operations Manager for an
// Enterprise Sales screen, unread invented "scatter labels" primed
// by the shape example, ideal described the current problem, and
// low brief confidence blocked repair with a generic question.
// Inventory is evidence; brief/gaze/ideal are predictions. This
// pass drops invented unread, corrects a disproved brief, unswaps
// ideal, drops generic keep/fix, and unblocks non-blocking
// escalations. PASS and FAIL get the same pass as ESCALATE.
const CHART_TYPES = ['scatter','pie','heatmap','sparkline','funnel','treemap','sankey'];
const GENERIC_WORDS = new Set(['labels','label','text','values','value','unread','blurred','cropped','chart','charts','section','region','area','panel','card','cards','row','rows','list','items','item','screen','dashboard','data','metrics','metric','content','elements','element','hierarchy','layout','design','visual','clear','clean','comprehensive','full','inventory','present','preserved','objective','specific','general','overall','user','users']);
const wordsOf = (s) => String(s || '').toLowerCase().match(/[a-z][a-z0-9]{2,}/g) || [];
export function inventoryText(inventory, meta = {}) {
  const parts = [meta.brand, meta.industry, inventory?.app, inventory?.layout];
  for (const r of inventory?.regions || []) parts.push(r.name, r.purpose, ...(r.items || []));
  return parts.filter(Boolean).join(' ').toLowerCase();
}
export function validateUnread(unread, inventory, meta = {}) {
  const text = inventoryText(inventory, meta);
  const invWords = new Set(wordsOf(text));
  return (Array.isArray(unread) ? unread : []).filter((u) => {
    const s = String(u || '').toLowerCase();
    // Invented chart type: named in unread, absent from inventory.
    if (CHART_TYPES.some((t) => s.includes(t) && !text.includes(t))) return false;
    // Must reference something actually inventoried.
    return wordsOf(s).some((w) => !GENERIC_WORDS.has(w) && invWords.has(w));
  });
}
export function validateVerdictAgainstInventory(verdict, inventory, meta = {}) {
  if (!verdict) return verdict;
  const inv = inventory || verdict.inventory;
  if (verdict.inventory) verdict.inventory.unread =
    validateUnread(verdict.inventory.unread, inv, meta);
  const d = verdict.dissection;
  const text = inventoryText(inv, meta);
  const invWords = new Set(wordsOf(text));
  const overlaps = (s) => wordsOf(s).some((w) => !GENERIC_WORDS.has(w) && invWords.has(w));
  if (d?.brief) {
    const b = d.brief;
    const domain = /quota|pipeline|deals|revenue|sales/.test(text) ? 'sales'
      : /patient|clinical|health/.test(text) ? 'health'
      : /payment|bank|finance|invoice/.test(text) ? 'finance'
      : /property|rent|housing/.test(text) ? 'property' : '';
    const briefText = `${b.user} ${b.job}`.toLowerCase();
    const genericOps = /operations manager|business performance|operational/.test(briefText);
    if (domain && genericOps && !briefText.includes(domain)) {
      b.user = domain === 'sales' ? 'Sales manager leading a team to quota'
        : `${domain[0].toUpperCase()}${domain.slice(1)} team lead`;
      b.job = domain === 'sales'
        ? 'See quota, commit, coverage and which reps or deals need a push'
        : b.job;
      b.corrected_from_inventory = true;
      if (b.confidence) { b.confidence.user = 'medium'; b.confidence.job = 'medium'; }
    }
    // Generic workflow questions never block when screen is readable.
    b.questions = (b.questions || []).filter((q) =>
      !/workflow|phase|when they first open/i.test(q));
  }
  if (d?.ideal_outcome) {
    const problem = /competing|scattered|struggle|without an obvious|no clear|hesitat|friction|confus/i;
    const { status_quo, happy } = d.ideal_outcome;
    if (problem.test(happy || '') && !problem.test(status_quo || '')) {
      d.ideal_outcome.status_quo = happy;
      d.ideal_outcome.happy = status_quo;
    }
  }
  if (d) {
    d.keep = (d.keep || []).filter((k) => overlaps(k)
      && !(/^(comprehensive|full|complete|good|clear|strong)\b/i.test(k) && !/[0-9%$]/.test(k)));
    d.fix = (d.fix || []).filter((f) => overlaps(`${f.element} ${f.change}`));
    if (verdict.decision === 'FAIL' && !d.fix.length && verdict.fix_text)
      d.fix = [{ element: verdict.fix_text, cause: '', change: verdict.fix_text }];
    if (/low brief confidence|workflow|answer before redesign/i.test(d.human_input || ''))
      d.human_input = '';
  }
  // Escalate only blocking: readable inventory + known scope +
  // evidence means judge it, do not park it on a brief question.
  if (verdict.decision === 'ESCALATE' && inv?.regions?.length >= 2
      && verdict.scope !== 'Unknown'
      && (verdict.evidence?.length || verdict.fix_text)) {
    verdict.decision = 'FAIL';
    if (/\?/.test(verdict.focal || '') && verdict.fix_text)
      verdict.focal = verdict.fix_text;
  }
  return verdict;
}
// Interim output (2027-01-02): as soon as inventory lands, the
// user gets an honest early read instead of only thinking lines.
// Deterministic from inventory, no extra model call, no decision,
// no judgement invented: what was read, what is unread, and that
// the final verdict replaces it. Synthesis still decides.
export function buildInterim(inventory, meta = {}) {
  const inv = inventory || {};
  const regions = Array.isArray(inv.regions) ? inv.regions : [];
  const app = String(inv.app || meta.brand || '').trim();
  const scope = ['Desktop','Mobile','Tablet'].includes(meta.scope)
    ? meta.scope : 'Unknown';
  const focal = app
    ? `${app}: ${regions.length} section${regions.length === 1 ? '' : 's'} read. Judgement still running.`
    : regions.length
      ? `${regions.length} section${regions.length === 1 ? '' : 's'} read: ${regions.slice(0, 3).map((r) => r.name).filter(Boolean).join(', ')}. Judgement still running.`
      : 'Screen read. Judgement still running.';
  const evidence = regions.slice(0, 4).map((r) => {
    const items = (r.items || []).slice(0, 3).join(', ');
    return [r.name, r.purpose || items].filter(Boolean).join(': ').slice(0, 240);
  }).filter(Boolean);
  const unread = (Array.isArray(inv.unread) ? inv.unread : [])
    .map((u) => String(u).slice(0, 160)).filter(Boolean);
  if (unread.length) evidence.push(`Unread, not invented: ${unread.join('; ')}`.slice(0, 240));
  return { label: 'Early read', interim: true, scope, focal: focal.slice(0, 240),
    evidence, note: 'Interim only. Final verdict replaces this.' };
}
// One attempt on one queue item. Gemini model ids use the native
// transport; 'glm' and 'byok:<provider>' go through the provider
// registry (visitor key, or publisher GLM key for the GLM tail).
// Returns the exact model id that answered for the verdict record.
async function callQueueModel(model, { apiKey, glmKey, providers, parts,
  system, maxTokens, slot }) {
  const prov = providerForModel(model);
  if (prov === 'gemini') {
    const text = await callGemini(apiKey, model, parts, system, maxTokens, slot);
    return { text, model };
  }
  const key = prov === 'glm' ? glmKey : providers?.keys?.[prov];
  return callByokProvider(prov, key, providers?.models?.[prov], parts,
    system, maxTokens, slot,
    { customEndpoint: providers?.customEndpoint,
      customAuth: providers?.customAuth });
}
function actualModelFor(model, parts, providers) {
  const prov = providerForModel(model);
  if (prov === 'gemini') return model;
  if (prov === 'glm') return glmModelForParts(parts);
  return providerModelFor(prov, parts, providers?.models?.[prov]);
}

// One thinking session: best free model first, fallback only busy/error/timeout.
// Stages are short and structured; a stage that returns invalid shape is
// retried individually once with a reminder, never rerunning the pipeline.
export async function callStage({apiKey,glmKey=null,providers=null,parts,system,status,label,maxTokens=4096,validate=null,coerce=null,preferModel=null,stageKind=null,startModel=null,backoffBaseMs=BUSY_BACKOFF_BASE_MS,keySlots=null}) {
  const slotFor = (model) => keySlots?.[providerForModel(model)] || providerForModel(model);
  const order = stageQueue(stageKind, preferModel, startModel,
    { apiKey, glmKey, visitorProviders: providers?.visitorProviders || [] });
  if (!order.length) {
    throw Object.assign(new Error(preferModel === GLM_PICK
      ? 'GLM is not configured on this Worker (OPEN_UI_AGENT_GLM secret missing)'
      : String(preferModel || '').startsWith('byok:')
        ? `${labelForModel(preferModel)} key is not added. Add it in Your API key, or pick Auto.`
        : 'No model provider is configured on this Worker'),
      { status: 503, stageLabel: label, modelLabel: labelForModel(preferModel) });
  }
  // No time cap: each attempt runs until Gemini returns or errors.
  // Multi-model chain: one attempt per model, fallback on failure.
  // Chosen ceiling with ONE model (e.g. picked Flash-Lite): there is
  // no next model, so retry the same model instead of dying on the
  // first busy/shape reply: busy up to 3 attempts with exponential
  // backoff, shape/parse once more with a shape reminder.
  let lastErr=null;
  let prevFailure=null;
  let totalAttempts=0;
  // GLM tail gate: attempted only when every Gemini attempt before
  // it failed busy/quota. One shape/parse/auth failure closes it.
  let geminiBusyOnly=true;
  let queue=[...order];
  // Breaker is provider-level, so the queue is too (2027-01-02 live
  // loop: Helium/Hydrogen/Flash/Flash-Lite each announced cooling
  // down, each followed by trying GLM, stage after stage). A cooling
  // provider's models leave the queue together with ONE status line.
  // Every provider cooling: wait the shortest cooldown out ONCE,
  // try that provider once, then stop. No second wait, no loop.
  let waitedOnce = false;
  {
    const providers = [...new Set(queue.map(providerForModel))];
    const cooling = new Map(providers
      .map((prov) => [prov, providerCooldownRemainingMs(keySlots?.[prov] || prov)])
      .filter(([, ms]) => ms > 0));
    if (cooling.size && cooling.size < providers.length) {
      const other = providers.find((prov) => !cooling.has(prov));
      for (const [prov, ms] of cooling) {
        status('judging',
          `${PROVIDER_LABEL[prov]} cooling down, trying ${PROVIDER_LABEL[other]}`,
          `Provider busy cooldown ${Math.ceil(ms / 1000)}s left, no fake verdict`);
        prevFailure = { kind: 'busy',
          detail: `${PROVIDER_LABEL[prov]} quota busy (429), next model only` };
        lastErr = Object.assign(new Error('provider cooling down'),
          { status: 429, stageLabel: label,
            modelLabel: PROVIDER_LABEL[prov], attempts: 0 });
      }
      queue = queue.filter((m) => !cooling.has(providerForModel(m)));
    } else if (cooling.size) {
      const [prov, ms] = [...cooling].sort((a, b) => a[1] - b[1])[0];
      status('judging',
        providers.length > 1
          ? `All providers busy, waiting ${Math.ceil(ms / 1000)}s`
          : `Waiting ${Math.ceil(ms / 1000)}s, ${PROVIDER_LABEL[prov]} cooling down`,
        'One wait, one try, then stop. Not hammering free quota');
      await sleep(ms + Math.round(ms * jitterFraction()));
      queue = [queue.find((m) => providerForModel(m) === prov)];
      waitedOnce = true;
    }
  }
  // Same-model retry is only for a picked single-model ceiling,
  // never for an Auto queue filtered down to one cooling provider.
  const singleModel = order.length === 1 && !waitedOnce;
  for(let i=0;i<queue.length;i++){
    const model=queue[i];
    if (model === GLM_PICK && i > 0 && !geminiBusyOnly) break;
    // Breaker tripped mid-stage (parallel pocket): same provider-
    // level rule. Drop that provider's remaining models together,
    // one status line; nowhere else to go means one wait, once.
    const cooldownMs = providerCooldownRemainingMs(slotFor(model));
    if (cooldownMs > 0) {
      const prov = providerForModel(model);
      const rest = queue.slice(i + 1)
        .filter((m) => providerForModel(m) !== prov);
      if (rest.length) {
        status('judging',
          `${PROVIDER_LABEL[prov]} cooling down, trying ${PROVIDER_LABEL[providerForModel(rest[0])]}`,
          `Provider busy cooldown ${Math.ceil(cooldownMs / 1000)}s left, no fake verdict`);
        prevFailure = { kind: 'busy',
          detail: `${PROVIDER_LABEL[prov]} quota busy (429), next model only` };
        lastErr = Object.assign(new Error('provider cooling down'),
          { status: 429, stageLabel: label,
            modelLabel: PROVIDER_LABEL[prov], attempts: totalAttempts });
        queue.splice(i, queue.length - i, ...rest);
        i--;
        continue;
      }
      if (waitedOnce) {
        lastErr = Object.assign(new Error('provider cooling down'),
          { status: 429, stageLabel: label,
            modelLabel: PROVIDER_LABEL[prov], attempts: totalAttempts });
        break;
      }
      waitedOnce = true;
      status('judging',
        `Waiting ${Math.ceil(cooldownMs / 1000)}s, ${PROVIDER_LABEL[prov]} cooling down`,
        'One wait, one try, then stop. Not hammering free quota');
      await sleep(cooldownMs + Math.round(cooldownMs * jitterFraction()));
      queue.splice(i + 1);
    }
    const actualModel = actualModelFor(model, parts, providers);
    let busyRetries=0, shapeRetries=0;
    for(;;){
      totalAttempts++;
      const attemptStartedAt=Date.now();
      try{
        const retrying = totalAttempts > 1;
        status('judging', retrying?`Retrying ${label.toLowerCase()} with ${labelForModel(model)}`:`${label} with ${labelForModel(model)}`,
          !retrying?'Separate thinking session'
            :`${prevFailure.detail.replace(', next model only','')}, attempt ${totalAttempts}`);
        const sys = shapeRetries
          ? system + '\nPrevious reply had the wrong shape. Return ONLY the exact JSON shape requested, no prose.'
          : system;
        const { text } = await callQueueModel(model,
          { apiKey, glmKey, providers, parts, system: sys, maxTokens,
            slot: slotFor(model) });
        let json;
        try { json=parseModelJson(text); }
        catch (parseErr) { throw Object.assign(parseErr,{parse:true,elapsedMs:Date.now()-attemptStartedAt}); }
        if(coerce){ json=coerce(json); if(!json) throw Object.assign(new Error('stage shape invalid'),{shape:true,elapsedMs:Date.now()-attemptStartedAt}); }
        else if(validate && !validate(json)) throw Object.assign(new Error('stage shape invalid'),{shape:true,elapsedMs:Date.now()-attemptStartedAt});
        return {json,model:actualModel,label:labelForModel(model)};
      }catch(err){ lastErr=err;
        err.stageLabel=label; err.modelLabel=labelForModel(model);
        err.attempts=totalAttempts;
        if (providerForModel(model) === 'gemini' && !isBusyError(err)) geminiBusyOnly=false;
        prevFailure=stageFailureReason(err,labelForModel(model));
        const code=err?.status||0;
        if(code===401||((code===400||code===403)&&/API_KEY_INVALID|API key not valid|PERMISSION_DENIED|invalid api key|unauthorized|authentication/i.test(String(err?.raw||'')))) throw err;
        // Same-model retry, chosen-ceiling single model only.
        if (singleModel && isBusyError(err) && busyRetries < 2) {
          busyRetries++;
          const waitMs = busyBackoffMs(busyRetries - 1, backoffBaseMs, jitterFraction());
          if (waitMs > 0) {
            status('judging', `Waiting ${Math.max(1,Math.round(waitMs / 1000))}s, ${labelForModel(model)} busy`,
              `${prevFailure.detail.replace(', next model only','')}, retrying same model`);
            await sleep(waitMs);
          }
          continue;
        }
        if (singleModel && (err?.shape || err?.parse) && shapeRetries < 1) {
          shapeRetries++;
          continue;
        }
        break;
      }
    }
    // Busy trips the provider breaker, so the rest of that
    // provider's chain leaves together: no per-model cooling lines,
    // no jump back into the same cooling provider. Shape/parse:
    // next model immediately, waiting cannot fix our schema.
    if (isBusyError(lastErr)) {
      if (waitedOnce) break; // waited once, tried once, stop
      const prov = providerForModel(queue[i]);
      const restOther = queue.slice(i + 1)
        .filter((m) => providerForModel(m) !== prov);
      if (providerCooldownRemainingMs(keySlots?.[prov] || prov) > 0 && restOther.length) {
        // Still cooling and another provider queued: rest of the
        // cooling provider leaves together, one status line.
        if (restOther.length && (restOther[0] !== GLM_PICK || geminiBusyOnly)) {
          status('judging',
            `${PROVIDER_LABEL[prov]} busy, trying ${PROVIDER_LABEL[providerForModel(restOther[0])]}`,
            restOther[0] === GLM_PICK
              ? 'Second provider, free GLM Flash, no fake verdict'
              : 'Next provider, no fake verdict');
        }
        queue.splice(i + 1, queue.length - i - 1, ...restOther);
      } else if (i < queue.length - 1 && backoffBaseMs > 0
          && queue[i + 1] !== GLM_PICK) {
        // Cooldown already over (transient busy): chain fallback
        // with backoff, exact failure named on the retry line.
        const waitMs = busyBackoffMs(i, backoffBaseMs, jitterFraction());
        status('judging', `Waiting ${Math.round(waitMs / 1000)}s, ${labelForModel(queue[i])} busy`,
          'Backing off before the next model, not hammering free quota');
        await sleep(waitMs);
      } else if (queue[i + 1] && (queue[i + 1] !== GLM_PICK || geminiBusyOnly)
          && providerForModel(queue[i + 1]) !== prov) {
        status('judging',
          `${PROVIDER_LABEL[prov]} busy, trying ${PROVIDER_LABEL[providerForModel(queue[i + 1])]}`,
          queue[i + 1] === GLM_PICK
            ? 'Second provider, free GLM Flash, no fake verdict'
            : 'Next provider, no fake verdict');
      }
    }
  }
  throw lastErr||new Error('stage failed');
}

// Separate repair generation: critique model judged and inventoried,
// stronger text model rebuilds the same screen. No artificial time
// cap: attempts run until Gemini returns or errors, heartbeat
// reports elapsed time, user stop aborts. The After must pass the
// critique it answers before Approve exists. If it cannot, no fake
// simplified After is shown.
export async function buildRepair({ apiKey, glmKey = null, providers = null, keySlots = null, verdict, codeText, status, emit, env, preferModel = null, ctx = null, promotedLessons = [] }) {
  const slotFor = (model) => keySlots?.[providerForModel(model)] || providerForModel(model);
  const heartbeatMs = REPAIR_HEARTBEAT_MS;
  const startedAt = Date.now();
  let repairOrder = stageQueue('repair', preferModel, null,
    { apiKey, glmKey, visitorProviders: providers?.visitorProviders || [] });
  if (!repairOrder.length) {
    verdict.fix_html = '';
    verdict.repair_status = 'failed';
    verdict.repair_failures = [preferModel === GLM_PICK
      ? 'GLM is not configured on this Worker (OPEN_UI_AGENT_GLM secret missing)'
      : String(preferModel || '').startsWith('byok:')
        ? `${labelForModel(preferModel)} key is not added. Add it in Your API key, or pick Auto.`
        : 'No model provider is configured on this Worker'];
    status('checking', 'Repair failed its own check',
      'No repair shown for approval. Try repair again.');
    return verdict;
  }
  let currentRepairModel = repairOrder[0];
  const heartbeat = setInterval(() => {
    try {
      emit({
        type: 'heartbeat', stage: 'repair',
        label: `Building repair with ${labelForModel(currentRepairModel)}`, 
        detail: `${Math.round((Date.now() - startedAt) / 1000)}s elapsed`,
        elapsed_s: Math.round((Date.now() - startedAt) / 1000),
      });
    } catch { /* stream closed */ }
  }, heartbeatMs);
  try {
    status('preparing', `Building repair with ${labelForModel(repairOrder[0])}`,
      'Designing from the dense packet; facts preserved, composition decided by sector.');
    verdict.viewport = sanitizeViewport(verdict.viewport, verdict.scope);
    const repairCtx = ctx || classifyScreenContext({
      scope: verdict.scope, inventory: verdict.inventory,
      isDashboard: verdict.dissection ? true : null,
      dissection: verdict.dissection, codeText,
      hasCode: Boolean(codeText), hasImage: !codeText });
    verdict.rule_blocks = promptBlocksForContext(repairCtx);
    const repairSystem = assembleRepairPrompt(repairCtx, promotedLessons);
    const vp = verdict.viewport;
    // UI-fix manifest: break at peak density. The designer stage
    // gets the dense packet (facts and judgement, prescribed
    // solution null), not a compressed already-decided brief.
    const packet = buildDensePacket(verdict, repairCtx);
    verdict.ui_fix_packet = packet;
    const repairBrief = [
      renderDesignerBrief(packet),
      `Scope: ${verdict.scope}. ${verdict.scope_note}`,
      `Viewport fidelity: submitted ${vp.submitted_width || 'unknown'}x${vp.submitted_height || 'unknown'}, submitted aspect ${vp.submitted_aspect || 'unknown'}. Repair frame exactly ${vp.width}x${vp.height}, aspect ${vp.aspect}. Root declares data-viewport="${vp.width}x${vp.height}", CSS width ${vp.width}px, min-height ${vp.height}px. Wrong ratio is critical.`,
      'Completeness checklist, every item must appear or be marked unread/human-input:',
      ...inventoryChecklist(verdict.inventory).map((l) => `- ${l}`),
      // Packet firewall: critique prose, raw inventory dump and
      // original code do not cross to the designer. The packet
      // carries facts and judgement; composition is the designer's.
      `Decision: ${verdict.fix_text}`, 
    ].filter(Boolean).join('\n');
    let failures = [];
    let timedOut = false;
    const maxAttempts = verdict.dissection ? 2 : 3;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const retryRule = repairCtx.isLanding
        ? 'Fix exactly these failures and keep the chosen art-direction route: exact frame and data-viewport, hook and category in the hero, benefit strongest, one solid primary, proof beside claim or cut, terms at the action, illustrative label before sample details, no glow, nested mini-boxes or tick stack. Never greyscale or workbench.'
        : repairCtx.isDashboard
          ? 'Fix exactly these failures: exact frame and data-viewport, every checklist item present, chart/table count preserved, no report copy or paragraph over 12 words, filter selected/hover/focus states.'
          : 'Fix exactly these failures: exact frame and data-viewport, every checklist item present, one primary action, readable contrast in every state.';
      const prompt = attempt === 0 ? repairBrief
        : repairBrief + '\n\nYour previous repair failed deterministic checks. Exact failures:\n' +
          failures.map((f) => `- ${f}`).join('\n') +
          '\nRebuild fixing exactly these failures. ' + retryRule +
          ' Dark surfaces need light text tokens, every element explicit token colour.';
      let candidate = '';
      let prevRepairFailure = null;
      let geminiBusyOnly = true;
      let repairWaitedOnce = false;
      for (let modelIndex = 0; modelIndex < repairOrder.length; modelIndex++) {
        const model = repairOrder[modelIndex];
        // GLM tail only after a busy/quota Gemini chain, same gate
        // as callStage. Attempt 2+ rebuilds start from the top of
        // the chain again, so the gate resets per attempt.
        if (model === GLM_PICK && modelIndex > 0 && !geminiBusyOnly) break;
        // Provider-level breaker, same as callStage: a cooling
        // provider's models leave together with one status line;
        // every provider cooling waits once, tries once, stops.
        const repairCooldownMs =
          providerCooldownRemainingMs(slotFor(model));
        if (repairCooldownMs > 0) {
          const prov = providerForModel(model);
          const rest = repairOrder.slice(modelIndex + 1)
            .filter((m) => providerForModel(m) !== prov);
          if (rest.length) {
            status('preparing',
              `${PROVIDER_LABEL[prov]} cooling down, trying ${PROVIDER_LABEL[providerForModel(rest[0])]}`,
              `Provider busy cooldown ${Math.ceil(repairCooldownMs / 1000)}s left, no fake verdict`);
            repairOrder.splice(modelIndex, repairOrder.length - modelIndex, ...rest);
            modelIndex--;
            continue;
          }
          if (repairWaitedOnce) break;
          repairWaitedOnce = true;
          status('preparing',
            `Waiting ${Math.ceil(repairCooldownMs / 1000)}s, ${PROVIDER_LABEL[prov]} cooling down`,
            'One wait, one try, then stop. Not hammering free quota');
          await sleep(repairCooldownMs +
            Math.round(repairCooldownMs * jitterFraction()));
          repairOrder.splice(modelIndex + 1);
        }
        currentRepairModel = model;
        if (attempt > 0 || model !== repairOrder[0]) {
          status('preparing',
            attempt > 0 ? `Rebuilding repair with ${labelForModel(model)}` : `Building repair with ${labelForModel(model)}`,
            attempt > 0 ? 'Fixing the exact failures'
              : `${prevRepairFailure ? prevRepairFailure.detail.replace(', next model only', '') : 'Previous model failed'}.`);
        }
        try {
          const repairAttemptStartedAt = Date.now();
          const { text } = await callQueueModel(model,
            { apiKey, glmKey, providers, parts: [{ text: prompt }],
              system: repairSystem, maxTokens: 6144, slot: slotFor(model) });
          let parsed;
          try { parsed = parseModelJson(text); }
          catch (parseErr) { throw Object.assign(parseErr, { parse: true, elapsedMs: Date.now() - repairAttemptStartedAt }); }
          candidate = normalizeRepairHtml(sanitizeFixHtml(parsed.fix_html), repairCtx);
          if (!candidate) throw Object.assign(new Error('repair shape invalid: no fix_html'), { shape: true, elapsedMs: Date.now() - repairAttemptStartedAt });
          verdict.repair_model = labelForModel(model); break;
        } catch (err) {
          if (providerForModel(model) === 'gemini' && !isBusyError(err)) geminiBusyOnly = false;
          prevRepairFailure = stageFailureReason(err, labelForModel(model));
          if (stageFailureReason(err, labelForModel(model)).kind === 'timeout') timedOut = true;
          console.warn(`[OpenUIAgent] repair ${model} failed:`,
            String(err?.status || err).slice(0, 120));
          // Busy trips the provider breaker: rest of that
          // provider leaves together, other provider tried once.
          if (isBusyError(err)) {
            if (repairWaitedOnce) break;
            const prov = providerForModel(model);
            const restOther = repairOrder.slice(modelIndex + 1)
              .filter((m) => providerForModel(m) !== prov);
            if (providerCooldownRemainingMs(keySlots?.[prov] || prov) > 0 && restOther.length) {
              if (restOther.length && (restOther[0] !== GLM_PICK || geminiBusyOnly)) {
                status('preparing',
                  `${PROVIDER_LABEL[prov]} busy, trying ${PROVIDER_LABEL[providerForModel(restOther[0])]}`,
                  restOther[0] === GLM_PICK
                    ? 'Second provider, free GLM Flash, no fake verdict'
                    : 'Next provider, no fake verdict');
              }
              repairOrder.splice(modelIndex + 1,
                repairOrder.length - modelIndex - 1, ...restOther);
            } else if (modelIndex < repairOrder.length - 1
                && repairOrder[modelIndex + 1] !== GLM_PICK) {
              const waitMs = busyBackoffMs(modelIndex, BUSY_BACKOFF_BASE_MS, jitterFraction());
              status('preparing', `Waiting ${Math.round(waitMs / 1000)}s, ${labelForModel(model)} busy`,
                'Backing off before the next model, not hammering free quota');
              await sleep(waitMs);
            }
          }
        }
      }
      if (!candidate) {
        if (!failures.length) failures = ['repair model returned no HTML'];
        break;
      }
      status('checking', 'Checking repair against critique',
        'Frame ratio, completeness, chart count, report copy, contrast');
      const gate = checkFixContrast(candidate);
      // Deterministic criticals before rescore: presence, aspect,
      // report copy, dead filter/primary, chart replaced by prose.
      const detCriticals = checkRepairDeterministic(candidate, verdict, repairCtx);
      if (gate.ok && verdict.dissection && (!detCriticals.length || attempt >= maxAttempts - 1)) {
        status('checking','Rescoring repair, same rubric','Predicted gaze, same parts and standard as before');
        try {
          const before=verdict.dissection.score?.total;
          const rubric=(verdict.dissection.score?.breakdown||[]).map((x)=>({part:x.part,max:x.max}));
          const rs = await callStage({apiKey,glmKey,providers,keySlots,status,label:'Rescoring repair',
            parts:[{text:`Before total ${before}/100. Rubric parts, score exactly these: ${JSON.stringify(rubric)}\nFrame ${vp.width}x${vp.height} aspect ${vp.aspect}, submitted ${vp.submitted_width || 'unknown'}x${vp.submitted_height || 'unknown'}. Deterministic criticals already found: ${JSON.stringify(detCriticals)}\nCompleteness checklist:\n${inventoryChecklist(verdict.inventory).join('\n')}\nIdeal ${JSON.stringify(verdict.dissection.ideal_outcome||{})} Keep ${JSON.stringify(verdict.dissection.keep||[])} Fixes ${JSON.stringify(verdict.dissection.fix||[])} Scope ${verdict.scope} only.\nREPAIR HTML:\n${candidate.slice(0,16000)}`}],
            system:assembleRescorePrompt(repairCtx),maxTokens:900,
            preferModel, stageKind:'synthesis',
            startModel:verdict.dissection.score_standard?.model_id||null,
            validate:(j)=>Array.isArray(j.breakdown)&&j.breakdown.length>0});
          const afterBreakdown=rs.json.breakdown.slice(0,6).map((x)=>({
            part:clip(x?.part,80),points:Math.max(0,Math.min(Number(x?.max)||20,Number(x?.points)||0)),
            max:Math.max(1,Number(x?.max)||20),why:clip(x?.why,300)})).filter((x)=>x.part);
          const score=Math.max(0,Math.min(100,Math.round(afterBreakdown.reduce((a,x)=>a+x.points,0))));
          const critical=[...new Set([...detCriticals, ...clipList(rs.json.critical_issues,8,300)])].slice(0,10);
          verdict.dissection.repair_score=score;
          verdict.dissection.repair_breakdown=afterBreakdown;
          verdict.dissection.critical_issues=critical;
          verdict.dissection.repair_iterations=attempt+1;
          if(verdict.dissection.score_standard) verdict.dissection.score_standard.rescore_model=rs.label || labelForModel(rs.model);
          if(rs.json.human_input) verdict.dissection.human_input=clip(rs.json.human_input,300);
          const passes=dissectionRepairPasses(before,score,critical);
          const delta=Number.isFinite(before)?score-before:null;
          status('checking',`Repair score ${score}/100, ${delta>=0?'+':''}${delta} vs before`,
            passes?`Improvement at least ${DISSECTION_MIN_IMPROVEMENT}, no critical issue, final`
              :critical.length?`Critical issue remains: ${critical[0]}`
              :`Improvement under ${DISSECTION_MIN_IMPROVEMENT}, ${attempt<maxAttempts-1?'one more iteration':'human input labelled'}`);
          if(!passes && attempt<maxAttempts-1){
            failures=[...critical,...clipList(rs.json.gaps,6,300)];
            if(!failures.length) failures=[`Repair improvement ${delta} is under ${DISSECTION_MIN_IMPROVEMENT} on the same rubric`];
            continue;
          }
          if(!passes && !verdict.dissection.human_input)
            verdict.dissection.human_input='Repair did not improve by '+DISSECTION_MIN_IMPROVEMENT+' with no critical issue after 2 iterations. A professional designer must decide: '+([...critical,...clipList(rs.json.gaps,3,200)].join('; ')||'remaining hierarchy gaps');
        } catch {
          if (detCriticals.length) {
            verdict.dissection.critical_issues = detCriticals;
            if (!verdict.dissection.human_input)
              verdict.dissection.human_input = 'Deterministic critical issues remain, professional human input needed: ' + detCriticals.join('; ');
          }
          status('checking','Repair rescore unavailable','Contrast gate passed, score not faked');
        }
      }
      const detBlocks = detCriticals.length > 0
        && !(verdict.dissection && attempt >= maxAttempts - 1);
      if (gate.ok && !detBlocks) {
        verdict.fix_html = candidate;
        verdict.repair_status = 'passed';
        status('checking', detCriticals.length
          ? 'Repair shown with critical issues labelled'
          : 'Repair passed its own check',
          detCriticals.length ? detCriticals[0]
            : `${gate.pairs.length} text pairs readable, frame and data complete`);
        break;
      }
      failures = [...detCriticals, ...gate.failures];
      status('checking', 'Repair failed its own check',
        `${failures.length} deterministic failure${failures.length === 1 ? '' : 's'}: ${failures[0] || ''}${attempt < maxAttempts - 1 ? ', rebuilding' : ''}`);
    }
    if (verdict.repair_status !== 'passed') {
      verdict.fix_html = '';
      verdict.repair_status = timedOut ? 'timeout' : 'failed';
      verdict.repair_failures = failures.slice(0, 4);
      status('checking', timedOut ? 'Repair timed out upstream' : 'Repair failed its own check',
        'No repair shown for approval. Try repair again.');
    }
    return verdict;
  } finally {
    clearInterval(heartbeat);
  }
}

