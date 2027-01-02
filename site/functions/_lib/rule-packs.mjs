// Borrowed rule packs, distilled in our own words. Whole skills are
// never dumped into the prompt: Joe core rules always win, then at most
// three specialist packs are picked per run from the submitted surface.
// Each pack records source and version seen; re-check upstream licence
// before redistributing any upstream text. Nothing here is copied text.

export const RULE_PACKS = {
  impeccable: {
    id: 'impeccable', name: 'Impeccable critique',
    source: 'https://github.com/pbakaus/impeccable',
    version_seen: '2027-01-02 catalogue check',
    licence: 'Upstream licence applies to upstream material; distilled rules only here.',
    rules: [
      'Name AI tells plainly: equal cards, decorative gradients, tiny grey text, competing buttons.',
      'Audit hierarchy, type, colour, spacing, copy and states before suggesting decoration.',
      'Every finding needs visible evidence and the user doubt it creates.',
    ],
  },
  emil: {
    id: 'emil', name: 'Emil motion detail',
    source: 'https://github.com/emilkowalski/skills',
    version_seen: '2027-01-02 catalogue check',
    licence: 'Upstream licence applies to upstream material; distilled rules only here.',
    rules: [
      'Motion explains change: fade up small distance, fast ease-out, no layout jump.',
      'Current item live, previous items settle muted; reduced motion means instant.',
      'Press feedback subtle scale, never bounce that fights reading.',
    ],
  },
  // Landing final taste pass. Chosen over impeccable for this slot:
  // impeccable (Apache-2.0) is a detector/audit vocabulary, already
  // synthesised into our gates; taste-skill (MIT) is art direction for
  // building the page, which is what a landing repair lacks. Distilled
  // in our words, no upstream text, scripts or assets redistributed.
  // Applied LAST in repair only, never in critique, and Joe core,
  // honesty and gates win every conflict.
  taste: {
    id: 'taste', name: 'Taste final pass (landing repair only)',
    source: 'https://github.com/Leonxlnx/taste-skill',
    version_seen: 'Taste Skill 2.6.0, licence checked 2027-01-02',
    licence: 'MIT upstream (Leonxlnx); distilled rules only here, attribution in this comment.',
    rules: [
      'Read the brief before styling: who buys, what they fear, what only this product can show. Set variance, density and motion low for trust products, higher only when the brief earns it.',
      'One idea taken from the subject material itself ties composition, colour and copy together; if the idea could sit on any SaaS page, it is not an idea yet.',
      'Whitespace is placed, never leftover: no empty hero half. Fill the frame with a colour field, oversized type, the real product surface or a labelled sample at full scale; equal left and right content edges.',
      'Composition before decoration: asymmetric balance, one focal scale jump, sections in decision order, proof beside its claim. Decoration that does not carry the idea is deleted.',
      'Colour is a field, not a tint: one brand hue family at full strength where it means action or state, neutrals elsewhere, contrast checked in every state.',
      'Finish on the render, not the code: check the built page at desktop and mobile widths for orphan lines, empty regions, overlap and rag before calling it done.',
    ],
  },
  vercel: {
    id: 'vercel', name: 'Vercel web rules',
    source: 'https://github.com/vercel-labs/agent-skills',
    version_seen: '2027-01-02 catalogue check',
    licence: 'Upstream licence applies to upstream material; distilled rules only here.',
    rules: [
      'Semantic HTML first; div buttons and placeholder-only labels fail.',
    ],
  },
};

// Deterministic selective picking from the classified context.
// Desktop alone never means dashboard; taste fires only when
// inventory classified the screen as dashboard or landing. Packs are deltas
// only: anything Joe core already says is not repeated here.
export function selectRulePacks({ ctx = null, scope = 'Unknown', message = '', codeText = '', hasImage = false } = {}) {
  const text = `${message}\n${codeText}`.toLowerCase();
  const picks = ['impeccable'];
  const isDashboard = ctx ? Boolean(ctx.isDashboard)
    : /dashboard|kpi|metric|analytics/.test(text);
  const effScope = ctx?.scope || scope;
  // Taste is landing-only and repair-only: selectRulePacks feeds
  // critique, so it never picks taste. assembleRepairPrompt appends
  // the taste final pass last for landing repairs.
  if (ctx ? ctx.hasForm : (codeText || /form|input|checkout|sign ?up|login/.test(text))) picks.push('vercel');
  if (ctx ? ctx.hasMotion : /animat|motion|transition|thinking|queue|steer|drag|sheet|modal|toast/.test(text)) picks.push('emil');
  // No apple pack: mobile type/tap/radius already live in Joe core+mobile blocks.
  return [...new Set(picks)].slice(0, 3).map((id) => RULE_PACKS[id]);
}

export function rulePackPromptBlock(packs) {
  if (!packs?.length) return '';
  const lines = packs.map((p) =>
    `${p.name} (${p.id}):\n${p.rules.map((r) => `- ${r}`).join('\n')}`);
  return `\nSelective specialist rule packs for this screen only. Joe core rules above win any conflict:\n${lines.join('\n')}`;
}
