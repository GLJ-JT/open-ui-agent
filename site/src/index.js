// Open UI Agent, one clean Cloudflare Worker.
// Static assets (public/), API routes and the daily learning cron all
// live in this single Worker. No Pages project, no wrapper deploy.
//
//   GET  /                      chat app (static asset)
//   GET  /admin/                learning admin (static asset, noindex)
//   POST /api/chat              NDJSON status, critique, repair stream
//   POST /api/jobs              start background check, returns job id
//   GET  /api/jobs/:id          poll job events, reconnect by id
//   DELETE /api/jobs/:id        cancel a running job
//   /api/feedback               episodes, summary, admin actions
//   POST /api/learning/run      admin only, manual reflection+eval run
//   scheduled 03:10 UTC daily   reflection, then eval, sequential
//
// Secrets (dashboard or wrangler secret put, never in repo):
//   OPEN_UI_AGENT       Gemini API key, free models only, paid blocked
//   OPEN_UI_AGENT_GLM   optional, free GLM Flash fallback (z.ai)
//   LEARNING_ADMIN_KEY  long password Joe chooses
// KV binding EPISODES holds shared episodes and candidate lessons.

import { onRequestPost as chatPost } from '../functions/api/chat.js';
import {
  onRequestGet as feedbackGet,
  onRequestPost as feedbackPost,
  onRequestDelete as feedbackDelete,
} from '../functions/api/feedback.js';
import { runLearning } from './learning.js';
import { createJob, getJob, deleteJob } from './jobs.js';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};
function corsJson(status, payload) {
  return new Response(JSON.stringify(payload), {
    status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS },
  });
}
// Peer-agent action: submit_for_review. Wraps the chat pipeline and
// returns the final verdict as plain JSON, callable cross-origin.
// Read-only: repair still needs human approval in the chat UI.
async function submitForReview(request, env) {
  let body = {};
  try { body = await request.json(); } catch { return corsJson(400, { error: 'JSON body required.' }); }
  const attachments = [];
  if (body.image_data_url) attachments.push({ kind: 'image', mime: String(body.image_data_url).match(/^data:([^;]+)/)?.[1] || 'image/png', data_url: body.image_data_url, name: 'peer-image' });
  if (body.html) attachments.push({ kind: 'code', name: 'peer.html', text: String(body.html).slice(0, 200000) });
  const inner = new Request(new URL('/api/chat', request.url), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    // Optional BYOK for peer agents: forwarded per request, never stored or logged.
    body: JSON.stringify({ message: String(body.message || 'Check this UI').slice(0, 2000), attachments,
      ...(body.model ? { model: String(body.model).slice(0, 64) } : {}),
      ...(body.byok ? { byok: body.byok } : {}) }),
  });
  const stream = await chatPost({ request: inner, env });
  const text = await stream.text();
  let verdict = null, error = null;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try { const ev = JSON.parse(line); if (ev.verdict) verdict = ev.verdict; if (ev.type === 'error') error = ev.message; } catch {}
  }
  if (!verdict) return corsJson(503, { error: error || 'No verdict produced. Providers may be busy; retry.' });
  return corsJson(200, { decision: verdict.decision || null, verdict });
}

function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

async function handleApi(request, env, url, ctx) {
  if (url.pathname.startsWith('/api/actions/')) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (url.pathname === '/api/actions/submit_for_review') {
      if (request.method !== 'POST') return corsJson(405, { error: 'POST only.' });
      return submitForReview(request, env);
    }
    if (url.pathname === '/api/actions/get_standard') {
      return corsJson(200, { standard: 'Joe Tao UI standard', version: '1.9.0',
        summary: 'One focal point, one primary action, flat surfaces, honest data, mobile type floor, grid and gap discipline.' });
    }
    return corsJson(404, { error: 'Unknown action.' });
  }
  if (url.pathname === '/api/chat') {
    if (request.method !== 'POST') return json(405, { error: 'POST only.' });
    return chatPost({ request, env });
  }
  if (url.pathname === '/api/jobs') {
    if (request.method !== 'POST') return json(405, { error: 'POST only.' });
    return createJob({ request, env, ctx });
  }
  const jobMatch = url.pathname.match(/^\/api\/jobs\/([0-9a-f-]{36})$/i);
  if (jobMatch) {
    if (request.method === 'GET') return getJob({ env, id: jobMatch[1] });
    if (request.method === 'DELETE') return deleteJob({ env, id: jobMatch[1] });
    return json(405, { error: 'GET or DELETE only.' });
  }
  if (url.pathname === '/api/feedback') {
    if (request.method === 'GET') return feedbackGet({ request, env });
    if (request.method === 'POST') return feedbackPost({ request, env });
    if (request.method === 'DELETE') return feedbackDelete({ request, env });
    return json(405, { error: 'GET, POST or DELETE only.' });
  }
  if (url.pathname === '/api/learning/run') {
    if (request.method !== 'POST') return json(405, { error: 'POST only.' });
    const key = String(env.LEARNING_ADMIN_KEY || '');
    if (!key || request.headers.get('x-admin-key') !== key) {
      return json(403, { error: 'Admin key required.' });
    }
    const result = await runLearning(env);
    return json(result.ok ? 200 : 503, result);
  }
  return json(404, { error: 'Unknown API route.' });
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return handleApi(request, env, url, ctx);
    // Everything else is a static asset: /, /admin/, fonts, headers file.
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return json(404, { error: 'Static assets binding not configured.' });
  },

  // Daily 03:10 UTC: reflection proposes one candidate rule, eval runs
  // immediately after in the same run. Never self-promotes; Joe approves
  // or discards in /admin/.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runLearning(env).then(
      (r) => console.log('[learning]', JSON.stringify({ ran: r.ran, reason: r.reason })),
      (err) => console.error('[learning]', String(err?.message || err))));
  },
};
