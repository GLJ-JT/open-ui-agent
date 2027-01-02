// Server jobs: a check runs in the background, the browser polls.
//
// Why: a check used to live inside the browser request, so leaving
// the browser killed it. Now POST /api/jobs stores the payload in
// KV, returns a job id immediately, and the Worker runs the same
// /api/chat pipeline under ctx.waitUntil, appending every NDJSON
// event to the job record. GET /api/jobs/:id returns the events so
// far; the browser renders them incrementally and can leave and
// reconnect by job id (stored in localStorage).
//
// Honest limits, stated plainly:
// - waitUntil background time is platform-limited. A very long run
//   may still be cut by Cloudflare; the job record then stays
//   'running' with a stale heartbeat and polling reports it as
//   interrupted instead of pretending. Result cache makes a rerun
//   of the same screen instant when a previous run completed.
// - KV is eventually consistent and same-key writes are throttled,
//   so event appends are batched at most every 2s. Polling may lag
//   a few seconds behind the live stream. That is fine for a
//   thinking timeline, wrong for anything real-time critical.
// - The payload (including the uploaded image) sits in KV only
//   while the job runs, TTL 1 hour, deleted on completion. Job ids
//   are random UUIDs; knowing the id is the only credential, same
//   as the delete token pattern used for shared episodes.

import { onRequestPost as chatPost } from '../functions/api/chat.js';

export const JOB_TTL_SECONDS = 60 * 60;
export const JOB_STALE_MS = 180 * 1000;
export const JOB_HEARTBEAT_MS = 10 * 1000;
const FLUSH_MS = 2000;

const jobKey = (id) => `job:${id}`;
const payloadKey = (id) => `jobpayload:${id}`;

function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export function publicJob(record, now = Date.now()) {
  if (!record) return null;
  const stale = record.status === 'running'
    && now - (record.updated_at || 0) > JOB_STALE_MS;
  return {
    id: record.id,
    status: stale ? 'interrupted' : record.status,
    events: record.events || [],
    created_at: record.created_at,
    updated_at: record.updated_at,
    ...(stale ? { note: 'Background run stopped reporting. Platform limit may have cut it. Rerun the check; a completed same-screen result returns from cache.' } : {}),
  };
}

async function runJob(env, id, origin, byok = null) {
  const rawPayload = await env.EPISODES.get(payloadKey(id));
  if (!rawPayload) return;
  const record = JSON.parse(await env.EPISODES.get(jobKey(id)) || 'null')
    || { id, status: 'running', events: [], created_at: Date.now() };
  record.status = 'running';
  record.updated_at = Date.now();
  let lastFlush = 0;
  let dirty = false;
  // Heartbeat independent of events: a long model call emits no
  // status for minutes, and updated_at only moved on event flush,
  // so a live run looked interrupted at 90s (2027-01-02, 96s).
  // Ping events from chat are also ignored below. Flush the
  // heartbeat every 10s so stale means actually stopped.
  const heartbeat = setInterval(() => { dirty = true; flush(true); }, JOB_HEARTBEAT_MS);
  const flush = async (force = false) => {
    if (!dirty && !force) return;
    if (!force && Date.now() - lastFlush < FLUSH_MS) return;
    lastFlush = Date.now(); dirty = false;
    record.updated_at = Date.now();
    try {
      await env.EPISODES.put(jobKey(id), JSON.stringify(record),
        { expirationTtl: JOB_TTL_SECONDS });
    } catch { /* next flush retries */ }
  };
  try {
    // BYOK key rejoins the payload in memory only. It was stripped
    // before the payload was written to KV, so it is never stored.
    const innerBody = byok
      ? JSON.stringify({ ...JSON.parse(rawPayload), byok })
      : rawPayload;
    const request = new Request(`${origin}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', origin },
      body: innerBody,
    });
    const res = await chatPost({ request, env });
    if (!res.ok || !res.body) {
      let detail = '';
      try { detail = (await res.json()).error || ''; } catch { /* plain */ }
      record.events.push({ type: 'error',
        message: detail || `Check returned ${res.status}. Nothing was analysed.` });
      record.status = 'error';
    } else {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        // Cancellation: DELETE marks the record; stop reading.
        const current = await env.EPISODES.get(jobKey(id)).catch(() => null);
        if (current && JSON.parse(current).status === 'cancelled') {
          try { await reader.cancel(); } catch { /* already closed */ }
          record.status = 'cancelled';
          break;
        }
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line) continue;
          try {
            const ev = JSON.parse(line);
            if (ev.type !== 'ping') { record.events.push(ev); dirty = true; }
          } catch { /* partial line, ignore */ }
        }
        await flush();
      }
      if (record.status === 'running') record.status = 'done';
    }
  } catch (err) {
    record.events.push({ type: 'error',
      message: `Background check failed: ${String(err?.message || err).slice(0, 200)}. Nothing was faked. Try again.` });
    record.status = 'error';
    console.error('[OpenUIAgent] job failed:', String(err?.message || err).slice(0, 200));
  } finally {
    clearInterval(heartbeat);
    dirty = true;
    await flush(true);
    try { await env.EPISODES.delete(payloadKey(id)); } catch { /* TTL cleans up */ }
  }
}

export async function createJob({ request, env, ctx }) {
  const origin = new URL(request.url).origin;
  const originHeader = request.headers.get('origin');
  if (originHeader) {
    let host = '';
    try { host = new URL(originHeader).host; } catch { /* mismatch */ }
    if (host !== new URL(request.url).host) {
      return json(403, { error: 'Cross-origin requests are not allowed.' });
    }
  }
  if (!env.EPISODES) return json(503, { error: 'storage_not_configured' });
  const rawBody = await request.text();
  if (rawBody.length > 6_500_000) {
    return json(413, { error: 'Attachment too large. Images up to 4MB, code up to 200KB.' });
  }
  let parsedBody;
  try { parsedBody = JSON.parse(rawBody); } catch { return json(400, { error: 'Please send a valid message.' }); }
  // BYOK: strip the visitor key before anything is stored. The key
  // travels to runJob in this isolate's memory only and dies with it.
  const byok = parsedBody && typeof parsedBody === 'object' ? parsedBody.byok : null;
  const storedBody = byok
    ? JSON.stringify({ ...parsedBody, byok: undefined })
    : rawBody;
  const id = crypto.randomUUID();
  const now = Date.now();
  await env.EPISODES.put(payloadKey(id), storedBody, { expirationTtl: JOB_TTL_SECONDS });
  await env.EPISODES.put(jobKey(id), JSON.stringify({
    id, status: 'running', events: [], created_at: now, updated_at: now,
  }), { expirationTtl: JOB_TTL_SECONDS });
  const run = runJob(env, id, origin, byok || null);
  if (ctx?.waitUntil) ctx.waitUntil(run);
  else run.catch(() => {});
  return json(202, { id, status: 'running' });
}

export async function getJob({ env, id }) {
  if (!env.EPISODES) return json(503, { error: 'storage_not_configured' });
  if (!/^[0-9a-f-]{36}$/i.test(id || '')) return json(404, { error: 'Unknown job.' });
  const raw = await env.EPISODES.get(jobKey(id));
  if (!raw) return json(404, { error: 'Unknown job.' });
  return json(200, publicJob(JSON.parse(raw)));
}

export async function deleteJob({ env, id }) {
  if (!env.EPISODES) return json(503, { error: 'storage_not_configured' });
  if (!/^[0-9a-f-]{36}$/i.test(id || '')) return json(404, { error: 'Unknown job.' });
  const raw = await env.EPISODES.get(jobKey(id));
  if (!raw) return json(404, { error: 'Unknown job.' });
  const record = JSON.parse(raw);
  record.status = 'cancelled';
  record.updated_at = Date.now();
  await env.EPISODES.put(jobKey(id), JSON.stringify(record),
    { expirationTtl: JOB_TTL_SECONDS });
  try { await env.EPISODES.delete(payloadKey(id)); } catch { /* TTL */ }
  return json(200, { id, status: 'cancelled' });
}
