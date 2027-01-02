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
console.log('synced from', originPath);
