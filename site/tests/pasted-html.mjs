import assert from 'node:assert';
import { readFileSync } from 'node:fs';
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const start = app.indexOf('/* PASTED_HTML_EXTRACTOR_START */');
const end = app.indexOf('/* PASTED_HTML_EXTRACTOR_END */');
assert(start >= 0 && end > start, 'extractor markers');
const extractPastedHtml = new Function(
  app.slice(start, end) + '\nreturn extractPastedHtml;')();

const dash = `<div class="dash" style="background:#eee"><h1>Revenue</h1>
<p style="color:#ccc">9999% growth</p>
<button style="font-size:10px;color:#ccc;background:#eee">Pay</button>
<button class="primary">Upgrade now</button><button class="primary">Start trial</button></div>`;

// Buried in prose
let r = extractPastedHtml(`please check this dashboard, is pay clear?\n${dash}\nthanks, mobile first`);
assert(r && r.html.includes('9999%'), 'buried fragment extracted');
assert(r.prose.includes('please check') && r.prose.includes('thanks'), 'prose kept');
assert(!r.prose.includes('<div'), 'html removed from prose');

// Full document buried
r = extractPastedHtml(`look:\n<!doctype html><html><head><style>.a{color:red}</style></head><body><main class="a"><h1>Hi</h1><button>Go</button></main></body></html>\nfix it`);
assert(r && r.html.startsWith('<!doctype'), 'full doc extracted');
assert(r.prose.includes('look:') && r.prose.includes('fix it'));

// Code fence
r = extractPastedHtml('check:\n```html\n<section class="hero"><h1>Hi</h1><button>Go</button></section>\n```\nplease');
assert(r && r.html.includes('hero'), 'fence extracted');
assert(r.prose.includes('check:') && r.prose.includes('please'), 'fence prose');

// False positives stay questions
assert.strictEqual(extractPastedHtml('why is my <button> so small on mobile?'), null);
assert.strictEqual(extractPastedHtml('should I use a <div> or a <section> here?'), null);
assert.strictEqual(extractPastedHtml('the <button class="pay">Pay</button> label is unclear, help?'), null);
assert.strictEqual(extractPastedHtml('no html at all, just a question about hierarchy'), null);

console.log('pasted-html tests passed');
