// Local mock, no secrets, no network: node tests/api-mock.mjs
import assert from 'node:assert';
import { onRequestPost as chat } from '../functions/api/chat.js';
import {
  onRequestGet as feedbackGet,
  onRequestPost as feedbackPost,
} from '../functions/api/feedback.js';

const base = 'https://open-ui-agent.pages.dev';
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

console.log('api mock tests passed');
