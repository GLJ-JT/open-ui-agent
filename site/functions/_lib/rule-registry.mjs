// Rule routing logic. Registry data is generated from origin
// (rules/registry.json + MD intention + tokens) by sync-joe-ui.mjs.
// This file only decides, from one classified context, which prompt
// blocks and gates fire. Right rule, right screen, right stage.
import { PROMPT_BLOCKS, GATE_REGISTRY_META, RULE_REGISTRY, REGISTRY_VERSION }
  from './generated-prompt-blocks.mjs';

export { PROMPT_BLOCKS, GATE_REGISTRY_META, RULE_REGISTRY, REGISTRY_VERSION };

const FORM_RE = /form|input|checkout|sign ?up|login|password|email field|pay button|payment/i;
const MOTION_RE = /animat|motion|transition|thinking|queue|steer|drag|sheet|modal|toast|@keyframes/i;
const DASH_RE = /dashboard|kpi|metric|analytics|admin console|operations console/i;

// Classify once, after inventory when available. Inventory
// is_dashboard is authoritative; keyword guessing is fallback only
// and labelled as such. Desktop alone never means dashboard.
export function classifyScreenContext({
  scope = 'Unknown', inventory = null, isDashboard = null,
  message = '', codeText = '', hasImage = false, hasCode = false,
  dissection = null,
} = {}) {
  const text = `${message}\n${codeText}`;
  const invText = inventory ? JSON.stringify(inventory) : '';
  const hasInventory = Boolean(inventory && (
    (inventory.regions || []).length || inventory.charts != null || inventory.tables != null));
  let dashboard;
  let dashboardSource;
  if (typeof isDashboard === 'boolean') { dashboard = isDashboard; dashboardSource = 'inventory'; }
  else if (dissection) { dashboard = true; dashboardSource = 'dissection'; }
  else if (hasInventory && (inventory.charts > 0 || inventory.tables > 0)) {
    dashboard = true; dashboardSource = 'inventory-charts';
  } else if (!hasImage && !hasCode && !codeText) { dashboard = false; dashboardSource = 'question'; }
  else { dashboard = DASH_RE.test(text); dashboardSource = 'fallback-keyword'; }
  const hasForm = FORM_RE.test(text) || FORM_RE.test(invText)
    || /<form|<input|<select|<textarea/i.test(codeText);
  const hasMotion = MOTION_RE.test(text) || /@keyframes|transition\s*:|animation\s*:/i.test(codeText);
  const screenType = (!hasImage && !hasCode && !codeText) ? 'question'
    : dashboard ? 'dashboard'
    : /checkout|payment|pay\b/i.test(text + invText) ? 'checkout'
    : hasForm ? 'form'
    : /landing|hero|pricing|marketing/i.test(text) ? 'landing'
    : 'app';
  return {
    scope: ['Desktop', 'Mobile', 'Tablet', 'Unknown'].includes(scope) ? scope : 'Unknown',
    screenType,
    isDashboard: dashboard,
    dashboardSource,
    hasForm,
    hasMotion,
    hasCode: Boolean(hasCode || codeText),
    hasImage: Boolean(hasImage),
    hasInventory,
  };
}

export function promptBlocksForContext(ctx) {
  const blocks = ['core'];
  if (ctx?.isDashboard) blocks.push('workbench');
  if (ctx?.scope === 'Mobile' || ctx?.scope === 'Tablet') blocks.push('mobile');
  if (ctx?.hasForm) blocks.push('form');
  if (ctx?.hasMotion) blocks.push('motion');
  return blocks;
}

export function assemblePromptBlocks(ctx) {
  return promptBlocksForContext(ctx)
    .map((name) => `[${name} rules]\n${PROMPT_BLOCKS[name]}`)
    .join('\n');
}

// Gate trigger table. Mirrors registry.json gates.appliesWhen;
// tests assert the two agree.
export function gateApplies(gateId, ctx) {
  switch (gateId) {
    case 'frame':
    case 'contrast':
    case 'dirty-shadow':
    case 'dead-primary':
    case 'interaction':
      return true;
    case 'grid':
      return ctx?.scope !== 'Unknown';
    case 'completeness':
    case 'chart-table':
      return Boolean(ctx?.hasInventory);
    case 'report-copy':
    case 'invented-status':
    case 'workbench-weights':
      return Boolean(ctx?.isDashboard);
    case 'dvh':
      return ctx?.scope === 'Mobile' || ctx?.scope === 'Tablet';
    default:
      return false;
  }
}

export function gatesForContext(ctx) {
  return Object.keys(GATE_REGISTRY_META).filter((id) => gateApplies(id, ctx));
}
