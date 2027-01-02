'use strict';
/* ============================================================
   Open UI Agent, full app chat. Function layering:
   1 Persistence   local history records only
   2 State store   single source of truth
   3 Event bus     dispatch actions to controller
   4 Attachments   image and code reading, plain objects out
   5 Referee domain verdict, evidence, repair, lesson rules
   6 Transport     mock sample stream, live API contract
   7 Render        store to DOM, never calls transport
   8 Controller    only writer, wires layers together
   ============================================================ */

/* ---------- 1. Persistence layer ---------- */
const Persistence = {
  KEY: 'open-ui-agent.history.v1',
  load() { try { const v=JSON.parse(localStorage.getItem(this.KEY)||'[]'); return Array.isArray(v)?v.filter(h=>h&&h.name&&h.decision):[]; } catch { return []; } },
  save(records) {
    const clean=records.slice(0,20);
    const strip=(list,keep)=>list.map((h,i)=>i<keep?h:{...h,user:h.user?{...h.user,attachments:(h.user.attachments||[]).map(a=>({...a,thumb:null}))}:h.user});
    for(const [list] of [[clean],[strip(clean,3)],[strip(clean,0)],[strip(clean.slice(0,10),0)],[strip(clean.slice(0,5),0)]]) {
      try { localStorage.setItem(this.KEY,JSON.stringify(list)); return list; } catch {}
    }
    return clean;
  },
  LESSON_KEY: 'open-ui-agent.lessons.v1',
  loadLessons() { try { return JSON.parse(localStorage.getItem(this.LESSON_KEY) || '[]'); } catch { return []; } },
  saveLesson(episode) {
    const lessons = [episode, ...this.loadLessons()].slice(0, 100);
    try { localStorage.setItem(this.LESSON_KEY, JSON.stringify(lessons)); } catch {}
    return lessons;
  },
  ANON_KEY: 'open-ui-agent.anon.v1',
  anonId() {
    try {
      let id = localStorage.getItem(this.ANON_KEY);
      if (!id) {
        id = 'anon-' + [...crypto.getRandomValues(new Uint8Array(9))]
          .map(b => b.toString(16).padStart(2, '0')).join('');
        localStorage.setItem(this.ANON_KEY, id);
      }
      return id;
    } catch { return null; }
  },
  QUEUE_KEY: 'open-ui-agent.share-queue.v1',
  loadQueue() { try { return JSON.parse(localStorage.getItem(this.QUEUE_KEY) || '[]'); } catch { return []; } },
  saveQueue(queue) { try { localStorage.setItem(this.QUEUE_KEY, JSON.stringify(queue.slice(0, 20))); } catch {} },
  SHARED_KEY: 'open-ui-agent.shared.v1',
  loadShared() { try { return JSON.parse(localStorage.getItem(this.SHARED_KEY) || '[]'); } catch { return []; } },
  saveShared(list) { try { localStorage.setItem(this.SHARED_KEY, JSON.stringify(list.slice(0, 50))); } catch {} },
  CACHE_KEY: 'open-ui-agent.result-cache.v1',
  loadCache() { try { return JSON.parse(localStorage.getItem(this.CACHE_KEY) || '{}'); } catch { return {}; } },
  saveCacheEntry(key, entry) {
    try {
      const all = this.loadCache(); all[key] = entry;
      const keys = Object.keys(all).slice(-8);
      localStorage.setItem(this.CACHE_KEY,
        JSON.stringify(Object.fromEntries(keys.map(k => [k, all[k]]))));
    } catch {}
  },
  BYOK_KEY: 'open-ui-agent.byok.v1',
  loadByok() {
    const empty = { keys: {}, models: {}, customEndpoint: '', customAuth: 'bearer' };
    try {
      const v = JSON.parse(localStorage.getItem(this.BYOK_KEY) || '{}');
      if (v && typeof v === 'object' && v.keys && typeof v.keys === 'object') {
        return { keys: v.keys || {}, models: v.models || {},
          customEndpoint: v.customEndpoint || '',
          customAuth: v.customAuth || 'bearer' };
      }
      // First BYOK shape was { gemini, glm } only; migrate it.
      const keys = {};
      if (typeof v.gemini === 'string' && v.gemini) keys.gemini = v.gemini;
      if (typeof v.glm === 'string' && v.glm) keys.glm = v.glm;
      return { ...empty, keys };
    } catch { return empty; }
  },
  saveByok(byok) { try {
    if (Object.keys(byok.keys || {}).length) {
      localStorage.setItem(this.BYOK_KEY, JSON.stringify(byok));
    } else localStorage.removeItem(this.BYOK_KEY);
  } catch {} },
  JOB_KEY: 'open-ui-agent.job.v1',
  saveJob(job) { try { job ? localStorage.setItem(this.JOB_KEY, JSON.stringify(job)) : localStorage.removeItem(this.JOB_KEY); } catch {} },
  loadJob() { try { const raw = localStorage.getItem(this.JOB_KEY); if (!raw) return null;
    try { const j = JSON.parse(raw); return j && j.id ? j : { id: raw }; } catch { return { id: raw }; }
  } catch { return null; } }
};

/* ---------- 2. State store ---------- */
const Store = {
  state: { busy: false, attachments: [], history: Persistence.load(), started: false, queue: [], current: null, injectNext: null },
  listeners: [],
  set(patch) { Object.assign(this.state, patch); this.listeners.forEach(fn => fn(this.state)); },
  subscribe(fn) { this.listeners.push(fn); }
};

/* ---------- 3. Event bus ---------- */
const Bus = {
  handlers: {},
  on(type, fn) { (this.handlers[type] ||= []).push(fn); },
  dispatch(action) { (this.handlers[action.type] || []).forEach(fn => fn(action)); }
};

/* ---------- 4. Attachment layer ---------- */
const Attachments = {
  readAsDataURL(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(new Error('Could not read ' + file.name));
      r.readAsDataURL(file);
    });
  },
  imageSize(dataUrl) {
    return new Promise(resolve => {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = () => resolve({ width: 0, height: 0 });
      img.src = dataUrl;
    });
  },
  async readImages(files) {
    const out = [];
    for (const f of files) {
      const heic = /\.(heic|heif)$/i.test(f.name) || /heic|heif/.test(f.type);
      if (heic) {
        out.push({ kind: 'error', name: f.name,
          message: 'HEIC photos cannot be checked yet. Export or screenshot it as PNG or JPG, then upload again.' });
        continue;
      }
      if (!['image/png','image/jpeg','image/webp'].includes(f.type)) {
        out.push({ kind: 'error', name: f.name,
          message: 'Use a PNG, JPG or WebP image. This file type cannot be checked.' });
        continue;
      }
      let dataUrl = await this.readAsDataURL(f);
      let mime = f.type;
      const size = await this.imageSize(dataUrl);
      if (dataUrl.length > 3500000 && size.width) {
        const scale = Math.min(1, 1400 / Math.max(size.width, size.height));
        const img = new Image();
        await new Promise(r => { img.onload = r; img.src = dataUrl; });
        const c = document.createElement('canvas');
        c.width = Math.round(size.width * scale); c.height = Math.round(size.height * scale);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        dataUrl = c.toDataURL('image/jpeg', 0.85); mime = 'image/jpeg';
      }
      out.push({ kind: 'image', name: f.name, mime, dataUrl, ...size });
    }
    return out;
  },
  async readCode(files) {
    const out = [];
    for (const f of files) {
      if (f.name.endsWith('.zip')) {
        out.push({ kind: 'error', name: f.name,
          message: 'Zip files cannot be checked yet. Upload the HTML, CSS or JS file itself.' });
        continue;
      }
      const text = (await f.text()).slice(0, 200000);
      out.push({ kind: 'code', name: f.name, size: f.size, text, preview: text.slice(0, 600) });
    }
    return out;
  }
};


/* Pasted HTML buried in chat text -> code attachment.
   Structural signals required so a lone <button> mention in a
   question stays a question. Largest coherent block wins. */
/* PASTED_HTML_EXTRACTOR_START */
function extractPastedHtml(text) {
  const src = String(text || '');
  const signals = (html) => {
    const tags = [...html.matchAll(/<\/?([a-z][a-z0-9-]*)\b[^>]*>/gi)].map(m => m[1].toLowerCase());
    const structural = tags.filter(t => ['html','body','main','header','footer','nav','section','article','aside','div','form','table','ul','ol','figure'].includes(t)).length;
    const closing = (html.match(/<\/[a-z][a-z0-9-]*\s*>/gi) || []).length;
    const styled = /\b(?:style|class|id)\s*=/i.test(html) || /<style[\s>]/i.test(html);
    return { tags: tags.length, structural, closing, styled,
      doc: /<!doctype\s+html|<html[\s>]/i.test(html) };
  };
  const qualifies = (html, fenced) => {
    const g = signals(html);
    if (g.doc) return g.tags >= 3;
    if (fenced) return g.tags >= 2 && g.closing >= 1 && (g.structural >= 1 || g.styled);
    return html.length >= 80 && g.tags >= 5 && g.structural >= 2 && g.closing >= 3 && g.styled;
  };
  const finish = (html, start, end) => {
    const prose = (src.slice(0, start) + '\n' + src.slice(end))
      .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    return { html: html.trim().slice(0, 200000), prose };
  };
  // Code fences first: ```html ... ``` anywhere in the message.
  for (const m of src.matchAll(/```(?:html|htm)?[ \t]*\n([\s\S]*?)```/gi)) {
    if (qualifies(m[1], true)) return finish(m[1], m.index, m.index + m[0].length);
  }
  // Full document buried in prose.
  const docStart = src.search(/<!doctype\s+html|<html[\s>]/i);
  if (docStart >= 0) {
    const close = src.toLowerCase().lastIndexOf('</html>');
    const end = close >= docStart ? close + 7 : src.length;
    const html = src.slice(docStart, end);
    if (qualifies(html, false)) return finish(html, docStart, end);
  }
  // Fragment: first structural tag to last closing tag.
  const first = src.search(/<(?:main|header|footer|nav|section|article|aside|div|form|table|ul|ol|figure|body)\b[^>]*>/i);
  if (first >= 0) {
    let end = -1;
    for (const m of src.matchAll(/<\/[a-z][a-z0-9-]*\s*>/gi)) end = m.index + m[0].length;
    if (end > first) {
      const html = src.slice(first, end);
      if (qualifies(html, false)) return finish(html, first, end);
    }
  }
  return null;
}
/* PASTED_HTML_EXTRACTOR_END */

/* ---------- 5. Referee domain layer ---------- */
const Domain = {
  samples: {
    broken: {
      userText: 'Check this broken checkout', historyName: 'Broken checkout',
      steps: [['Rendering screen at phone width','390 by 844, dark mode'],['Measuring contrast and tap targets','Measured values support the judgement'],['Walking states','Pressed, focus, larger text'],['Judging gaze and decision path','First visit, one thumb'],['Signing verdict','Standard Joe Tao v1']],
      verdict: { decision: 'FAIL', sample: true, scope: 'Mobile', scope_note: 'Checked mobile screen only. Other screens not submitted, not judged.', focal: 'Pay button fails on phone dark mode.',
        proof: [['1.8:1','Contrast now'],['32px','Tap height'],['44px','Required']],
        reasoning: 'Eye lands on price, then hesitates at Pay. Grey text on a grey button creates doubt at the moment of payment. The button is also 32px tall, which is small for one thumb next to the total.',
        fix_text: 'White text on ink, 44px tall, one clear Pay action.',
        fix_html: '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0;font-family:"Plus Jakarta Sans",system-ui,sans-serif;background:#f2f2f5;color:#111113;padding:20px}.card{background:#fff;border-radius:20px;padding:20px}.total{font-size:15px;color:#5b5b62}.price{font-size:32px;font-weight:700;margin:6px 0 20px}.pay{width:100%;height:44px;border:0;border-radius:999px;background:#111113;color:#fff;font-size:16px;font-weight:600;padding-block:10px}</style></head><body><div class="card"><div class="total">Total today</div><div class="price">\u00a324</div><button class="pay">Pay \u00a324</button></div></body></html>' }
    },
    loud: {
      userText: 'Check these three buttons', historyName: 'Three loud buttons',
      steps: [['Rendering screen at phone width','390 by 844'],['Counting primary actions','3 found'],['Judging gaze and decision path','No clear first action'],['Signing verdict','Standard Joe Tao v1']],
      verdict: { decision: 'ESCALATE', scope: 'Mobile', scope_note: 'Checked mobile screen only. Other screens not submitted, not judged.', focal: 'Three actions compete. Intent is unclear.',
        proof: [['3','Primary actions'],['0','Clear winner'],['1','Human decision needed']],
        reasoning: 'Save, Publish and Share have equal weight. Choosing one for you would be guessing at the business intent. A person needs to decide which action owns the screen, then I check it again.' }
    },
    fixed: {
      userText: 'Check the fixed checkout', historyName: 'Fixed checkout',
      steps: [['Rendering screen at phone width','390 by 844, dark mode'],['Measuring contrast and tap targets','Measured values support the judgement'],['Walking states','Pressed, focus, larger text'],['Signing verdict','Standard Joe Tao v1']],
      verdict: { decision: 'PASS', scope: 'Mobile', scope_note: 'Checked mobile screen only. Other screens not submitted, not judged.', focal: 'One clear action. Pay reads first.',
        proof: [['18.9:1','Contrast'],['44px','Tap height'],['1','Primary action']],
        reasoning: 'Gaze goes price, Pay, done. Focus state is visible. Larger text does not clip the label.',
        signature: 'Build checkout-v2, Standard Joe Tao v1, hash 9f31c2' }
    }
  },
  repairDiff: { before: '1.8:1 contrast, 32px tall', after: '18.9:1 contrast, 44px tall' },
  lessonReasons: [
    ['scope', 'Wrong screen scope'],
    ['evidence', 'Evidence is wrong'],
    ['missed', 'Missed main issue'],
    ['strictness', 'Judgement too strict'],
    ['repair_fidelity', 'Repair changed design'],
    ['repair_contrast', 'Repair unreadable'],
    ['repair_generic', 'Repair too generic'],
    ['copy', 'Copy unclear'],
    ['other', 'Other']
  ]
};

/* ---------- 6. Transport layer ----------
   Mock stream uses the live contract shape:
   {type:'status',stage,label,detail} then {type:'verdict',...} then {type:'done'}
   Live hookup: POST /api/referee/check on the image-referee server.
   Gemini runs server side, free models only, key never in browser. */
const Transport = {
  async *checkSample(kind) {
    const sample = Domain.samples[kind];
    for (const [label, detail] of sample.steps) {
      await new Promise(r => setTimeout(r, 260));
      yield { type: 'status', label, detail };
    }
    yield { type: 'verdict', verdict: sample.verdict, historyName: sample.historyName };
    yield { type: 'done' };
  },
  async *recheck() {
    for (const [label, detail] of [['Builder returned a new build','checkout-v2'],['Rendering the deployed build','Phone width, dark mode'],['Signing verdict','Standard Joe Tao v1']]) {
      await new Promise(r => setTimeout(r, 260));
      yield { type: 'status', label, detail };
    }
    yield { type: 'verdict', historyName: 'Checkout recheck', verdict: {
      decision: 'PASS', focal: 'Repair landed. Pay reads first.',
      proof: [['18.9:1','Contrast'],['44px','Tap height'],['1','Primary action']],
      reasoning: 'Gaze goes price, Pay, done.',
      signature: 'Build checkout-v2, Standard Joe Tao v1, hash 9f31c2' } };
    yield { type: 'done' };
  },
  async cacheKey(payload) {
    if (payload.mode === 'repair' || !payload.attachments?.length) return null;
    try {
      const material = JSON.stringify([payload.model || 'auto', payload.message,
        payload.attachments.map(a => a.data_url || a.text || '')]);
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(material));
      return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
    } catch { return null; }
  },
  async *checkLive(payload, signal, user = null) {
    // Local result cache: same screen, same question, same model
    // ceiling returns the stored verdict, no network, no model.
    const key = await this.cacheKey(payload);
    if (key) {
      const hit = Persistence.loadCache()[key];
      if (hit?.verdict?.decision) {
        yield { type: 'status', label: 'Cached result, same screen',
          detail: 'Stored on this device, no model call made' };
        if (hit.verdict.decision === 'FAIL') {
          yield { type: 'critique', historyName: hit.historyName,
            verdict: { ...hit.verdict, fix_html: '', repair_status: 'building' } };
          yield { type: 'repair', verdict: hit.verdict, historyName: hit.historyName };
        } else {
          yield { type: 'verdict', verdict: hit.verdict, historyName: hit.historyName };
        }
        yield { type: 'done' };
        return;
      }
    }
    // BYOK joins at the wire only: payload, history, queue and the
    // local cache key never carry the visitor key.
    const byok = Byok.payload();
    const wire = byok ? { ...payload, byok } : payload;
    let finalVerdict = null; let finalName = null;
    const capture = (ev) => {
      if ((ev.type === 'verdict' || ev.type === 'repair') && ev.verdict?.decision
        && (ev.verdict.decision !== 'FAIL' || ev.verdict.repair_status === 'passed')) {
        finalVerdict = ev.verdict; finalName = ev.historyName;
      }
      return ev;
    };
    try {
      for await (const ev of this.checkJob(wire, signal, user)) yield capture(ev);
    } finally {
      if (key && finalVerdict) {
        Persistence.saveCacheEntry(key, { verdict: finalVerdict, historyName: finalName });
      }
    }
  },
  // Desktop direct stream: browser open, request alive, no
  // waitUntil limit. Mobile (iPhone Safari especially) defaults
  // to a server job: Safari suspends the page in background and
  // kills the stream, the job keeps running and polling resumes
  // on return. Job create failure falls back to direct.
  backgroundProne() {
    return matchMedia('(max-width: 767px)').matches
      || /iPhone|iPad|iPod/.test(navigator.userAgent)
      || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
  },
  async *checkJob(payload, signal, user = null) {
    if (!this.backgroundProne()) { yield* this.checkDirect(payload, signal); return; }
    let id = null;
    try {
      const res = await fetch('/api/jobs', { method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload), signal });
      if (res.ok) id = (await res.json()).id;
    } catch (err) { if (err && err.name === 'AbortError') throw err; }
    if (!id) { yield* this.checkDirect(payload, signal); return; }
    const name = userDisplayName(user, payload.attachments?.[0]?.name);
    Persistence.saveJob({ id, name, at: Date.now(), user });
    yield { type: 'job', id, name, user };
    yield { type: 'status', label: 'Running in background',
      detail: 'Safe to leave Safari. History restores this check.' };
    yield* this.pollJob(id, signal);
  },
  async *pollJob(id, signal) {
    let seen = 0;
    for (;;) {
      if (signal?.aborted) {
        fetch('/api/jobs/' + id, { method: 'DELETE' }).catch(() => {});
        Persistence.saveJob(null);
        const err = new Error('aborted'); err.name = 'AbortError'; throw err;
      }
      let job = null;
      try {
        const res = await fetch('/api/jobs/' + id, { signal });
        if (res.ok) job = await res.json();
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
      }
      if (job) {
        const events = job.events || [];
        while (seen < events.length) yield events[seen++];
        if (job.status === 'done' || job.status === 'error' || job.status === 'cancelled') {
          Persistence.saveJob(null);
          if (!events.some(ev => ev.type === 'done')) yield { type: 'done' };
          return;
        }
        if (job.status === 'interrupted') {
          Persistence.saveJob(null);
          yield { type: 'error', message: job.note || 'Background run was interrupted. Rerun the check.' };
          yield { type: 'done' };
          return;
        }
      }
      await new Promise(resolve => {
        const wake = () => { cleanup(); resolve(); };
        const cleanup = () => { clearTimeout(timer);
          document.removeEventListener('visibilitychange', onVis);
          window.removeEventListener('pageshow', wake);
          window.removeEventListener('online', wake); };
        const onVis = () => { if (!document.hidden) wake(); };
        const timer = setTimeout(wake, document.hidden ? 15000 : 2500);
        document.addEventListener('visibilitychange', onVis);
        window.addEventListener('pageshow', wake);
        window.addEventListener('online', wake);
      });
    }
  },
  async *checkDirect(payload, signal) {
    let res;
    try {
      res = await fetch('/api/chat', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal });
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      yield { type: 'error', message: 'Could not reach Open UI Agent. Check your connection and try again. Nothing was analysed.' };
      return;
    }
    if (!res.ok || !res.body) {
      let detail = ''; try { detail = (await res.json()).error || ''; } catch {}
      yield { type: 'error', message: detail || ('Check returned ' + res.status + '. Nothing was analysed. Try again.') };
      return;
    }
    const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (line) yield JSON.parse(line);
      }
    }
    if (buf.trim()) yield JSON.parse(buf.trim());
  }
};

/* ---------- 6a. Learning layer ----------
   Real learning needs the whole case, not just the pill: screen,
   critique, repair and correction together, so it can be replayed.
   Sharing is consent based. Shared episodes go to
   POST /api/feedback and are stored anonymously.
   If storage is not switched on yet, the episode stays in a local
   queue and retries. One label never changes the standard. */
const Learning = {
  async downscale(dataUrl) {
    const img = new Image();
    await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = dataUrl; });
    const scale = Math.min(1, 900 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * scale));
    c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return { data_url: c.toDataURL('image/jpeg', 0.72), width: c.width, height: c.height };
  },
  async sha256(text) {
    try {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
      return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
    } catch { return null; }
  },
  async buildEpisode(codes, text) {
    const v = Render.lastVerdict || {};
    const item = Controller.lastItem || {};
    const usable = item.usable || [];
    let screen = null;
    const image = usable.find(a => a.kind === 'image');
    const code = usable.find(a => a.kind === 'code');
    if (image) {
      try {
        const small = await this.downscale(image.dataUrl);
        screen = { kind: 'image', name: image.name, ...small };
      } catch { screen = null; }
    } else if (code) {
      screen = { kind: 'code', name: code.name,
        sha256: await this.sha256(code.text || ''),
        content: String(code.text || '').slice(0, 60000) };
    }
    return {
      anonymous_id: Persistence.anonId(),
      codes, text,
      verdict: v.decision || null,
      scope: v.scope || null,
      focal: v.focal || null,
      reasoning: v.reasoning || null,
      evidence: v.evidence || [],
      fix_summary: v.fix_text || null,
      repair_html: v.fix_html || null,
      repair_gate: v.repair_status || (v.fix_html ? 'passed' : null),
      repair_failures: v.repair_failures || [],
      model: v.model || Render.lastModel || null,
      repair_model: v.repair_model || Render.lastRepairModel || null,
      prompt_version: v.prompt_version || null,
      screen
    };
  },
  async post(episode) {
    const res = await fetch('/api/feedback', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(episode)
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  },
  // Returns 'shared', 'queued' or 'failed'. Queued means storage is not
  // switched on yet or the network dropped: retry later, lose nothing.
  async share(episode) {
    try {
      const { status, data } = await this.post(episode);
      if (status === 201 && data.id) {
        const shared = [{ id: data.id, token: data.delete_token,
          codes: episode.codes, at: new Date().toISOString() }, ...Persistence.loadShared()];
        Persistence.saveShared(shared);
        return { state: 'shared', id: data.id, clusters: data.clusters,
          candidates: data.candidate_lessons || [] };
      }
      if (status === 503 || status === 429 || status >= 500) {
        Persistence.saveQueue([episode, ...Persistence.loadQueue()]);
        return { state: 'queued' };
      }
      return { state: 'failed', message: data.error || 'Share was rejected.' };
    } catch {
      Persistence.saveQueue([episode, ...Persistence.loadQueue()]);
      return { state: 'queued' };
    }
  },
  async flushQueue() {
    const queue = Persistence.loadQueue();
    if (!queue.length) return 0;
    const remaining = [];
    let sent = 0;
    for (const episode of queue) {
      try {
        const { status, data } = await this.post(episode);
        if (status === 201 && data.id) {
          sent++;
          Persistence.saveShared([{ id: data.id, token: data.delete_token,
            codes: episode.codes, at: new Date().toISOString() }, ...Persistence.loadShared()]);
        } else if (status === 503 || status === 429 || status >= 500) remaining.push(episode);
        // 4xx validation failures are dropped: retrying cannot fix them.
      } catch { remaining.push(episode); }
    }
    Persistence.saveQueue(remaining);
    return sent;
  },
  async summary() {
    try {
      const res = await fetch('/api/feedback');
      if (!res.ok) return null;
      return await res.json();
    } catch { return null; }
  },
  async deleteShared(id, token) {
    const res = await fetch('/api/feedback', {
      method: 'DELETE', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, token })
    });
    return res.ok;
  },
  localCounts() {
    const counts = {};
    for (const [code] of Domain.lessonReasons) counts[code] = 0;
    for (const lesson of Persistence.loadLessons()) {
      for (const code of lesson.codes || []) if (code in counts) counts[code]++;
    }
    return counts;
  }
};

/* ---------- 6b. Preview layer ----------
   Fix HTML is untrusted model output. Sanitise, then render in an
   iframe with sandbox="" (no scripts, no same-origin access). */
const Preview = {
  docs: new Map(), seq: 0,
  sanitize(html) {
    const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
    doc.querySelectorAll('script,iframe,object,embed,link,base,form').forEach(el => el.remove());
    doc.querySelectorAll('meta').forEach(el => {
      if (/refresh/i.test(el.getAttribute('http-equiv') || '')) el.remove();
    });
    doc.querySelectorAll('*').forEach(el => {
      [...el.attributes].forEach(attr => {
        const name = attr.name.toLowerCase(), val = attr.value.trim();
        if (name.startsWith('on') || name === 'formaction' || name === 'xlink:href') el.removeAttribute(attr.name);
        else if ((name === 'href' || name === 'src' || name === 'action') &&
                 /^(javascript:|data:text\/html|https?:|\/\/)/i.test(val)) el.removeAttribute(attr.name);
        else if (name === 'style' && /url\s*\(|expression\s*\(/i.test(val)) el.removeAttribute(attr.name);
      });
    });
    doc.querySelectorAll('style').forEach(el => {
      el.textContent = el.textContent.replace(/@import[^;]+;/gi, '').replace(/url\s*\([^)]*\)/gi, 'none');
    });
    return doc;
  },
  buildDoc(html) {
    const raw = String(html || '').trim();
    const isDoc = /<!doctype|<html[\s>]/i.test(raw);
    const doc = this.sanitize(isDoc ? raw : `<body>${raw}</body>`);
    const head = doc.head || doc.documentElement.insertBefore(doc.createElement('head'), doc.body);
    const csp = doc.createElement('meta');
    csp.setAttribute('http-equiv', 'Content-Security-Policy');
    csp.setAttribute('content', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data: https://joetao.me");
    head.prepend(csp);
    if (!doc.querySelector('meta[name="viewport"]')) {
      const vp = doc.createElement('meta');
      vp.setAttribute('name', 'viewport');
      vp.setAttribute('content', 'width=device-width,initial-scale=1');
      head.appendChild(vp);
    }
    const scheme = doc.createElement('meta');
    scheme.setAttribute('name', 'color-scheme');
    scheme.setAttribute('content', 'light dark');
    head.prepend(scheme);
    // Base first, never last, and no colour injection: the repair owns
    // its palette. Appending body{color:#111113} here previously
    // overrode the repair text colour and made headings invisible on
    // dark repairs.
    const base = doc.createElement('style');
    base.textContent = '@font-face{font-family:"Plus Jakarta Sans";font-style:normal;font-weight:200 800;font-display:swap;src:url("https://joetao.me/assets/brand/fonts/plus-jakarta-sans-latin.woff2") format("woff2")}html,body{margin:0;padding:0}body{font-family:"Plus Jakarta Sans",system-ui,-apple-system,sans-serif}button,input,textarea,select{font:inherit}';
    head.prepend(base);
    return '<!doctype html>\n' + doc.documentElement.outerHTML;
  },
  // Submitted aspect wins: server verdict.viewport carries the exact
  // repair frame (desktop 1440 wide at submitted ratio, mobile
  // 390x844). No hardcoded 960x600 distortion.
  frameSize(scope, viewport) {
    const w = Math.round(Number(viewport && viewport.width) || 0);
    const h = Math.round(Number(viewport && viewport.height) || 0);
    if (w >= 300 && w <= 2000 && h >= 400 && h <= 1600) return [w, h];
    return scope === 'Desktop' ? [1440, 900]
      : scope === 'Tablet' ? [1024, 768] : [390, 844];
  },
  register(fixHtml, beforeImg, scope, viewport, opts = {}) {
    const id = 'pv' + (++this.seq);
    const doc = this.buildDoc(fixHtml);
    this.docs.set(id, { doc, beforeImg: beforeImg || null,
      beforeDoc: opts.beforeHtml ? this.buildDoc(opts.beforeHtml) : null,
      label: opts.label || null,
      scope: scope || 'Mobile', viewport: viewport || null });
    return id;
  },
  card(id) {
    const entry = this.docs.get(id);
    const toggle = entry && (entry.beforeImg || entry.beforeDoc)
      ? `<div class="seg" role="group" aria-label="Before or after">
           <button data-action="preview-toggle" data-id="${id}" data-view="before" aria-pressed="false">Before</button>
           <button data-action="preview-toggle" data-id="${id}" data-view="after" aria-pressed="true">After</button></div>` : '';
    const [fw, fh] = this.frameSize(entry && entry.scope, entry && entry.viewport);
    return `<div class="preview" data-preview="${id}">
      <div class="previewhead"><span class="plabel">${entry && entry.label ? esc(entry.label) : `Preview, ${(entry && entry.scope || 'Mobile').toLowerCase()} ${fw}×${fh}, controls show states, not live`}</span>${toggle}</div>
      <div class="phonewrap"><div class="phone" data-fw="${fw}" data-fh="${fh}" style="width:${fw}px;height:${fh}px"><iframe title="Fix preview" sandbox="" style="width:${fw}px;height:${fh}px"></iframe></div></div>
    </div>`;
  },
  mount(root) {
    root.querySelectorAll('[data-preview]').forEach(wrap => {
      const entry = this.docs.get(wrap.dataset.preview);
      const frame = wrap.querySelector('iframe');
      if (entry && frame && !frame.srcdoc) frame.srcdoc = entry.doc;
    });
    this.fit();
  },
  fit() {
    document.querySelectorAll('.preview .phonewrap').forEach(wrap => {
      const phone = wrap.querySelector('.phone'); if (!phone) return;
      const avail = wrap.clientWidth - 12; if (!avail || avail < 1) return;
      const fw = +phone.dataset.fw || 390, fh = +phone.dataset.fh || 640;
      const scale = Math.min(1, avail / fw);
      phone.style.transform = `scale(${scale})`;
      phone.style.marginLeft = Math.max(0, (avail - fw * scale) / 2) + 'px';
      phone.style.borderRadius = (14 / scale) + 'px';
      wrap.style.height = (fh * scale + 12) + 'px';
    });
  },
  toggle(id, view, btn) {
    const wrap = document.querySelector(`[data-preview="${id}"]`);
    const entry = this.docs.get(id); if (!wrap || !entry) return;
    wrap.querySelectorAll('.seg button').forEach(b =>
      b.setAttribute('aria-pressed', String(b.dataset.view === view)));
    const phone = wrap.querySelector('.phone');
    const [fw, fh] = this.frameSize(entry.scope, entry.viewport);
    if (view === 'before' && entry.beforeImg) {
      phone.innerHTML = `<img class="before" alt="Your uploaded screen" style="width:${fw}px;height:${fh}px">`;
      phone.querySelector('img').src = entry.beforeImg;
    } else if (view === 'before' && entry.beforeDoc) {
      phone.innerHTML = `<iframe title="Original preview" sandbox="" style="width:${fw}px;height:${fh}px"></iframe>`;
      phone.querySelector('iframe').srcdoc = entry.beforeDoc;
    } else {
      phone.innerHTML = `<iframe title="Fix preview" sandbox="" style="width:${fw}px;height:${fh}px"></iframe>`;
      phone.querySelector('iframe').srcdoc = entry.doc;
    }
    this.fit();
  },
  download(id) {
    const entry = this.docs.get(id); if (!entry) return;
    const url = URL.createObjectURL(new Blob([entry.doc], { type: 'text/html' }));
    const a = document.createElement('a');
    a.href = url; a.download = 'open-ui-agent-fix.html'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
};
window.addEventListener('resize', () => Preview.fit());

/* ---------- 7. Render layer ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/</g, '&lt;');
const matrix = () => '<span class="matrix" aria-hidden="true"><i></i><i></i><i></i><i></i></span>';
const Render = {
  thread: $('#thread'), messages: $('#messages'), _scrollRaf: 0,
  nearBottom() {
    const t = this.thread;
    return t.scrollHeight - t.scrollTop - t.clientHeight < 140;
  },
  // Batched in rAF: many thinking lines in one frame cause one
  // scroll write before paint, never a forced reflow per line.
  // Only follows if the reader is already near the bottom, so
  // scrolling up to read is never yanked back down.
  scroll(force = false) {
    if (!force && !this.nearBottom()) return;
    if (this._scrollRaf) return;
    this._scrollRaf = requestAnimationFrame(() => {
      this._scrollRaf = 0;
      this.thread.scrollTop = this.thread.scrollHeight;
    });
  },
  history(records) {
    $('#history').innerHTML = records.length
      ? records.slice(0, 20).map((h, i) => `<button type="button" class="histrow" data-action="open-history-item" data-index="${i}"><span>${esc(h.name)}</span><b>${esc(h.decision === 'RUNNING' ? 'Checking' : h.decision)}</b></button>`).join('')
      : '<p class="histempty">No checks yet</p>';
  },
  attachments(list) {
    $('#attach').innerHTML = list.map((a, i) =>
      `<span class="att">${a.kind === 'image' ? `<img src="${a.dataUrl}" width="36" height="36" alt="">` : a.kind === 'error' ? '!' : '⌘'} ${esc(a.name)}<button class="rm" data-action="remove-attachment" data-index="${i}" aria-label="Remove ${esc(a.name)}">×</button></span>`).join('');
  },
  user(text, atts = []) {
    $('#empty').style.display = 'none';
    const d = document.createElement('div'); d.className = 'msg user';
    const imgs = atts.filter(a => a.kind === 'image').map(a =>
      `<img src="${a.dataUrl}" width="${a.width || 240}" height="${a.height || 160}" alt="Uploaded UI">`).join('');
    const files = atts.filter(a => a.kind === 'code').map(a => `<div>⌘ ${esc(a.name)}</div>`).join('');
    const originals = atts.filter(a => a.kind === 'code' && a.text && /<\/?[a-z][^>]*>/i.test(a.text))
      .map(a => Preview.card(Preview.register(a.text, null,
        /max-width\s*:\s*(?:[0-4]\d\d)px/i.test(a.text) ? 'Mobile' : 'Desktop',
        /max-width\s*:\s*(?:[0-4]\d\d)px/i.test(a.text) ? { width: 390, height: 700 } : { width: 1440, height: 700 },
        { label: 'Your HTML, rendered safely. Scripts do not run.' }))).join('');
    d.innerHTML = `<div class="bubble">${imgs}<div class="bubbletext">${files}${esc(text)}</div>${originals}</div>`;
    this.messages.appendChild(d); Preview.mount(d); this.scroll(true);
    return d;
  },
  queue(item) {
    const stack = $('#queueStack');
    const row = document.createElement('div');
    row.className = 'queuerow'; row.dataset.queueRow = item.id;
    const names = item.usable.map(a => a.name).filter(Boolean);
    const preview = names.length ? `${item.text} · ${names.join(', ')}` : item.text;
    row.innerHTML = `<span class="queuelabel">Queued</span><button type="button" class="queuepreview" data-action="queue-edit" data-id="${item.id}" title="Edit queued message: ${esc(preview)}" aria-label="Edit queued message">${esc(preview)}</button>` +
      `<button type="button" class="queuesteer" data-action="interrupt" data-id="${item.id}" aria-label="Steer now, interrupt current check" title="Steer now, interrupt">Steer</button>` +
      `<button type="button" class="queuedel" data-action="queue-delete" data-id="${item.id}" aria-label="Delete queued message" title="Delete queued message">` +
      `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`;
    stack.appendChild(row); stack.hidden = false;
    $('#composerStack').classList.add('has-queue');
    item.queueRow = row;
  },
  queueRemove(item) {
    if (item.queueRow) item.queueRow.remove();
    item.queueRow = null;
    const stack = $('#queueStack');
    if (!stack.children.length) { stack.hidden = true; $('#composerStack').classList.remove('has-queue'); }
  },
  queueClear() {
    const stack = $('#queueStack'); stack.innerHTML = ''; stack.hidden = true;
    $('#composerStack').classList.remove('has-queue');
  },
  thinkingStart() {
    const d = document.createElement('div'); d.className = 'msg thinking';
    d.innerHTML = `<button class="thead" aria-expanded="true">${matrix()}<span>Thinking</span></button><div class="steps"><div class="stepsin" aria-live="polite"></div></div>`;
    this.messages.appendChild(d); this.scroll();
    return { el: d, inner: d.querySelector('.stepsin'), count: 0, t0: Date.now(),
      queue: [], timer: 0, lastRevealAt: 0, drainWaiters: [],
      reduced: window.matchMedia('(prefers-reduced-motion: reduce)').matches };
  },
  thinkingReveal(t, row) {
    const prev = t.inner.querySelector('.step.current');
    if (prev) { prev.classList.remove('current'); prev.classList.add('settled'); }
    // Row takes its final height the moment it is appended (height
    // reserved in CSS), only opacity/transform animate. Append and
    // the batched scroll land in the same frame, before paint, so
    // the page never paints an intermediate shifted layout.
    t.inner.appendChild(row);
    if (t.reduced) row.classList.add('in');
    else requestAnimationFrame(() => row.classList.add('in'));
    this.scroll();
  },
  thinkingDrain(t) {
    t.timer = 0;
    const row = t.queue.shift();
    if (row) { t.lastRevealAt = performance.now(); this.thinkingReveal(t, row); }
    if (t.queue.length) {
      t.timer = setTimeout(() => this.thinkingDrain(t), t.reduced ? 0 : 220);
    } else {
      const waiters = t.drainWaiters.splice(0);
      waiters.forEach(resolve => resolve());
    }
  },
  thinkingStep(t, label, detail) {
    // Collapse retries: a retry/cooling/waiting line for the same
    // stage replaces the previous one in place, whatever model it
    // names, instead of stacking a loop of near-identical rows.
    const key = /^(Retrying|Waiting|Gemini|GLM|Both providers)/.test(label)
      ? label.replace(/with (Helium|Hydrogen|Flash-Lite|Flash|GLM)$/, 'with *')
          .replace(/\d+s/g, 'Ns')
      : null;
    if (key && t.lastKey === key && t.lastRow) {
      t.lastRow.innerHTML = `<div class="stepin"><span class="slabel">${esc(label)}</span>${detail ? `<small>${esc(detail)}</small>` : ''}</div>`;
      this.scroll();
      return;
    }
    const r = document.createElement('div'); r.className = 'step current';
    r.innerHTML = `<div class="stepin"><span class="slabel">${esc(label)}</span>${detail ? `<small>${esc(detail)}</small>` : ''}</div>`;
    t.lastKey = key; t.lastRow = r;
    t.count++;
    t.queue.push(r);
    if (!t.timer) {
      const wait = t.reduced ? 0 : Math.max(0, 220 - (performance.now() - t.lastRevealAt));
      t.timer = setTimeout(() => this.thinkingDrain(t), wait);
    }
  },
  async thinkingDone(t, interrupted = false) {
    if (interrupted) {
      clearTimeout(t.timer); t.timer = 0; t.queue.length = 0;
      t.drainWaiters.splice(0).forEach(r => r());
      const last = t.inner.querySelector('.step.current');
      if (last) { last.classList.remove('current'); last.classList.add('settled'); }
      t.el.classList.add('done');
      const head = t.el.querySelector('.thead');
      head.innerHTML = `${matrix()}<span>Thought interrupted</span><span>›</span>`;
      head.setAttribute('aria-expanded', 'false');
      head.onclick = () => {
        const collapsed = t.el.classList.toggle('collapsed');
        head.setAttribute('aria-expanded', String(!collapsed));
      };
      requestAnimationFrame(() => t.el.classList.add('collapsed'));
      return;
    }
    if (t.queue.length || t.timer) {
      await new Promise(resolve => t.drainWaiters.push(resolve));
    }
    // Final line settles before the section collapses to Thought.
    if (!t.reduced && t.count) await new Promise(r => setTimeout(r, 300));
    const last = t.inner.querySelector('.step.current');
    if (last) { last.classList.remove('current'); last.classList.add('settled'); }
    t.el.classList.add('done');
    const head = t.el.querySelector('.thead');
    head.innerHTML = `${matrix()}<span>Thought for ${Math.max(1, Math.round((Date.now() - t.t0) / 1000))}s, ${t.count} steps</span><span>›</span>`;
    head.setAttribute('aria-expanded', 'false');
    head.onclick = () => {
      const collapsed = t.el.classList.toggle('collapsed');
      head.setAttribute('aria-expanded', String(!collapsed));
    };
    requestAnimationFrame(() => t.el.classList.add('collapsed'));
    if (!t.reduced) await new Promise(r => setTimeout(r, 360));
  },
  fixBlock(v, beforeImg) {
    const id = Preview.register(v.fix_html, beforeImg, v.scope || this.beforeScope, v.viewport, { beforeHtml: this.beforeHtml || null });
    this.lastFixId = id;
    return `${Preview.card(id)}
      <div class="codewrap" id="code-${id}" hidden><pre>${esc(v.fix_html)}</pre></div>`;
  },
  proof(p) { return `<div class="proof">${p.map(x => `<div><b>${x[0]}</b><span>${x[1]}</span></div>`).join('')}</div>`; },
  agent(html, replaceEl = null) {
    const d = document.createElement('div'); d.className = 'msg';
    // Replacing the interim card = final settle (breathing stops).
    if (replaceEl && replaceEl.classList && replaceEl.classList.contains('interim'))
      d.classList.add('settled');
    d.innerHTML = `<div class="card">${html}</div>`;
    if (replaceEl && replaceEl.parentNode) replaceEl.replaceWith(d);
    else this.messages.appendChild(d);
    Preview.mount(d); this.scroll(); return d;
  },
  repairHeartbeat(elapsedS) {
    const el = this.lastVerdictEl &&
      this.lastVerdictEl.querySelector('[data-repair-elapsed]');
    if (el) el.textContent = `${elapsedS}s elapsed.`;
  },
  dissection(v) {
    const d=v.dissection; if(!d) return '';
    const b=d.brief||{}, ideal=d.ideal_outcome||{}, g=d.gaze||{}, subj=g.subjective||{};
    const score=d.score||{total:0,breakdown:[]};
    const conf=b.confidence||{};
    const confLine=['user','job','biggest_interest','current_step','desired_next_step','business_goal']
      .filter(k=>conf[k]).map(k=>`${k.replaceAll('_',' ')}: ${conf[k]}`).join(' · ');
    const unread=(v.inventory&&v.inventory.unread)||[];
    const delta=d.repair_score!=null?d.repair_score-score.total:null;
    const std=d.score_standard||{};
    // Verdict first, report collapsed: Keep/Fix and any blocking
    // human input stay visible; brief, ideal, gaze and score are
    // evidence behind one disclosure, same for FAIL/PASS/ESCALATE.
    const keepFix=`<div class="keepfix">${(d.fix||[]).length&&v.decision!=='PASS'?`<div class="dsec fix"><h3>Fix</h3><ul>${d.fix.map(f=>`<li><b>${esc(f.element)}</b> ${esc(f.cause)} ${esc(f.change)}</li>`).join('')}</ul></div>`:''}
    ${(d.keep||[]).length?`<div class="dsec keep"><h3>Keep</h3><ul>${d.keep.map(k=>`<li>${esc(k)}</li>`).join('')}</ul></div>`:''}
</div>${d.human_input?`<p class="body"><b>Human input needed:</b> ${esc(d.human_input)}</p>`:''}`;
    const details=`<details class="dmore"><summary>Brief, gaze and score ${score.total}/100${d.repair_score!=null?` to ${d.repair_score}/100 (${delta>=0?'+':''}${delta})`:''}</summary>
    <div class="dsec"><h3>Who this is for${b.corrected_from_inventory?' (corrected from screen)':' (blinded brief)'}</h3><p>${esc(b.user||'')}</p><p>${esc(b.job||'')} Biggest interest: ${esc(b.biggest_interest||'')}</p><p>Now: ${esc(b.current_step||'')} Next: ${esc(b.desired_next_step||'')}</p>
    ${confLine?`<p><b>Confidence per claim:</b> ${esc(confLine)}</p>`:''}
    ${unread.length?`<p><b>Unread, not invented:</b> ${esc(unread.join('; '))}</p>`:''}</div>
    <div class="dsec"><h3>Now to ideal</h3><p><b>Now:</b> ${esc(ideal.status_quo||'')}</p><p><b>Ideal:</b> ${esc(ideal.happy||'')}</p><p>${esc(ideal.journey||'')}</p></div>
    <div class="dsec"><h3>Predicted eye journey, not measured</h3><p>${esc(g.landing||'')}</p><ul>${(g.journey||[]).map(j=>`<li>${esc(j.point)} <span>(${esc(j.alertness)})</span> ${esc(j.effect)}</li>`).join('')}</ul>
    <p>Predicted end action: ${esc(g.objective_action||'none')} · ${esc(g.time_spent||'')} · clarity ${esc(subj.clarity||'')}</p><p>${esc(g.alignment||'')}</p></div>
    <div class="dsec"><h3>Score before ${score.total}/100${d.repair_score!=null?` · after ${d.repair_score}/100 (${delta>=0?'+':''}${delta})`:''}</h3>
    <p>Same rubric, same model standard${std.model?` (${esc(std.model)}${std.rescore_model&&std.rescore_model!==std.model?' → '+esc(std.rescore_model):''})`:''}. Pass needs +15 and no critical issue.</p>
    ${(score.breakdown||[]).map(x=>`<div class="scorerow"><span>${esc(x.part)}</span><span>${x.points}/${x.max}</span></div><div class="scorebar"><i style="width:${Math.round(100*x.points/Math.max(1,x.max))}%"></i></div><p>${esc(x.why)}</p>`).join('')}
    ${(d.critical_issues||[]).length?`<p><b>Critical issues:</b> ${esc(d.critical_issues.join('; '))}</p>`:''}</div></details>`;
    this._dissectionDetails=d.score?details:''; return `<div class="dissect">${keepFix}</div>`;
  },
  interim(it) {
    // Early read under the thinking timeline: muted label, focal
    // draft, evidence read so far, no actions until the final
    // verdict replaces this card in place. Never saved to history.
    const el = this.agent(`<p class="interimlabel"><span class="interimdot" aria-hidden="true"></span><span class="interimtext">${esc(it.label || 'Early read')}</span></p>
      <div class="focal interimfocal">${esc(it.focal || '')}</div>
      ${(it.evidence || []).length ? `<div class="evidence">${it.evidence.map(e =>
        `<div class="evrow interimev">${esc(e)}</div>`).join('')}</div>` : ''}
      <p class="scopenote">${esc(it.note || 'Interim only. Final verdict replaces this.')}</p>`,
      this.interimEl || null);
    el.classList.remove('settled'); // a refreshed interim keeps breathing
    el.classList.add('interim');
    this.interimEl = el;
    return el;
  },
  clearInterim() {
    if (this.interimEl) this.interimEl.remove();
    this.interimEl = null;
  },
  verdict(v, beforeImg, replaceEl = null) {
    this.lastVerdict = v;
    const cls = v.decision === 'FAIL' ? 'fail' : v.decision === 'PASS' ? 'pass' : 'esc';
    // Dissection Fix already names element/cause/change; repeating the
    // same points as numbered evidence + Fix text scatters the read.
    const hasFixList = !!(v.dissection && (v.dissection.fix || []).length && v.decision !== 'PASS');
    let extra = '';
    if (v.decision === 'FAIL' && v.sample) extra = `
      <div class="evidence"><div class="shot">Total today <b>£24</b><div class="pay2">Pay £24</div>
      <button class="pin" style="right:18px;bottom:22px" aria-label="Evidence: contrast">Contrast</button>
      <button class="pin" style="left:18px;bottom:22px" aria-label="Evidence: tap target">Tap target</button></div>
      <div class="evrow"><b>Contrast.</b> <span>Grey text on a grey button at the payment moment.</span></div>
      <div class="evrow"><b>Tap target.</b> <span>32px tall, small for one thumb next to the total.</span></div></div>
      <p class="body">Fix: ${esc(v.fix_text)}</p>
      ${this.fixBlock(v, beforeImg)}
      <div class="actions"><button class="primary" data-action="approve">Approve repair</button>
      <button class="ghost" data-action="view-code">View code</button>
      <button class="ghost" data-action="reject">Reject</button>
      <button class="ghost" data-action="escalate">Escalate</button></div>
`;
    if (v.decision === 'FAIL' && !v.sample && v.repair_status === 'building') extra = `
      ${!hasFixList && (v.evidence || []).length ? `<div class="evidence">${v.evidence.map(e =>
        `<div class="evrow">${esc(e)}</div>`).join('')}</div>` : ''}
      ${!hasFixList && v.fix_text ? `<p class="body">Fix: ${esc(v.fix_text)}</p>` : ''}
      <div class="evidence repairpending"><div class="evrow"><span><b>Building repair.</b> <span data-repair-elapsed>Same layout and content, only the failing parts change.</span></span></div></div>
      <div class="actions"><button class="ghost" data-action="reject">Reject</button></div>`;
    if (v.decision === 'FAIL' && !v.sample && (v.repair_status === 'failed' || v.repair_status === 'timeout')) extra = `
      <div class="evidence"><div class="evrow"><span>${v.repair_status === 'timeout'
        ? '<b>Repair timed out upstream.</b> Gemini did not return a repair, so no repair is shown. The critique above stands.'
        : '<b>Repair failed its own check.</b> The rebuilt screen still had unreadable text, so no repair is shown for approval.'}</span></div>
      ${(v.repair_failures || []).map(f => `<div class="evrow">${esc(f)}</div>`).join('')}</div>
      <div class="critiquebody" hidden>
      ${!hasFixList && (v.evidence || []).length ? `<div class="evidence">${v.evidence.map(e =>
        `<div class="evrow">${esc(e)}</div>`).join('')}</div>` : ''}
      ${v.fix_text ? `<p class="body">Fix: ${esc(v.fix_text)}</p>` : ''}</div>
      <div class="actions"><button class="primary" data-action="retry-repair">Try repair again</button>
      <button class="ghost" data-action="view-critique">View critique</button>
      <button class="ghost" data-action="wireframe">Simplified wireframe</button></div>`;
    if (v.decision === 'FAIL' && !v.sample && !['failed','timeout','building'].includes(v.repair_status)) extra = `
      ${!hasFixList && (v.evidence || []).length ? `<div class="evidence">${v.evidence.map(e =>
        `<div class="evrow">${esc(e)}</div>`).join('')}</div>` : ''}
      ${!hasFixList && v.fix_text ? `<p class="body">Fix: ${esc(v.fix_text)}</p>` : ''}
      ${v.fix_html ? this.fixBlock(v, beforeImg) : ''}
      <div class="actions">${v.fix_html ? (v.action_state === 'repair-approved'
        ? '<button class="primary" disabled>Repair approved</button>'
        : '<button class="primary" data-action="approve-live">Approve repair</button>') : ''}
      ${v.fix_html ? '<button class="ghost" data-action="view-code">View code</button>' : ''}
      ${v.action_state === 'rejected' ? '<span class="body">Rejected</span>' : '<button class="ghost" data-action="reject">Reject</button>'}</div>`;
    if (v.decision === 'PASS') extra = `
      <p class="body"><b>Signed verdict</b><br>${esc(v.signature)}</p>
      <div class="actions"><button class="primary" data-action="copy-verdict">Copy signed verdict</button>
      <button class="ghost" data-action="new">New check</button></div>`;
    if (v.decision === 'ESCALATE') extra = v.action_state === 'sent-reviewer'
      ? `<div class="actions"><button class="primary" disabled>Sent to reviewer</button></div>`
      : v.action_state === 'rejected'
      ? `<p class="body">Verdict rejected. Lesson noted.</p>`
      : `
      <div class="actions"><button class="primary" data-action="send-reviewer">Send to a human reviewer</button>
      <button class="ghost" data-action="reject">Reject verdict</button></div>`;
    const dissect=this.dissection(v); const details=this._dissectionDetails||''; this._dissectionDetails='';
    // One read sequence, one focal point: decision word plain inside
    // the focal sentence, proof numbers supporting it, one why,
    // Fix then Keep in a single column, preview, one primary action,
    // scope note demoted after the action, collapsed details last.
    // No small meta text sits above the focal.
    const el = this.agent(`<div class="focal"><span class="verdictword ${cls}">${v.decision}.</span> ${esc(v.focal)}</div>${(v.proof && v.proof.length) ? this.proof(v.proof) : ''}
      <p class="body why">${esc(v.reasoning)}</p>${dissect}${extra}${v.scope_note ? `<p class="scopenote">${esc(v.scope_note)}</p>` : ''}${details}`, replaceEl);
    this.lastVerdictEl = el;
    return el;
  }
};

const slimVerdict = v => ({ decision: v.decision, focal: v.focal, reasoning: v.reasoning,
  proof: v.proof || [], scope_note: v.scope_note || '',
  evidence: v.evidence || [], fix_text: v.fix_text || '',
  fix_html: (v.fix_html || '').slice(0, 60000),
  repair_status: v.repair_status || null, repair_failures: v.repair_failures || [],
  signature: v.signature || '', scope: v.scope || null, viewport: v.viewport || null,
  action_state: v.action_state || null,
  dissection: v.dissection ? { keep: v.dissection.keep || [], fix: v.dissection.fix || [],
    human_input: v.dissection.human_input || '' } : null });

/* Original user message, saved with history and the background job
   so restore shows the exact bubble the user sent, never a generic
   'Question' / 'Image check' label. Images keep filename, mime and
   original dimensions plus a small thumbnail (bubble renders 240px
   wide, 480 covers retina); the full image is not stored. */
async function thumbnail(dataUrl) {
  try {
    const img = new Image();
    await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = reject; img.src = dataUrl; });
    const scale = Math.min(1, 480 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * scale));
    c.height = Math.max(1, Math.round(img.naturalHeight * scale));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    const thumb = c.toDataURL('image/jpeg', 0.72);
    return thumb.length <= 160000 ? thumb : null;
  } catch { return null; }
}
async function buildUserMeta(text, usable = []) {
  const attachments = [];
  for (const a of usable) {
    if (a.kind === 'image') attachments.push({ kind: 'image', name: a.name, mime: a.mime,
      width: a.width || 0, height: a.height || 0, thumb: await thumbnail(a.dataUrl) });
    else if (a.kind === 'code') attachments.push({ kind: 'code', name: a.name, size: a.size || 0,
      text: (a.text || '').length <= 40000 ? a.text : '' });
  }
  return { text, attachments };
}
// History row label: the user's own words; filename only when the
// text is the default upload prompt.
const userDisplayName = (user, fallback) => {
  const text = String(user?.text || '').trim();
  if (text && text !== 'Check this UI') return text.replace(/\s+/g, ' ').slice(0, 80);
  return user?.attachments?.[0]?.name || text || fallback || 'Check';
};
// Rebuild Render.user attachments from saved meta, exact bubble.
const restoreAttachments = user => (user?.attachments || []).map(a =>
  a.kind === 'image'
    ? { kind: 'image', name: a.name, mime: a.mime, width: a.width, height: a.height, dataUrl: a.thumb }
    : { kind: 'code', name: a.name, text: a.text || '' }).filter(a => a.kind !== 'image' || a.dataUrl);

/* ---------- 8. Controller layer ---------- */
const Controller = {
  seq: 0,
  setBusy(busy) {
    Store.set({ busy });
    document.body.classList.toggle('busy', busy);
    $('#input').placeholder = busy ? 'Queue a follow-up...' : 'Ask about this UI';
    syncSendBtn();
  },
  recordHistory(run, patch) {
    // Every sent check is saved at once, then updated in place.
    // Verdict-only saving lost direct, failed and left-early checks.
    const id = run?.historyId || run?.jobId || null;
    const base = { id, name: userDisplayName(run?.user), decision: 'RUNNING', at: Date.now(), jobId: run?.jobId || null, user: run?.user || null };
    const prev = Store.state.history.find(h => (id && (h.id === id || h.jobId === id)) || (run?.jobId && h.jobId === run.jobId));
    if (patch.verdict && prev?.verdict?.action_state && !patch.verdict.action_state)
      patch = { ...patch, verdict: { ...patch.verdict, action_state: prev.verdict.action_state } };
    const rest = Store.state.history.filter(h => !(id && (h.id === id || h.jobId === id)) && !(run?.jobId && h.jobId === run.jobId));
    const history = [{ ...base, ...patch }, ...rest].slice(0, 20);
    if (id) Render.currentHistoryId = id;
    Store.set({ history }); Persistence.save(history); Render.history(history);
  },
  setActionState(state) {
    const id = Render.currentHistoryId || Store.state.current?.historyId;
    if (!id) return;
    const history = Store.state.history.map(h => (h.id === id || h.jobId === id)
      ? { ...h, verdict: h.verdict ? { ...h.verdict, action_state: state } : h.verdict } : h);
    Store.set({ history }); Persistence.save(history); Render.history(history);
    if (Render.lastVerdict) Render.lastVerdict.action_state = state;
  },
  async runStream(stream, beforeImg, run, opts = {}) {
    this.setBusy(true);
    const t = Render.thinkingStart();
    if (run) run.thinking = t;
    // No client watchdog and no artificial time cap: a check runs
    // until Gemini returns or errors. The stop button aborts it.
    // Cloudflare/Gemini platform limits may still cut a very long
    // request; that surfaces as an error, never a fake result.
    try {
      for await (const ev of stream) {
        if (run && run.controller.signal.aborted) break;
        if (ev.type === 'job') {
          if (run) run.jobId = ev.id;
          if (run) { run.jobId = ev.id; if (ev.user) run.user = ev.user; this.recordHistory(run, { name: ev.name || userDisplayName(run.user), decision: 'RUNNING', jobId: ev.id }); }
        }
        if (ev.type === 'status') {
          const detail = ev.detail || '';
          if (detail.startsWith('Evidence from ')) Render.lastModel = detail.slice(14);
          if (ev.label.startsWith('Building repair with ')) Render.lastRepairModel = ev.label.slice(21);
          if (ev.label.startsWith('Rebuilding repair')) Render.lastRepairModel = Render.lastRepairModel || null;
          Render.thinkingStep(t, ev.label, detail);
        }
        if (ev.type === 'heartbeat') {
          Render.repairHeartbeat(ev.elapsed_s);
          const small = t.inner.querySelector('.step.current small');
          if (small) small.textContent = ev.detail;
        }
        if (ev.type === 'interim') {
          // Thinking stays; early read card sits below it.
          Render.interim(ev.interim || {});
        }
        if (ev.type === 'error') {
          if (run && run.historyId) this.recordHistory(run, { decision: 'FAILED' });
          await Render.thinkingDone(t);
          Render.agent(`<div class="focal">Check did not run.</div><p class="body">${esc(ev.message)}</p>`,
            Render.interimEl || null);
          Render.interimEl = null;
        }
        if (ev.type === 'critique') {
          // Final critique replaces the interim card in place;
          // repair then updates the same card when it lands.
          Render.verdict(ev.verdict, beforeImg, Render.interimEl || null);
          Render.interimEl = null;
          if (run) this.recordHistory(run, { name: userDisplayName(run.user, ev.historyName), decision: ev.verdict.decision, verdict: slimVerdict(ev.verdict) });
        }
        if (ev.type === 'repair') {
          Render.verdict(ev.verdict, beforeImg, Render.lastVerdictEl);
          if (run) this.recordHistory(run, { name: userDisplayName(run.user, ev.historyName), decision: ev.verdict.decision, verdict: slimVerdict(ev.verdict) });
          await Render.thinkingDone(t);
        }
        if (ev.type === 'verdict') {
          await Render.thinkingDone(t);
          Render.verdict(ev.verdict, beforeImg, Render.interimEl || null);
          Render.interimEl = null;
          if (run) this.recordHistory(run, { name: userDisplayName(run.user, ev.historyName), decision: ev.verdict.decision, verdict: slimVerdict(ev.verdict) });
        }
      }
      if (run && run.controller.signal.aborted) {
        if (run.historyId && !Store.state.history.find(h => h.id === run.historyId && h.verdict)) this.recordHistory(run, { decision: 'STOPPED' });
        Render.clearInterim();
        await Render.thinkingDone(t, true);
      }
    } catch (err) {
      if (err && err.name === 'AbortError') {
        Render.clearInterim();
        await Render.thinkingDone(t, true);
      } else {
        await Render.thinkingDone(t);
        Render.agent(`<div class="focal">Check did not run.</div><p class="body">${esc(err && err.message || 'Try again.')}</p>`);
      }
    }
  },
  // One active resume per page load (2027-01-02: leaving and
  // returning replayed Question and Image check thinking twice).
  // visibilitychange + pageshow + tapping a RUNNING row all call
  // resumeJob; the same job id resumes once, ever, in this page.
  resumedJobIds: new Set(),
  pruneStaleRunning(keepJobId = null) {
    // Only the latest saved job may be RUNNING. Older RUNNING
    // records are stale leftovers, never restored or replayed.
    const history = Store.state.history.map(h =>
      h.decision === 'RUNNING' && !(keepJobId && h.jobId === keepJobId) && Store.state.current?.historyId !== h.id
        ? { ...h, decision: 'STOPPED' } : h);
    if (JSON.stringify(history) !== JSON.stringify(Store.state.history)) {
      Store.set({ history }); Persistence.save(history); Render.history(history);
    }
    return history;
  },
  async resumeJob(job) {
    if (!job || !job.id) { this.pruneStaleRunning(null); return false; }
    // Restore only the latest saved job; anything else is stale.
    const latest = Persistence.loadJob();
    if (!latest || latest.id !== job.id) { this.pruneStaleRunning(latest?.id || null); return false; }
    if (this.resumedJobIds.has(job.id) || Store.state.busy || Store.state.current) return false;
    this.resumedJobIds.add(job.id);
    const run = { id: 'resume', controller: new AbortController(), interrupted: false, jobId: job.id, user: job.user || null };
    Store.set({ current: run });
    $('#empty').style.display = 'none';
    if (job.user) Render.user(job.user.text, restoreAttachments(job.user));
    else Render.user(job.name || 'Check this UI');
    run.historyId = job.id; this.recordHistory(run, { name: userDisplayName(job.user, job.name), decision: 'RUNNING', at: job.at || Date.now(), jobId: job.id });
    try {
      await this.runStream(Transport.pollJob(job.id, run.controller.signal), null, run);
    } finally {
      if (Store.state.current === run) Store.set({ current: null });
      this.setBusy(false);
      // Finished, errored or stopped: no RUNNING record survives.
      this.pruneStaleRunning(Persistence.loadJob()?.id || null);
    }
    return true;
  },
  async runItem(item) {
    this.lastItem = item;
    const run = { id: item.id, controller: new AbortController(), interrupted: false };
    Store.set({ current: run });
    Render.queueRemove(item);
    if (!item.rendered) Render.user(item.text, item.usable);
    item.user = item.user || await buildUserMeta(item.text, item.usable);
    run.user = item.user; run.historyId = item.id;
    this.recordHistory(run, { decision: 'RUNNING' });
    item.rendered = true;
    const payload = {
      model: ModelPref.current(),
      message: (item.contextNote ? item.contextNote + '\n\n' : '') + item.text,
      attachments: item.usable.map(a => a.kind === 'image'
        ? { kind: 'image', name: a.name, mime: a.mime, data_url: a.dataUrl, width: a.width || 0, height: a.height || 0 }
        : { kind: 'code', name: a.name, text: a.text })
    };
    const beforeImg = (item.usable.find(a => a.kind === 'image') || {}).dataUrl || null;
    const codeAtt = item.usable.find(a => a.kind === 'code' && a.text);
    Render.beforeHtml = codeAtt ? codeAtt.text : null;
    Render.beforeScope = codeAtt && /max-width\s*:\s*(?:[0-4]\d\d)px/i.test(codeAtt.text) ? 'Mobile' : 'Desktop';
    try {
      await this.runStream(Transport.checkLive(payload, run.controller.signal, item.user), beforeImg, run);
    } finally {
      if (Store.state.current === run) Store.set({ current: null });
      const next = Store.state.injectNext || Store.state.queue.shift() || null;
      Store.set({ injectNext: null });
      if (next) { this.runItem(next); }
      else this.setBusy(false);
    }
  },
  interrupt(id) {
    const idx = Store.state.queue.findIndex(q => q.id === id);
    if (idx < 0) return;
    const [item] = Store.state.queue.splice(idx, 1);
    item.contextNote = '[User interrupted the previous check to send this now. Prioritise this message.]';
    if (item.queueRow) {
      item.queueRow.querySelector('.queuelabel').textContent = 'Steering';
      item.queueRow.querySelector('.queuesteer').disabled = true;
      item.queueRow.querySelector('.queuedel').disabled = true;
    }
    Store.set({ injectNext: item });
    const current = Store.state.current;
    if (current) { current.interrupted = true; current.controller.abort(); }
    else { Store.set({ injectNext: null }); this.runItem(item); }
  },
  async retryRepair() {
    if (Store.state.busy) return;
    const v = Render.lastVerdict;
    const item = this.lastItem;
    Render.user('Try repair again');
    if (!v || v.decision !== 'FAIL' || (!v.inventory && !item)) {
      if (item) this.runItem({ ...item, id: 'q' + (++this.seq), rendered: true });
      return;
    }
    const beforeImg = item
      ? ((item.usable.find(a => a.kind === 'image') || {}).dataUrl || null) : null;
    // Same card back to building state, heartbeat updates elapsed.
    Render.verdict({ ...v, fix_html: '', repair_status: 'building' },
      beforeImg, Render.lastVerdictEl);
    const run = { id: 'repair' + (++this.seq), controller: new AbortController(), interrupted: false };
    Store.set({ current: run });
    const payload = {
      model: ModelPref.current(),
      mode: 'repair', message: 'Try repair again',
      verdict: { ...v, fix_html: '' },
      attachments: item ? item.usable.filter(a => a.kind === 'code')
        .map(a => ({ kind: 'code', name: a.name, text: a.text })) : []
    };
    try {
      await this.runStream(Transport.checkLive(payload, run.controller.signal),
        beforeImg, run, { repairOnly: true });
    } finally {
      if (Store.state.current === run) Store.set({ current: null });
      const next = Store.state.injectNext || Store.state.queue.shift() || null;
      Store.set({ injectNext: null });
      if (next) this.runItem(next);
      else this.setBusy(false);
    }
  },
  deleteQueue(id) {
    const idx = Store.state.queue.findIndex(q => q.id === id);
    if (idx < 0) return;
    const [item] = Store.state.queue.splice(idx, 1);
    Render.queueRemove(item);
  },
  editQueue(id) {
    const idx = Store.state.queue.findIndex(q => q.id === id);
    if (idx < 0) return;
    const [item] = Store.state.queue.splice(idx, 1);
    Render.queueRemove(item);
    const input = $('#input');
    const draft = input.value.trim();
    input.value = draft ? item.text + '\n' + draft : item.text;
    if (item.usable && item.usable.length) {
      Store.set({ attachments: [...item.usable, ...Store.state.attachments] });
      Render.attachments(Store.state.attachments);
    }
    syncSendBtn(); input.focus();
  },
  async sample(kind) {
    if (Store.state.busy) return;
    Render.user(Domain.samples[kind].userText);
    const run = { id: 'sample', controller: new AbortController(),
      user: { text: Domain.samples[kind].userText, attachments: [] } };
    Store.set({ current: run });
    try { await this.runStream(Transport.checkSample(kind), null, run); }
    finally {
      Store.set({ current: null });
      const next = Store.state.injectNext || Store.state.queue.shift() || null;
      Store.set({ injectNext: null });
      if (next) this.runItem(next); else this.setBusy(false);
    }
  },
  approve() {
    Render.user('Approve repair');
    Render.agent(`<div class="focal">Repair diff. Nothing sent yet.</div>
      <div class="diff"><div><h4>Before</h4><div class="beforeBtn">Pay £24</div><p class="body">${Domain.repairDiff.before}</p></div>
      <div><h4>After</h4><div class="afterBtn">Pay £24</div><p class="body">${Domain.repairDiff.after}</p></div></div>
      <p class="body">I do not edit your build. Approval sends the repair to the builder agent. Then I check the deployed build again.</p>
      <div class="actions"><button class="primary" data-action="send-repair">Send repair to builder</button>
      <button class="ghost" data-action="new">Back</button></div>`);
  },
  async sendRepair() {
    if (Store.state.busy) return;
    Render.user('Send repair to builder');
    const run = { id: 'recheck', controller: new AbortController() };
    Store.set({ current: run });
    try { await this.runStream(Transport.recheck(), null, run); }
    finally {
      Store.set({ current: null });
      const next = Store.state.injectNext || Store.state.queue.shift() || null;
      Store.set({ injectNext: null });
      if (next) this.runItem(next); else this.setBusy(false);
    }
  },
  reject() {
    Render.agent(`<div class="focal">What was wrong?</div>
      <p class="body">Pick everything that applies. This becomes a candidate lesson, not a rule change on its own.</p>
      <div class="lessonpills" role="group" aria-label="What was wrong">
      ${Domain.lessonReasons.map(([code, label]) =>
        `<button type="button" class="lessonpill" data-action="lesson-reason" data-code="${code}" aria-pressed="false">${label}</button>`).join('')}
      </div>
      <div class="otherwrap" data-other-wrap><div class="otherin">
        <textarea class="othertext" data-other-text rows="3" aria-label="Describe what was wrong"
          placeholder="Tell me what happened. What should it have noticed or done instead?"></textarea>
      </div></div>
      <div class="actions"><button class="primary" data-action="save-lesson" disabled>Save lesson</button>
      <button class="ghost" data-action="cancel-lesson">Cancel</button></div>`);
  },
  async sendMessage() {
    const input = $('#input'); const text = input.value.trim();
    if (Store.state.busy && !text && !Store.state.attachments.length) {
      const current = Store.state.current;
      if (current) current.controller.abort();
      return;
    }
    const atts = Store.state.attachments;
    if (!text && !atts.length) return;
    // HTML buried in chat text becomes a code attachment; the
    // remaining prose is the instruction. Attachment route then
    // emits Early read, measured evidence and repair preview.
    const pasted = text ? extractPastedHtml(text) : null;
    const errors = atts.filter(a => a.kind === 'error');
    const usable = atts.filter(a => a.kind !== 'error');
    Store.set({ attachments: [] }); Render.attachments([]); input.value = '';
    if (errors.length && !usable.length && !text) {
      Render.user('Check this UI', usable);
      Render.agent(`<div class="focal">That file cannot be checked.</div><p class="body">${esc(errors[0].message)}</p>`);
      return;
    }
    if (pasted) usable.push({ kind: 'code', name: 'pasted.html',
      size: pasted.html.length, text: pasted.html, preview: pasted.html.slice(0, 600), pasted: true });
    const item = { id: 'q' + (++this.seq),
      text: (pasted ? pasted.prose : text) || 'Check this UI', usable, rendered: false };
    if (Store.state.busy) {
      Render.queue(item);
      Store.state.queue.push(item);
      input.focus();
      return;
    }
    await this.runItem(item);
  },
  newCheck() {
    const current = Store.state.current;
    Store.state.queue.length = 0;
    Render.queueClear();
    Store.set({ injectNext: null, attachments: [] });
    if (current) current.controller.abort();
    Render.messages.innerHTML = ''; $('#empty').style.display = 'block';
    Render.attachments([]); $('#input').value = ''; $('#input').focus();
  }
};

/* Wiring: DOM events become dispatched actions, nothing else. */
document.addEventListener('click', e => {
  const el = e.target.closest('[data-action]'); if (!el) return;
  Bus.dispatch({ type: el.dataset.action, kind: el.dataset.kind, index: el.dataset.index, el });
});
Bus.on('sample', a => Controller.sample(a.kind));
Bus.on('interrupt', a => Controller.interrupt(a.el.dataset.id));
Bus.on('queue-delete', a => Controller.deleteQueue(a.el.dataset.id));
Bus.on('queue-edit', a => Controller.editQueue(a.el.dataset.id));
Bus.on('new', () => { setDrawer(false); Controller.newCheck(); });
function setDrawer(open) {
  document.body.classList.toggle('drawer-open', open);
  const scrim = $('#drawerScrim');
  if (open) { scrim.hidden = false; requestAnimationFrame(() => document.body.classList.add('drawer-open')); }
  else setTimeout(() => { if (!document.body.classList.contains('drawer-open')) scrim.hidden = true; }, 300);
  const btn = $('#historyBtn'); if (btn) btn.setAttribute('aria-expanded', String(open));
  if (open) $('.drawerclose').focus({ preventScroll: true });
}
Bus.on('open-history', () => setDrawer(true));
Bus.on('close-history', () => setDrawer(false));
Bus.on('open-history-item', a => {
  const h = Store.state.history[+a.index]; if (!h) return;
  setDrawer(false);
  if (h.decision === 'RUNNING' && h.jobId) { Controller.resumeJob({ id: h.jobId, name: h.name, at: h.at, user: h.user || Persistence.loadJob()?.user || null }); return; }
  $('#empty').style.display = 'none';
  $('#messages').innerHTML='';
  if (h.user) Render.user(h.user.text, restoreAttachments(h.user));
  if (!h.verdict) { Render.agent(`<div class="focal">Check did not finish.</div><p class="body">Your message is saved here. Send it again to run the check.</p><div class="actions"><button class="primary" data-action="new">New check</button></div>`); return; }
  const v = h.verdict || {};
  Render.currentHistoryId = h.id || h.jobId || null;
  const codeAtt = (h.user?.attachments || []).find(a => a.kind === 'code' && a.text);
  Render.beforeHtml = codeAtt ? codeAtt.text : null;
  Render.beforeScope = 'Desktop';
  Render.verdict({ ...v, decision: h.decision }, null);
});
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function closeAnimated(el, ms = 220) {
  if (!el || el.hidden || el.classList.contains('closing')) return;
  if (reducedMotion()) { el.hidden = true; return; }
  el.classList.add('closing');
  setTimeout(() => { el.hidden = true; el.classList.remove('closing'); }, ms);
}
function openAnimated(el) { el.classList.remove('closing'); el.hidden = false; }
Bus.on('approve', () => Controller.approve());
Bus.on('approve-live', a => { Controller.setActionState('repair-approved'); a.el.textContent = 'Repair approved'; a.el.disabled = true;
  const id = Render.lastFixId;
  Render.agent(`<div class="focal">Approved. Here is the fix.</div>
    ${id ? Preview.card(id) : ''}
    <p class="body">Download it, put it in your build, then upload the new screen and I will check it again.</p>
    <div class="actions"><button class="primary" data-action="download-fix" data-id="${id || ''}">Download HTML</button>
    <button class="ghost" data-action="pick-image">Upload new screen</button></div>`); });
Bus.on('download-fix', a => Preview.download(a.el.dataset.id));
Bus.on('preview-toggle', a => Preview.toggle(a.el.dataset.id, a.el.dataset.view, a.el));
Bus.on('view-code', a => {
  const wrap = a.el.closest('.card').querySelector('.codewrap');
  if (!wrap) return;
  wrap.hidden = !wrap.hidden;
  a.el.textContent = wrap.hidden ? 'View code' : 'Hide code';
});
Bus.on('send-repair', () => Controller.sendRepair());
Bus.on('retry-repair', () => Controller.retryRepair());
Bus.on('view-critique', a => {
  const body = a.el.closest('.card').querySelector('.critiquebody');
  if (!body) return;
  body.hidden = !body.hidden;
  a.el.textContent = body.hidden ? 'View critique' : 'Hide critique';
});
Bus.on('wireframe', () => {
  const v = Render.lastVerdict || {};
  const hasFixList = !!(v.dissection && (v.dissection.fix || []).length && v.decision !== 'PASS');
  Render.user('Simplified wireframe');
  Render.agent(`<div class="focal">Simplified wireframe. This is not a repair.</div>
    <p class="body">${esc(v.focal || '')}</p>
    ${(v.proof && v.proof.length) ? Render.proof(v.proof) : ''}
    ${!hasFixList && (v.evidence || []).length ? `<div class="evidence">${v.evidence.map(e =>
      `<div class="evrow">${esc(e)}</div>`).join('')}</div>` : ''}
    <div class="actions"><button class="primary" data-action="retry-repair">Try repair again</button></div>`);
});
Bus.on('reject', () => { Controller.setActionState('rejected'); Controller.reject(); });
Bus.on('escalate', () => { Render.user('Escalate'); Render.verdict(Domain.samples.loud.verdict); });
Bus.on('send-reviewer', a => { Controller.setActionState('sent-reviewer'); a.el.textContent = 'Sent to reviewer'; a.el.disabled = true; });
Bus.on('copy-verdict', a => { navigator.clipboard && navigator.clipboard.writeText('PASS checkout-v2 Standard Joe Tao v1 hash 9f31c2'); a.el.textContent = 'Copied'; });
function lessonCard(el) { return el.closest('.card'); }
function refreshLesson(card) {
  if (!card) return;
  const selected = [...card.querySelectorAll('.lessonpill[aria-pressed="true"]')];
  const other = selected.some(p => p.dataset.code === 'other');
  const wrap = card.querySelector('[data-other-wrap]');
  if (wrap) wrap.classList.toggle('open', other);
  const text = (card.querySelector('[data-other-text]') || {}).value || '';
  const save = card.querySelector('[data-action="save-lesson"]');
  if (save) save.disabled = !(selected.length || text.trim());
}
Bus.on('lesson-reason', a => {
  const pressed = a.el.getAttribute('aria-pressed') === 'true';
  a.el.setAttribute('aria-pressed', String(!pressed));
  const card = lessonCard(a.el);
  refreshLesson(card);
  if (!pressed && a.el.dataset.code === 'other') {
    const box = card && card.querySelector('[data-other-text]');
    if (box) setTimeout(() => box.focus({ preventScroll: true }), 180);
  }
});
document.addEventListener('input', e => {
  if (e.target.matches('[data-other-text]')) refreshLesson(lessonCard(e.target));
});
Bus.on('cancel-lesson', a => {
  const card = lessonCard(a.el);
  if (card) card.closest('.msg').remove();
});
Bus.on('save-lesson', async a => {
  const card = lessonCard(a.el);
  const codes = [...card.querySelectorAll('.lessonpill[aria-pressed="true"]')]
    .map(p => p.dataset.code);
  const text = ((card.querySelector('[data-other-text]') || {}).value || '').trim();
  if (!codes.length && !text) return;
  a.el.disabled = true;
  card.querySelectorAll('.lessonpill').forEach(p => { p.disabled = true; });
  const box = card.querySelector('[data-other-text]'); if (box) box.disabled = true;
  const cancel = card.querySelector('[data-action="cancel-lesson"]'); if (cancel) cancel.remove();
  a.el.textContent = 'Lesson saved';
  // Whole case, built once: screen, critique, repair, correction.
  const episode = await Learning.buildEpisode(codes, text);
  Persistence.saveLesson({
    id: 'lesson-' + Date.now().toString(36), codes, text,
    verdict: episode.verdict, scope: episode.scope, focal: episode.focal,
    model: episode.model, repair_model: episode.repair_model,
    repair_gate: episode.repair_gate, prompt_version: episode.prompt_version,
    status: 'candidate', promoted: false, timestamp: new Date().toISOString()
  });
  Controller.pendingEpisode = episode;
  Render.agent(`<div class="focal">Share this case to improve the agent?</div>
    <p class="body">Shared: a smaller copy of your screen, the critique, the repair, and what you tapped wrong. No name, no account. You get a delete option straight after. One case does not change the standard. The same mistake repeated becomes a candidate lesson a human can approve.</p>
    <div class="actions"><button class="primary" data-action="share-case">Share case</button>
    <button class="ghost" data-action="keep-local">Keep on this device</button></div>`);
});
Bus.on('keep-local', a => {
  Controller.pendingEpisode = null;
  a.el.closest('.actions').remove();
  Render.agent('<p class="body">Kept on this device only. It still counts in your Lessons view here.</p>');
});
Bus.on('share-case', async a => {
  const episode = Controller.pendingEpisode;
  if (!episode) return;
  a.el.disabled = true; a.el.textContent = 'Sharing...';
  const result = await Learning.share(episode);
  Controller.pendingEpisode = null;
  a.el.closest('.actions').remove();
  if (result.state === 'shared') {
    Render.agent(`<div class="focal">Case shared. Thank you.</div>
      <p class="body">Stored anonymously as ${esc(result.id)}. If the same mistake keeps happening it becomes a candidate lesson. A human approves any change, then it enters the agent prompt with a new version.</p>
      <div class="actions"><button class="primary" data-action="show-lessons">See lessons</button>
      <button class="ghost" data-action="delete-shared" data-id="${esc(result.id)}">Delete shared case</button></div>`);
  } else if (result.state === 'queued') {
    Render.agent(`<div class="focal">Queued on this device.</div>
      <p class="body">Shared storage is not switched on yet, or the connection dropped. Your case is saved here and will send automatically when storage is live. Nothing was lost.</p>
      <div class="actions"><button class="primary" data-action="show-lessons">See lessons</button></div>`);
  } else {
    Render.agent(`<div class="focal">Share did not go through.</div>
      <p class="body">${esc(result.message || 'Try again.')} Your lesson is still saved on this device.</p>`);
  }
});
Bus.on('delete-shared', async a => {
  const id = a.el.dataset.id;
  const record = Persistence.loadShared().find(s => s.id === id);
  if (!record) { a.el.textContent = 'Already deleted'; a.el.disabled = true; return; }
  a.el.disabled = true; a.el.textContent = 'Deleting...';
  const ok = await Learning.deleteShared(id, record.token).catch(() => false);
  if (ok) {
    Persistence.saveShared(Persistence.loadShared().filter(s => s.id !== id));
    a.el.textContent = 'Shared case deleted';
  } else {
    a.el.disabled = false; a.el.textContent = 'Delete failed, try again';
  }
});
Bus.on('close-lessons', () => closeAnimated($('#lessonsModal')));
Bus.on('show-lessons', async () => {
  setDrawer(false);
  const modal = $('#lessonsModal');
  openAnimated(modal);
  $('#lessonsBody').innerHTML = '<p class="body">Counting mistakes...</p>';
  modal.querySelector('.modalclose').focus();
  const local = Learning.localCounts();
  const queued = Persistence.loadQueue().length;
  const sharedMine = Persistence.loadShared();
  const summary = await Learning.summary();
  const sharedCounts = summary && summary.clusters ? summary.clusters.counts : null;
  const storageLive = summary && summary.storage === 'kv';
  const rows = Domain.lessonReasons.map(([code, label]) => {
    const mine = local[code] || 0;
    const shared = sharedCounts ? (sharedCounts[code] || 0) : null;
    if (!mine && !shared) return '';
    return `<div class="evrow"><b>${mine + (shared || 0)}×</b> <span>${label}${shared !== null ? `, ${shared} shared` : ''}${mine ? `, ${mine} on this device` : ''}</span></div>`;
  }).join('');
  const candidates = summary && summary.candidate_lessons ? summary.candidate_lessons : [];
  const promoted = summary && summary.promoted_lessons ? summary.promoted_lessons : [];
  $('#lessonsBody').innerHTML = `
    <p class="body">${storageLive
      ? 'Shared cases are stored anonymously. Same mistake three times becomes a candidate lesson. A human approves it, then it enters the prompt with a new version.'
      : 'Shared storage is not switched on yet. Lessons count on this device, and shared cases queue here until storage is live.'}</p>
    ${rows ? `<div class="evidence">${rows}</div>` : '<p class="body">No lessons yet. Reject a verdict and pick what was wrong.</p>'}
    ${candidates.length ? `<p class="body"><b>Candidate lessons</b></p><div class="evidence">${candidates.map(c =>
      `<div class="evrow"><b>${c.count}×</b> <span>${esc(c.label)}${c.severe ? ', severe' : ''}. ${esc(c.suggested_change)}</span></div>`).join('')}</div>` : ''}
    ${promoted.length ? `<p class="body"><b>Promoted into the prompt</b></p><div class="evidence">${promoted.map(p =>
      `<div class="evrow">${esc(p.lesson_text)}</div>`).join('')}</div>` : ''}
    ${queued ? `<p class="body">${queued} shared case${queued === 1 ? '' : 's'} queued on this device, will send when storage is live.</p>` : ''}
    ${sharedMine.length ? `<p class="body"><b>Your shared cases</b></p><div class="evidence">${sharedMine.map(s =>
      `<div class="evrow evrowaction"><span>${esc(s.id)} ${(s.codes || []).map(esc).join(', ')}</span><button class="ghost" data-action="delete-shared" data-id="${esc(s.id)}">Delete</button></div>`).join('')}</div>` : ''}
    <div class="actions"><button class="primary" data-action="export-lessons">Export JSON</button>
    <button class="ghost" data-action="close-lessons">Close</button></div>`;
});
Bus.on('export-lessons', async () => {
  const summary = await Learning.summary();
  const payload = {
    schema: 'open-ui-agent.lessons-export.v1',
    exported_at: new Date().toISOString(),
    prompt_version: summary ? summary.prompt_version : null,
    storage: summary ? summary.storage : 'unknown',
    local_counts: Learning.localCounts(),
    local_lessons: Persistence.loadLessons(),
    queued_shared_cases: Persistence.loadQueue().length,
    shared_summary: summary,
    note: 'Full eval dataset export is admin only: GET /api/feedback?view=export with x-admin-key.'
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url; a.download = 'open-ui-agent-lessons.json'; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
});
// BYOK: visitor keys for any provider live in this browser only
// (localStorage), join the request at send time, and are never
// stored or logged server-side. This list mirrors the server
// registry in functions/_lib/providers.mjs (id, label, default
// model); the server validates everything again.
const BYOK_PROVIDERS = [
  { id: 'gemini', label: 'Gemini', model: '' },
  { id: 'openai', label: 'OpenAI', model: 'gpt-4o' },
  { id: 'anthropic', label: 'Anthropic', model: 'claude-sonnet-4-5' },
  { id: 'openrouter', label: 'OpenRouter', model: 'openai/gpt-4o' },
  { id: 'deepseek', label: 'DeepSeek', model: 'deepseek-flash' },
  { id: 'qwen', label: 'Qwen', model: 'qwen3-vl-plus' },
  { id: 'mistral', label: 'Mistral', model: 'mistral-large-2512' },
  { id: 'xai', label: 'xAI', model: 'grok-4' },
  { id: 'glm', label: 'GLM', model: '' },
  { id: 'groq', label: 'Groq', model: 'meta-llama/llama-4-scout-17b-16e-instruct' },
  { id: 'together', label: 'Together', model: 'meta-llama/Llama-4-Scout-17B-16E-Instruct' },
  { id: 'fireworks', label: 'Fireworks', model: 'accounts/fireworks/models/qwen2p5-vl-72b-instruct' },
  { id: 'moonshot', label: 'Moonshot', model: 'moonshot-v1-32k-vision-preview' },
  { id: 'nvidia', label: 'NVIDIA', model: 'meta/llama-3.2-90b-vision-instruct' },
  { id: 'siliconflow', label: 'SiliconFlow', model: 'Qwen/Qwen2.5-VL-72B-Instruct' },
  { id: 'cohere', label: 'Cohere', model: 'command-a-vision-07-2025' },
  { id: 'custom', label: 'Custom endpoint', model: '' },
];
const Byok = {
  load() { return Persistence.loadByok(); },
  meta(id) { return BYOK_PROVIDERS.find(p => p.id === id) || BYOK_PROVIDERS[0]; },
  savedIds() {
    const { keys } = this.load();
    return BYOK_PROVIDERS.map(p => p.id).filter(id => keys[id]);
  },
  payload() {
    const { keys, models, customEndpoint, customAuth } = this.load();
    const out = { ...keys };
    const pickedModels = {};
    for (const id of Object.keys(keys)) {
      if (models[id]) pickedModels[id] = models[id];
    }
    if (Object.keys(pickedModels).length) out.models = pickedModels;
    if (keys.custom) {
      out.customEndpoint = customEndpoint;
      out.customAuth = customAuth;
    }
    return Object.keys(keys).length ? out : null;
  },
  statusText() {
    const labels = this.savedIds().map(id => this.meta(id).label);
    if (!labels.length) {
      return 'Using the built-in key. Add yours to run on your own quota.';
    }
    return 'Saved in this browser: ' + labels.join(', ') + '.';
  },
  validKey(key) { return key.length >= 10 && key.length <= 256 && !/\s/.test(key); },
  validModel(model) {
    return !model || /^[A-Za-z0-9][A-Za-z0-9._\-/:+]{0,119}$/.test(model);
  },
  validEndpoint(value) {
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' || url.username || url.password) return false;
      const host = url.hostname.toLowerCase();
      if (host === 'localhost' || host.endsWith('.local')
        || host.endsWith('.internal')) return false;
      const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\./);
      if (v4) {
        const a = Number(v4[1]), b = Number(v4[2]);
        if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254)
          || (a === 172 && b >= 16 && b <= 31)
          || (a === 192 && b === 168) || a >= 224) return false;
      }
      return true;
    } catch { return false; }
  },
};
function syncByokForm() {
  const id = $('#byokProvider').value;
  const saved = Byok.load();
  $('#byokEndpointWrap').hidden = id !== 'custom';
  $('#byokKey').value = saved.keys[id] || '';
  $('#byokModel').value = saved.models[id] || '';
  $('#byokModel').placeholder = id === 'custom'
    ? 'Model id your endpoint serves, required'
    : Byok.meta(id).model
      ? 'Default: ' + Byok.meta(id).model
      : 'Default model for this provider';
  document.querySelector('label[for="byokModel"]').hidden = id === 'gemini';
  $('#byokModel').hidden = id === 'gemini';
  if (id === 'custom') {
    $('#byokEndpoint').value = saved.customEndpoint || '';
    $('#byokAuth').value = saved.customAuth || 'bearer';
  }
  $('#byokStatus').textContent = Byok.statusText();
  const wrap = $('#byokSaved');
  wrap.textContent = '';
  for (const savedId of Byok.savedIds()) {
    const row = document.createElement('div');
    row.className = 'byokrow';
    const name = document.createElement('span');
    name.textContent = Byok.meta(savedId).label
      + (saved.models[savedId] ? ' · ' + saved.models[savedId] : '');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'byokremove';
    remove.textContent = 'Remove';
    remove.setAttribute('aria-label', 'Remove ' + Byok.meta(savedId).label + ' key');
    remove.addEventListener('click', () => {
      const next = Byok.load();
      delete next.keys[savedId];
      delete next.models[savedId];
      Persistence.saveByok(next);
      syncByokForm();
      refreshModelSelectors();
    });
    row.append(name, remove);
    wrap.appendChild(row);
  }
}
function openByok() {
  setDrawer(false);
  const select = $('#byokProvider');
  if (!select.options.length) {
    for (const p of BYOK_PROVIDERS) {
      const opt = document.createElement('option');
      opt.value = p.id;
      opt.textContent = p.label;
      select.appendChild(opt);
    }
    select.addEventListener('change', syncByokForm);
  }
  syncByokForm();
  openAnimated($('#byokModal'));
  select.focus({ preventScroll: true });
}
Bus.on('show-byok', openByok);
Bus.on('close-byok', () => closeAnimated($('#byokModal')));
Bus.on('save-byok', () => {
  const id = $('#byokProvider').value;
  const key = $('#byokKey').value.trim();
  const model = $('#byokModel').value.trim();
  const fail = (text) => { $('#byokStatus').textContent = text; };
  if (!Byok.validKey(key)) {
    fail('That key format looks wrong. Paste the full key with no spaces.');
    return;
  }
  if (!Byok.validModel(model)) {
    fail('That model id looks wrong. Use the exact id from your provider, or leave it empty for the default.');
    return;
  }
  const next = Byok.load();
  if (id === 'custom') {
    const endpoint = $('#byokEndpoint').value.trim();
    if (!Byok.validEndpoint(endpoint)) {
      fail('Endpoint must be a public https URL. Localhost and private addresses cannot be reached from the server.');
      return;
    }
    if (!model) {
      fail('Custom endpoint needs the model id your endpoint serves.');
      return;
    }
    next.customEndpoint = endpoint;
    next.customAuth = $('#byokAuth').value;
  }
  next.keys[id] = key;
  if (model && id !== 'gemini') next.models[id] = model;
  else delete next.models[id];
  Persistence.saveByok(next);
  syncByokForm();
  refreshModelSelectors();
  closeAnimated($('#byokModal'));
});
Bus.on('remove-byok', () => {
  const id = $('#byokProvider').value;
  const next = Byok.load();
  delete next.keys[id];
  delete next.models[id];
  Persistence.saveByok(next);
  syncByokForm();
  refreshModelSelectors();
});
$('#byokModal').addEventListener('click', e => { if (e.target.id === 'byokModal') closeAnimated(e.target); });

// Model selection, same method as JoeGPT: brand swaps to the active
// model on hover/open, chevron, quiet menu, choice persisted. Auto is
// best free model first; a picked model goes first, then fallback.
const ModelPref = {
  KEY: 'open-ui-agent.model.v1',
  OPTIONS: [
    { id: 'auto', label: 'Auto', note: 'Best first' },
    { id: 'gemini-helium', label: 'Helium', note: '' },
    { id: 'gemini-4-hydrogen', label: 'Hydrogen', note: '' },
    { id: 'gemini-3.8-flash', label: 'Flash', note: '' },
    { id: 'gemini-3.5-flash-lite', label: 'Flash-Lite', note: '' },
    { id: 'glm', label: 'GLM', note: 'Free fallback' },
  ],
  options() {
    const visitor = Byok.savedIds()
      .filter(id => id !== 'gemini' && id !== 'glm')
      .map(id => ({ id: 'byok:' + id, label: Byok.meta(id).label,
        note: 'Your key' }));
    return [...this.OPTIONS, ...visitor];
  },
  current() {
    try {
      const saved = localStorage.getItem(this.KEY);
      if (this.options().some(o => o.id === saved)) return saved;
    } catch {}
    return 'auto';
  },
  meta(id) { return this.options().find(o => o.id === id) || this.OPTIONS[0]; },
};
let refreshModelSelectors = () => {};
function initModelSelectors() {
  const wraps = [...document.querySelectorAll('.modelwrap')];
  const sync = () => {
    const meta = ModelPref.meta(ModelPref.current());
    wraps.forEach(w => {
      w.querySelector('.modelactive').textContent = meta.label;
      w.querySelector('.modelbtn').setAttribute('aria-label',
        'Model: ' + meta.label + (meta.note ? ', ' + meta.note.toLowerCase() : ''));
      w.querySelectorAll('.modelopt').forEach(o =>
        o.setAttribute('aria-selected', String(o.dataset.modelId === meta.id)));
    });
  };
  const closeAll = except => wraps.forEach(w => {
    if (w === except) return;
    w.classList.remove('open');
    closeAnimated(w.querySelector('.modelmenu'), 180);
    w.querySelector('.modelbtn').setAttribute('aria-expanded', 'false');
  });
  const buildMenu = (w) => {
    const menu = w.querySelector('.modelmenu');
    menu.textContent = '';
    ModelPref.options().forEach(item => {
      const opt = document.createElement('button');
      opt.type = 'button'; opt.className = 'modelopt';
      opt.setAttribute('role', 'option'); opt.dataset.modelId = item.id;
      const name = document.createElement('span'); name.textContent = item.label;
      opt.appendChild(name);
      if (item.note) { const n = document.createElement('small'); n.textContent = item.note; opt.appendChild(n); }
      opt.addEventListener('click', () => {
        try { localStorage.setItem(ModelPref.KEY, item.id); } catch {}
        sync(); closeAll(null);
        w.classList.add('peeking');
        setTimeout(() => w.classList.remove('peeking'), 900);
        btn.focus({ preventScroll: true });
      });
      menu.appendChild(opt);
    });
    const keyOpt = document.createElement('button');
    keyOpt.type = 'button'; keyOpt.className = 'modelopt byokopt';
    const keyName = document.createElement('span');
    keyName.textContent = Byok.payload() ? 'Your API key: on' : 'Use your own API key';
    keyOpt.appendChild(keyName);
    keyOpt.addEventListener('click', () => { closeAll(null); openByok(); });
    menu.appendChild(keyOpt);
  };
  wraps.forEach(w => {
    const btn = w.querySelector('.modelbtn'), menu = w.querySelector('.modelmenu');
    buildMenu(w);
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const open = menu.hidden || menu.classList.contains('closing');
      closeAll(w);
      if (open) openAnimated(menu); else closeAnimated(menu, 180);
      w.classList.toggle('open', open);
      btn.setAttribute('aria-expanded', String(open));
    });
    menu.addEventListener('click', e => e.stopPropagation());
  });
  refreshModelSelectors = () => { wraps.forEach(buildMenu); sync(); };
  document.addEventListener('click', () => closeAll(null));
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeAll(null); });
  sync();
}
initModelSelectors();
const plusWrap = $('#plusWrap'), plusBtn = $('#plusBtn'), plusMenu = $('#plusMenu');
function setPlus(open) {
  if (open) openAnimated(plusMenu); else closeAnimated(plusMenu, 180);
  plusWrap.classList.toggle('open', open);
  plusBtn.setAttribute('aria-expanded', String(open));
}
plusBtn.addEventListener('click', e => { e.stopPropagation(); setPlus(plusMenu.hidden || plusMenu.classList.contains('closing')); });
document.addEventListener('click', e => { if (!plusWrap.contains(e.target)) setPlus(false); });
$('#lessonsModal').addEventListener('click', e => { if (e.target.id === 'lessonsModal') closeAnimated(e.target); });
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  setPlus(false);
  setDrawer(false);
  closeAnimated($('#lessonsModal'));
  closeAnimated($('#byokModal'));
});
Bus.on('pick-image', () => { setPlus(false); $('#imgInput').click(); });
Bus.on('pick-code', () => { setPlus(false); $('#codeInput').click(); });
Bus.on('remove-attachment', a => {
  const list = [...Store.state.attachments]; list.splice(+a.index, 1);
  Store.set({ attachments: list }); Render.attachments(list);
});
const onboardingVisible = () => $('#empty').style.display !== 'none';
async function addFiles(imageFiles, codeFiles) {
  const fromOnboarding = onboardingVisible();
  const list = [...Store.state.attachments,
    ...await Attachments.readImages(imageFiles), ...await Attachments.readCode(codeFiles)];
  Store.set({ attachments: list }); Render.attachments(list);
  if (fromOnboarding && list.length) Controller.sendMessage();
  else $('#input').focus();
}
$('#imgInput').addEventListener('change', e => addFiles(e.target.files, []));
$('#codeInput').addEventListener('change', e => addFiles([], e.target.files));
const dropzone = $('#dropzone');
dropzone.addEventListener('click', e => {
  if (!e.target.closest('[data-action]')) $('#imgInput').click();
});
dropzone.addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('#imgInput').click(); }
});
document.addEventListener('paste', e => {
  const files = [...(e.clipboardData ? e.clipboardData.files : [])];
  if (!files.length) {
    // Pasted HTML in the composer becomes an attachment chip at
    // once; only the surrounding prose stays in the input.
    const pastedText = e.clipboardData ? e.clipboardData.getData('text') : '';
    const found = pastedText ? extractPastedHtml(pastedText) : null;
    if (found && e.target === $('#input')) {
      e.preventDefault();
      Store.set({ attachments: [...Store.state.attachments,
        { kind: 'code', name: 'pasted.html', size: found.html.length,
          text: found.html, preview: found.html.slice(0, 600), pasted: true }] });
      Render.attachments(Store.state.attachments);
      const input = $('#input');
      input.value = [input.value.trim(), found.prose].filter(Boolean).join('\n');
      syncSendBtn(); input.focus();
    }
    return;
  }
  e.preventDefault();
  const images = files.filter(f => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name));
  addFiles(images, files.filter(f => !images.includes(f)));
});
['dragenter','dragover'].forEach(ev => document.addEventListener(ev, e => {
  e.preventDefault(); document.body.classList.add('dragging');
}));
['dragleave','drop'].forEach(ev => document.addEventListener(ev, e => {
  e.preventDefault(); if (ev === 'drop' || !e.relatedTarget) document.body.classList.remove('dragging');
}));
document.addEventListener('drop', async e => {
  const files = [...(e.dataTransfer ? e.dataTransfer.files : [])];
  if (!files.length) return;
  const images = files.filter(f => f.type.startsWith('image/') || /\.(heic|heif)$/i.test(f.name));
  addFiles(images, files.filter(f => !images.includes(f)));
});
function syncSendBtn() {
  const has = Boolean($('#input').value.trim() || Store.state.attachments.length);
  document.body.classList.toggle('has-draft', has);
  $('#sendBtn').setAttribute('aria-label',
    Store.state.busy && !has ? 'Stop check' : Store.state.busy ? 'Queue message' : 'Send');
}
$('#input').addEventListener('input', syncSendBtn);
$('#composer').addEventListener('submit', e => { e.preventDefault(); Controller.sendMessage(); });
Controller.pruneStaleRunning(Persistence.loadJob()?.id || null);
Render.history(Store.state.history);
// Reconnect to the latest background job left running when Safari
// was backgrounded or closed. resumeJob dedupes by job id, so
// visibility/pageshow returns never replay it twice.
Controller.resumeJob(Persistence.loadJob());
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) Controller.resumeJob(Persistence.loadJob());
});
window.addEventListener('pageshow', () => Controller.resumeJob(Persistence.loadJob()));
// Queued shared cases retry when the app opens and when connection returns.
Learning.flushQueue();
window.addEventListener('online', () => Learning.flushQueue());
