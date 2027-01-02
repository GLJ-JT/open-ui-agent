// BYOK provider registry and transports (2027-01-02).
//
// One registry drives validation, routing labels, the model picker
// and the wire format, so adding a provider is one entry here plus
// the mirrored label in public/app.js. Three wire shapes cover the
// market: Gemini native, Anthropic native, and OpenAI-compatible
// chat completions (everyone else, including GLM and the custom
// endpoint, which is how Azure OpenAI, hosted vLLM/Ollama, and any
// provider not listed here still works).
//
// Security contract, same as the original Gemini/GLM BYOK: a visitor
// key arrives per request in body.byok, lives only in that request's
// memory, and is never stored, cached or logged. It is sent only to
// that provider's own endpoint. The custom endpoint must be public
// HTTPS; localhost and private/loopback/link-local literal hosts are
// rejected so the Worker cannot be pointed at internal addresses,
// and redirects are not followed.
import { MODEL_LABEL, withProviderSlot, parseRetryAfterMs } from './models.mjs';

// kind: 'gemini' | 'anthropic' | 'openai' | 'cohere'
// vision/text: default model ids; the visitor may override either
// stage with one model id of their own (body.byok.models.<id>),
// which is the escape hatch when a default is retired.
// json: send response_format json_object (only where well supported;
// every stage prompt already demands exact JSON and replies are
// parsed defensively either way).
export const PROVIDERS = [
  { id: 'gemini', label: 'Gemini', kind: 'gemini' },
  { id: 'openai', label: 'OpenAI', kind: 'openai',
    endpoint: 'https://api.openai.com/v1/chat/completions',
    vision: 'gpt-4o', text: 'gpt-4o', json: true,
    maxTokensField: 'max_completion_tokens' },
  { id: 'anthropic', label: 'Anthropic', kind: 'anthropic',
    endpoint: 'https://api.anthropic.com/v1/messages',
    vision: 'claude-sonnet-4-5', text: 'claude-sonnet-4-5' },
  { id: 'openrouter', label: 'OpenRouter', kind: 'openai',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions',
    vision: 'openai/gpt-4o', text: 'openai/gpt-4o', json: true },
  { id: 'deepseek', label: 'DeepSeek', kind: 'openai',
    endpoint: 'https://api.deepseek.com/chat/completions',
    vision: 'deepseek-flash', text: 'deepseek-flash', json: true },
  { id: 'qwen', label: 'Qwen', kind: 'openai',
    endpoint: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions',
    vision: 'qwen3-vl-plus', text: 'qwen3-vl-plus',
    extra: { enable_thinking: false } },
  { id: 'mistral', label: 'Mistral', kind: 'openai',
    endpoint: 'https://api.mistral.ai/v1/chat/completions',
    vision: 'mistral-large-2512', text: 'mistral-large-2512', json: true },
  { id: 'xai', label: 'xAI', kind: 'openai',
    endpoint: 'https://api.x.ai/v1/chat/completions',
    vision: 'grok-4', text: 'grok-4' },
  { id: 'glm', label: 'GLM', kind: 'openai',
    endpoint: 'https://api.z.ai/api/paas/v4/chat/completions',
    vision: 'glm-4.6v-flash', text: 'glm-4.7-flash',
    extra: { thinking: { type: 'disabled' } } },
  { id: 'groq', label: 'Groq', kind: 'openai',
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
    vision: 'meta-llama/llama-4-scout-17b-16e-instruct',
    text: 'meta-llama/llama-4-scout-17b-16e-instruct' },
  { id: 'together', label: 'Together', kind: 'openai',
    endpoint: 'https://api.together.xyz/v1/chat/completions',
    vision: 'meta-llama/Llama-4-Scout-17B-16E-Instruct',
    text: 'meta-llama/Llama-4-Scout-17B-16E-Instruct' },
  { id: 'fireworks', label: 'Fireworks', kind: 'openai',
    endpoint: 'https://api.fireworks.ai/inference/v1/chat/completions',
    vision: 'accounts/fireworks/models/qwen2p5-vl-72b-instruct',
    text: 'accounts/fireworks/models/qwen2p5-vl-72b-instruct' },
  { id: 'moonshot', label: 'Moonshot', kind: 'openai',
    endpoint: 'https://api.moonshot.ai/v1/chat/completions',
    vision: 'moonshot-v1-32k-vision-preview',
    text: 'moonshot-v1-32k-vision-preview' },
  { id: 'nvidia', label: 'NVIDIA', kind: 'openai',
    endpoint: 'https://integrate.api.nvidia.com/v1/chat/completions',
    vision: 'meta/llama-3.2-90b-vision-instruct',
    text: 'meta/llama-3.2-90b-vision-instruct' },
  { id: 'siliconflow', label: 'SiliconFlow', kind: 'openai',
    endpoint: 'https://api.siliconflow.com/v1/chat/completions',
    vision: 'Qwen/Qwen2.5-VL-72B-Instruct',
    text: 'Qwen/Qwen2.5-VL-72B-Instruct' },
  { id: 'cohere', label: 'Cohere', kind: 'cohere',
    endpoint: 'https://api.cohere.com/v2/chat',
    vision: 'command-a-vision-07-2025', text: 'command-a-vision-07-2025' },
  { id: 'custom', label: 'Custom endpoint', kind: 'openai',
    vision: '', text: '' },
];
export const PROVIDER_BY_ID = Object.fromEntries(PROVIDERS.map((p) => [p.id, p]));
export const PROVIDER_LABEL = Object.fromEntries(PROVIDERS.map((p) => [p.id, p.label]));
export const BYOK_PROVIDER_IDS = PROVIDERS.map((p) => p.id);
// Providers that only ever run on a visitor key (no publisher secret).
export const VISITOR_ONLY_IDS = BYOK_PROVIDER_IDS
  .filter((id) => id !== 'gemini' && id !== 'glm');

export function providerLabel(id) {
  return PROVIDER_LABEL[id] || id;
}
// Queue items are Gemini model ids, 'glm', or 'byok:<provider>'.
export function labelForModel(model) {
  if (!model) return 'Free model';
  if (MODEL_LABEL[model]) return MODEL_LABEL[model];
  if (String(model).startsWith('byok:')) return providerLabel(String(model).slice(5));
  return String(model);
}
export function providerModelFor(providerId, parts, override) {
  if (override) return override;
  const p = PROVIDER_BY_ID[providerId];
  const hasImage = (parts || []).some((part) => part?.inlineData);
  return hasImage ? p.vision : p.text;
}

// Custom endpoint: public HTTPS only. Literal private, loopback and
// link-local hosts are rejected, as are localhost/.local/.internal
// names and embedded credentials. A base URL ending in /v1 (or the
// root) gets /chat/completions appended; a full URL is used as-is,
// which is how Azure deployment URLs with ?api-version= work.
export function validateCustomEndpoint(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let url;
  try { url = new URL(value.trim()); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return null;
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || a >= 224) return null;
  }
  if (host.includes(':')) { // IPv6 literal
    const h = host.replace(/^\[|\]$/g, '');
    if (h === '::1' || h.startsWith('fe8') || h.startsWith('fe9')
      || h.startsWith('fea') || h.startsWith('feb')
      || h.startsWith('fc') || h.startsWith('fd')) return null;
  }
  if (url.pathname === '/' || url.pathname === '') url.pathname = '/v1/chat/completions';
  else if (/\/v1\/?$/.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/?$/, '/chat/completions');
  }
  return url.toString();
}

const KEY_RE = /^[^\s]{10,256}$/;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._\-/:+]{0,119}$/;
const CUSTOM_AUTH = ['bearer', 'api-key', 'x-api-key'];

// body.byok shape:
//   { <providerId>: '<key>', ..., models: { <providerId>: '<model>' },
//     customEndpoint: 'https://...', customAuth: 'bearer'|'api-key'|'x-api-key' }
// Returns null on any invalid field (unknown provider included), so
// a typo errors plainly instead of silently burning the publisher
// key. Absent provider falls back to the publisher key where one
// exists (Gemini, GLM); visitor-only providers simply do not run.
export function parseByok(value) {
  const empty = { keys: {}, models: {}, customEndpoint: null, customAuth: 'bearer' };
  if (value == null) return empty;
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  const out = { keys: {}, models: {}, customEndpoint: null, customAuth: 'bearer' };
  for (const [field, v] of Object.entries(value)) {
    if (field === 'models') {
      if (v == null) continue;
      if (typeof v !== 'object' || Array.isArray(v)) return null;
      for (const [id, model] of Object.entries(v)) {
        if (!PROVIDER_BY_ID[id] || id === 'gemini') return null;
        if (model == null || model === '') continue;
        if (typeof model !== 'string' || !MODEL_RE.test(model.trim())) return null;
        out.models[id] = model.trim();
      }
    } else if (field === 'customEndpoint') {
      if (v == null || v === '') continue;
      out.customEndpoint = validateCustomEndpoint(v);
      if (!out.customEndpoint) return null;
    } else if (field === 'customAuth') {
      if (v == null || v === '') continue;
      if (!CUSTOM_AUTH.includes(v)) return null;
      out.customAuth = v;
    } else if (PROVIDER_BY_ID[field]) {
      if (v == null || v === '') continue;
      if (typeof v !== 'string' || !KEY_RE.test(v.trim())) return null;
      out.keys[field] = v.trim();
    } else {
      return null;
    }
  }
  // Custom needs all three parts together; a partial custom setup is
  // a mistake, not a fallback.
  const wantsCustom = Boolean(out.keys.custom || out.models.custom || out.customEndpoint);
  if (wantsCustom && !(out.keys.custom && out.models.custom && out.customEndpoint)) return null;
  return out;
}
export function byokLabels(byok) {
  return BYOK_PROVIDER_IDS.filter((id) => byok?.keys?.[id]).map(providerLabel);
}

function openAiContent(parts) {
  return (parts || []).map((part) => part?.inlineData
    ? { type: 'image_url',
        image_url: { url: `data:${part.inlineData.mimeType};base64,${part.inlineData.data}` } }
    : { type: 'text', text: String(part?.text || '') });
}
async function postJson(endpoint, headers, body, label, { noRedirect = false } = {}) {
  const startedAt = Date.now();
  let response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      // No signal, no artificial cap, same as Gemini attempts.
      ...(noRedirect ? { redirect: 'manual' } : {}),
      body: JSON.stringify(body),
    });
  } catch (err) {
    throw { status: 504, elapsedMs: Date.now() - startedAt, raw: String(err?.name || err) };
  }
  const raw = await response.text();
  if (!response.ok) {
    throw { status: response.status, elapsedMs: Date.now() - startedAt,
      raw: raw.slice(0, 400),
      retryAfterMs: parseRetryAfterMs(response.headers, raw) };
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw { status: 502, elapsedMs: Date.now() - startedAt,
      raw: `unparseable ${label} response` };
  }
}
function messageText(message) {
  const content = message?.content;
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content.map((part) => part?.text || '').join('').trim();
  }
  // Reasoning models sometimes answer in reasoning_content only.
  return String(message?.reasoning_content || '').trim();
}

// One BYOK attempt. Returns { text, model } where model is the exact
// provider model id that answered, for the verdict record. Gemini
// keeps its native transport in models.mjs (publisher default);
// every other provider, GLM included, goes through here.
export function callByokProvider(providerId, key, modelOverride, parts,
  systemInstruction, maxOutputTokens = 6144, slot = providerId,
  { customEndpoint = null, customAuth = 'bearer' } = {}) {
  return withProviderSlot(slot, async () => {
    const p = PROVIDER_BY_ID[providerId];
    const model = providerModelFor(providerId, parts, modelOverride);
    if (p.kind === 'anthropic') {
      const content = (parts || []).map((part) => part?.inlineData
        ? { type: 'image', source: { type: 'base64',
            media_type: part.inlineData.mimeType, data: part.inlineData.data } }
        : { type: 'text', text: String(part?.text || '') });
      const data = await postJson(p.endpoint, {
        'x-api-key': key, 'anthropic-version': '2023-06-01',
      }, {
        model, max_tokens: maxOutputTokens, system: systemInstruction,
        messages: [{ role: 'user', content }],
      }, p.label);
      const text = (data?.content || [])
        .filter((block) => block?.type === 'text')
        .map((block) => block.text || '').join('').trim();
      return { text, model };
    }
    if (p.kind === 'cohere') {
      const data = await postJson(p.endpoint,
        { Authorization: `Bearer ${key}` }, {
          model, max_tokens: maxOutputTokens,
          messages: [
            { role: 'system', content: systemInstruction },
            { role: 'user', content: openAiContent(parts) },
          ],
        }, p.label);
      return { text: messageText(data?.message), model };
    }
    // OpenAI-compatible: OpenAI, OpenRouter, DeepSeek, Qwen, Mistral,
    // xAI, GLM, Groq, Together, Fireworks, Moonshot, NVIDIA,
    // SiliconFlow and the custom endpoint.
    const endpoint = providerId === 'custom' ? customEndpoint : p.endpoint;
    const headers = providerId === 'custom' && customAuth !== 'bearer'
      ? { [customAuth]: key }
      : { Authorization: `Bearer ${key}` };
    const body = {
      model,
      messages: [
        { role: 'system', content: systemInstruction },
        { role: 'user', content: openAiContent(parts) },
      ],
      ...(p.extra || {}),
    };
    body[p.maxTokensField || 'max_tokens'] = maxOutputTokens;
    if (p.json) body.response_format = { type: 'json_object' };
    const data = await postJson(endpoint, headers, body, p.label,
      { noRedirect: providerId === 'custom' });
    return { text: messageText(data?.choices?.[0]?.message), model };
  });
}
