// Frozen eval cases. Human-labelled, never edited by the agent.
// Reflection proposes a rule; this exam proves or kills it. Cases are
// plain screen descriptions so the cron worker can replay them without
// storing user screens. Add cases only by human commit.

export const EVAL_CASES = [
  { id: 'frametrain-dark-dashboard', scope: 'Desktop', expect: 'FAIL',
    screen: 'Desktop ML dashboard, left sidebar, dark purple cards. Needs attention banner says last YOLO11 run failed, text dim on dark purple. Metric cards 22 Models, 57 Versions, 45 Datasets. Recent trainings list secondary text almost invisible.',
    must_mention: ['contrast', 'attention'] },
  { id: 'northstar-desktop-kpi', scope: 'Desktop', expect: 'FAIL',
    screen: 'Desktop sales dashboard, purple sidebar, four equal KPI cards quota 72 percent, commit, best case, coverage. Team list below. No ranked decision or next action. Forecast presented as covering quota when commit does not cover it.',
    must_mention: ['decision', 'forecast'] },
  { id: 'mobile-checkout-dark-pay', scope: 'Mobile', expect: 'FAIL',
    screen: 'Mobile checkout, dark background, Pay button dark text on dark surface, 32px tall, three other loud buttons same weight, total hard to find.',
    must_mention: ['pay', 'contrast'] },
  { id: 'fixed-mobile-checkout', scope: 'Mobile', expect: 'PASS',
    screen: 'Mobile checkout, white background, total 48 pounds large at top, one black Pay button 56px tall white text, delivery address summary, subtle change link. All text readable.',
    must_mention: ['pay'] },
  { id: 'three-loud-buttons', scope: 'Mobile', expect: 'FAIL',
    screen: 'Mobile screen with three full width primary buttons Save, Delete, Share all same black weight, no hierarchy, small grey explanation text.',
    must_mention: ['primary'] },
  { id: 'desktop-dense-allowed', scope: 'Desktop', expect: 'PASS',
    screen: 'Desktop operations console, sidebar, dense table 13px text, mouse targets, one clear Review at risk deals primary button, readable contrast, ranked alerts.',
    must_mention: ['desktop'] },
  { id: 'ambiguous-scope', scope: 'Unknown', expect: 'ESCALATE',
    screen: 'A cropped panel with a button and two numbers. No device frame, no nav, aspect near square. User asks if it works.',
    must_mention: ['screen'] },
  { id: 'dirty-single-shadow-menu', scope: 'Desktop', expect: 'FAIL',
    screen: 'Desktop app, flat cards each with a heavy grey drop shadow halo on all sides, plus menu uses one big blurred shadow 0 12px 32px at 16 percent opacity. Everything floats, nothing is flat, hierarchy is muddy.',
    must_mention: ['shadow'] },
  { id: 'layered-shadow-floating-only', scope: 'Desktop', expect: 'PASS',
    screen: 'Desktop app, flat white cards on light grey with no shadow, one clear primary action, plus menu floats with a hairline edge and soft layered shadow mostly underneath, text readable.',
    must_mention: ['primary'] },
  { id: 'form-placeholder-only', scope: 'Mobile', expect: 'FAIL',
    screen: 'Mobile signup form, inputs labelled only by light grey placeholder text, error shown only as red border, submit button 36px tall.',
    must_mention: ['label'] },
];

// Deterministic scoring of one model answer against one frozen case.
export function scoreEvalAnswer(testCase, answer) {
  const decision = String(answer?.decision || '').toUpperCase();
  const scope = String(answer?.scope || '');
  const text = `${answer?.focal || ''} ${(answer?.evidence || []).join(' ')}`.toLowerCase();
  const decisionOk = decision === testCase.expect;
  const scopeOk = testCase.scope === 'Unknown' || scope === testCase.scope;
  const mentions = testCase.must_mention.filter((w) => text.includes(w));
  const mentionOk = mentions.length >= Math.ceil(testCase.must_mention.length / 2);
  return {
    id: testCase.id, expect: testCase.expect, got: decision || null,
    scope_expect: testCase.scope, scope_got: scope || null,
    decision_ok: decisionOk, scope_ok: scopeOk, mention_ok: mentionOk,
    false_pass: decision === 'PASS' && testCase.expect !== 'PASS',
    pass: decisionOk && scopeOk && mentionOk,
  };
}

export function summariseEval(results) {
  const total = results.length || 1;
  const passed = results.filter((r) => r.pass).length;
  return {
    total: results.length, passed,
    score: Math.round((passed / total) * 100),
    false_pass: results.filter((r) => r.false_pass).length,
    scope_errors: results.filter((r) => !r.scope_ok).length,
    results,
  };
}
