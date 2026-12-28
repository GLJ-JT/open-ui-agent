#!/usr/bin/env node
// Generates standard.json + JOE-TAO-V1.md from rulebook-v1.0.json.
// The standard is Joe Tao's taste as a named, versioned, citable artifact:
// GND (grounding/taste) + TOK (token discipline) rules, with the WCAG layer
// referenced as the floor it builds on. Regenerate after any rulebook change;
// verdicts cite standard id + version, so a frozen standard never drifts
// under a verdict already issued.
import { readFile, writeFile } from 'node:fs/promises';

const rulebook = JSON.parse(await readFile(new URL('./rulebook-v1.0.json', import.meta.url), 'utf8'));
const taste = rulebook.rules.filter(r => r.layer === 'grounding' || r.layer === 'tokens');
const floor = rulebook.rules.filter(r => r.layer === 'wcag');

const standard = {
  standard: 'joe-tao-v1',
  name: 'Joe Tao taste',
  version: '1.0.0',
  status: 'frozen',
  author: 'Joe Tao',
  summary: 'Visual grouping and hierarchy carry the message; simple contextual copy aids the decision. Flat, one primary answer at a time, labels at the data, no tiny eyebrows or dot-metadata, no meaningless chrome.',
  principle: 'Avoid explanatory tiny text with dot separators, meaningless eyebrows, divider lines, shadows and outlines when a visual technique can do the job. Prioritise visual grouping, hierarchy, uniform gaps and clean flat layout; guide the gaze linearly, one answer at a time, comprehensive in one screen; direct data-viz labelling; high affordance; normal contemporary app scale.',
  derived_from: { rulebook: rulebook.rulebook, rulebook_version: rulebook.version },
  verdict_logic: rulebook.verdict_logic,
  escalation: 'Confidence below 0.6, competing primary CTAs, or brief-vs-visual conflict returns escalate_to_human with options and evidence. The standard refuses to guess.',
  repair: 'Bounded patches only: rule ID + element + measured value + repair hint. Max 2 loops, then a human decides.',
  rules: taste,
  floor_rules: floor.map(r => ({ id: r.id, description: r.description, reference: r.reference })),
  citation: 'Verdicts cite standard "joe-tao-v1" and standard_version "1.0.0" inside the signed trace.',
};

await writeFile(new URL('./standard.json', import.meta.url), JSON.stringify(standard, null, 2) + '\n');

const ruleSection = r => `### ${r.id} — ${r.description} (${r.severity}, ${r.check_type})\n\n${r.pass_criteria}.\n\nRepair: ${r.repair_hint}.\n`;
const md = `# Joe Tao taste — v1

Standard id: \`joe-tao-v1\` · Version: \`1.0.0\` · Status: frozen

A named design standard other agents can query the Referee against, instead
of generic best practice. Verdicts cite this standard and version inside the
signed trace, so a PASS means "passed Joe Tao taste v1.0.0", not "looked fine".

## The principle

${standard.principle}

Normal contemporary app scale. Hierarchy comes from grouping, colour and
weight — not oversized type, not explanatory microcopy, not chrome.

## How a verdict works

- Measured code checks first; a model judges taste only where code cannot,
  and can never clear a measured failure.
- FAIL on any blocker or 3+ major findings. PASS_WITH_WARNINGS below that.
- ${standard.escalation}
- ${standard.repair}
- Every finding carries rule ID, element, measured value and repair hint.
  No receipt, no claim (GND-01).

## Taste rules (grounding + tokens)

${taste.map(ruleSection).join('\n')}
## The floor

WCAG 2.2 rules (${floor.map(r => r.id).join(', ')}) are the non-negotiable
floor under the taste rules: contrast in every rendered state including
dark and selected, target size, visible focus, no clipping, visible labels.
Full text in \`rulebook-v1.0.json\`.

## Versioning

Frozen at runtime. Changes ship as a new version (v1.1, v2) evolved offline
from the failure dataset and replay suite; issued verdicts keep citing the
version they were judged against.
`;
await writeFile(new URL('./JOE-TAO-V1.md', import.meta.url), md);
console.log(`standard.json + JOE-TAO-V1.md written (${taste.length} taste rules, ${floor.length} floor rules)`);
