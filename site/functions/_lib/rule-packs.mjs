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
      'Dirty shadow is an AI tell: one big grey blur halo on all sides, or shadow on flat cards. Floating surfaces only, layered contact penumbra ambient, ink tinted, negative spread.',
    ],
  },
  apple: {
    id: 'apple', name: 'Apple HIG facts',
    source: 'https://github.com/dickwu/apple-design-skill',
    version_seen: '2027-01-02 catalogue check',
    licence: 'Apple HIG is Apple material; distilled facts only here.',
    rules: [
      'Mobile body text around 17pt, labels 16, never tiny meta as the main read.',
      'Touch targets at least 44pt, primary mobile button taller, around 56.',
      'Concentric corners: outer radius equals inner radius plus gap, inner keeps proportion.',
      'Clarity first, interface recedes, one obvious next action.',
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
  taste: {
    id: 'taste', name: 'Taste dashboard repair',
    source: 'https://github.com/Leonxlnx/taste-skill',
    version_seen: 'Taste Skill 2.6, seen 2027-01-02',
    licence: 'MIT upstream; distilled rules only here.',
    rules: [
      'Rank the decision by size, position and state; a dashboard is a workbench, never a report with analysis sentences as body copy.',
      'Rank risk and next action; equal KPI cards with no decision fail.',
      'Repair preserves layout, brand and content; check the rendered result, not the code claim.',
      'Plain copy, one design system, direct labels on data.',
    ],
  },
  vercel: {
    id: 'vercel', name: 'Vercel web rules',
    source: 'https://github.com/vercel-labs/agent-skills',
    version_seen: '2027-01-02 catalogue check',
    licence: 'Upstream licence applies to upstream material; distilled rules only here.',
    rules: [
      'Visible labels, real buttons, focus visible, errors next to the field.',
      'No hover-only meaning, no tiny click targets, no layout shift from loading states.',
      'Semantic HTML first; div buttons and placeholder-only labels fail.',
    ],
  },
};

// Deterministic selective picking from the classified context.
// Desktop alone never means dashboard; taste fires only when
// inventory classified the screen as a dashboard. Packs are deltas
// only: anything Joe core already says is not repeated here.
export function selectRulePacks({ ctx = null, scope = 'Unknown', message = '', codeText = '', hasImage = false } = {}) {
  const text = `${message}\n${codeText}`.toLowerCase();
  const picks = ['impeccable'];
  const isDashboard = ctx ? Boolean(ctx.isDashboard)
    : /dashboard|kpi|metric|analytics/.test(text);
  const effScope = ctx?.scope || scope;
  if (isDashboard) picks.push('taste');
  if (ctx ? ctx.hasForm : (codeText || /form|input|checkout|sign ?up|login/.test(text))) picks.push('vercel');
  if (ctx ? ctx.hasMotion : /animat|motion|transition|thinking|queue|steer|drag|sheet|modal|toast/.test(text)) picks.push('emil');
  if (effScope === 'Mobile' || effScope === 'Tablet') picks.push('apple');
  return [...new Set(picks)].slice(0, 3).map((id) => RULE_PACKS[id]);
}

export function rulePackPromptBlock(packs) {
  if (!packs?.length) return '';
  const lines = packs.map((p) =>
    `${p.name} (${p.id}):\n${p.rules.map((r) => `- ${r}`).join('\n')}`);
  return `\nSelective specialist rule packs for this screen only. Joe core rules above win any conflict:\n${lines.join('\n')}`;
}
