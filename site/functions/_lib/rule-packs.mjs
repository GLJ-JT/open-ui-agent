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
  taste: {
    id: 'taste', name: 'Taste repair',
    source: 'https://github.com/Leonxlnx/taste-skill',
    version_seen: 'Taste Skill 2.6, seen 2027-01-02',
    licence: 'MIT upstream; distilled rules only here.',
    rules: [
      'Rank risk and next action; equal KPI cards with no decision fail.',
      'Repair preserves layout, brand and content; check the rendered result, not the code claim.',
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
  if (isDashboard || ctx?.isLanding) picks.push('taste');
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
