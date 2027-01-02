// Local mock, no secrets, no network: node tests/api-mock.mjs
import assert from 'node:assert';
import { onRequestPost as chat } from '../functions/api/chat.js';
import {
  onRequestGet as feedbackGet,
  onRequestPost as feedbackPost,
} from '../functions/api/feedback.js';

const base = 'https://open-ui-agent.example.workers.dev';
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

console.log('api mock tests passed');
