// Open UI Agent learning run. Cron reflection, then eval, sequential.
// Called from the scheduled handler in src/index.js (daily 03:10 UTC)
// and from the admin-only POST /api/learning/run manual trigger:
//   1. Read shared episodes from KV EPISODES.
//   2. Deterministic cluster counts decide if reflection runs at all:
//      same mistake 3 times, one severe repair contrast, or 20 new cases.
//   3. Reflection LLM (best free model first, Helium) proposes ONE rule.
//   4. Eval immediately reruns frozen cases with that candidate rule.
//   5. Candidate + eval scores are written to KV for the admin page.
// A human approves or discards in /admin/. This run never promotes a
// rule and never touches lessons:promoted.
//
// Secrets (wrangler secret put, never in repo):
//   OPEN_UI_AGENT       Gemini API key
//   OPEN_UI_AGENT_GLM   optional, free GLM Flash fallback after a
//                       busy/quota Gemini chain
//   LEARNING_ADMIN_KEY  only needed for the manual HTTP trigger
// Paid Gemini is blocked forever; FREE_THINKING_MODELS is the allowlist.

import {
  FREE_THINKING_MODELS, FREE_MODEL_LABEL, clusterCodes,
} from '../functions/_lib/learning.mjs';
import { GLM_ENDPOINT, GLM_TEXT_MODEL, withProviderSlot,
  providerCooldownRemainingMs, parseRetryAfterMs, noteProviderBusy } from '../functions/_lib/models.mjs';
import { EVAL_CASES, scoreEvalAnswer, summariseEval } from '../functions/_lib/eval-cases.mjs';
import { shouldReflect, reflectionPrompt, parseReflection, evalPrompt } from '../functions/_lib/reflection.mjs';

// No artificial model time cap (Joe, 2027-01-02): wait for Gemini.
async function callGemini(env, prompt, fetchImpl) {
  const apiKey = String(env.OPEN_UI_AGENT || env.GEMINI_API_KEY || '').trim();
  const glmKey = String(env.OPEN_UI_AGENT_GLM || env.ZAI_API_KEY || '').trim();
  if (!apiKey && !glmKey) throw new Error('OPEN_UI_AGENT secret not set on worker');
  let lastErr = null;
  let geminiBusyOnly = Boolean(apiKey);
  // Anti-429: same provider slot/pacing/breaker as chat stages.
  // Gemini cooling down and GLM configured: skip straight to GLM.
  const geminiCooling = providerCooldownRemainingMs('gemini') > 0;
  for (const model of apiKey && !(geminiCooling && glmKey)
    ? FREE_THINKING_MODELS : []) {
    try {
      const res = await withProviderSlot('gemini', () => fetchImpl(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: 'application/json', maxOutputTokens: 1024 },
          }),
        }));
      const raw = await res.text();
      if (!res.ok) throw { status: res.status, raw: raw.slice(0, 200), retryAfterMs: parseRetryAfterMs(res.headers, raw) };
      const data = JSON.parse(raw);
      const text = (data?.candidates?.[0]?.content?.parts || [])
        .map((p) => p.text || '').join('').trim();
      if (text) return { text, model: FREE_MODEL_LABEL[model] };
      throw { status: 502, raw: 'empty model answer' };
    } catch (err) {
      lastErr = err;
      // Busy throw happens after the slot returns here, so trip
      // the breaker explicitly; next models skip to GLM below.
      if ([429, 503].includes(err?.status)) noteProviderBusy('gemini', err);
      if (glmKey && providerCooldownRemainingMs('gemini') > 0) break;
      if (![429, 503].includes(err?.status)) geminiBusyOnly = false;
      const auth = [400, 401, 403].includes(err?.status)
        && /API_KEY_INVALID|API key not valid|PERMISSION_DENIED/i.test(String(err?.raw || ''));
      if (auth) break; // only auth stops the free chain
    }
  }
  // GLM tail: second provider, free text Flash, only after a
  // busy/quota Gemini chain (or alone when no Gemini key is set).
  if (glmKey && (geminiBusyOnly || !apiKey)) {
    const res = await withProviderSlot('glm', async () => {
      const r = await fetchImpl(GLM_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${glmKey}` },
      body: JSON.stringify({
        model: GLM_TEXT_MODEL,
        messages: [{ role: 'user', content: prompt }],
        max_tokens: 1024,
        thinking: { type: 'disabled' },
        }),
      });
      const raw0 = await r.text();
      if (!r.ok) throw { status: r.status, raw: raw0.slice(0, 200),
        retryAfterMs: parseRetryAfterMs(r.headers, raw0) };
      return { text: async () => raw0 };
    }).catch((err) => {
      throw new Error(`All free models busy or failed: GLM ${err?.status || err}`);
    });
    const raw = await res.text();
    const data = JSON.parse(raw);
    const text = String(data?.choices?.[0]?.message?.content || '').trim();
    if (text) return { text, model: 'GLM' };
    throw new Error('All free models busy or failed: GLM empty answer');
  }
  throw new Error(`All free models busy or failed: ${lastErr?.status || lastErr}`);
}

async function listEpisodes(kv, limit = 200) {
  const summaries = [];
  let cursor;
  do {
    const page = await kv.list({ prefix: 'episode:', cursor, limit: 1000 });
    for (const key of page.keys) {
      summaries.push({ id: key.name.slice(8), ...(key.metadata || {}) });
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor && summaries.length < 5000);
  const episodes = [];
  for (const s of summaries.slice(-limit)) {
    const raw = await kv.get(`episode:${s.id}`);
    if (raw) { const { delete_token_hash, ...ep } = JSON.parse(raw); episodes.push(ep); }
  }
  return { summaries, episodes };
}

const readJson = async (kv, key, fallback) => {
  try { const raw = await kv.get(key); return raw ? JSON.parse(raw) : fallback; }
  catch { return fallback; }
};

// One sequential run: reflect, then eval, then store for human decision.
export async function runLearning(env, { fetchImpl = fetch, now = new Date() } = {}) {
  if (!env.EPISODES) return { ok: false, error: 'EPISODES KV binding not configured' };
  const kv = env.EPISODES;
  const { summaries, episodes } = await listEpisodes(kv);
  const clusters = clusterCodes(summaries);
  const state = await readJson(kv, 'learning:state', { last_run_total: 0 });
  const gate = shouldReflect({ clusters, lastRunTotal: state.last_run_total || 0 });
  if (!gate.run) {
    return { ok: true, ran: false, reason: gate.reason, clusters };
  }
  const code = gate.top_code;
  const grouped = episodes.filter((ep) => (ep.codes || []).includes(code));
  const reflection = await callGemini(env, reflectionPrompt({ code, episodes: grouped }), fetchImpl);
  const candidate = parseReflection(reflection.text, code, now);
  if (!candidate) return { ok: false, error: 'Reflection returned no usable rule', clusters };
  candidate.count = gate.top_count;
  candidate.reflection_model = reflection.model;
  candidate.reason = gate.reason;

  // Eval is a standalone exam after reflection, same run, sequential.
  const results = [];
  for (const testCase of EVAL_CASES) {
    try {
      const answer = await callGemini(env, evalPrompt({ candidate, testCase }), fetchImpl);
      let parsed = null;
      try { parsed = JSON.parse(answer.text); } catch { parsed = null; }
      results.push(scoreEvalAnswer(testCase, parsed));
    } catch {
      results.push({ id: testCase.id, expect: testCase.expect, got: null,
        decision_ok: false, scope_ok: false, mention_ok: false,
        false_pass: false, pass: false, error: 'model busy' });
    }
  }
  candidate.eval = { ...summariseEval(results), ran_at: now.toISOString() };

  const existing = await readJson(kv, 'lessons:candidates', []);
  const next = [...existing.filter((c) => c.code !== code), candidate].slice(-20);
  await kv.put('lessons:candidates', JSON.stringify(next));
  await kv.put('eval:latest', JSON.stringify({
    candidate_code: code, lesson_text: candidate.lesson_text,
    ...candidate.eval,
  }));
  await kv.put('learning:state', JSON.stringify({
    last_run_total: clusters.total, last_run_at: now.toISOString(), last_code: code,
  }));
  return { ok: true, ran: true, reason: gate.reason, candidate, clusters };
}

