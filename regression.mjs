// Regression memory, lightweight by design.
//
// One JSONL line per review: a hashed key (URL or build id — the URL itself
// is not stored), verdict, the signed trace, and slim finding fingerprints
// (12-hex hash of rule+element+state, rule id, severity). No screenshots,
// no page text, no findings prose. A typical snapshot is ~0.5–2 KB; a
// thousand builds is ~1 MB. Screenshots stay opt-in in referee-url --out.
//
// Diff semantics against the previous snapshot for the same key:
//   new       — in current, not in previous, never seen before
//   fixed     — in previous, not in current
//   regressed — in current, not in previous, but seen in an earlier snapshot
//               (it was fixed once and came back — the scope-leakage bug)

import { appendFile, readFile, mkdir, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';

const hash = (s, n = 16) => createHash('sha256').update(String(s)).digest('hex').slice(0, n);

// Element refs can carry page text ("button \"Apply mitigation\""). Strip
// quoted text before hashing so fingerprints survive copy tweaks and the
// store never holds content.
export function fingerprint(f) {
  const element = String(f.element || '').replace(/"[^"]*"/g, '""').replace(/\s+/g, ' ').trim();
  const state = (f.evidence?.states || f.evidence?.viewports || ['initial'])[0];
  const stateKind = String(state).includes(':click') ? 'click'
    : String(state).includes(':focus') ? 'focus'
    : String(state).includes('dark') ? 'dark' : 'initial';
  return hash(`${f.rule_id}|${element}|${stateKind}`, 12);
}

export function snapshotOf(record, key) {
  return {
    key: hash(key),
    at: new Date().toISOString(),
    verdict: record.verdict,
    standard: record.trace?.standard || 'joe-tao-v1',
    standard_version: record.trace?.standard_version || '1.0.0',
    findings: (record.findings || []).map(f => ({
      fp: fingerprint(f), rule_id: f.rule_id, severity: f.severity,
    })),
    trace: record.trace || null,
  };
}

export function diffSnapshots(current, history) {
  // history: earlier snapshots for same key, oldest first, excluding current
  const prev = history[history.length - 1] || null;
  const prevFps = new Set((prev?.findings || []).map(f => f.fp));
  const everFps = new Set(history.flatMap(s => s.findings.map(f => f.fp)));
  const curFps = new Set(current.findings.map(f => f.fp));
  const pick = (list, keep) => list.filter(f => keep(f.fp));
  return {
    previous_verdict: prev?.verdict || null,
    verdict: current.verdict,
    new: pick(current.findings, fp => !prevFps.has(fp) && !everFps.has(fp)),
    regressed: pick(current.findings, fp => !prevFps.has(fp) && everFps.has(fp)),
    fixed: prev ? pick(prev.findings, fp => !curFps.has(fp)) : [],
    still_failing: pick(current.findings, fp => prevFps.has(fp)),
  };
}

export function createRegressionStore(path) {
  if (!path) throw new Error('regression path required');
  async function snapshots() {
    let text;
    try { text = await readFile(path, 'utf8'); } catch { return []; }
    return text.split('\n').filter(Boolean)
      .map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  }
  return {
    path,
    // Record a review and diff it against history for the same key.
    // key: URL or build id (hashed before storage).
    async record(record, key) {
      const snap = snapshotOf(record, key);
      const history = (await snapshots()).filter(s => s.key === snap.key);
      const diff = diffSnapshots(snap, history);
      await mkdir(dirname(path), { recursive: true });
      const line = JSON.stringify(snap) + '\n';
      await appendFile(path, line);
      return { diff, snapshot_bytes: Buffer.byteLength(line), history_depth: history.length };
    },
    async history(key) {
      const k = hash(key);
      return (await snapshots()).filter(s => s.key === k);
    },
    async size() {
      try {
        const s = await stat(path);
        const all = await snapshots();
        return { bytes: s.size, snapshots: all.length,
          bytes_per_snapshot: all.length ? Math.round(s.size / all.length) : 0 };
      } catch { return { bytes: 0, snapshots: 0, bytes_per_snapshot: 0 }; }
    },
  };
}
