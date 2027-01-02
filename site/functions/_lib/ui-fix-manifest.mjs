// UI-fix manifest runtime slice (rule 35, rules/ui-fix-manifest.md).
// Attribution is three-part: Open analysis supplies product judgement,
// the designer model infers focal point/sequence/composition, a design
// skill supplies visual grammar. No skill invents the workflow alone.
// The dense packet is built at peak density (after inventory, blind
// brief, synthesis/keep-fix; before repair-brief compression) and
// carries facts and judgement only. It never prescribes the solution:
// no layout, container, chart technique or gate-shaped aesthetics,
// unless a fact of the product forces it.

export const UI_FIX_MANIFEST_VERSION = '1.1.0';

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
    designer: 'landing attention workflow, not workbench: attention ' +
      'audit first, hook to category to transformation to fear ' +
      'answered to proof to offer; art-direction route chosen by ' +
      'traffic intent; colour field, oversized type and asymmetry ' +
      'allowed; slop budgets stay; never greyscale or workbench',
    questions: ['Why care in 3 seconds?', 'What is it and who is it for?',
      'What transformation do I get?', 'What fear stops the click?',
      'Why believe it?', 'What are the terms and the one action?'],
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

// Landing route is chosen by traffic intent, one designer call only.
// Three parallel live routes would burn free quota; the workflow
// records the route and its losses instead of blending routes.
export function landingRouteForIntent(intent = '') {
  const t = String(intent || '').toLowerCase();
  if (/premium|referral|partner|invite|existing customer/.test(t))
    return 'minimal-premium';
  if (/search|problem|comparison|alternative|how to|near me/.test(t))
    return 'editorial';
  // Cold, social and unknown stranger traffic: attention first.
  return 'colour-field';
}

// Creativity dials, deterministic from route + product risk.
// Freedom is cranked by numbers, not by asking the model to be
// creative: cold traffic earns variance and colour share, regulated
// or high-risk products lose variance and motion, premium trades
// variance for type scale and visual scale. Honesty never dials.
export function landingCreativityDials(route = 'colour-field',
  risk = 'unknown') {
  const base = {
    'colour-field': { variance: 8, brand_temperature: 'hot',
      type_scale: 'oversized', display_desktop_px: '72-96',
      display_mobile_min_px: 44, colour_field_share_pct: 45,
      asymmetry: 'strong', visual_scale: 'full-scale', motion: 'low',
      device_required: true },
    editorial: { variance: 6, brand_temperature: 'warm',
      type_scale: 'large', display_desktop_px: '56-72',
      display_mobile_min_px: 40, colour_field_share_pct: 20,
      asymmetry: 'moderate', visual_scale: 'full-scale', motion: 'none',
      device_required: true },
    'minimal-premium': { variance: 4, brand_temperature: 'cool',
      type_scale: 'oversized', display_desktop_px: '64-84',
      display_mobile_min_px: 40, colour_field_share_pct: 10,
      asymmetry: 'moderate', visual_scale: 'oversized', motion: 'none',
      device_required: true },
  }[route] || {};
  const dials = { ...base };
  const r = String(risk || '').toLowerCase();
  if (/high|regulated|finance|bank|health|medical|legal|insurance/.test(r)) {
    dials.variance = Math.max(2, dials.variance - 3);
    dials.colour_field_share_pct =
      Math.max(5, Math.round(dials.colour_field_share_pct / 2));
    dials.motion = 'none';
    dials.brand_temperature = 'cool';
  } else if (/low|consumer|creator|game|social/.test(r)) {
    dials.variance = Math.min(10, dials.variance + 1);
    dials.motion = 'low';
  }
  dials.product_risk = r && r !== 'unknown' ? r : 'unknown';
  return dials;
}

export const LANDING_ALLOWED_MOVES = [
  'brand colour field', 'oversized benefit type', 'asymmetric hero',
  'one memorable device from subject material',
  'sample artefact at full scale', 'enemy named concretely',
  'type as the visual', 'scroll section as one answered doubt',
];
export const LANDING_BANNED_AVERAGE = [
  'centred headline plus two buttons plus dashboard screenshot',
  'equal feature-card row before the fear is answered',
  'logo strip or star strip as borrowed trust',
  'gradient blob, glow halo or purple-blue gradient chrome',
  'generic icon set carrying the idea', 'stock smiling team photo',
  'feature grid repeating the headline', 'thin gradient script benefit',
];

const UNKNOWN = 'unknown';
function firstText(...values) {
  for (const v of values) {
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (Array.isArray(v) && v.length) return v.join('; ');
  }
  return UNKNOWN;
}
function inventoryItems(inv) {
  return clipList(inv?.regions, 14)
    .flatMap((r) => clipList(r?.items, 16).map(String));
}
function itemsMatching(inv, re) {
  const hits = inventoryItems(inv).filter((item) => re.test(item));
  return hits.length ? hits.slice(0, 6).join('; ') : UNKNOWN;
}

// Landing packet: capture attention, create desire, earn trust.
// Derive only from supplied brief/inventory; missing stays unknown
// and is named in missing_inputs, never invented by polish.
export function buildLandingPacket(verdict = {}, ctx = null) {
  const inv = verdict.inventory || {};
  const dissection = verdict.dissection || {};
  const brief = dissection.brief || {};
  const supplied = verdict.landing || dissection.landing || brief.landing || {};
  const ideal = dissection.ideal_outcome || {};
  const traffic = firstText(supplied.traffic_source_intent,
    brief.traffic_source_intent, ctx?.trafficIntent, ctx?.traffic_intent);
  const transformation = firstText(supplied.transformation_desire,
    ideal.happy, brief.desired_next_step);
  const landing = {
    traffic_source_intent: traffic,
    first_3_seconds_hook: firstText(supplied.first_3_seconds_hook,
      supplied.hook, transformation),
    category: firstText(supplied.category, verdict.industry,
      inv.industry, brief.category),
    status_quo_enemy: firstText(supplied.status_quo_enemy,
      supplied.enemy, ideal.status_quo, brief.current_step),
    transformation_desire: transformation,
    fear_doubt: firstText(supplied.fear_doubt, supplied.fear,
      brief.fear_doubt),
    proof: firstText(supplied.proof,
      itemsMatching(inv, /\b\d[\d,.]*\s*(%|customers?|users?|teams?|uptime|rating|stars?)\b/i)),
    offer_terms: firstText(supplied.offer_terms, supplied.offer,
      itemsMatching(inv, /free|trial|£|\$|€|\/mo|per month|price|cancel/i)),
    brand_character: firstText(supplied.brand_character,
      supplied.brand, inv.app && inv.palette
        ? `${inv.app}; palette ${JSON.stringify(inv.palette)}` : ''),
    visual_asset: firstText(supplied.visual_asset, supplied.visual),
    scroll_sequence: Array.isArray(supplied.scroll_sequence)
      && supplied.scroll_sequence.length
      ? supplied.scroll_sequence.slice(0, 8)
      : ['What is it?', 'Is it for me?', 'How does it work?',
        'Why believe it?', 'What does it cost?', 'Act'],
    art_direction_route: landingRouteForIntent(
      traffic === UNKNOWN ? '' : traffic),
  };
  // Buyer mental model and product understanding. The generic blind
  // brief gives user/job/current/desired only; segment, moment,
  // identity, integrations and activation friction are usually
  // absent upstream, so they are flagged unknown, never invented.
  landing.buyer_mental_model = {
    buyer_segment: firstText(supplied.buyer_segment, brief.buyer_segment,
      brief.user),
    current_moment: firstText(supplied.current_moment, brief.current_step),
    desired_identity: firstText(supplied.desired_identity,
      brief.desired_identity),
    job: firstText(brief.job),
    fear_doubt: landing.fear_doubt,
    decision: firstText(brief.desired_next_step, verdict.fix_text),
  };
  landing.product_understanding = {
    category: landing.category,
    integrations: firstText(supplied.integrations, brief.integrations,
      itemsMatching(inv,
        /stripe|xero|quickbooks|slack|zapier|shopify|hubspot|salesforce/i)),
    activation_friction: firstText(supplied.activation_friction,
      brief.activation_friction),
    price_terms: landing.offer_terms,
    proof: landing.proof,
    traffic_source: landing.traffic_source_intent,
  };
  landing.product_understanding_gaps = Object.entries({
    buyer_segment: landing.buyer_mental_model.buyer_segment,
    desired_identity: landing.buyer_mental_model.desired_identity,
    fear_doubt: landing.fear_doubt,
    category: landing.category,
    integrations: landing.product_understanding.integrations,
    activation_friction: landing.product_understanding.activation_friction,
    price_terms: landing.offer_terms,
    proof: landing.proof,
    traffic_source: landing.traffic_source_intent,
    visual_asset: landing.visual_asset,
  }).filter(([, v]) => v === UNKNOWN).map(([k]) => k);
  landing.creativity_dials = landingCreativityDials(
    landing.art_direction_route,
    firstText(supplied.product_risk, brief.product_risk,
      verdict.industry, inv.industry));
  landing.memorable_device = firstText(supplied.memorable_device);
  // Round2 guard: a placeholder brand stays a placeholder. The
  // designer must never rename "Your app" into an invented brand.
  const brandName = firstText(supplied.brand_name, inv.app);
  landing.brand_name = brandName;
  landing.brand_is_placeholder =
    /^(your app|your product|app|product|brand|logo|unknown)$/i
      .test(brandName);
  if (landing.brand_is_placeholder &&
      !landing.product_understanding_gaps.includes('brand_confidence'))
    landing.product_understanding_gaps.push('brand_confidence');
  return landing;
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
  const landing = sector === 'landing'
    ? buildLandingPacket(verdict, ctx) : null;
  if (landing) {
    for (const [field, value] of Object.entries(landing)) {
      if (value === UNKNOWN)
        missing.push(`Landing ${field} unknown, not invented`);
    }
    for (const gap of landing.product_understanding_gaps || [])
      missing.push(`Landing product understanding gap: ${gap} unknown, not invented`);
  }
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
    ...(landing ? { landing } : {}),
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
  const head = [
    'UI-FIX MANIFEST, designer stage. You design from the dense packet ' +
      'below. You have not seen the previous layout or repair and you ' +
      'do not design to please a gate: composition, sequence, ' +
      'containers and visualisation technique are your decision, ' +
      'inferred from the user, job, decision and evidence.',
    `Sector: ${packet.sector} (parallel sector, diverted after ` +
      `inventory). Designer discipline: ${sector.designer}.`,
  ];
  const tail = [
    'Honesty limits in the packet are hard. Joe rules win conflicts. ' +
      'A referee checks truth, completeness, contrast, dead ' +
      'interactions, grid and rendered craft after you design; it ' +
      'must not flatten brand or taste, and you must not pre-flatten ' +
      'the design for it.',
    `Dense packet: ${JSON.stringify(packet)}`,
  ];
  if (packet.sector === 'landing') {
    const route = packet.landing?.art_direction_route || 'colour-field';
    return [...head,
      'Landing workflow: attention audit first. A stranger decides in ' +
        '3 seconds. Sequence hook, category, transformation, fear ' +
        'answered, proof beside claim, offer terms at the action. ' +
        'Benefit half of the headline is the strongest text, never ' +
        'thin gradient script. One focal point, one solid primary; ' +
        'secondary thin outline or text; nav Sign up never solid ' +
        'beside a hero primary.',
      `Art-direction route: ${route}, chosen by traffic intent ` +
        '(cold/social colour-field, problem-aware editorial, ' +
        'premium/referral minimal with a stronger device). Commit ' +
        'to this route, do not blend routes. Colour field, ' +
        'oversized type and asymmetry are explicitly allowed. ' +
        'Slop budgets stay: no glow or coloured shadow, no nested ' +
        'mini-boxes, no tick or small-print stack under the primary.',
      'Creativity dials in the packet are set numbers, obey them: ' +
        'variance, brand temperature, type scale, colour-field ' +
        'share, asymmetry, visual scale, motion. Allowed moves are ' +
        'in the packet brief; banned average SaaS patterns fail ' +
        'the attention audit even when clean. Require one memorable ' +
        'device taken from the subject material itself, tied to the ' +
        'hook and the fear visual; if it could sit on any SaaS page ' +
        'it is not a device. Declare it in an HTML comment at the ' +
        'top of fix_html: <!-- hook: ... | device: ... | ' +
        'fear-visual: ... -->. Route diversity is the choice ' +
        'already made; commit, never blend, record losses in the ' +
        'comment if the route fights the brand. Allowed: ' +
        LANDING_ALLOWED_MOVES.join(', ') + '. Banned average: ' +
        LANDING_BANNED_AVERAGE.join('; ') + '.',
      'Visual asset is real or a labelled illustrative sample ' +
        'answering the fear; illustrative label before sample ' +
        'details, never after. Scroll sections answer one question ' +
        'each in doubt order. Mobile hero contains hook, category, ' +
        'primary and the fear-answering visual or its label; mobile ' +
        'display type obeys the dial floor, body 17, meta 16. ' +
        'Premium minimal still requires the subject device, calm is ' +
        'not a substitute. A placeholder brand name in the packet ' +
        'stays exactly that placeholder, never renamed or invented. ' +
        'Unknown packet fields stay unknown: flag missing proof or ' +
        'terms, never invent them. Tone risk in a device is ' +
        'judgement for the referee, not a reason to go generic. ' +
        'Never greyscale, never workbench.',
      ...tail].join('\n');
  }
  return [...head,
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
    ...tail].join('\n');
}
