// Sync generated Joe UI copies from origin rules/tokens.json.
// Origin wins. Never edit generated blocks by hand.
import {readFileSync, writeFileSync, existsSync, mkdirSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../..');
const candidates = [
  join(repo, 'rules/tokens.json'),
  join(repo, 'open-ui-agent-origin/rules/tokens.json'),
];
const originPath = candidates.find(p => existsSync(p));
if (!originPath) throw new Error('rules/tokens.json not found');
const tokens = JSON.parse(readFileSync(originPath, 'utf8'));
const originDir = dirname(originPath);
const registryPath = join(originDir, 'registry.json');
const standardPath = join(originDir, 'joe-ui-standard.md');
if (!existsSync(registryPath)) throw new Error('rules/registry.json not found');
const registry = JSON.parse(readFileSync(registryPath, 'utf8'));
const standard = readFileSync(standardPath, 'utf8');
const s = tokens.shadow;
const names = ['chip', 'composer', 'menu', 'modal'];
const cssLines = names.map(n => `--shadow-${n}:${s[n].value};`).join('\n');
const repairLines = names.map(n =>
  `--shadow-${n}:${s[n].value.replaceAll('rgba(17,17,19,', 'rgba(var(--shadow-rgb),')};`
).join('\n');
function replaceBlock(path, start, end, body) {
  if (!existsSync(path)) return false;
  const text = readFileSync(path, 'utf8');
  const i = text.indexOf(start), j = text.indexOf(end);
  if (i < 0 || j < 0) throw new Error(`markers missing in ${path}`);
  writeFileSync(path, text.slice(0, i + start.length) + '\n' + body + '\n' + text.slice(j));
  return true;
}
const site = resolve(here, '..');
replaceBlock(join(site, 'public/index.html'), '/* joe-ui:shadow:start */', '/* joe-ui:shadow:end */', cssLines);
replaceBlock(join(site, 'functions/api/chat.js'), '// joe-ui:shadow:start', '// joe-ui:shadow:end', repairLines);
const genDir = join(dirname(originPath), 'generated');
mkdirSync(genDir, {recursive: true});
writeFileSync(join(genDir, 'shadow.css'), `/* Generated from rules/tokens.json. Origin wins. */\n:root{\n${cssLines}\n}\n`);
writeFileSync(join(genDir, 'repair-shadow.txt'), repairLines + '\n');
const ds = process.env.JOE_DESIGN_SYSTEM;
if (ds && existsSync(ds)) {
  const tp = join(ds, 'tokens.json');
  const d = JSON.parse(readFileSync(tp, 'utf8'));
  d.shadow = s;
  writeFileSync(tp, JSON.stringify(d, null, 2) + '\n');
  const cp = join(ds, 'components.css');
  if (existsSync(cp)) {
    let css = readFileSync(cp, 'utf8');
    for (const n of names) css = css.replace(new RegExp(`--jt-shadow-${n}:[^;]+;`), `--jt-shadow-${n}:${s[n].value};`);
    writeFileSync(cp, css);
  }
}

// ---- Rule registry -> generated prompt blocks -----------------------
// MD holds intention, tokens.json holds numbers, registry.json holds
// routing: which rule, which screen, which stage, which gate, which
// test. Sync validates the three agree, then generates the prompt
// blocks the Worker assembles conditionally. Never hand-edit output.
function tokenAt(path) {
  return path.split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), tokens);
}
// Parse numbered must-rules from the MD intention file.
const ruleText = {};
const mustRules = standard.split('## Sources and credit')[0];
for (const m of mustRules.matchAll(/^(\d+)\.\s+([\s\S]*?)(?=^\d+\.\s+|$)/gm)) {
  ruleText[Number(m[1])] = m[2].replace(/\s+/g, ' ').trim();
}
const blockNames = Object.keys(registry.promptBlocks);
const seen = new Set();
for (const rule of registry.rules) {
  if (seen.has(rule.number)) throw new Error(`registry duplicate rule ${rule.number}`);
  seen.add(rule.number);
  if (!ruleText[rule.number]) throw new Error(`registry rule ${rule.number} has no MD intention text`);
  if (rule.intention?.rule !== rule.number) throw new Error(`registry rule ${rule.number} intention mismatch`);
  for (const t of rule.tokens || []) {
    if (tokenAt(t) === undefined) throw new Error(`registry rule ${rule.number} token path missing: ${t}`);
  }
  for (const b of rule.promptBlocks || []) {
    if (!blockNames.includes(b)) throw new Error(`registry rule ${rule.number} unknown prompt block ${b}`);
  }
  if (rule.gate && !registry.gates[rule.gate.id])
    throw new Error(`registry rule ${rule.number} unknown gate ${rule.gate.id}`);
  if (!rule.tests?.length) throw new Error(`registry rule ${rule.number} has no tests`);
}
for (let n = 1; n <= 25; n++) {
  if (!seen.has(n)) throw new Error(`registry missing rule ${n}`);
}
// Form block is thin in numbered rules; add token-backed form lines.
const formExtra = [
  `Form: ${tokens.form.label.rule} ${tokens.form.error.rule}`,
  `Form layout: ${tokens.form.layout.rule} Input height ${tokens.input.size.height}, radius ${tokens.input.size.radius}, mobile font ${tokens.input.size.fontSizeMobile}.`,
  `Input states: focus ${tokens.input.state.focus} Error: ${tokens.input.state.error}`,
];
const blocks = {};
for (const name of blockNames) {
  const lines = registry.rules
    .filter((r) => r.promptBlocks.includes(name))
    .map((r) => `Rule ${r.number} ${r.title}: ${ruleText[r.number]}`);
  if (name === 'form') lines.push(...formExtra);
  blocks[name] = lines.join('\n');
}
const generated = `// Generated by site/scripts/sync-joe-ui.mjs from rules/joe-ui-standard.md,
// rules/tokens.json and rules/registry.json. Origin wins. Do not edit.
export const REGISTRY_VERSION = ${JSON.stringify(registry.version)};
export const PROMPT_BLOCKS = ${JSON.stringify(blocks, null, 2)};
export const PROMPT_BLOCK_WHEN = ${JSON.stringify(
  Object.fromEntries(Object.entries(registry.promptBlocks).map(([k, v]) => [k, v.when])), null, 2)};
export const GATE_REGISTRY_META = ${JSON.stringify(registry.gates, null, 2)};
export const RULE_REGISTRY = ${JSON.stringify(registry.rules.map((r) => ({
  id: r.id, number: r.number, title: r.title, tokens: r.tokens,
  trigger: r.trigger, promptBlocks: r.promptBlocks,
  gate: r.gate ? r.gate.id : null, tests: r.tests,
})), null, 2)};
`;
writeFileSync(join(site, 'functions/_lib/generated-prompt-blocks.mjs'), generated);
writeFileSync(join(genDir, 'prompt-blocks.json'), JSON.stringify(blocks, null, 2) + '\n');

console.log('synced from', originPath);
