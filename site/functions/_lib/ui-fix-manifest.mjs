// UI-fix manifest runtime slice (rule 35, rules/ui-fix-manifest.md).
// Attribution is three-part: Open analysis supplies product judgement,
// the designer model infers focal point/sequence/composition, a design
// skill supplies visual grammar. No skill invents the workflow alone.
// The dense packet is built at peak density (after inventory, blind
// brief, synthesis/keep-fix; before repair-brief compression) and
// carries facts and judgement only. It never prescribes the solution:
// no layout, container, chart technique or gate-shaped aesthetics,
// unless a fact of the product forces it.

export const UI_FIX_MANIFEST_VERSION = '1.0.0';

const SECTORS = {
  dashboard: {
    designer: 'workbench craft discipline: subtraction before styling, ' +
      'decision sentence first, rates before counts where the decision ' +
      'is a rate, direct labels, grey lightness reading order, weight ' +
      'budget 400/500 with one 600 figure, colour only where it means ' +
      'alarm or action, no container tax',
    questions: ['Does anything need me?', 'Are users unhappy?',
      'Does repair close the loop?', 'What is the context?'],
  },
  landing: {
    designer: 'taste and art direction: brand and colour freedom with ' +
      'discipline, one idea from the subject material, benefit half of ' +
      'the headline strongest, whitespace placed never leftover, real ' +
      'or labelled sample visual answering the buyer doubt, never ' +
      'greyscale, never polish over unsubstantiated proof',
    questions: ['Who is it for?', 'What outcome do they get?',
      'Why believe it?', 'What is the one action?'],
  },
  app: {
    designer: 'mobile app discipline: type floor, tap targets, density ' +
      'that fits the submitted viewport, one primary action, sequence ' +
      'by the user task not by feature list',
    questions: ['What is the user trying to finish?',
      'What is the one next action?', 'Where would they hesitate?'],
  },
  form: {
    designer: 'form discipline: visible labels, one primary submit, ' +
      'error beside the field, no dead or fake controls',
    questions: ['What must the user give?', 'What happens on submit?',
      'Where does doubt or error start?'],
  },
  checkout: {
    designer: 'form discipline plus price/terms visible at the action',
    questions: ['What are they paying for?', 'What are the terms?',
      'What is the one action?'],
  },
  question: {
    designer: 'answer the question plainly; no screen to redesign',
    questions: ['What was asked?', 'What is the plain answer?'],
  },
};

export function sectorForContext(ctx) {
  if (ctx?.isDashboard) return 'dashboard';
  if (ctx?.isLanding) return 'landing';
  return SECTORS[ctx?.screenType] ? ctx.screenType : 'app';
}

function clipList(value, max = 24) {
  return Array.isArray(value) ? value.slice(0, max) : [];
}

// Build the dense packet from a judged verdict. Inventory layout prose
// is deliberately dropped: regions keep exact labels/values, but the
// previous arrangement is not handed to the designer as a template.
export function buildDensePacket(verdict = {}, ctx = null) {
  const sector = sectorForContext(ctx);
  const inv = verdict.inventory || {};
  const dissection = verdict.dissection || {};
  const brief = dissection.brief || {};
  const unread = clipList(inv.unread);
  const missing = [];
  if (dissection.human_input) missing.push(String(dissection.human_input));
  for (const u of unread) missing.push(`Unread, not invented: ${u}`);
  return {
    schema: 'open-ui.ui-fix-packet.v1',
    manifest_version: UI_FIX_MANIFEST_VERSION,
    sector,
    scope: verdict.scope || ctx?.scope || 'Unknown',
    viewport: verdict.viewport || null,
    inventory: {
      app: inv.app || '',
      palette: inv.palette || {},
      charts: inv.charts ?? null,
      tables: inv.tables ?? null,
      regions: clipList(inv.regions, 14).map((r) => ({
        name: r?.name || '',
        purpose: r?.purpose || '',
        items: clipList(r?.items, 16),
      })),
      unread,
    },
    brief: {
      user: brief.user || '', job: brief.job || '',
      biggest_interest: brief.biggest_interest || '',
      current_step: brief.current_step || '',
      desired_next_step: brief.desired_next_step || '',
      business_goal: brief.business_goal || '',
      confidence: brief.confidence || {},
    },
    mental_model: {
      user: brief.user || '', job: brief.job || '',
      decision: verdict.fix_text || brief.desired_next_step || '',
      workflow_questions: SECTORS[sector].questions,
    },
    ideal_outcome: dissection.ideal_outcome || null,
    keep: clipList(dissection.keep),
    fix: clipList(dissection.fix),
    honesty_limits: [
      'Unread stays unread; never invent labels, values or regions.',
      'No invented proof, thresholds, baselines, rankings or trends.',
      'Numbers keep their label, period, denominator and owner.',
      'Samples are labelled illustrative; sample counts say sample.',
      'Predicted gaze is a prediction, never a measurement.',
    ],
    missing_inputs: missing,
    // Explicitly null: composition, sequence, containers and chart
    // technique are the designer stage decision, not packet facts.
    prescribed_solution: null,
  };
}

// Render the packet as the designer brief. The designer is blinded to
// the previous layout/repair and to the referee gates, informed by
// facts and judgement. Joe rules and honesty win every conflict.
export function renderDesignerBrief(packet) {
  const sector = SECTORS[packet.sector] || SECTORS.app;
  return [
    'UI-FIX MANIFEST, designer stage. You design from the dense packet ' +
      'below. You have not seen the previous layout or repair and you ' +
      'do not design to please a gate: composition, sequence, ' +
      'containers and visualisation technique are your decision, ' +
      'inferred from the user, job, decision and evidence.',
    `Sector: ${packet.sector} (parallel sector, diverted after ` +
      `inventory). Designer discipline: ${sector.designer}.`,
    'Subtraction before styling: decision sentence first, one focal ' +
      'point, one primary action, sequence by the user questions in ' +
      'the packet, direct labels, colour only where it means ' +
      'something, no nested mini-boxes, no glow or coloured shadow, ' +
      'nothing stacked under the primary action to borrow trust.',
    'Visualisation is a decision per section: question first, then ' +
      'technique. Part-whole reads as a proportion bar, a queue as ' +
      'ranked bars, volume plus mix as stacked columns; daily columns ' +
      'compare discrete days, an area line implies continuity between ' +
      'days, so choose deliberately and label every value directly.',
    'Honesty limits in the packet are hard. Joe rules win conflicts. ' +
      'A referee checks truth, completeness, contrast, dead ' +
      'interactions, grid and rendered craft after you design; it ' +
      'must not flatten brand or taste, and you must not pre-flatten ' +
      'the design for it.',
    `Dense packet: ${JSON.stringify(packet)}`,
  ].join('\n');
}
