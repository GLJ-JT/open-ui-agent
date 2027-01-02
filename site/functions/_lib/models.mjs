// Free model routing, busy backoff, failure labels and the Gemini
// transport. Paid models are never in the allowlist (Joe blocked all
// paid Gemini activity forever, 2026-12-31).
// Second provider (2027-01-02): GLM free Flash models on Z.ai are the
// fallback after the whole Gemini chain is busy/quota, and a picker
// choice of their own. Key is the optional OPEN_UI_AGENT_GLM Worker
// secret (ZAI_API_KEY also read),
// server-side only; without it GLM is never attempted. Free only:
// glm-4.6v-flash (vision) and glm-4.7-flash (text), never a paid GLM.
import { FREE_THINKING_MODELS, FREE_MODEL_LABEL } from './learning.mjs';

export const REPAIR_HEARTBEAT_MS = 10_000;
export const FREE_MODELS = FREE_THINKING_MODELS;
export const GLM_PICK = 'glm';
export const GLM_VISION_MODEL = 'glm-4.6v-flash';
export const GLM_TEXT_MODEL = 'glm-4.7-flash';
export const GLM_ENDPOINT = 'https://api.z.ai/api/paas/v4/chat/completions';
export const MODEL_LABEL = {
  ...FREE_MODEL_LABEL,
  [GLM_PICK]: 'GLM',
  [GLM_VISION_MODEL]: 'GLM',
  [GLM_TEXT_MODEL]: 'GLM',
};
// Model selection, same method as JoeGPT selector, but respected here:
// 'auto' (or anything invalid) is best free model first. A picked free
// model is a ceiling, not just a reordering: it goes first and every
// earlier (better but slower/busier) model is skipped entirely, so
// picking Flash-Lite never waits on Helium/Hydrogen/Flash first.
// Fallback only goes down the chain from the pick. Paid models are
// never in the allowlist, so a client can never select one.
export function resolveModelPreference(value) {
  const id = String(value || '').trim();
  if (id === GLM_PICK) return GLM_PICK;
  return FREE_MODELS.includes(id) ? id : null;
}
export function modelOrder(preferModel) {
  if (preferModel === GLM_PICK) return [GLM_PICK];
  const i = FREE_MODELS.indexOf(preferModel);
  return i >= 0 ? FREE_MODELS.slice(i) : [...FREE_MODELS];
}
// Full attempt queue for one stage: the Gemini chain for the stage,
// then GLM last when its key is configured. Picking GLM means GLM
// only. No Gemini key but a GLM key means GLM only. The GLM tail is
// only actually attempted when every Gemini attempt failed busy or
// quota (429/503); shape/parse failures are ours or the model's
// output, and a second provider does not fix those.
export function stageQueue(stageKind, preferModel, startModel, { apiKey, glmKey } = {}) {
  if (preferModel === GLM_PICK) return glmKey ? [GLM_PICK] : [];
  if (!apiKey) return glmKey ? [GLM_PICK] : [];
  const order = stageKind ? stageModelOrder(stageKind, preferModel, startModel)
    : modelOrder(preferModel);
  return glmKey ? [...order, GLM_PICK] : order;
}
// Stage routing: reading is cheap, judgement is not. Inventory and
// blind brief start on Flash-Lite and fall back UP the chain only if
// it is busy; synthesis, critique and repair start on Helium and fall
// back down. A picked model stays a ceiling for every stage: no
// stage may use a model better than the pick, so picking Flash-Lite
// means every stage is Flash-Lite only, picking Flash caps reading
// fallback at Flash. Paid models are never in the allowlist.
const STAGE_START = {
  inventory: 'gemini-3.5-flash-lite',
  brief: 'gemini-3.5-flash-lite',
  synthesis: 'gemini-helium',
  critique: 'gemini-helium',
  repair: 'gemini-helium',
  question: 'gemini-helium',
};
export function stageModelOrder(stageKind, preferModel, startModel = null) {
  if (preferModel === GLM_PICK) return [GLM_PICK];
  const start = startModel && FREE_MODELS.includes(startModel)
    ? startModel : (STAGE_START[stageKind] || 'gemini-helium');
  const startIdx = FREE_MODELS.indexOf(start);
  // Reading stages fall back up (lite, flash, hydrogen, helium);
  // judgement stages fall back down (helium, hydrogen, flash, lite).
  const idx = (stageKind === 'inventory' || stageKind === 'brief')
    ? FREE_MODELS.map((_, i) => i).filter((i) => i <= startIdx).reverse()
    : FREE_MODELS.map((_, i) => i).filter((i) => i >= startIdx);
  const ceilingIdx = FREE_MODELS.indexOf(preferModel);
  return idx.filter((i) => ceilingIdx < 0 || i >= ceilingIdx)
    .map((i) => FREE_MODELS[i]);
}
// Busy backoff: 429/503 means Google capacity, hammering the next
// model immediately makes it worse. Wait, doubling each switch,
// before trying the next model. No cap on the model attempt itself;
// this only spaces attempts out. Shape/parse errors never wait.
export const BUSY_BACKOFF_BASE_MS = 2000;
export function busyBackoffMs(switchIndex, baseMs = BUSY_BACKOFF_BASE_MS) {
  return Math.min(16000, baseMs * 2 ** Math.max(0, switchIndex));
}
export function isBusyError(err) {
  const code = Number(err?.status) || 0;
  return code === 429 || code === 503;
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Pocket stagger: inventory starts first, blind brief starts a beat
// later so both pockets do not hit the same free quota in the same
// instant. They still overlap; wall time stays the slower pocket.
export const POCKET_STAGGER_MS = 1500;
// Why a model attempt failed, in plain words for the thinking line.
// Busy, timeout, shape and parse are different problems with different
// owners (Google capacity vs our budget vs our schema vs model output),
// so they must never be collapsed into one vague retry label.
export function stageFailureReason(err, prevModelLabel) {
  const who = prevModelLabel || 'Previous model';
  const triedMs = err?.elapsedMs ?? err?.timeoutMs;
  const tried = Number.isFinite(triedMs) ? ` after ${Math.max(1, Math.round(triedMs / 1000))}s` : '';
  if (err?.shape) return { kind: 'shape', detail: `${who} reply shape invalid${tried}, next model only` };
  if (err?.parse) return { kind: 'parse', detail: `${who} reply was not valid JSON${tried}, next model only` };
  const code = Number(err?.status) || 0;
  const upstreamTimeout = err?.timeout || (code === 504 && /DEADLINE|timed? ?out/i.test(String(err?.raw || '')));
  if (upstreamTimeout) return { kind: 'timeout', detail: `${who} timed out upstream${tried}, next model only` };
  if (code === 503) return { kind: 'busy', detail: `${who} busy (503)${tried}, next model only` };
  if (code === 429) return { kind: 'busy', detail: `${who} quota busy (429)${tried}, next model only` };
  if (code === 504) return { kind: 'network', detail: `${who} network error${tried}, next model only` };
  if (code >= 500) return { kind: 'upstream', detail: `${who} upstream error (${code})${tried}, next model only` };
  if (code) return { kind: 'error', detail: `${who} error (${code})${tried}, next model only` };
  return { kind: 'error', detail: `${who} failed${tried}, next model only` };
}

// Critique method preamble (not a numbered rule) + generated core
// block. Conditional blocks (workbench/mobile/form/motion) are added

// generateContent, not Interactions: image input over Interactions hung
// past 280s in live testing; inlineData here is the route the local
// image-referee already proves. responseMimeType forces JSON verdicts.
export async function callGemini(apiKey, model, parts, systemInstruction, maxOutputTokens = 6144) {
  const startedAt = Date.now();
  let response;
  try {
    response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        // No signal, no artificial cap: wait for Gemini to return
        // or error. User stop aborts the client request instead.
        body: JSON.stringify({
          contents: [{ parts }],
          systemInstruction: { parts: [{ text: systemInstruction }] },
          generationConfig: { responseMimeType: 'application/json', maxOutputTokens },
        }),
      }
    );
  } catch (err) {
    throw { status: 504, elapsedMs: Date.now() - startedAt, raw: String(err?.name || err) };
  }
  const raw = await response.text();
  if (!response.ok) throw { status: response.status, elapsedMs: Date.now() - startedAt, raw: raw.slice(0, 400) };
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw { status: 502, elapsedMs: Date.now() - startedAt, raw: 'unparseable Gemini response' };
  }
  const outParts = data?.candidates?.[0]?.content?.parts || [];
  return outParts.map((part) => part.text || '').join('').trim();
}

// GLM transport, OpenAI-compatible chat completions on Z.ai. Same
// parts shape as Gemini in, plain text out, same error shape
// ({status, elapsedMs, raw}) so busy/backoff/labels work unchanged.
// Vision model when an image part is present, text model otherwise.
export function glmModelForParts(parts) {
  return (parts || []).some((p) => p?.inlineData) ? GLM_VISION_MODEL : GLM_TEXT_MODEL;
}
export async function callGlm(glmKey, model, parts, systemInstruction, maxOutputTokens = 6144) {
  const startedAt = Date.now();
  const content = (parts || []).map((part) => part?.inlineData
    ? { type: 'image_url',
        image_url: { url: `data:${part.inlineData.mimeType};base64,${part.inlineData.data}` } }
    : { type: 'text', text: String(part?.text || '') });
  let response;
  try {
    response = await fetch(GLM_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${glmKey}` },
      // No signal, no artificial cap, same as Gemini attempts.
      body: JSON.stringify({
        model,
        messages: [
          { role: 'system', content: systemInstruction },
          { role: 'user', content },
        ],
        max_tokens: maxOutputTokens,
        // Flash models think by default and can spend the whole
        // token budget before answering; stages want JSON, not prose.
        thinking: { type: 'disabled' },
      }),
    });
  } catch (err) {
    throw { status: 504, elapsedMs: Date.now() - startedAt, raw: String(err?.name || err) };
  }
  const raw = await response.text();
  if (!response.ok) throw { status: response.status, elapsedMs: Date.now() - startedAt, raw: raw.slice(0, 400) };
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw { status: 502, elapsedMs: Date.now() - startedAt, raw: 'unparseable GLM response' };
  }
  const message = data?.choices?.[0]?.message?.content;
  if (typeof message === 'string') return message.trim();
  if (Array.isArray(message)) {
    return message.map((part) => part?.text || '').join('').trim();
  }
  return '';
}

// fix_html is model output rendered in a sandboxed iframe client-side;

// Exact final error for the user: stage, model, upstream kind/status,
// elapsed and attempts. Never collapse a shape/parse/400 failure into
// "may be busy" (2027-01-02 Flash-Lite run hid the real reason).
export function checkErrorMessage(err) {
  const stage = err?.stageLabel ? `${err.stageLabel}: ` : '';
  const who = err?.modelLabel || 'Free model';
  const reason = stageFailureReason(err, who).detail.replace(', next model only', '');
  const attempts = Number(err?.attempts) > 1 ? `, ${err.attempts} attempts` : '';
  let upstream = '';
  try {
    const parsed = JSON.parse(String(err?.raw || ''));
    upstream = String(parsed?.error?.message || '').slice(0, 160);
  } catch { /* raw was not JSON */ }
  if (upstream && !/api[_ ]?key/i.test(upstream)) upstream = ` Upstream: ${upstream}`;
  else upstream = '';
  return `${stage}${reason}${attempts}.${upstream} Nothing was faked. Try again.`;
}
