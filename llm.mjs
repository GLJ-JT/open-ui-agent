// Provider-agnostic BYOK LLM client. Browser + Node, no dependencies.
//
// Key handling (the whole point):
// - The key arrives per-request or from env, lives in a closure, and is
//   never logged, stored, put in a prompt, or put in a URL.
// - Provider hosts are hardcoded below. A caller cannot redirect the key
//   to another host: there is no baseUrl option, by design.
// - Errors are sanitized: provider bodies (which can echo request data)
//   are never returned; only status + a generic message.
// - Ceilings: max calls per client, max output tokens, timeout. A run
//   cannot spend unboundedly even if the calling agent loops.
//
// Mock mode: provider 'mock' is a deterministic fake for tests and demos
// without a key. It is clearly labelled in every result (model:'mock').

const PROVIDERS = {
  gemini: {
    host: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-3.5-flash-lite',
    envKey: 'GEMINI_API_KEY', envAlt: 'JoeGPT',
  },
  openai: {
    host: 'https://api.openai.com',
    defaultModel: 'gpt-5-mini',
    envKey: 'OPENAI_API_KEY',
  },
  anthropic: {
    host: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-5',
    envKey: 'ANTHROPIC_API_KEY',
  },
  openrouter: {
    host: 'https://openrouter.ai',
    defaultModel: 'openai/gpt-5-mini',
    envKey: 'OPENROUTER_API_KEY',
  },
};

export const PROVIDER_NAMES = [...Object.keys(PROVIDERS), 'mock'];

// Resolve provider+key from explicit args first, then env (Node only).
// Returns null when no key is available -> caller falls back to measured-only.
export function resolveLlmConfig({ provider, apiKey, model } = {}) {
  const env = typeof process !== 'undefined' ? process.env : {};
  if (provider === 'mock' || env.REFEREE_LLM === 'mock') {
    return { provider: 'mock', model: 'mock-deterministic', apiKey: null };
  }
  const order = provider ? [provider] : Object.keys(PROVIDERS);
  for (const name of order) {
    const p = PROVIDERS[name];
    if (!p) continue;
    const key = apiKey || env[p.envKey] || (p.envAlt ? env[p.envAlt] : null);
    if (key) return { provider: name, model: model || env.REFEREE_LLM_MODEL || p.defaultModel, apiKey: key };
  }
  return null;
}

export function createLlmClient(config, {
  maxCalls = 6, maxOutputTokens = 2048, timeoutMs = 60000, fetchImpl,
} = {}) {
  if (!config) return null;
  const doFetch = fetchImpl || globalThis.fetch;
  let calls = 0;
  const usage = { calls: 0, input_tokens: 0, output_tokens: 0 };

  async function call({ system, user, imageBase64, imageMime = 'image/png', json = true }) {
    if (calls >= maxCalls) throw new Error(`llm ceiling: ${maxCalls} calls per run reached`);
    calls++; usage.calls++;
    if (config.provider === 'mock') return mockCall({ system, user });
    const p = PROVIDERS[config.provider];
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const { url, headers, body } = buildRequest(config, p, { system, user, imageBase64, imageMime, json, maxOutputTokens });
      const res = await doFetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: ctrl.signal });
      if (!res.ok) {
        // Sanitized: status only. Provider error bodies can echo inputs.
        throw new Error(`llm provider ${config.provider} returned HTTP ${res.status}`);
      }
      const data = await res.json();
      const parsed = parseResponse(config.provider, data);
      usage.input_tokens += parsed.inputTokens || 0;
      usage.output_tokens += parsed.outputTokens || 0;
      return { text: parsed.text, model: config.model, provider: config.provider, usage: { ...usage } };
    } catch (e) {
      if (e.name === 'AbortError') throw new Error(`llm provider ${config.provider} timed out after ${timeoutMs}ms`);
      // Never let a key leak through an error message.
      const msg = String(e.message || e).split(config.apiKey || '\0').join('[redacted]');
      throw new Error(msg);
    } finally { clearTimeout(timer); }
  }

  return { call, provider: config.provider, model: config.model, usage: () => ({ ...usage }) };
}

function buildRequest(config, p, { system, user, imageBase64, imageMime, json, maxOutputTokens }) {
  const key = config.apiKey;
  switch (config.provider) {
    case 'gemini': {
      const parts = [{ text: user }];
      if (imageBase64) parts.push({ inline_data: { mime_type: imageMime, data: imageBase64 } });
      return {
        url: `${p.host}/v1beta/models/${config.model}:generateContent`,
        headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: {
          system_instruction: { parts: [{ text: system }] },
          contents: [{ role: 'user', parts }],
          generationConfig: {
            maxOutputTokens,
            ...(json ? { responseMimeType: 'application/json' } : {}),
          },
        },
      };
    }
    case 'openai': case 'openrouter': {
      const content = [{ type: 'text', text: user }];
      if (imageBase64) content.push({ type: 'image_url', image_url: { url: `data:${imageMime};base64,${imageBase64}` } });
      return {
        url: `${p.host}/v1/chat/completions`,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: {
          model: config.model, max_tokens: maxOutputTokens,
          ...(json ? { response_format: { type: 'json_object' } } : {}),
          messages: [{ role: 'system', content: system }, { role: 'user', content }],
        },
      };
    }
    case 'anthropic': {
      const content = [];
      if (imageBase64) content.push({ type: 'image', source: { type: 'base64', media_type: imageMime, data: imageBase64 } });
      content.push({ type: 'text', text: user });
      return {
        url: `${p.host}/v1/messages`,
        headers: {
          'content-type': 'application/json', 'x-api-key': key,
          'anthropic-version': '2023-06-01',
          'anthropic-dangerous-direct-browser-access': 'true',
        },
        body: { model: config.model, max_tokens: maxOutputTokens, system, messages: [{ role: 'user', content }] },
      };
    }
  }
}

function parseResponse(provider, data) {
  switch (provider) {
    case 'gemini': return {
      text: data.candidates?.[0]?.content?.parts?.map(x => x.text || '').join('') || '',
      inputTokens: data.usageMetadata?.promptTokenCount,
      outputTokens: data.usageMetadata?.candidatesTokenCount,
    };
    case 'openai': case 'openrouter': return {
      text: data.choices?.[0]?.message?.content || '',
      inputTokens: data.usage?.prompt_tokens, outputTokens: data.usage?.completion_tokens,
    };
    case 'anthropic': return {
      text: data.content?.filter(b => b.type === 'text').map(b => b.text).join('') || '',
      inputTokens: data.usage?.input_tokens, outputTokens: data.usage?.output_tokens,
    };
  }
}

// Deterministic fake. Behaviour keyed by markers in the prompt so tests can
// drive every path: taste findings, low-confidence escalation, writer edit,
// ungrounded claim (to prove the validator rejects it).
function mockCall({ system, user }) {
  const text = mockText(system, user);
  return { text, model: 'mock-deterministic', provider: 'mock', usage: { calls: 1, input_tokens: 0, output_tokens: 0 } };
}

function mockText(system, user) {
  if (system.includes('TASTE_JUDGE')) {
    if (user.includes('MOCK:UNGROUNDED')) {
      return JSON.stringify({ findings: [
        { rule_id: 'GND-07', severity: 'major', element: '', region: null, confidence: 0.9,
          message: 'Gaze is split everywhere.', repair_hint: 'Fix hierarchy.' },
        { rule_id: 'GND-07', severity: 'major', element: 'h1.title', region: { x: 16, y: 24, w: 300, h: 40 },
          confidence: 0.82, message: 'Two headings compete at the same weight; gaze has no first stop.',
          repair_hint: 'Demote the second heading one type step and group it with its content.' },
      ], overall_confidence: 0.82 });
    }
    if (user.includes('MOCK:LOWCONF')) {
      return JSON.stringify({ findings: [
        { rule_id: 'GND-04', severity: 'major', element: 'button.primary', region: { x: 16, y: 600, w: 160, h: 48 },
          confidence: 0.48, message: 'Two actions read as primary; brief does not decide which.',
          repair_hint: 'Human picks the primary; demote the other.' },
      ], overall_confidence: 0.48 });
    }
    return JSON.stringify({ findings: [
      { rule_id: 'GND-07', severity: 'major', element: 'section.metrics', region: { x: 16, y: 320, w: 358, h: 120 },
        confidence: 0.8, message: 'Four equal-weight metrics; gaze gets no first answer.',
        repair_hint: 'Promote the decision metric, demote the rest to supporting size.' },
    ], overall_confidence: 0.8 });
  }
  if (system.includes('WRITER_AGENT')) {
    // Apply the simplest honest edit: honour machine-readable patches the
    // prompt carries, by string replacement markers tests embed.
    const html = user.match(/<current_html>([\s\S]*?)<\/current_html>/)?.[1] || '';
    let out = html
      .replace(/\.active-title \{ color:#[0-9a-f]{6}/i, '.active-title { color:#ffffff')
      .replace(/\.disc \{ background:#[0-9a-f]{6}; color:#[0-9a-f]{6}/i, '.disc { background:#ececf1; color:#17171c')
      .replace(/color:\s*#111111/g, 'color:#ffffff');
    if (out === html) out = html.replace('</body>', '<!-- writer: no-op edit --></body>');
    return JSON.stringify({ html: out, summary: 'Applied bounded patches only.' });
  }
  if (system.includes('ESCALATION_WRITER')) {
    return JSON.stringify({ options: [
      { id: 'A', label: 'Make the first action primary', consequence: 'Second action demotes to quiet style; one clear next step.' },
      { id: 'B', label: 'Make the second action primary', consequence: 'First action demotes; matches the brief goal if conversion matters more.' },
    ] });
  }
  return JSON.stringify({ ok: true });
}

export function parseJsonLoose(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch { /* fall through */ }
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}
