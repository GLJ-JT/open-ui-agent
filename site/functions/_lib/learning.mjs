// Open UI Agent learning loop, shared pure logic.
// Used by functions/api/feedback.js (storage, clustering,
// candidate lessons, eval export) and chat.js (prompt version, promoted
// lessons). No I/O here so it can be unit tested in plain Node.
//
// The loop, in plain terms: a user shares a case they disagreed with.
// The episode is stored whole (screen, critique, repair, correction) so
// it can be replayed. Mistakes are counted by code. One complaint never
// changes the agent: a candidate lesson appears only after a repeated
// pattern, or one severe failure where a bad repair passed its own
// check. A human promotes a candidate; only then does it enter the
// prompt, versioned, with rollback by removing it.

// v1.6: token-diet designer isolation + landing attention workflow.
export const PROMPT_VERSION = 'joe-tao-v1.6';

// Best free model first for every thinking job: critique (including
// vision), repair and reflection. Fallback only on busy, error or
// timeout. Paid Gemini is blocked forever (Joe, 2026-12-31), so this
// allowlist is the whole universe; never add a paid model here.
export const FREE_THINKING_MODELS = [
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
];
export const FREE_MODEL_LABEL = {
  'gemini-helium': 'Helium',
  'gemini-4-hydrogen': 'Hydrogen',
  'gemini-3.8-flash': 'Flash',
  'gemini-3.5-flash-lite': 'Flash-Lite',
};
export const STANDARD = 'Standard Joe Tao v1';

export const TAXONOMY = {
  scope: 'Wrong screen scope',
  evidence: 'Evidence is wrong',
  missed: 'Missed main issue',
  strictness: 'Judgement too strict',
  repair_fidelity: 'Repair changed design',
  repair_contrast: 'Repair unreadable',
  repair_generic: 'Repair too generic',
  copy: 'Copy unclear',
  other: 'Other',
};

// Deterministic candidate thresholds. A candidate is a proposal for a
// human, never an automatic rule change.
export const CANDIDATE_THRESHOLD = 3; // same code, shared episodes
export const SEVERE_CODES = ['repair_contrast']; // bad repair shown as good

// One small change per code: the smallest unit a candidate may touch.
export const CANDIDATE_CHANGES = {
  scope: 'Tighten scope inference: state the inferred surface and ask when aspect and layout disagree.',
  evidence: 'Require evidence to quote visible labels exactly; drop any claim that cannot cite the screen.',
  missed: 'Rank issues by user decision impact before writing evidence; name the main issue first.',
  strictness: 'Recheck FAIL bar: fail only when a real user would hesitate, misread or fail.',
  repair_fidelity: 'Repair must preserve layout regions, content and palette; change only named failures.',
  repair_contrast: 'Repair palette contract: explicit text token on every element, gate rejects unreadable pairs.',
  repair_generic: 'Repair inventory must transcribe every region and label before rebuilding.',
  copy: 'Plain human copy pass: short sentences, no slop, name the action and the doubt.',
  other: 'Read the free text, classify into the taxonomy, then propose the smallest change.',
};

const str = (x, n) => String(x ?? '').slice(0, n);
const strList = (x, n, len) =>
  Array.isArray(x) ? x.slice(0, n).map((i) => str(i, len)).filter(Boolean) : [];

// Validate and cap a shared episode from the browser. Returns
// {episode} or {error}. Nothing here trusts client sizes or codes.
export function sanitizeEpisode(body, now = new Date()) {
  if (!body || typeof body !== 'object') return { error: 'Send a JSON episode.' };
  const codes = [...new Set(strList(body.codes, 9, 32))].filter((c) => c in TAXONOMY);
  const text = str(body.text, 2000).trim();
  if (!codes.length && !text) return { error: 'Pick what was wrong, or describe it.' };

  const verdict = ['FAIL', 'PASS', 'ESCALATE'].includes(body.verdict) ? body.verdict : null;
  const scope = ['Desktop', 'Mobile', 'Tablet', 'Unknown'].includes(body.scope) ? body.scope : null;
  const gate = ['passed', 'failed', null].includes(body.repair_gate ?? null)
    ? (body.repair_gate ?? null) : null;

  // Screen: downscaled image data URL, or code hash + capped content.
  let screen = null;
  const s = body.screen && typeof body.screen === 'object' ? body.screen : null;
  if (s && s.kind === 'image') {
    const dataUrl = str(s.data_url, 420000);
    if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(dataUrl)) {
      return { error: 'Shared image must be a downscaled JPEG, PNG or WebP.' };
    }
    screen = {
      kind: 'image',
      name: str(s.name, 80),
      width: Math.min(4000, Math.max(0, Number(s.width) || 0)),
      height: Math.min(4000, Math.max(0, Number(s.height) || 0)),
      data_url: dataUrl,
    };
  } else if (s && s.kind === 'code') {
    const hash = str(s.sha256, 64).toLowerCase();
    screen = {
      kind: 'code',
      name: str(s.name, 80),
      sha256: /^[0-9a-f]{64}$/.test(hash) ? hash : null,
      content: str(s.content, 60000),
    };
  }

  return {
    episode: {
      schema: 'open-ui-agent.episode.v1',
      consent: 'shared',
      anonymous_id: /^[A-Za-z0-9-]{8,64}$/.test(str(body.anonymous_id, 64))
        ? str(body.anonymous_id, 64) : null,
      codes,
      text,
      verdict,
      scope,
      focal: str(body.focal, 240) || null,
      reasoning: str(body.reasoning, 1200) || null,
      evidence: strList(body.evidence, 4, 400),
      fix_summary: str(body.fix_summary, 400) || null,
      repair_html: str(body.repair_html, 20000) || null,
      repair_gate: gate,
      repair_failures: strList(body.repair_failures, 4, 300),
      model: str(body.model, 60) || null,
      repair_model: str(body.repair_model, 60) || null,
      prompt_version: str(body.prompt_version, 40) || PROMPT_VERSION,
      standard: STANDARD,
      screen,
      status: 'candidate',
      promoted: false,
      created_at: now.toISOString(),
    },
  };
}

// Small metadata kept in KV list metadata so summary and clustering do
// not need to read every full episode (screens are large).
export function episodeMetadata(ep) {
  return {
    codes: ep.codes,
    verdict: ep.verdict,
    scope: ep.scope,
    repair_gate: ep.repair_gate,
    prompt_version: ep.prompt_version,
    created_at: ep.created_at,
  };
}

// Count mistakes by code over episode summaries (metadata or episodes).
export function clusterCodes(summaries) {
  const counts = {};
  for (const code of Object.keys(TAXONOMY)) counts[code] = 0;
  let severe = 0;
  for (const s of summaries) {
    for (const code of s.codes || []) if (code in counts) counts[code]++;
    // Severe: user says repair unreadable and the gate let it through,
    // or no gate result was recorded for a shown repair.
    if ((s.codes || []).includes('repair_contrast') && s.repair_gate !== 'failed') severe++;
  }
  return { counts, severe_repair_contrast: severe, total: summaries.length };
}

// Candidate lessons from clusters. Deterministic: same counts in, same
// candidates out. Promotion is a separate human action.
export function candidateLessons(clusters, promotedCodes = []) {
  const out = [];
  for (const [code, count] of Object.entries(clusters.counts)) {
    if (!count || promotedCodes.includes(code)) continue;
    const severe = SEVERE_CODES.includes(code) && clusters.severe_repair_contrast >= 1;
    if (count >= CANDIDATE_THRESHOLD || severe) {
      out.push({
        code,
        label: TAXONOMY[code],
        count,
        threshold: CANDIDATE_THRESHOLD,
        severe,
        suggested_change: CANDIDATE_CHANGES[code],
        status: 'candidate',
        promoted: false,
        shadow_prompt_version: `${PROMPT_VERSION}+shadow-${code}`,
        promotion_rule:
          'Human approves only after frozen eval: false PASS must not rise, repair acceptance must improve.',
      });
    }
  }
  return out.sort((a, b) => b.count - a.count);
}

// Eval dataset export: full episodes become regression cases. The
// expected behaviour is the user correction, not the original verdict.
export function evalExport(episodes, clusters, candidates, promoted, now = new Date()) {
  return {
    schema: 'open-ui-agent.eval.v1',
    exported_at: now.toISOString(),
    prompt_version: PROMPT_VERSION,
    standard: STANDARD,
    metrics: [
      'false_pass_rate',
      'false_fail_rate',
      'scope_accuracy',
      'evidence_precision',
      'repair_acceptance',
      'repair_contrast_pass',
      'missed_main_issue',
      'cost_per_correct_verdict',
      'human_minutes',
    ],
    clusters,
    candidate_lessons: candidates,
    promoted_lessons: promoted,
    regression_cases: episodes.map((ep) => ({
      id: ep.id,
      codes: ep.codes,
      user_correction: ep.text,
      scope: ep.scope,
      original_verdict: ep.verdict,
      focal: ep.focal,
      evidence: ep.evidence,
      repair_gate: ep.repair_gate,
      prompt_version: ep.prompt_version,
      has_screen: Boolean(ep.screen),
      created_at: ep.created_at,
      expect: 'Agent must not repeat the coded mistake on this screen.',
    })),
    episodes,
  };
}

// Promoted lessons enter the prompt as short plain rules. Bounded so a
// bad promotion cannot bloat or hijack the prompt.
export function promotedPromptBlock(promoted) {
  const lessons = (Array.isArray(promoted) ? promoted : [])
    .filter((l) => l && l.promoted && l.lesson_text)
    .slice(0, 10)
    .map((l) => `- ${str(l.lesson_text, 200)}`);
  if (!lessons.length) return '';
  return `\nPromoted lessons from shared user feedback, human approved, apply them:\n${lessons.join('\n')}`;
}

export function effectivePromptVersion(promoted) {
  const n = (Array.isArray(promoted) ? promoted : []).filter((l) => l && l.promoted).length;
  return n ? `${PROMPT_VERSION}+lessons${n}` : PROMPT_VERSION;
}
