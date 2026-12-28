// Optional same-origin host: serves the static runtime + manifest and exposes
// the manifest actions over HTTP JSON so another agent can call the referee.
//   node server.mjs [port]
//   POST /actions/submit_for_review   {brief, artifacts:{dom_css}, token_contract?}
//   POST /actions/submit_url_for_review {url, brief?, token_contract?, include_screenshots?}
//        render-and-measure: headless Chrome, phone+desktop+phone-dark
//   POST /actions/get_findings        {run_id}
//   POST /actions/escalate_to_human   {run_id, decision?}
//   POST /actions/repair_handoff      {findings, loop}  (proposals only)
//   POST /actions/approve_repair      {run_id, approved_patch_ids|approve:"all"|"none"}
//        Human-approval-first is the default: submissions return a verdict +
//        structured report and STOP, nothing changed. approve_repair is the
//        only repair path (approved patches only, then resubmit + new report);
//        with LLM headers the server writer applies them, otherwise the
//        approved patches are handed back for the querier's writer.
//        Auto-repair only under opt-in permission in the submission
//        (auto_repair / permissions.auto_repair, scoped, revocable):
//   POST /actions/grant_auto_repair   {scope?, granted_by?} -> {grant_id,...}
//   POST /actions/revoke_auto_repair  {grant_id}
//   GET  /public-key                  pin this next to the manifest
//   GET  /stats                       what submitted UIs fail most
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReferee } from './referee.mjs';
import { reviewUrl, walkUrlStates } from './render.mjs';
import { createFailureDataset } from './dataset.mjs';
import { createRegressionStore } from './regression.mjs';
import { resolveLlmConfig, createLlmClient } from './llm.mjs';
import { llmWriter } from './writer-llm.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.argv[2] || 8787);
// Persistent, anonymised failure dataset + lightweight regression memory.
// Paths overridable; both are append-only JSONL, no URLs/content/keys stored.
const dataset = createFailureDataset(process.env.REFEREE_DATASET || join(root, 'referee-data/failures.jsonl'));
const regression = createRegressionStore(process.env.REFEREE_REGRESSION || join(root, 'referee-data/regression.jsonl'));
const referee = await createReferee({ recordSink: record => dataset.record(record) });
const TYPES = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.json': 'application/json', '.md': 'text/markdown' };

const server = createServer(async (req, res) => {
  const send = (code, body, type = 'application/json') => {
    res.writeHead(code, { 'content-type': type, 'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type, x-referee-llm-provider, x-referee-llm-key, x-referee-llm-model', 'access-control-allow-methods': 'GET,POST,OPTIONS' });
    res.end(Buffer.isBuffer(body) || typeof body === 'string' ? body : JSON.stringify(body, null, 2));
  };
  if (req.method === 'OPTIONS') return send(204, '');
  const url = new URL(req.url, 'http://localhost');

  if (req.method === 'POST' && url.pathname.startsWith('/actions/')) {
    const action = url.pathname.split('/')[2];
    if (!['submit_for_review', 'submit_with_taste', 'submit_url_for_review', 'get_findings', 'escalate_to_human', 'repair_handoff', 'approve_repair', 'grant_auto_repair', 'revoke_auto_repair'].includes(action)) {
      return send(404, { error: `unknown action ${action}` });
    }
    let body = '';
    for await (const chunk of req) { body += chunk; if (body.length > 2_000_000) return send(413, { error: 'submission too large' }); }
    try {
      const input = JSON.parse(body || '{}');
      if (action === 'submit_url_for_review') {
        if (!input.url) return send(400, { error: 'url required' });
        // walk:true adds the state walker (dark, safe clicks, focus) on top
        // of initial phone/desktop/dark. Findings carry evidence.states.
        if (input.walk) {
          const { chrome, states_walked, ...result } = await walkUrlStates(input.url, input, input.walk_options || {});
          const record = await referee.submit_measured(
            { url: input.url, brief: input.brief, token_contract: input.token_contract, standard: input.standard, walk: true }, result);
          const reg = input.regression_key
            ? await regression.record(record, input.regression_key) : null;
          return send(200, { ...record, chrome, states_walked, ...(reg ? { regression: reg } : {}) });
        }
        const { screenshots, chrome, ...result } = await reviewUrl(input.url, input);
        const record = await referee.submit_measured(
          { url: input.url, brief: input.brief, token_contract: input.token_contract, standard: input.standard }, result);
        const reg = input.regression_key
          ? await regression.record(record, input.regression_key) : null;
        return send(200, { ...record, chrome, ...(reg ? { regression: reg } : {}),
          screenshots: screenshots.map(s => input.include_screenshots ? s
            : { viewport: s.viewport, scheme: s.scheme, width: s.width, height: s.height, pins: s.pins }) });
      }
      const llmWriterFromHeaders = () => {
        const cfg = resolveLlmConfig({
          provider: req.headers['x-referee-llm-provider'] || input.llm_provider,
          apiKey: req.headers['x-referee-llm-key'],
          model: req.headers['x-referee-llm-model'] || input.llm_model,
        });
        return cfg ? llmWriter(createLlmClient(cfg)) : undefined;
      };
      if (action === 'approve_repair') {
        // Explicit human approval of patch IDs (all/some/none). With LLM
        // headers, approved patches only are applied and resubmitted for a
        // new verdict/report; without, they are handed back unchanged.
        const { llm_provider, llm_model, ...clean } = input;
        return send(200, await referee.approve_repair({ ...clean, writer: llmWriterFromHeaders() }));
      }
      if (action === 'submit_for_review') {
        // Default stops at the report. A writer is only used if the
        // submission carries an opt-in auto_repair permission grant.
        const { llm_provider, llm_model, ...clean } = input;
        return send(200, await referee.submit_for_review(clean, { writer: llmWriterFromHeaders() }));
      }
      if (action === 'submit_with_taste') {
        // BYOK: key arrives in a header for this request only, is used in
        // memory, never logged or stored. Env key is the host's fallback.
        const cfg = resolveLlmConfig({
          provider: req.headers['x-referee-llm-provider'] || input.llm_provider,
          apiKey: req.headers['x-referee-llm-key'],
          model: req.headers['x-referee-llm-model'] || input.llm_model,
        });
        const { llm_provider, llm_model, ...clean } = input;
        const client = createLlmClient(cfg);
        return send(200, await referee.submit_with_taste(clean,
          { llm: client, writer: client ? llmWriter(client) : undefined }));
      }
      return send(200, await referee[action](input));
    }
    catch (e) { return send(400, { error: String(e.message || e) }); }
  }
  if (url.pathname === '/public-key') return send(200, referee.public_key_jwk);
  if (url.pathname === '/stats') return send(200, { session: referee.stats(), dataset: await dataset.stats() });
  if (url.pathname === '/dataset/export') {
    const format = url.searchParams.get('format') || 'json';
    return send(200, await dataset.export(format), format === 'csv' ? 'text/csv' : 'application/json');
  }
  if (url.pathname === '/standard') return send(200, await readFile(join(root, 'standard.json'), 'utf8'));

  const path = normalize(join(root, url.pathname === '/' ? 'index.html' : url.pathname));
  if (!path.startsWith(root)) return send(403, { error: 'forbidden' });
  try { send(200, await readFile(path), TYPES[extname(path)] || 'application/octet-stream'); }
  catch { send(404, { error: 'not found' }); }
});

server.listen(port, () => console.log(`referee at http://localhost:${port}  (manifest: /agent-manifest.json)`));
