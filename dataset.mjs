// Failure dataset: persistent, anonymised tally of what submitted UIs fail.
// JSONL append-only file. One line per finding. Stored: rule, severity,
// measured *bucket* (never the raw value), state/viewport class, verdict,
// standard, day. Never stored: URLs, element refs, page text, screenshots,
// briefs, token contracts, keys. That is the whole point: the dataset can
// be published/exported without leaking a caller's product.
//
// Node-only (fs). Browser referee keeps its in-memory tally; a Node host
// wires this in via createReferee({ recordSink }) or calls record() itself.

import { appendFile, readFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';

// Bucket a measured value so the dataset carries shape, not content.
// "1.06:1" -> "contrast<1.5", "13px gap x4" -> "px:8-16", "6 type sizes" -> "count:6-10"
export function measuredBucket(finding) {
  const m = String(finding?.measured ?? '');
  const ratio = m.match(/([\d.]+)\s*:\s*1/);
  if (ratio) {
    const v = Number(ratio[1]);
    return v < 1.5 ? 'contrast<1.5' : v < 3 ? 'contrast:1.5-3' : v < 4.5 ? 'contrast:3-4.5' : 'contrast>=4.5';
  }
  const px = m.match(/(\d+(?:\.\d+)?)\s*px/);
  if (px) {
    const v = Number(px[1]);
    const edges = [8, 12, 16, 24, 32, 48, 64, 128, 320];
    let lo = 0;
    for (const e of edges) { if (v < e) return `px:${lo}-${e}`; lo = e; }
    return 'px:320+';
  }
  const count = m.match(/(\d+)\s*(type sizes|primary|targets|box-shadows|filled|shadowed)/i);
  if (count) {
    const v = Number(count[1]);
    return v <= 2 ? 'count:1-2' : v <= 5 ? 'count:3-5' : v <= 10 ? 'count:6-10' : 'count:11+';
  }
  if (/^#[0-9a-f]{6}$/i.test(m.trim())) return 'colour:off-contract';
  if (/placeholder|unlabelled/i.test(m)) return 'label:missing';
  if (/baseline|labelled|floating/i.test(m)) return 'chart:unlabelled';
  return 'other';
}

// State class only: "phone:click:Settings" -> "click", "phone-dark" -> "dark".
export function stateClass(finding) {
  const states = finding?.evidence?.states || finding?.evidence?.viewports || [];
  const s = String(states[0] || 'initial');
  if (s.includes(':click')) return 'click';
  if (s.includes(':focus')) return 'focus';
  if (s.includes('dark')) return 'dark';
  if (s.includes('desktop')) return 'desktop';
  if (s.includes('phone')) return 'phone';
  return 'initial';
}

export function anonymise(record, { day = new Date().toISOString().slice(0, 10) } = {}) {
  return (record.findings || []).map(f => ({
    day,
    rule_id: f.rule_id,
    severity: f.severity,
    measured_bucket: measuredBucket(f),
    state: stateClass(f),
    verdict: record.verdict,
    standard: record.trace?.standard || record.standard || 'joe-tao-v1',
    source: f.source === 'taste' ? 'taste' : 'measured',
  }));
}

export function createFailureDataset(path) {
  if (!path) throw new Error('dataset path required');
  return {
    path,
    async record(record) {
      const rows = anonymise(record);
      if (!rows.length) {
        // A clean PASS is data too, but one marker line, not a finding.
        rows.push({ day: new Date().toISOString().slice(0, 10), rule_id: null, severity: null,
          measured_bucket: null, state: 'initial', verdict: record.verdict,
          standard: record.trace?.standard || 'joe-tao-v1', source: 'measured' });
      }
      await mkdir(dirname(path), { recursive: true });
      await appendFile(path, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
      return rows.length;
    },
    async rows() {
      let text;
      try { text = await readFile(path, 'utf8'); } catch { return []; }
      return text.split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    },
    async stats() { return summarise(await this.rows()); },
    async export(format = 'json') {
      const rows = await this.rows();
      if (format === 'csv') {
        const cols = ['day', 'rule_id', 'severity', 'measured_bucket', 'state', 'verdict', 'standard', 'source'];
        return [cols.join(','), ...rows.map(r => cols.map(c => r[c] ?? '').join(','))].join('\n') + '\n';
      }
      return JSON.stringify({ exported_at: new Date().toISOString(), rows }, null, 2);
    },
  };
}

export function summarise(rows) {
  const findings = rows.filter(r => r.rule_id);
  const by = key => {
    const m = {};
    for (const r of findings) if (r[key]) m[r[key]] = (m[r[key]] || 0) + 1;
    return Object.entries(m).sort((a, b) => b[1] - a[1]).map(([k, count]) => ({ [key]: k, count }));
  };
  const verdicts = {};
  // verdict counted per finding row would inflate; report row-level verdict mix honestly
  for (const r of rows) verdicts[r.verdict] = (verdicts[r.verdict] || 0) + 1;
  return {
    finding_rows: findings.length,
    clean_submissions: rows.filter(r => !r.rule_id).length,
    top_rules: by('rule_id'),
    by_severity: by('severity'),
    by_state: by('state'),
    by_measured_bucket: by('measured_bucket'),
    verdict_rows: verdicts,
    days: [...new Set(rows.map(r => r.day))].sort(),
  };
}
