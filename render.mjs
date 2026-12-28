// Render-and-measure driver: headless Chrome via raw CDP (DevTools protocol
// over Node's built-in WebSocket). No puppeteer/playwright dependency — any
// Chrome/Chromium binary works. Set REFEREE_CHROME=/path/to/chrome to pin one;
// otherwise common locations are searched and each candidate is tried.
//
// Renders the URL at phone (390) and desktop (1440), plus phone with
// prefers-color-scheme: dark, extracts computed styles + bounding boxes from
// the live DOM, screenshots each pass, and pins findings onto an annotated
// screenshot. Framework-agnostic: it never sees source, only rendered output.

import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { glob } from 'node:fs/promises';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';
import { checkRendered } from './rendered.mjs';

export async function findChrome() {
  const candidates = [];
  if (process.env.REFEREE_CHROME) candidates.push(process.env.REFEREE_CHROME);
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  candidates.push(
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  );
  for (const pattern of [
    join(homedir(), '.cache/ms-playwright/*/chrome-linux/chrome'),
    join(homedir(), '.cache/ms-playwright/*/chrome-headless-shell-linux64/chrome-headless-shell'),
    join(homedir(), '.cache/puppeteer/chrome/*/chrome-linux64/chrome'),
    join(homedir(), '.cache/puppeteer/chrome-headless-shell/*/chrome-headless-shell-linux64/chrome-headless-shell'),
    join(homedir(), 'workspace/**/chrome-headless-shell-linux64/chrome-headless-shell'),
  ]) {
    try { for await (const p of glob(pattern)) candidates.push(p); } catch { /* no match */ }
  }
  return [...new Set(candidates)].filter(p => existsSync(p));
}

// ---- minimal CDP client (flatten session mode) ----
class Cdp {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.listeners = new Map();
    ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) || []) fn(msg.params, msg.sessionId);
      }
    };
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  waitFor(method, sessionId, timeoutMs) {
    return new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      this.on(method, (_p, sid) => {
        if (!sessionId || sid === sessionId) { clearTimeout(timer); resolve(true); }
      });
    });
  }
}

async function launchChrome(exe) {
  const profile = mkdtempSync(join(tmpdir(), 'referee-chrome-'));
  const proxy = process.env.REFEREE_PROXY || process.env.https_proxy || process.env.HTTPS_PROXY;
  const proc = spawn(exe, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage',
    '--hide-scrollbars', '--mute-audio', '--remote-debugging-port=0',
    ...(proxy ? [`--proxy-server=${proxy}`, '--proxy-bypass-list=localhost;127.0.0.1'] : []),
    `--user-data-dir=${profile}`, 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error(`chrome did not start (${exe})`)), 20000);
    proc.stderr.on('data', d => {
      buf += d;
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
    proc.on('exit', code => { clearTimeout(timer); reject(new Error(`chrome exited ${code} (${exe})`)); });
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  return { proc, profile, cdp: new Cdp(ws), exe };
}

// Runs inside the page. Self-contained: no closure over Node values.
const EXTRACT = `(() => {
  const els = [...document.querySelectorAll('body, body *')];
  const mediaRects = [...document.querySelectorAll('img, video, canvas, picture')]
    .map(m => m.getBoundingClientRect()).filter(r => r.width > 40 && r.height > 40);
  // opaque surfaces (sliding pills have pointer-events:none, so they never
  // appear in elementsFromPoint — find them geometrically instead)
  const surfaces = [];
  for (const n of els) {
    const s = getComputedStyle(n);
    const bgc = s.backgroundColor;
    const alphaPart = bgc.startsWith('rgba') ? Number(bgc.slice(bgc.lastIndexOf(',') + 1, -1)) : 1;
    if (alphaPart >= 1) {
      if (s.backgroundColor !== 'rgba(0, 0, 0, 0)') {
        const r = n.getBoundingClientRect();
        if (r.width > 8 && r.height > 8) surfaces.push({ el: n, r, bg: s.backgroundColor });
      }
    }
  }
  const idxOf = new Map(els.map((e, i) => [e, i]));
  const labelFors = new Set([...document.querySelectorAll('label[for]')].map(l => l.getAttribute('for')));
  const out = [];
  const composite = (fg, bg) => {
    const m = fg.match(/rgba?\\(([^)]+)\\)/); if (!m) return bg;
    const p = m[1].split(',').map(Number); const a = p.length > 3 ? p[3] : 1;
    if (a >= 1) return 'rgb(' + p[0] + ',' + p[1] + ',' + p[2] + ')';
    const b = bg.match(/rgba?\\(([^)]+)\\)/)[1].split(',').map(Number);
    return 'rgb(' + [0,1,2].map(i => Math.round(p[i] * a + b[i] * (1 - a))).join(',') + ')';
  };
  const alpha = c => { const m = (c || '').match(/rgba\\(([^)]+)\\)/); return m ? Number(m[1].split(',')[3]) : 1; };
  for (const el of els) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    const directText = [...el.childNodes].filter(n => n.nodeType === 3)
      .map(n => n.textContent).join(' ').replace(/\\s+/g, ' ').trim();
    // effective background: composite ancestor backgrounds; flag images/gradients
    let bg = 'rgb(255,255,255)', bgUncertain = false, stackBg = null, node = el;
    const layers = [];
    while (node && node !== document.documentElement) {
      const s = getComputedStyle(node);
      if (s.backgroundImage && s.backgroundImage !== 'none') bgUncertain = true;
      if (alpha(s.backgroundColor) > 0) layers.push(s.backgroundColor);
      if (alpha(s.backgroundColor) >= 1) break;
      // pill/disc backgrounds often live on ::before/::after
      let pseudoOpaque = false;
      for (const pseudo of ['::before', '::after']) {
        const ps = getComputedStyle(node, pseudo);
        if (ps.content !== 'none' && alpha(ps.backgroundColor) > 0) {
          layers.push(ps.backgroundColor);
          if (alpha(ps.backgroundColor) >= 1) pseudoOpaque = true;
        }
      }
      if (pseudoOpaque) break;
      node = node.parentElement;
    }
    for (const layer of layers.reverse()) bg = composite(layer, bg);
    if (layers.length && alpha(layers[layers.length - 1]) >= 1 && !bgUncertain) bgUncertain = false;
    // Text over imagery/gradients (card covers, heroes): ancestors say
    // "white page" but pixels say otherwise. Inspect the paint stack at the
    // element centre; anything image-like below it makes contrast unmeasurable
    // from DOM alone, and a coloured surface below becomes the real bg.
    if (directText && r.width > 0 && r.height > 0) {
      // text box intersecting a media box (even below the fold) = over imagery
      for (const mr of mediaRects) {
        const ox = Math.min(r.x + r.width, mr.x + mr.width) - Math.max(r.x, mr.x);
        const oy = Math.min(r.y + r.height, mr.y + mr.height) - Math.max(r.y, mr.y);
        if (ox > r.width * 0.5 && oy > r.height * 0.5) { bgUncertain = true; break; }
      }
      const ccx = r.x + r.width / 2, ccy = r.y + r.height / 2;
      let bestSurface = null;
      for (const s of surfaces) {
        if (s.el === el || s.el.contains(el) || el.contains(s.el)) continue;
        if (ccx >= s.r.x && ccx <= s.r.x + s.r.width && ccy >= s.r.y && ccy <= s.r.y + s.r.height) {
          const area = s.r.width * s.r.height;
          if (!bestSurface || area < bestSurface.area) bestSurface = { area, bg: s.bg };
        }
      }
      if (bestSurface) stackBg = bestSurface.bg;
      const cx = Math.min(innerWidth - 1, Math.max(0, r.x + r.width / 2));
      const cy = Math.min(innerHeight - 1, Math.max(0, r.y + r.height / 2));
      if (r.y < innerHeight && r.y + r.height > 0) {
        const stack = document.elementsFromPoint(cx, cy);
        const selfAt = stack.indexOf(el);
        const below = (selfAt >= 0 ? stack.slice(selfAt + 1) : stack)
          .filter(n => !el.contains(n));
        for (const n of below) {
          const s = getComputedStyle(n);
          if (['IMG', 'VIDEO', 'CANVAS', 'PICTURE'].includes(n.tagName) ||
              (s.backgroundImage && s.backgroundImage !== 'none')) { bgUncertain = true; break; }
          if (alpha(s.backgroundColor) >= 1) {
            // sliding-pill indicators etc: a surface in the paint stack that
            // is not an ancestor may be the real background
            if (!n.contains(el)) stackBg = s.backgroundColor;
            if (!layers.length) bg = s.backgroundColor;
            break;
          }
        }
      }
    }
    const ancestors = [];
    let p = el.parentElement;
    while (p) { if (idxOf.has(p)) ancestors.push(idxOf.get(p)); p = p.parentElement; }
    const tag = el.tagName.toLowerCase();
    const interactive = ['button','a','input','select','textarea'].includes(tag) ||
      el.getAttribute('role') === 'button' || el.getAttribute('role') === 'link' ||
      el.hasAttribute('onclick') || (el.tabIndex >= 0 && tag !== 'body');
    const clipped = directText && ((el.scrollWidth > el.clientWidth + 2 && /hidden|clip/.test(cs.overflowX)) ||
      (el.scrollHeight > el.clientHeight + 2 && /hidden|clip/.test(cs.overflowY)));
    out.push({
      idx: idxOf.get(el),
      parent_idx: el.parentElement && idxOf.has(el.parentElement) ? idxOf.get(el.parentElement) : null,
      parent_display: el.parentElement ? getComputedStyle(el.parentElement).display : '',
      ancestors,
      tag,
      ref: tag + (el.id ? '#' + el.id : '') +
        (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/).slice(0, 3).join('.') : '') +
        (directText ? ' "' + directText.slice(0, 40) + '"' : ''),
      classes: typeof el.className === 'string' ? el.className : '',
      text: directText,
      all_text: (el.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 120),
      box: { x: Math.round(r.x + scrollX), y: Math.round(r.y + scrollY),
             w: Math.round(r.width), h: Math.round(r.height),
             vx: Math.round(r.x), vy: Math.round(r.y) },
      color: cs.color, bg, bg_uncertain: bgUncertain, stack_bg: stackBg,
      own_bg: alpha(cs.backgroundColor) > 0 ? cs.backgroundColor : null,
      font_px: parseFloat(cs.fontSize), font_weight: parseInt(cs.fontWeight) || 400,
      letter_spacing_px: parseFloat(cs.letterSpacing) || 0,
      text_transform: cs.textTransform,
      radius: parseFloat(cs.borderTopLeftRadius) || 0,
      shadow: cs.boxShadow !== 'none',
      interactive,
      input_type: el.getAttribute('type') || '',
      has_label: !!(el.closest('label') || (el.id && labelFors.has(el.id)) ||
        el.getAttribute('aria-label') || el.getAttribute('aria-labelledby')),
      clipped: !!clipped, scroll_w: el.scrollWidth, scroll_h: el.scrollHeight,
      data_primary: el.getAttribute('data-primary') === 'true',
      data_chart: el.hasAttribute('data-chart'),
      data_baseline: el.hasAttribute('data-baseline'),
      data_value_label: el.hasAttribute('data-value-label'),
      data_threshold: el.hasAttribute('data-threshold'),
      aria_selected: el.getAttribute('aria-selected') === 'true' ||
        el.getAttribute('aria-current') !== null,
      focused: document.activeElement === el,
      outline: cs.outlineStyle === 'none' || parseFloat(cs.outlineWidth) === 0 ? 'none'
        : cs.outlineWidth + ' ' + cs.outlineStyle + ' ' + cs.outlineColor,
    });
    if (out.length >= 3000) break;
  }
  return {
    url: location.href, title: document.title,
    page: { scrollWidth: document.documentElement.scrollWidth, innerWidth,
            scrollHeight: document.documentElement.scrollHeight, innerHeight },
    elements: out,
  };
})()`;

const pinScript = pins => `(() => {
  document.querySelectorAll('[data-referee-pin]').forEach(p => p.remove());
  for (const pin of ${JSON.stringify(pins)}) {
    const d = document.createElement('div');
    d.setAttribute('data-referee-pin', '');
    d.textContent = pin.n;
    d.style.cssText = 'position:absolute;z-index:2147483647;width:26px;height:26px;border-radius:50%;' +
      'background:' + pin.colour + ';color:#fff;font:700 14px system-ui;display:flex;align-items:center;' +
      'justify-content:center;pointer-events:none;border:2px solid #fff;box-sizing:border-box;left:' + Math.max(2, pin.x - 28) + 'px;top:' + Math.max(2, pin.y - 28) + 'px';
    document.body.appendChild(d);
  }
})()`;

export const DEFAULT_PASSES = [
  { name: 'phone', width: 390, height: 844, scheme: 'light', mobile: true },
  { name: 'desktop', width: 1440, height: 900, scheme: 'light', mobile: false },
  { name: 'phone-dark', width: 390, height: 844, scheme: 'dark', mobile: true },
];

async function openPage() {
  const candidates = await findChrome();
  if (!candidates.length) throw new Error('No Chrome/Chromium found. Install Chrome or set REFEREE_CHROME=/path/to/chrome.');
  let chrome = null, lastErr = null;
  for (const exe of candidates) {
    try { chrome = await launchChrome(exe); break; } catch (e) { lastErr = e; }
  }
  if (!chrome) throw new Error(`Could not launch any Chrome candidate. Last error: ${lastErr?.message}`);
  const { cdp, proc, profile } = chrome;
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => cdp.send(method, params, sessionId);
  await send('Page.enable');
  await send('Runtime.enable');
  // A walked page must never block on a dialog or download anything.
  cdp.on('Page.javascriptDialogOpening', () => {
    send('Page.handleJavaScriptDialog', { accept: false }).catch(() => {});
  });
  try { await cdp.send('Browser.setDownloadBehavior', { behavior: 'deny' }); } catch { /* older chrome */ }
  const evaluate = async expression => {
    const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error(
      r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'evaluate failed');
    return r.result.value;
  };
  const navigate = async (url, pass, { timeoutMs = 30000, settleMs = 900 } = {}) => {
    await send('Emulation.setDeviceMetricsOverride', {
      width: pass.width, height: pass.height, deviceScaleFactor: 1, mobile: !!pass.mobile,
    });
    await send('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-color-scheme', value: pass.scheme }],
    });
    const loaded = cdp.waitFor('Page.loadEventFired', sessionId, timeoutMs);
    const nav = await send('Page.navigate', { url });
    if (nav.errorText) throw new Error(`Navigation failed for ${url}: ${nav.errorText}`);
    await loaded;
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await evaluate('document.readyState') === 'complete') break;
      await new Promise(r => setTimeout(r, 200));
    }
    await new Promise(r => setTimeout(r, settleMs));
  };
  const close = async () => {
    try { cdp.ws.close(); } catch { /* already closed */ }
    proc.kill('SIGKILL');
    rmSync(profile, { recursive: true, force: true });
  };
  return { chrome, cdp, sessionId, send, evaluate, navigate, close };
}

export async function renderAndMeasure(url, { passes = DEFAULT_PASSES, timeoutMs = 30000, settleMs = 900 } = {}) {
  const page = await openPage();
  try {
    const measured = [];
    for (const pass of passes) {
      await page.navigate(url, pass, { timeoutMs, settleMs });
      const data = await page.evaluate(EXTRACT);
      const shot = await page.send('Page.captureScreenshot', { format: 'png' });
      measured.push({
        viewport: { name: pass.name, width: pass.width, height: pass.height },
        scheme: pass.scheme, state: pass.name, url: data.url, title: data.title,
        page: data.page, elements: data.elements,
        screenshot_png_base64: shot.data,
      });
    }
    const annotate = async (passName, pins) => {
      const pass = passes.find(p => p.name === passName);
      await page.navigate(url, pass, { timeoutMs, settleMs });
      await page.evaluate(pinScript(pins));
      const s = await page.send('Page.captureScreenshot', { format: 'png' });
      return s.data;
    };
    return { chrome: page.chrome.exe, passes: measured, _annotate: annotate, _close: page.close };
  } catch (e) { await page.close(); throw e; }
}

// ---- state walker ----
// Bugs live in states nobody checked: dark, selected, sheet open, focused.
// The walker renders initial phone/desktop/dark, then per viewport clicks
// safe interactive elements one at a time (fresh page each time, so states
// don't compound) and tabs through focus, measuring every state. Findings
// are tagged with the state that produced them and deduped across states
// by checkRendered.
//
// Safety, enforced before any click:
// - never form submits (submit buttons excluded, submit event prevented)
// - never destructive-labelled controls (delete/pay/checkout/logout/...)
// - never links that leave the page (href to another path/origin, downloads,
//   target=_blank), never file/password inputs
// - dialogs auto-dismissed, downloads denied, steps and wall-clock bounded
const DESTRUCTIVE = /\b(delete|remove|destroy|pay|buy|checkout|purchase|order|submit|send|save|confirm|logout|log out|sign out|unsubscribe|cancel subscription|erase|reset|publish|post|transfer|withdraw)\b/i;

const CANDIDATES = `(() => {
  const DESTRUCTIVE = ${DESTRUCTIVE.toString()};
  const els = [...document.querySelectorAll(
    'button, [role="tab"], [role="button"], [role="option"], summary, [aria-haspopup], [aria-expanded], [data-state], input[type="checkbox"], input[type="radio"]')];
  const out = [];
  els.forEach((el, i) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    if (r.width === 0 || r.height === 0 || cs.display === 'none' || cs.visibility === 'hidden') return;
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') return;
    const label = (el.innerText || el.getAttribute('aria-label') || el.value || '').replace(/\\s+/g, ' ').trim();
    if (DESTRUCTIVE.test(label)) return;
    if ((el.type === 'submit' && el.form) || el.type === 'file' || el.type === 'password') return; // bare <button> defaults to type=submit even outside a form
    if (el.tagName === 'A') return; // buttons/tabs only; links navigate
    el.setAttribute('data-referee-walk', String(i));
    out.push({ i, label: label.slice(0, 40) || el.tagName.toLowerCase(),
      kind: el.getAttribute('role') || el.tagName.toLowerCase(),
      x: r.x + r.width / 2, y: r.y + r.height / 2, in_view: r.y < innerHeight && r.y + r.height > 0 });
  });
  return out;
})()`;

const GUARD = `(() => {
  if (!window.__refereeGuard) {
    window.__refereeGuard = true;
    document.addEventListener('submit', e => e.preventDefault(), true);
  }
  return location.href;
})()`;

export async function walkUrlStates(url, input = {}, {
  maxClicksPerViewport = 8, maxFocusSteps = 6, maxStates = 28,
  timeoutMs = 90000, settleMs = 700, clickSettleMs = 400, screenshots = false,
} = {}) {
  const page = await openPage();
  const deadline = Date.now() + timeoutMs;
  const passes = [];
  const walked = [];
  try {
    const measure = async (pass, state) => {
      const data = await page.evaluate(EXTRACT);
      const entry = {
        viewport: { name: pass.name, width: pass.width, height: pass.height },
        scheme: pass.scheme, state, url: data.url, title: data.title,
        page: data.page, elements: data.elements,
      };
      if (screenshots) {
        const shot = await page.send('Page.captureScreenshot', { format: 'png' });
        entry.screenshot_png_base64 = shot.data;
      }
      passes.push(entry);
      walked.push(state);
      return entry;
    };

    for (const pass of DEFAULT_PASSES) {
      if (passes.length >= maxStates || Date.now() > deadline) break;
      await page.navigate(url, pass, { settleMs });
      await page.evaluate(GUARD);
      await measure(pass, pass.name);
    }

    for (const pass of DEFAULT_PASSES.filter(p => p.scheme === 'light')) {
      if (passes.length >= maxStates || Date.now() > deadline) break;
      // discover safe candidates on a fresh page
      await page.navigate(url, pass, { settleMs });
      await page.evaluate(GUARD);
      const candidates = (await page.evaluate(CANDIDATES))
        .sort((a, b) => Number(b.in_view) - Number(a.in_view))
        .slice(0, maxClicksPerViewport);
      for (const cand of candidates) {
        if (passes.length >= maxStates || Date.now() > deadline) break;
        await page.navigate(url, pass, { settleMs });
        await page.evaluate(GUARD);
        await page.evaluate(CANDIDATES); // re-tag after reload (same order)
        const clicked = await page.evaluate(`(() => {
          const el = document.querySelector('[data-referee-walk="${cand.i}"]');
          if (!el) return false;
          el.scrollIntoView({ block: 'center' });
          el.click();
          return true;
        })()`);
        if (!clicked) continue;
        await new Promise(r => setTimeout(r, clickSettleMs));
        // if the click navigated away, that state is another page: skip it
        const here = await page.evaluate('location.href').catch(() => '');
        if (here && new URL(here).origin !== new URL(url).origin) continue;
        await measure(pass, `${pass.name}:click:${cand.label}`);
      }
      // keyboard focus walk: Tab through, measure focused state each step
      if (passes.length < maxStates && Date.now() < deadline) {
        await page.navigate(url, pass, { settleMs });
        await page.evaluate(GUARD);
        for (let step = 0; step < maxFocusSteps; step++) {
          if (passes.length >= maxStates || Date.now() > deadline) break;
          await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
          await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
          await new Promise(r => setTimeout(r, 120));
          const focusedLabel = await page.evaluate(`(() => {
            const el = document.activeElement;
            if (!el || el === document.body) return null;
            return (el.innerText || el.getAttribute('aria-label') || el.tagName).replace(/\\s+/g, ' ').trim().slice(0, 40);
          })()`);
          if (!focusedLabel) break;
          await measure(pass, `${pass.name}:focus:${focusedLabel}`);
        }
      }
    }

    const result = checkRendered(passes, input);
    return { ...result, url, chrome: page.chrome.exe,
      states_walked: walked,
      stats: { ...result.stats, states_walked: walked.length } };
  } finally {
    await page.close();
  }
}

// Full pipeline: render -> check -> pin findings on screenshots.
// Returns checkRendered result + per-pass screenshots (clean + annotated)
// + pin coordinates. Caller signs/records via referee.submit_measured.
export async function reviewUrl(url, input = {}, opts = {}) {
  const rendered = await renderAndMeasure(url, opts);
  try {
    const result = checkRendered(rendered.passes, input);
    const severityColour = { blocker: '#dc2626', major: '#b45309', minor: '#5b5b62' };
    const screenshots = [];
    for (const pass of rendered.passes) {
      const pins = [];
      result.findings.forEach((f, i) => {
        const box = f.evidence?.box;
        if (!box || !f.evidence.viewports?.includes(pass.viewport.name)) return;
        if (box.vy === undefined || box.vy > pass.viewport.height) return; // off first screen
        pins.push({ n: i + 1, rule_id: f.rule_id, x: Math.max(0, box.vx), y: Math.max(0, box.vy),
          colour: severityColour[f.severity] || '#dc2626' });
      });
      screenshots.push({
        viewport: pass.viewport.name, scheme: pass.scheme,
        width: pass.viewport.width, height: pass.viewport.height,
        png_base64: pass.screenshot_png_base64, pins,
      });
    }
    for (const shot of screenshots) {
      if (shot.pins.length) {
        shot.annotated_png_base64 = await rendered._annotate(shot.viewport, shot.pins);
      }
    }
    return { ...result, url, chrome: rendered.chrome, screenshots };
  } finally {
    await rendered._close();
  }
}
