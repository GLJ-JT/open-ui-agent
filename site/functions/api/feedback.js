// Open UI Agent learning endpoint. Consent-based episode storage.
//   POST   /api/feedback          share one episode (consent in UI)
//   DELETE /api/feedback          {id, token} delete a shared episode
//   GET    /api/feedback          public summary: counts + candidates only
//   GET    /api/feedback?view=export   admin only, eval dataset JSON
//   POST   /api/feedback?action=promote admin only, human promotion
//   POST   /api/feedback?action=approve admin only, approve candidate
//   POST   /api/feedback?action=discard admin only, discard candidate
//   GET    /api/feedback?view=admin   admin only, candidates + eval
//
// Storage: Cloudflare KV binding EPISODES (see wrangler.toml). Until the
// namespace is created and bound, POST returns 503 storage_not_configured
// and the browser keeps the episode in a local retry queue. Nothing is
// silently dropped and nothing is faked.
//
// Privacy: episodes are anonymous (random id, no account, no IP stored).
// The delete token is returned once to the sharer; only its SHA-256 hash
// is stored. Public summary never includes episode content or screens.

import {
  PROMPT_VERSION,
  sanitizeEpisode,
  episodeMetadata,
  clusterCodes,
  candidateLessons,
  evalExport,
} from '../_lib/learning.mjs';

const MAX_BODY_BYTES = 900_000; // downscaled image + repair + capped code
const RATE_WINDOW_MS = 60 * 1000;
const RATE_MAX_REQUESTS = 20;
const rateBuckets = new Map();

function json(status, payload) {
  return new Response(JSON.stringify(payload), {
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

function sameOrigin(request) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try {
    return new URL(origin).host === new URL(request.url).host;
  } catch {
    return false;
  }
}

const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return hex(new Uint8Array(digest));
}

function randomToken(bytes = 24) {
  return hex(crypto.getRandomValues(new Uint8Array(bytes)));
}

async function listSummaries(kv) {
  const summaries = [];
  let cursor;
  do {
    const page = await kv.list({ prefix: 'episode:', cursor, limit: 1000 });
    for (const key of page.keys) {
      summaries.push({ id: key.name.slice('episode:'.length), ...(key.metadata || {}) });
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor && summaries.length < 5000);
  return summaries;
}

async function readPromoted(kv) {
  try {
    const raw = await kv.get('lessons:promoted');
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function adminOk(request, env) {
  const key = String(env.LEARNING_ADMIN_KEY || '');
  if (!key) return false;
  return request.headers.get('x-admin-key') === key;
}

export async function onRequestPost({ request, env }) {
  if (!sameOrigin(request)) return json(403, { error: 'Cross-origin requests are not allowed.' });
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  if (isRateLimited(ip)) return json(429, { error: 'Too many shares sent quickly. Wait a moment.' });

  const url = new URL(request.url);
  const kv = env.EPISODES;

  // Admin approve or discard a reflection candidate. Approve is the
  // human decision that puts a rule live; discard removes the candidate.
  // The cron worker only proposes and examines, it never promotes.
  if (['approve', 'discard'].includes(url.searchParams.get('action'))) {
    if (!kv) return json(503, { error: 'storage_not_configured' });
    if (!adminOk(request, env)) return json(403, { error: 'Admin key required.' });
    let body;
    try { body = JSON.parse(await request.text()); } catch { return json(400, { error: 'Send JSON.' }); }
    const code = String(body?.code || '');
    const rawC = await kv.get('lessons:candidates');
    const candidates = rawC ? JSON.parse(rawC) : [];
    const candidate = candidates.find((c) => c.code === code);
    if (!candidate) return json(404, { error: 'Candidate not found. It may already be decided.' });
    const rest = candidates.filter((c) => c.code !== code);
    await kv.put('lessons:candidates', JSON.stringify(rest));
    if (url.searchParams.get('action') === 'discard') {
      return json(200, { ok: true, discarded: code, candidate_lessons: rest });
    }
    const promoted = await readPromoted(kv);
    const next = [
      ...promoted.filter((l) => l.code !== code),
      { code, lesson_text: String(candidate.lesson_text || '').slice(0, 200),
        promoted: true, promoted_at: new Date().toISOString(),
        eval_score: candidate.eval?.score ?? null },
    ].slice(-10);
    await kv.put('lessons:promoted', JSON.stringify(next));
    return json(200, { ok: true, approved: code, promoted_lessons: next, candidate_lessons: rest });
  }

  // Human promotion only. Admin key is a Worker secret Joe sets; without
  // it this action is disabled. A candidate never promotes itself.
  if (url.searchParams.get('action') === 'promote') {
    if (!kv) return json(503, { error: 'storage_not_configured' });
    if (!adminOk(request, env)) return json(403, { error: 'Admin key required.' });
    let body;
    try { body = JSON.parse(await request.text()); } catch { return json(400, { error: 'Send JSON.' }); }
    const code = String(body?.code || '');
    const lessonText = String(body?.lesson_text || '').slice(0, 200).trim();
    if (!code || !lessonText) return json(400, { error: 'Send code and lesson_text.' });
    const promoted = await readPromoted(kv);
    const next = [
      ...promoted.filter((l) => l.code !== code),
      { code, lesson_text: lessonText, promoted: true, promoted_at: new Date().toISOString() },
    ].slice(-10);
    await kv.put('lessons:promoted', JSON.stringify(next));
    return json(200, { ok: true, promoted_lessons: next, prompt_version: PROMPT_VERSION });
  }

  const raw = await request.text();
  if (raw.length > MAX_BODY_BYTES) {
    return json(413, { error: 'Shared case too large. The screen image is downscaled before sharing.' });
  }
  let body;
  try { body = JSON.parse(raw); } catch { return json(400, { error: 'Send a JSON episode.' }); }

  const { episode, error } = sanitizeEpisode(body);
  if (error) return json(400, { error });

  if (!kv) {
    // Honest state: endpoint live, durable storage not bound yet. The
    // browser keeps the episode queued and retries; the user is told.
    return json(503, {
      error: 'storage_not_configured',
      message: 'Shared storage is not switched on yet. Your case stays queued on this device and will send when it is.',
    });
  }

  const id = 'ep-' + randomToken(9);
  const token = randomToken(24);
  const record = { id, ...episode, delete_token_hash: await sha256Hex(token) };
  await kv.put(`episode:${id}`, JSON.stringify(record), { metadata: episodeMetadata(episode) });

  const summaries = await listSummaries(kv);
  const clusters = clusterCodes(summaries);
  const promoted = await readPromoted(kv);
  return json(201, {
    ok: true,
    id,
    delete_token: token,
    clusters,
    candidate_lessons: candidateLessons(clusters, promoted.map((l) => l.code)),
  });
}

export async function onRequestDelete({ request, env }) {
  if (!sameOrigin(request)) return json(403, { error: 'Cross-origin requests are not allowed.' });
  const kv = env.EPISODES;
  if (!kv) return json(503, { error: 'storage_not_configured' });
  let body;
  try { body = JSON.parse(await request.text()); } catch { return json(400, { error: 'Send JSON.' }); }
  const id = String(body?.id || '');
  const token = String(body?.token || '');
  if (!/^ep-[0-9a-f]+$/.test(id) || !token) return json(400, { error: 'Send id and token.' });
  const raw = await kv.get(`episode:${id}`);
  if (!raw) return json(404, { error: 'Episode not found. It may already be deleted.' });
  const record = JSON.parse(raw);
  if (record.delete_token_hash !== (await sha256Hex(token))) {
    return json(403, { error: 'Delete token does not match this episode.' });
  }
  await kv.delete(`episode:${id}`);
  return json(200, { ok: true, deleted: id });
}

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const kv = env.EPISODES;
  const view = url.searchParams.get('view') || 'summary';

  if (!kv) {
    return json(200, {
      storage: 'not_configured',
      prompt_version: PROMPT_VERSION,
      clusters: clusterCodes([]),
      candidate_lessons: [],
      promoted_lessons: [],
      message: 'Shared storage is not switched on yet. Lessons on this device still count locally.',
    });
  }

  const summaries = await listSummaries(kv);
  const clusters = clusterCodes(summaries);
  const promoted = await readPromoted(kv);
  const candidates = candidateLessons(clusters, promoted.map((l) => l.code));

  if (view === 'admin') {
    if (!adminOk(request, env)) return json(403, { error: 'Admin key required.' });
    const rawC = await kv.get('lessons:candidates');
    const rawE = await kv.get('eval:latest');
    return json(200, {
      storage: 'kv', prompt_version: PROMPT_VERSION, clusters,
      candidate_lessons: rawC ? JSON.parse(rawC) : candidates,
      eval_latest: rawE ? JSON.parse(rawE) : null,
      promoted_lessons: promoted,
    });
  }

  if (view === 'export') {
    if (!adminOk(request, env)) {
      return json(403, { error: 'Eval export needs the admin key. Public summary has counts only.' });
    }
    const episodes = [];
    for (const s of summaries.slice(0, 500)) {
      const raw = await kv.get(`episode:${s.id}`);
      if (raw) {
        const { delete_token_hash, ...ep } = JSON.parse(raw);
        episodes.push(ep);
      }
    }
    return json(200, evalExport(episodes, clusters, candidates, promoted));
  }

  // Public summary: counts and candidates only, never screens or text.
  return json(200, {
    storage: 'kv',
    prompt_version: PROMPT_VERSION,
    clusters,
    candidate_lessons: candidates,
    promoted_lessons: promoted.map(({ code, lesson_text, promoted_at }) =>
      ({ code, lesson_text, promoted_at })),
  });
}
