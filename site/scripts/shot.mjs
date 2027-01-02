#!/usr/bin/env node
// Verified screenshot: fails instead of silently falling back when
// Plus Jakarta Sans is not actually loaded. Root cause of past
// fallback screenshots: (1) standalone HTML used a system stack with
// no @font-face at all, (2) the site loaded Jakarta remotely from
// joetao.me with font-display:swap and screenshots were taken with
// no document.fonts wait, so headless rendered the fallback sans.
// Fix: embed/self-host the font in the page, then this tool waits
// for document.fonts and verifies loaded FontFace status + computed
// family before capturing. No verification, no screenshot.
// Usage: node shot.mjs <input.html|url> <output.png> [width] [height]
import {spawn} from 'node:child_process';
import {writeFileSync, existsSync, rmSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const [input, output, wArg, hArg] = process.argv.slice(2);
if (!input || !output) { console.error('usage: shot.mjs <input> <output.png> [w] [h]'); process.exit(64); }
const width = Number(wArg || 1440), height = Number(hArg || 900);
const url = /^https?:/.test(input) ? input : pathToFileURL(resolve(input)).href;
const chromeCandidates = [process.env.CHROME,
  resolve(import.meta.dirname, 'browsers/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell'),
  resolve(process.env.HOME || '', 'workspace/tools/screenshot/browsers/chromium_headless_shell-1260/chrome-headless-shell-linux64/chrome-headless-shell')].filter(Boolean);
const chrome = chromeCandidates.find(p => existsSync(p)) || chromeCandidates[0];
if (!existsSync(chrome)) { console.error('chrome-headless-shell not found:', chrome); process.exit(66); }
const port = 9300 + Math.floor(Math.random() * 500);
const proc = spawn(chrome, ['--headless', '--disable-gpu', '--no-sandbox',
  `--remote-debugging-port=${port}`, `--window-size=${width},${height}`, 'about:blank'],
  {stdio: 'ignore'});
const sleep = ms => new Promise(r => setTimeout(r, ms));
try {
  let wsUrl;
  for (let i = 0; i < 50 && !wsUrl; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      wsUrl = list[0]?.webSocketDebuggerUrl;
    } catch { await sleep(200); }
  }
  if (!wsUrl) throw new Error('CDP endpoint never came up');
  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let id = 0; const pending = new Map(); const events = [];
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    else events.push(m);
  };
  const send = (method, params = {}) => new Promise(res => {
    const mid = ++id; pending.set(mid, res);
    ws.send(JSON.stringify({id: mid, method, params}));
  });
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride',
    {width, height, deviceScaleFactor: 1, mobile: width < 640});
  await send('Page.navigate', {url});
  for (let i = 0; i < 100; i++) {
    if (events.some(e => e.method === 'Page.loadEventFired')) break;
    await sleep(100);
  }
  const evalJs = async expression => {
    const r = await send('Runtime.evaluate',
      {expression, awaitPromise: true, returnByValue: true});
    if (r.result?.exceptionDetails)
      throw new Error('evaluate failed: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 400));
    return r.result?.result?.value;
  };
  const report = await evalJs(`(async () => {
    const weights = [400, 500, 600, 700];
    const loaded = {};
    for (const w of weights) {
      try { const f = await document.fonts.load(w + ' 16px "Plus Jakarta Sans"'); loaded[w] = f.length; }
      catch (e) { loaded[w] = 'error'; }
    }
    await document.fonts.ready;
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const faces = [...document.fonts].map(f => ({family: f.family, weight: f.weight, status: f.status}));
    return {
      check: document.fonts.check('16px "Plus Jakarta Sans"'),
      check600: document.fonts.check('600 16px "Plus Jakarta Sans"'),
      loaded, faces,
      bodyFamily: getComputedStyle(document.body).fontFamily,
    };
  })()`);
  const jakartaLoaded = report.faces.some(f =>
    /Plus Jakarta Sans/i.test(f.family) && f.status === 'loaded');
  const bodyUses = /Plus Jakarta Sans/i.test(report.bodyFamily);
  console.log('font report:', JSON.stringify(report));
  if (!jakartaLoaded || !bodyUses || !report.check) {
    console.error('FAIL: Plus Jakarta Sans not loaded/used; refusing fallback screenshot.');
    console.error('Embed @font-face (data URI or self-hosted woff2) and set font-family first.');
    process.exitCode = 2;
  } else {
    const shot = await send('Page.captureScreenshot', {format: 'png', fromSurface: true});
    writeFileSync(output, Buffer.from(shot.result.data, 'base64'));
    console.log('OK Jakarta verified, wrote', output, `${width}x${height}`);
  }
  ws.close();
} finally {
  proc.kill('SIGKILL');
}
