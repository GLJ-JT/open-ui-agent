# Joe Tao taste — v1

Standard id: `joe-tao-v1` · Version: `1.0.0` · Status: frozen

A named design standard other agents can query the Referee against, instead
of generic best practice. Verdicts cite this standard and version inside the
signed trace, so a PASS means "passed Joe Tao taste v1.0.0", not "looked fine".

## The principle

Avoid explanatory tiny text with dot separators, meaningless eyebrows, divider lines, shadows and outlines when a visual technique can do the job. Prioritise visual grouping, hierarchy, uniform gaps and clean flat layout; guide the gaze linearly, one answer at a time, comprehensive in one screen; direct data-viz labelling; high affordance; normal contemporary app scale.

Normal contemporary app scale. Hierarchy comes from grouping, colour and
weight — not oversized type, not explanatory microcopy, not chrome.

## How a verdict works

- Measured code checks first; a model judges taste only where code cannot,
  and can never clear a measured failure.
- FAIL on any blocker or 3+ major findings. PASS_WITH_WARNINGS below that.
- Confidence below 0.6, competing primary CTAs, or brief-vs-visual conflict returns escalate_to_human with options and evidence. The standard refuses to guess.
- Bounded patches only: rule ID + element + measured value + repair hint. Max 2 loops, then a human decides.
- Every finding carries rule ID, element, measured value and repair hint.
  No receipt, no claim (GND-01).

## Taste rules (grounding + tokens)

### TOK-01 — Spacing scale (major, deterministic)

All gaps/padding/margins from scale 4/8/12/16/24/32/48; no near-miss values.

Repair: Snap to nearest scale step; unify card gap/padding.

### TOK-02 — Type hierarchy (major, deterministic)

<=5 type sizes per view, clear ratio steps; one dominant size for primary message.

Repair: Demote secondary text, enlarge primary; remove same-volume labels.

### TOK-03 — Colour tokens only (major, deterministic)

Every colour resolves to a named token in contract; no stray hex.

Repair: Replace hex with token or add token with receipt.

### TOK-04 — Radius system (minor, deterministic)

Radii from token set; concentric inner=outer-inset where nested.

Repair: Set inner radius = outer - inset.

### TOK-05 — Token format (major, deterministic)

Tokens valid W3C Design Tokens 2025.10 ($value/$type), schema-valid.

Repair: Fix token shape; run schema validation.

### TOK-06 — Grouping by proximity (minor, llm)

Within-group gap < between-group gap; grouping readable without lines.

Repair: Tighten within, widen between; remove dividers.

### GND-01 — Evidence receipt (blocker, deterministic)

Every hex/font/component claim cites approved reference ID or token contract entry.

Repair: Attach receipt or remove claim.

### GND-02 — No drift (major, deterministic)

Submitted values match approved contract within tolerance (colour delta, size steps).

Repair: Revert to contract value or escalate change.

### GND-03 — Image quality/dedupe (major, deterministic)

Images >=2x display size, correct aspect, no duplicate/near-duplicate assets.

Repair: Replace with higher-res, dedupe by hash.

### GND-04 — One primary CTA (blocker, llm)

Exactly one dominant primary action per view; others visibly secondary.

Repair: Demote competing buttons to quiet/filled secondary.

### GND-05 — No tiny eyebrow/dot-metadata (major, llm)

No explanatory tiny text, tracked caps eyebrows, or dot-separated metadata where grouping/size can carry it.

Repair: Delete label; use size/weight/grouping, simple contextual copy.

### GND-06 — Flat, no meaningless chrome (major, llm)

No shadow/outline/divider unless it encodes state or elevation that matters.

Repair: Remove chrome; separate by surface lightness + gap.

### GND-07 — Linear gaze (major, llm)

One primary answer first, supporting second, detail on demand; <=3 competing entry points.

Repair: Demote/collapse secondary panels, enlarge primary.

### GND-08 — Data-viz direct labelling (major, llm)

Values labelled at data, baseline present, threshold labelled clear of data, no legend-only decoding.

Repair: Label above bars, add baseline/headroom.

### GND-09 — States present (major, deterministic)

Empty, loading, error, selected, disabled states defined for interactive components.

Repair: Add missing state designs.

### GND-10 — Escalate on conflict (blocker, human)

Brief vs visual conflict, competing CTAs, or confidence <0.6 triggers escalate_to_human, never guess.

Repair: Stop, present options with evidence, await human.

### GND-11 — Plain copy (minor, llm)

Simple contextual copy aids decision; no filler/jargon/AI slop phrasing.

Repair: Rewrite plain, specific, first-person where brand allows.

### GND-12 — Bounded repair (major, deterministic)

Repair hints are small targeted patches referencing rule ID + element; re-submit loop <=2.

Repair: Split large redesign into patch list.

## The floor

WCAG 2.2 rules (A11Y-01, A11Y-02, A11Y-03, A11Y-04, A11Y-05, A11Y-06, A11Y-07, A11Y-08) are the non-negotiable
floor under the taste rules: contrast in every rendered state including
dark and selected, target size, visible focus, no clipping, visible labels.
Full text in `rulebook-v1.0.json`.

## Versioning

Frozen at runtime. Changes ship as a new version (v1.1, v2) evolved offline
from the failure dataset and replay suite; issued verdicts keep citing the
version they were judged against.
