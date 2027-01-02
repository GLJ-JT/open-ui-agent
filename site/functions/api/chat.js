// Open UI Agent chat endpoint, called by the Worker in src/index.js.
// POST /api/chat, NDJSON event stream:
//   {type:'status',stage,label,detail} real pipeline stages, in order
//   {type:'interim',interim:{label:'Early read',focal,evidence,note}}
//     inventory landed, judgement still running, no decision yet;
//     final critique/verdict replaces the interim card in place
//   {type:'critique',verdict:{...repair_status:'building'},historyName}
//     FAIL verdict shown immediately, repair is a separate stage
//   {type:'heartbeat',stage:'repair',elapsed_s} every 10s in repair
//   {type:'repair',verdict:{...}} repair passed, failed or timed out
//   {type:'verdict',verdict:{...},historyName} PASS/ESCALATE, then done
//   {type:'error',message}
// Free Gemini models only (Joe blocked all paid Gemini activity forever,
// 2026-12-31). Stage routing (Joe, 2027-01-02): cheap reading stages
// (inventory, blind brief) start on Flash-Lite, judgement stages
// (synthesis, repair) start on Helium. Key is the
// OPEN_UI_AGENT Worker secret on this isolated project, server-side only, never sent to browser.
// Second provider (2027-01-02): free GLM Flash on Z.ai, optional
// OPEN_UI_AGENT_GLM secret (ZAI_API_KEY also read), attempted only
// after the Gemini chain is
// busy/quota, or alone when GLM is picked in the model selector.
// BYOK (2027-01-02): a visitor key for any registry provider
// (OpenAI, Anthropic, OpenRouter, DeepSeek, Qwen, Mistral, xAI,
// Groq, Together, Fireworks, Moonshot, NVIDIA, SiliconFlow, Cohere,
// Gemini, GLM, or a custom OpenAI-compatible endpoint) runs the
// check on their quota; see _lib/providers.mjs.
//
// Learning loop: shared feedback episodes live in KV (feedback.js).
// Only human-promoted lessons enter the prompt below, versioned in
// every verdict so a regression can be traced to a prompt change.

import {
  PROMPT_VERSION,
  promotedPromptBlock,
  effectivePromptVersion,
} from '../_lib/learning.mjs';
import { selectRulePacks } from '../_lib/rule-packs.mjs';
import { classifyScreenContext, promptBlocksForContext } from '../_lib/rule-registry.mjs';
import { resolveModelPreference, stageQueue, GLM_PICK,
  POCKET_STAGGER_MS, sleep, checkErrorMessage, stageFailureReason,
  providerSlotName }
  from '../_lib/models.mjs';
import { parseByok, byokLabels, labelForModel, providerLabel,
  PROVIDER_BY_ID, VISITOR_ONLY_IDS } from '../_lib/providers.mjs';
import { JOE_THINKING, REPAIR_SHAPE, VERDICT_SHAPE, INVENTORY_SHAPE,
  BLINDED_BRIEF_SHAPE, SYNTHESIS_SHAPE, RESCORE_SHAPE,
  assembleCritiquePrompt, lowConfidenceBriefFields } from '../_lib/prompts.mjs';
import { scanCode, inferScope, sanitizeInventory, repairViewport,
  sanitizeViewport } from '../_lib/gates.mjs';
import { parseVerdict, coerceInventoryStage, sanitizeDissection,
  validateVerdictAgainstInventory, callStage, buildRepair, buildInterim } from '../_lib/stages.mjs';

// Public surface kept stable for tests and inspection; implementation
// lives in _lib/models.mjs, prompts.mjs, gates.mjs and stages.mjs.
export { JOE_THINKING, REPAIR_SHAPE, INVENTORY_SHAPE, BLINDED_BRIEF_SHAPE,
  SYNTHESIS_SHAPE, RESCORE_SHAPE } from '../_lib/prompts.mjs';
export { assembleCritiquePrompt, assembleRepairPrompt, assembleRescorePrompt,
  DISSECTION_MIN_IMPROVEMENT, dissectionRepairPasses, BRIEF_CORE_FIELDS,
  lowConfidenceBriefFields } from '../_lib/prompts.mjs';
export { resolveModelPreference, modelOrder, stageModelOrder, stageQueue,
  GLM_PICK, GLM_VISION_MODEL, GLM_TEXT_MODEL, GLM_ENDPOINT, glmModelForParts,
  BUSY_BACKOFF_BASE_MS, busyBackoffMs, isBusyError, POCKET_STAGGER_MS,
  PROVIDER_PACE_MS, BREAKER_BASE_MS, BREAKER_MAX_MS, withProviderSlot,
  providerCooldownRemainingMs, noteProviderBusy, resetProviderLimits,
  configureProviderLimits, parseRetryAfterMs, providerForModel,
  stageFailureReason, checkErrorMessage, providerSlotName } from '../_lib/models.mjs';
export { scanCode, repairViewport, sanitizeViewport, inventoryChecklist,
  checkGridAlignment, GATE_REGISTRY, checkRepairDeterministic,
  normalizeRepairHtml, checkFixContrast, REPAIR_CSS_CONTRACT }
  from '../_lib/gates.mjs';
export { repairJsonText, parseModelJson, coerceInventoryStage,
  sanitizeDissection, validateVerdictAgainstInventory, validateUnread,
  callStage, buildInterim } from '../_lib/stages.mjs';
export { parseByok, validateCustomEndpoint, PROVIDERS, PROVIDER_BY_ID,
  VISITOR_ONLY_IDS, labelForModel, callByokProvider }
  from '../_lib/providers.mjs';

// Promoted lessons cached per isolate; promotion takes effect within
// minutes without a redeploy.
let promotedCache = { at: 0, lessons: [] };
async function loadPromotedLessons(env) {
  if (!env.EPISODES) return [];
  if (Date.now() - promotedCache.at < 5 * 60 * 1000) return promotedCache.lessons;
  try {
    const raw = await env.EPISODES.get('lessons:promoted');
    const parsed = raw ? JSON.parse(raw) : [];
    promotedCache = { at: Date.now(), lessons: Array.isArray(parsed) ? parsed : [] };
  } catch {
    promotedCache = { at: Date.now(), lessons: [] };
  }
  return promotedCache.lessons;
}

const MAX_BODY_BYTES = 6_500_000; // image cap below plus JSON overhead
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_CODE_CHARS = 200_000;
const MAX_MESSAGE_CHARS = 2000;
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_REQUESTS = 12;
// No artificial model time cap (Joe, 2027-01-02): an attempt runs
// until Gemini returns or errors. Thinking labels report how long
// the previous model actually tried, never an 'up to' limit. The
// user stop button still aborts; Cloudflare/Gemini platform limits
// may still cut a very long request, and that is labelled as such.
// Best-effort only: Workers isolates are ephemeral and per-colo.
const rateBuckets = new Map();


function jsonError(status, message) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function isRateLimited(ip) {
  const now = Date.now();
  const fresh = (rateBuckets.get(ip) || []).filter((ts) => now - ts < RATE_WINDOW_MS);
  if (fresh.length >= RATE_MAX_REQUESTS) {
    rateBuckets.set(ip, fresh);
    return true;
  }
  fresh.push(now);
  rateBuckets.set(ip, fresh);
  if (rateBuckets.size > 500) {
    for (const [key, list] of rateBuckets.entries()) {
      if (!list.length || now - list[list.length - 1] > RATE_WINDOW_MS) rateBuckets.delete(key);
    }
  }
  return false;
}


// Result cache: same screen + same question + same model ceiling +
// same prompt version returns the stored verdict, no model call.
// Key is a SHA-256 of the attachment bytes, never the image itself
// in the key. Stored in the same KV as episodes, 7 day TTL. Only
// completed verdicts are cached; errors and failed repairs rerun.
export const CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;

// History label is the user's own words, never a generic
// 'Question' / 'Image check'. Filename only when the text is the
// default upload prompt. Interrupt context note is not user text.
export function userHistoryName(message, attachmentName) {
  const text = String(message || '').replace(/^\[User interrupted[^\]]*\]\s*/, '').trim();
  if (text && text !== 'Check this UI') return text.replace(/\s+/g, ' ').slice(0, 80);
  return String(attachmentName || text || 'Check').slice(0, 80);
}

// BYOK: visitor keys for any provider in the registry arrive per
// request in body.byok (providers.mjs owns shape and validation),
// live only in this request's memory, and are never stored, cached
// or logged. Absent Gemini/GLM visitor key falls back to the
// publisher Worker secret for that provider; visitor-only providers
// run only on their own key. A present-but-invalid visitor key
// errors plainly; it never silently burns the publisher key instead.

export async function cacheKeyFor({ message, imageData, codeText, preferModel, promptVersion }) {
  if (!imageData && !codeText) return null;
  const material = [promptVersion, preferModel || 'auto', message,
    imageData || '', codeText || ''].join('\n');
  const digest = await crypto.subtle.digest('SHA-256',
    new TextEncoder().encode(material));
  const hex = [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, '0')).join('');
  return `cache:${hex}`;
}

export async function onRequestPost({ request, env }) {
  // Same-origin only: reject cross-origin browser posts outright.
  const origin = request.headers.get('origin');
  if (origin) {
    let originHost = '';
    try { originHost = new URL(origin).host; } catch { /* treated as mismatch */ }
    if (originHost !== new URL(request.url).host) {
      return jsonError(403, 'Cross-origin requests are not allowed.');
    }
  }

  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  if (isRateLimited(ip)) {
    return jsonError(429, 'Too many checks sent quickly. Please wait a moment.');
  }

  const rawBody = await request.text();
  if (rawBody.length > MAX_BODY_BYTES) {
    return jsonError(413, 'Attachment too large. Images up to 4MB, code up to 200KB.');
  }
  let body;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return jsonError(400, 'Please send a valid message.');
  }

  const preferModel = resolveModelPreference(body?.model);
  const byok = parseByok(body?.byok);
  if (!byok) {
    return jsonError(400, 'That API key format looks wrong. Paste the full key with no spaces, or remove it to use the built-in key.');
  }
  const publisherGlmKey = String(env.OPEN_UI_AGENT_GLM || env.ZAI_API_KEY || '').trim() || null;
  const publisherGeminiKey = String(env.OPEN_UI_AGENT || env.GEMINI_API_KEY || '').trim();
  const glmKey = byok.keys.glm || publisherGlmKey;
  const apiKey = byok.keys.gemini || publisherGeminiKey;
  // Visitor-only providers with a key, registry order. Auto runs
  // them first (their quota, their choice); see stageQueue.
  const visitorProviders = VISITOR_ONLY_IDS.filter((id) => byok.keys[id]);
  const providers = { keys: byok.keys, models: byok.models,
    customEndpoint: byok.customEndpoint, customAuth: byok.customAuth,
    visitorProviders };
  // Visitor keys pace/cool down in their own slot, never the
  // publisher's. Publisher fallback keeps the shared slot.
  const keySlots = { gemini: 'gemini', glm: 'glm' };
  for (const [id, key] of Object.entries(byok.keys)) {
    keySlots[id] = providerSlotName(id, key);
  }
  const usingByok = Object.keys(byok.keys).length > 0;
  const firstQueue = stageQueue('synthesis', preferModel, null,
    { apiKey, glmKey, visitorProviders });
  const firstModelLabel = labelForModel(firstQueue[0] || preferModel);
  const message = String(body?.message || 'Check this UI').trim().slice(0, MAX_MESSAGE_CHARS)
    || 'Check this UI';
  const attachments = Array.isArray(body?.attachments) ? body.attachments.slice(0, 4) : [];
  const image = attachments.find((a) => a && a.kind === 'image');
  const codeFiles = attachments.filter((a) => a && a.kind === 'code');

  let imagePart = null;
  if (image) {
    const mime = String(image.mime || '');
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(mime)) {
      return jsonError(400, 'Use a PNG, JPG or WebP image. HEIC cannot be checked yet.');
    }
    const data = String(image.data_url || '').split(',').pop() || '';
    if (!data || data.length > Math.ceil(MAX_IMAGE_BYTES * 4 / 3) + 4) {
      return jsonError(413, 'Image too large. Keep it under 4MB, or screenshot it smaller.');
    }
    imagePart = { inlineData: { mimeType: mime, data } };
  }

  let codeText = '';
  if (codeFiles.length) {
    codeText = codeFiles
      .map((a) => `--- ${String(a.name || 'code').slice(0, 80)} ---\n${String(a.text || '')}`)
      .join('\n\n');
    if (codeText.length > MAX_CODE_CHARS) {
      return jsonError(413, 'Code too large. Keep uploads under 200KB in total.');
    }
  }

  if (!apiKey && !glmKey && !visitorProviders.length) {
    return jsonError(503, 'Open UI Agent is not configured yet. Please try again later.');
  }
  if (preferModel === GLM_PICK && !glmKey) {
    return jsonError(503, 'GLM is not configured yet. Add your own GLM key, or pick Auto or a Gemini model.');
  }
  if (String(preferModel || '').startsWith('byok:')) {
    const picked = preferModel.slice(5);
    if (!PROVIDER_BY_ID[picked] || !byok.keys[picked]) {
      return jsonError(503,
        `${providerLabel(picked)} key is not added. Add it in Your API key, or pick Auto.`);
    }
  }

  const promotedLessons = await loadPromotedLessons(env);
  const promptVersion = effectivePromptVersion(promotedLessons);
  // BYOK checks skip the shared result/stage caches entirely: a
  // visitor-key run stores nothing server-side.
  const cacheKey = (body?.mode === 'repair' || usingByok) ? null : await cacheKeyFor({
    message, imageData: imagePart?.inlineData?.data || '',
    codeText, preferModel, promptVersion });
  // Selective borrowed packs: picked deterministically from the surface,
  // at most three, Joe core rules always win. Whole skills never dumped.
  const scopeForPacks = inferScope(message,
    image ? { width: Number(image.width) || 0, height: Number(image.height) || 0 } : null,
    codeText);
  // Preliminary context for fallback/question only. The authoritative
  // classification happens after inventory settles, below.
  let ctx = classifyScreenContext({ scope: scopeForPacks, message, codeText,
    hasImage: Boolean(imagePart), hasCode: Boolean(codeText) });
  let rulePacks = selectRulePacks({ ctx, message, codeText, hasImage: Boolean(imagePart) });
  const critiqueSystem = (c, packs) =>
    `You are Open UI Agent, an independent UI referee tuned to Joe Tao design thinking.\n${assembleCritiquePrompt(c, promotedLessons, packs)}\n${VERDICT_SHAPE}`;
  let systemInstruction = critiqueSystem(ctx, rulePacks);

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const emit = (payload) => controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`));
      // Thinking dedupe: breaker lines repeat per stage when both
      // providers are busy (2027-01-02 loop screenshots). One
      // cooling/trying/waiting line per provider per check, and no
      // exact consecutive repeats.
      const seenBreakerLines = new Set();
      let lastStatusKey = '';
      const status = (stage, label, detail) => {
        const key = `${label}|${detail || ''}`;
        if (key === lastStatusKey) return;
        const breaker = /^.+ (cooling down|busy), trying .+$/.exec(label)
          || /^(All providers busy|Waiting \d+s, .+ cooling down)$/.exec(label);
        if (breaker) {
          const bKey = label.replace(/\d+s/, 'Ns');
          if (seenBreakerLines.has(bKey)) return;
          seenBreakerLines.add(bKey);
        }
        lastStatusKey = key;
        emit({ type: 'status', stage, label, ...(detail ? { detail } : {}) });
      };
      const heartbeat = setInterval(() => {
        try { emit({ type: 'ping' }); } catch { /* stream closed */ }
      }, 15000);
      try {
        if (usingByok) {
          const labels = byokLabels(byok);
          status('reading',
            labels.length === 1 ? `Using your ${labels[0]} key`
              : `Using your ${labels.join(', ')} keys`,
            'Sent with this check only. Not stored or logged here.');
        }
        // Cache hit: same screen checked before, stored verdict
        // returns instantly, zero model calls, labelled as cached.
        if (cacheKey && env.EPISODES) {
          try {
            const cachedRaw = await env.EPISODES.get(cacheKey);
            const cached = cachedRaw ? JSON.parse(cachedRaw) : null;
            if (cached?.verdict?.decision) {
              status('reading', 'Cached result, same screen',
                'Stored verdict returned, no model call made');
              if (cached.verdict.decision === 'FAIL') {
                emit({ type: 'critique', historyName: cached.historyName,
                  verdict: { ...cached.verdict, fix_html: '', repair_status: 'building' } });
                emit({ type: 'repair', verdict: cached.verdict, historyName: cached.historyName });
              } else {
                emit({ type: 'verdict', verdict: cached.verdict, historyName: cached.historyName });
              }
              emit({ type: 'done' });
              return;
            }
          } catch { /* cache read failure never blocks a check */ }
        }
        // Repair-only retry: critique and inventory already exist,
        // rerun just the bounded repair stage. No re-judging.
        if (body?.mode === 'repair' && body?.verdict?.decision === 'FAIL') {
          const verdict = parseVerdict(JSON.stringify(body.verdict),
            body.verdict.scope || 'Unknown');
          verdict.decision = 'FAIL';
          verdict.inventory = sanitizeInventory(body.verdict.inventory);
          verdict.dissection = sanitizeDissection(body.verdict.dissection);
          verdict.viewport = sanitizeViewport(body.verdict.viewport, verdict.scope);
          verdict.model = String(body.verdict.model || '').slice(0, 40) || undefined;
          verdict.prompt_version = promptVersion;
          verdict.rule_packs = rulePacks.map((p) => p.id);
          verdict.rule_blocks = promptBlocksForContext(ctx);
          await buildRepair({ apiKey, glmKey, providers, keySlots, verdict, codeText, status, emit, env, preferModel, promotedLessons });
          emit({ type: 'repair', verdict, historyName: 'Repair retry' });
          emit({ type: 'done' });
          return;
        }
        const names = attachments.map((a) => String(a.name || 'attachment').slice(0, 60)).join(', ');
        status('reading', 'Reading attachment', names || 'No attachment, question only');

        let input;
        let historyName;
        const scopeHint = inferScope(message,
          image ? { width: Number(image.width) || 0, height: Number(image.height) || 0 } : null,
          codeText);
        const scopeLine = scopeHint === 'Unknown'
          ? 'Scope hint: Unknown. Infer Desktop, Mobile or Tablet from layout; if genuinely ambiguous and judgement depends on it, ESCALATE asking which screen this is. Do not assume other screens.'
          : `Scope hint: ${scopeHint}. Judge this ${scopeHint.toLowerCase()} screen only. Other screens were not submitted, do not judge or fail them.`;
        if (imagePart) {
          status('measuring', 'Measuring image', `Scope ${scopeHint.toLowerCase()}, hierarchy and primary actions`);
          status('judging', `Judging the UI with ${firstModelLabel}`, 'LLM thinking, predicted gaze, decision and doubt');
          input = [
            { text: `User question: ${message}\n${scopeLine}\nJudge this UI screen as a first time visitor on a phone. Transcribe visible labels exactly in your evidence. Do not invent contrast numbers you cannot measure; describe unreadable text plainly.` },
            imagePart,
          ];
          historyName = userHistoryName(message, attachments[0]?.name);
        } else if (codeText) {
          const scan = scanCode(codeText);
          status('measuring', 'Measuring code',
            `${scan.lines} lines, ${scan.buttons} button-like elements, ${scan.tiny_fonts} tiny fonts, ${scan.shadows} shadows${scan.dirty_shadows ? `, ${scan.dirty_shadows} dirty single-layer` : ''}`);
          status('judging', `Judging the UI with ${firstModelLabel}`, 'LLM thinking, predicted gaze, decision and doubt');
          input = [{ text: `User question: ${message}\n${scopeLine}\nMeasured code facts, trust these numbers: ${JSON.stringify(scan)}\nJudge this UI code as a first time visitor.\n\nCODE:\n${codeText.slice(0, 60000)}` }];
          historyName = userHistoryName(message, codeFiles[0]?.name);
        } else {
          status('judging', `Judging the question with ${firstModelLabel}`, 'LLM thinking, no attachment to measure');
          input = [{ text: `User asks about their UI, no image or code attached: ${message}\nAnswer plainly and helpfully. If a screen is needed to judge, say what to upload. Use decision ESCALATE, proof empty, evidence empty, fix fields empty.` }];
          historyName = userHistoryName(message);
        }

        let verdict = null;
        let lastErr = null;
        try {
          if (imagePart || codeText) {
            // Session 1: inventory sections, no sequence, no judging.
            status('measuring','Reading every section','Left panel, header, each bento section and element purpose');
            // Parallel pockets, independent only: inventory reads the
            // screen, blind brief must NOT see it, so neither consumes
            // the other's output. Brief needs only a category hint
            // from message/file name; confidence labels carry the
            // uncertainty. Everything after this waits for both.
            const hintText=(message+' '+names).toLowerCase();
            const categoryHint=/sales|revenue|commerce/.test(hintText)?'sales operations dashboard'
              :/finance|bank|payment/.test(hintText)?'finance operations dashboard'
              :/health|clinical|patient/.test(hintText)?'health operations dashboard'
              :/property|housing|rent/.test(hintText)?'property operations dashboard'
              :/compliance|factory|quota|regulation/.test(hintText)?'compliance operations dashboard'
              :'business operations dashboard';
            status('judging','Writing blinded product brief','Staggered pocket with inventory, no UI or copy seen');
            // Both pockets settle together: no orphan brief status
            // lines leaking into the fallback if inventory fails first.
            // Slim inventory input: labels and numbers only, the
            // long judging prompt is not re-sent to the reader.
            const inventoryParts = imagePart
              ? [{ text: `Inventory this ${scopeHint} screen. Labels, values, regions only.` }, imagePart]
              : [{ text: `Inventory this UI code. Labels, values, regions only.\n\nCODE:\n${codeText.slice(0, 40000)}` }];
            // Stage cache: inventory+brief are the expensive reading
            // pockets. Cache them in KV keyed by the same screen hash
            // so an interrupted run reruns synthesis only, not the
            // whole pipeline. 1 day TTL, labelled in thinking.
            const stageCacheKey = cacheKey ? `stage:${cacheKey.slice(6)}` : null;
            // Per-pocket stage cache: inventory and brief cached
            // separately as each succeeds, so one failed pocket
            // never throws away the other (2027-01-02: brief pocket
            // died instantly, inventory result was discarded).
            // Legacy combined entry still read.
            let cachedInv = null, cachedBrief = null;
            if (stageCacheKey && env.EPISODES) {
              try {
                const [legacyRaw, invRaw, briefRaw] = await Promise.all([
                  env.EPISODES.get(stageCacheKey),
                  env.EPISODES.get(`${stageCacheKey}:inv`),
                  env.EPISODES.get(`${stageCacheKey}:brief`)]);
                const legacy = legacyRaw ? JSON.parse(legacyRaw) : null;
                cachedInv = invRaw ? JSON.parse(invRaw) : legacy?.inv || null;
                cachedBrief = briefRaw ? JSON.parse(briefRaw) : legacy?.brief || null;
              } catch { /* rerun pockets */ }
            }
            if (cachedInv || cachedBrief) {
              status('measuring','Reading sections from stage cache',
                `${cachedInv ? 'inventory' : ''}${cachedInv && cachedBrief ? ' and ' : ''}${cachedBrief ? 'brief' : ''} reused, missing pocket reruns`);
            }
            const runPocket = async (name, cached, fn) => {
              if (cached) return { json: cached, model: 'gemini-3.5-flash-lite', cached: true };
              const result = await fn();
              if (stageCacheKey && env.EPISODES) {
                try { await env.EPISODES.put(`${stageCacheKey}:${name}`,
                  JSON.stringify(result.json), { expirationTtl: 24 * 60 * 60 }); }
                catch { /* cache only */ }
              }
              return result;
            };
            const invPocket = runPocket('inv', cachedInv, () =>
                callStage({apiKey,glmKey,providers,keySlots,status,preferModel,stageKind:'inventory',label:'Reading sections',
                  parts:inventoryParts, system:INVENTORY_SHAPE, maxTokens:1800,
                  coerce:coerceInventoryStage}));
            // Interim output: inventory alone is real output, emit
            // the early read the moment it lands, while the brief
            // pocket and synthesis keep running. No decision yet.
            invPocket.then((r) => {
              try { emit({ type: 'interim', interim: buildInterim(
                sanitizeInventory(r.json.inventory),
                { scope: r.json.scope || scopeHint, brand: r.json.brand }) }); }
              catch { /* interim never blocks the check */ }
            }, () => {});
            const [invResult, briefResult] = await Promise.allSettled([
              invPocket,
              // Stagger: brief starts a beat after inventory so the
              // pockets do not hit free quota in the same instant.
              runPocket('brief', cachedBrief, async () => {
                await sleep(POCKET_STAGGER_MS);
                return callStage({apiKey,glmKey,providers,keySlots,status,preferModel,stageKind:'brief',label:'Writing blinded brief',
                  parts:[{text:`Brand: unknown\nIndustry/category: ${categoryHint}\nWrite the blinded product brief.`}],
                  system:BLINDED_BRIEF_SHAPE, maxTokens:700,
                  validate:(j)=>Boolean(j?.user&&j?.job&&j?.confidence)});
              }),
            ]);
            // One pocket failing is not dissection death: inventory
            // alone still synthesises (brief marked low confidence);
            // brief alone still feeds the direct critique fallback.
            let briefFailure = null;
            if (briefResult.status === 'rejected') briefFailure = briefResult.reason;
            if (invResult.status === 'rejected') {
              const err = invResult.reason;
              err.briefJson = briefResult.status === 'fulfilled' ? briefResult.value.json : null;
              err.briefFailure = briefFailure;
              throw err;
            }
            const invStage = invResult.value;
            const inv = invStage.json;
            const inventory = sanitizeInventory(inv.inventory);
            const briefStage = briefResult.status === 'fulfilled'
              ? briefResult.value
              : { json: { user:'', job:'', biggest_interest:'', current_step:'',
                  desired_next_step:'', likely_interactions:[], business_goal:'',
                  confidence:{user:'low',job:'low',biggest_interest:'low',
                    current_step:'low',desired_next_step:'low',business_goal:'low'},
                  questions:['Who is this for and what must they do next?'] },
                  model: null };
            if (briefFailure) {
              status('judging','Blinded brief unavailable, synthesising from inventory',
                checkErrorMessage(briefFailure));
            }
            // Dependent stage: synthesis waits for inventory + brief.
            // Inside it, gaze/score are decided before keep/fix;
            // redesign then waits for keep/fix, rescore for redesign.
            // Classify once from inventory; every later stage
            // (synthesis, repair, rescore, gates) uses this ctx.
            ctx = classifyScreenContext({ scope: inv.scope || scopeHint,
              inventory, isDashboard: Boolean(inv.is_dashboard), isLanding: Boolean(inv.is_landing),
              message, codeText, hasImage: Boolean(imagePart),
              hasCode: Boolean(codeText) });
            rulePacks = selectRulePacks({ ctx, message, codeText, hasImage: Boolean(imagePart) });
            systemInstruction = critiqueSystem(ctx, rulePacks);
            const lowFields=lowConfidenceBriefFields(briefStage.json);
            if(lowFields.length) status('judging','Brief confidence low',`Checked against inventory, not blocking: ${lowFields.join(', ')}`);
            status('judging','Synthesising data and context','After inventory and brief: ideal, predicted gaze, score, then keep and fix');
            const synthSystem = `${systemInstruction}\n${SYNTHESIS_SHAPE}`;
            const synth = await callStage({apiKey,glmKey,providers,keySlots,status,preferModel,stageKind:'synthesis',label:'Synthesising verdict',
              parts:[{text:`User question: ${message}\n${scopeLine}\nDATA inventory: ${JSON.stringify(inventory)}\nIs dashboard: ${Boolean(inv.is_dashboard)}\nCONTEXT blinded brief: ${JSON.stringify(briefStage.json)}\nJudge only submitted ${scopeHint} surface. If not a dashboard, dissection may be null and normal verdict applies.`}],
              system:synthSystem, maxTokens:3000,
              validate:(j)=>Boolean(j?.decision&&j?.focal)});
            verdict = parseVerdict(JSON.stringify(synth.json), scopeHint);
            if (!verdict.inventory || !verdict.inventory.regions?.length) verdict.inventory = inventory;
            else if (inventory?.unread?.length) verdict.inventory.unread = inventory.unread;
            if (verdict.dissection) {
              verdict.dissection.brief = sanitizeDissection({brief:briefStage.json})?.brief || verdict.dissection.brief;
              verdict.dissection.score_standard = {
                rubric:(verdict.dissection.score?.breakdown||[]).map((x)=>x.part),
                model:synth.label || labelForModel(synth.model), model_id:synth.model, rescore_model:'',
                standard:'same rubric parts, same model standard, before/after only'};
            }
            // Low brief confidence never blocks: inventory evidence
            // corrects or confirms the brief deterministically.
            // ESCALATE survives only when genuinely blocking.
            validateVerdictAgainstInventory(verdict, inventory,
              { brand: inv.brand, industry: inv.industry });
            verdict.model = synth.label || labelForModel(synth.model);
            status('preparing','Critique ready', verdict.dissection?`Before score ${verdict.dissection.score.total}/100, same-rubric comparison only`:`Evidence from ${synth.label || labelForModel(synth.model)}`);
          } else {
            const stage = await callStage({apiKey,glmKey,providers,keySlots,status,preferModel,stageKind:'question',label:'Judging the question',
              parts:input, system:systemInstruction, maxTokens:2500,
              validate:(j)=>Boolean(j?.decision&&j?.focal)});
            verdict = parseVerdict(JSON.stringify(stage.json), scopeHint);
            verdict.model = stage.label || labelForModel(stage.model);
          }
          verdict.prompt_version = promptVersion;
          verdict.rule_packs = rulePacks.map((p) => p.id);
          verdict.rule_blocks = promptBlocksForContext(ctx);
        } catch (err) { lastErr = err; console.warn('[OpenUIAgent] dissection failed:', String(err?.status||err).slice(0,160));
          // Critique first fallback: dissection is enrichment, never a
          // gate. One bounded single-call verdict so the user still
          // gets a critique instead of a timeout card.
          if ((imagePart || codeText) && !verdict) {
            try {
              status('judging','Dissection unavailable, judging directly',
                `Critique first, no fake dissection. Dissection failed: ${checkErrorMessage(err)}`);
              const fbParts = err?.briefJson
                ? [{ text: `${input[0].text}\nBlinded brief context: ${JSON.stringify(err.briefJson)}` },
                   ...input.slice(1)]
                : input;
              const fb = await callStage({apiKey,glmKey,providers,keySlots,status,preferModel,stageKind:'critique',label:'Judging the UI',
                parts:fbParts, system:systemInstruction, maxTokens:2500,
                
                validate:(j)=>Boolean(j?.decision&&j?.focal)});
              verdict = validateVerdictAgainstInventory(
                parseVerdict(JSON.stringify(fb.json), scopeHint), null, {});
              verdict.model = fb.label || labelForModel(fb.model);
              verdict.prompt_version = promptVersion;
              verdict.rule_packs = rulePacks.map((p) => p.id);
          verdict.rule_blocks = promptBlocksForContext(ctx);
              lastErr = null;
            } catch (fbErr) { lastErr = fbErr; }
          }
        }
        if (verdict) verdict.viewport = repairViewport(verdict.scope,
          image ? Number(image.width) || 0 : 0, image ? Number(image.height) || 0 : 0);
        const storeCache = async () => {
          if (!cacheKey || !env.EPISODES || !verdict) return;
          if (verdict.decision === 'FAIL' && verdict.repair_status !== 'passed') return;
          try {
            await env.EPISODES.put(cacheKey,
              JSON.stringify({ verdict, historyName, cached_at: new Date().toISOString() }),
              { expirationTtl: CACHE_TTL_SECONDS });
          } catch { /* cache write failure never blocks a verdict */ }
        };
        if (verdict && verdict.decision === 'FAIL') {
          // Critique first: the verdict is usable now, repair is a
          // separate bounded stage that updates the same card.
          // Inventory stays on the verdict so Try repair again can
          // rerun repair only, without re-judging the screen.
          emit({ type: 'critique', historyName,
            verdict: { ...verdict, fix_html: '', repair_status: 'building' } });
          await buildRepair({ apiKey, glmKey, providers, keySlots, verdict, codeText, status, emit, env, preferModel, ctx, promotedLessons });
          await storeCache();
          emit({ type: 'repair', verdict, historyName });
        } else if (verdict) {
          await storeCache();
          emit({ type: 'verdict', verdict, historyName });
        }
        if (!verdict) {
          emit({ type: 'error', message: checkErrorMessage(lastErr) });
        }
        emit({ type: 'done' });
      } catch (err) {
        console.error('[OpenUIAgent] error:', String(err?.message || err).slice(0, 240));
        emit({ type: 'error', message: checkErrorMessage(err) });
        emit({ type: 'done' });
      } finally {
        clearInterval(heartbeat);
        controller.close();
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    },
  });
}
