// Extensions tests: state walker, published standard, failure dataset,
// regression memory. Run: node test-extensions.mjs
// Walker test serves fixtures/states.html locally and needs a Chrome binary;
// it skips (loudly) if none is found.
import { createServer } from 'node:http';
import { readFile, mkdtemp, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReferee } from './referee.mjs';
import { checkRendered } from './rendered.mjs';
import { walkUrlStates, findChrome } from './render.mjs';
import { createFailureDataset, anonymise, measuredBucket } from './dataset.mjs';
import { createRegressionStore, fingerprint } from './regression.mjs';

let failures = 0;
const check = (name, ok, extra = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${extra ? ' — ' + extra : ''}`);
  if (!ok) failures++;
};
const tmp = await mkdtemp(join(tmpdir(), 'referee-ext-'));

// ---- standard ----
const standard = JSON.parse(await readFile(new URL('./standard.json', import.meta.url), 'utf8'));
check('standard is joe-tao-v1 v1.0.0 frozen', standard.standard === 'joe-tao-v1' && standard.version === '1.0.0' && standard.status === 'frozen');
check('standard carries GND+TOK taste rules', standard.rules.length === 18 &&
  standard.rules.some(r => r.id === 'GND-05') && standard.rules.some(r => r.id === 'TOK-01'));
const referee = await createReferee();
const rec = await referee.submit_for_review({
  brief: { primary_cta: 'Apply' },
  artifacts: { dom_css: '<style>.a{color:#101014;background:#17171c}</style><p class="a">Hidden</p>' },
});
check('verdict trace cites standard + version',
  rec.trace.standard === 'joe-tao-v1' && rec.trace.standard_version === '1.0.0');

// ---- dataset ----
check('measured bucketing hides raw values',
  measuredBucket({ measured: '1.06:1' }) === 'contrast<1.5' &&
  measuredBucket({ measured: '13px gap x4' }) === 'px:12-16');
const ds = createFailureDataset(join(tmp, 'failures.jsonl'));
await ds.record(rec);
await ds.record({ verdict: 'PASS', findings: [], trace: { standard: 'joe-tao-v1' } });
const rows = await ds.rows();
const raw = JSON.stringify(rows);
check('dataset rows anonymised (no element text/url/key)',
  rows.length >= 2 && !raw.includes('Hidden') && !raw.includes('http') && !/api[_-]?key/i.test(raw));
const stats = await ds.stats();
check('dataset stats top rules', stats.top_rules.length >= 1 && stats.clean_submissions === 1);
const csv = await ds.export('csv');
check('dataset csv export', csv.startsWith('day,rule_id,severity,measured_bucket,state,verdict,standard,source'));
check('anonymise state class from click state',
  anonymise({ verdict: 'FAIL', findings: [{ rule_id: 'A11Y-01', severity: 'blocker', measured: '1.1:1',
    evidence: { states: ['phone:click:Open details'] } }] })[0].state === 'click');

// ---- regression ----
const store = createRegressionStore(join(tmp, 'regression.jsonl'));
const mk = (verdict, findings) => ({ verdict, findings, trace: rec.trace });
const f1 = { rule_id: 'A11Y-01', severity: 'blocker', element: 'h2 "Reduce output"', evidence: { states: ['phone:click:Open'] } };
const f2 = { rule_id: 'TOK-01', severity: 'major', element: 'layout gaps', evidence: { states: ['phone'] } };
let r = await store.record(mk('FAIL', [f1, f2]), 'https://example.com/app');
check('regression first snapshot: all new', r.diff.new.length === 2 && r.diff.fixed.length === 0);
r = await store.record(mk('PASS_WITH_WARNINGS', [f2]), 'https://example.com/app');
check('regression fixed detected', r.diff.fixed.length === 1 && r.diff.still_failing.length === 1);
r = await store.record(mk('FAIL', [f1, f2]), 'https://example.com/app');
check('regression regressed detected (fixed then back)', r.diff.regressed.length === 1 && r.diff.new.length === 0);
const size = await store.size();
check('regression snapshot is KBs not screenshots', size.bytes_per_snapshot < 4096,
  `${size.bytes_per_snapshot} bytes/snapshot over ${size.snapshots}`);
const storedRaw = await readFile(join(tmp, 'regression.jsonl'), 'utf8');
check('regression store holds no URL or page text',
  !storedRaw.includes('example.com') && !storedRaw.includes('Reduce output'));
check('fingerprint stable across copy tweak',
  fingerprint(f1) === fingerprint({ ...f1, element: 'h2 "Different copy"' }));

// ---- rendered state tagging + dedupe (synthetic) ----
const el = over => ({ idx: 1, parent_idx: null, ancestors: [], tag: 'h2', ref: 'h2.sheet-title',
  classes: '', text: 'Title', all_text: 'Title', box: { x: 0, y: 0, w: 200, h: 24, vx: 0, vy: 0 },
  color: 'rgb(16,16,20)', bg: 'rgb(23,23,28)', font_px: 20, font_weight: 700,
  letter_spacing_px: 0, text_transform: 'none', radius: 0, shadow: false, interactive: false, ...over });
const pass = (name, state, els) => ({ viewport: { name, width: 390, height: 844 }, scheme: 'light',
  state, url: 'x', title: 'x', page: { scrollWidth: 390, innerWidth: 390 }, elements: els });
const synth = checkRendered([
  pass('phone', 'phone', []),
  pass('phone', 'phone:click:Open details', [el({})]),
  pass('desktop', 'desktop:click:Open details', [el({})]),
  pass('phone', 'phone:focus:Overview', [el({ idx: 2, tag: 'button', ref: 'button.tab', text: 'Overview',
    color: 'rgb(0,0,0)', bg: 'rgb(255,255,255)', interactive: true, focused: true, outline: 'none' })]),
], {});
const a11y01 = synth.findings.filter(f => f.rule_id === 'A11Y-01');
check('state findings deduped across states, states tagged',
  a11y01.length === 1 && a11y01[0].evidence.states.length === 2);
check('invisible focus flagged A11Y-04',
  synth.findings.some(f => f.rule_id === 'A11Y-04' && f.evidence.states[0].includes(':focus:')));

// ---- live state walker ----
const chrome = await findChrome();
if (!chrome.length) {
  console.log('SKIP live walker: no Chrome binary found');
} else {
  const html = await readFile(new URL('./fixtures/states.html', import.meta.url), 'utf8');
  const server = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(html); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  try {
    const walked = await walkUrlStates(url, {}, { settleMs: 300, clickSettleMs: 250 });
    console.log('  states:', walked.states_walked.join(' | '));
    check('walker visited click states', walked.states_walked.some(s => s.includes(':click:')));
    check('walker visited focus states', walked.states_walked.some(s => s.includes(':focus:')));
    check('walker visited dark', walked.states_walked.includes('phone-dark'));
    check('walker never clicked destructive/submit',
      !walked.states_walked.some(s => s.includes(':click:') && /Delete|Send form/i.test(s)));
    const sheetBug = walked.findings.find(f => f.rule_id === 'A11Y-01' &&
      f.evidence.states.some(s => s.includes('click:Open details')));
    check('sheet-open black-on-dark caught in click state', !!sheetBug,
      sheetBug ? sheetBug.measured : 'not found');
    const tabBug = walked.findings.find(f => f.rule_id === 'A11Y-01' &&
      f.evidence.states.some(s => s.includes('click:Overview') || s.includes('click:Factories')));
    check('selected-tab black-on-dark caught', !!tabBug);
    check('invisible focus caught live', walked.findings.some(f => f.rule_id === 'A11Y-04'));
  } finally { server.close(); }
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nALL EXTENSION TESTS PASSED');
process.exit(failures ? 1 : 0);
