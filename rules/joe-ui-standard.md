# Joe UI standard

Origin. This file and `rules/tokens.json` in `GLJ-JT/open-ui-agent` are the single source of truth for Joe Tao UI rules. Origin wins every conflict. Portfolio copies, design-system copies, site CSS and repair prompt lines are generated from here by `site/scripts/sync-joe-ui.mjs`. Never edit a copy.

Version 1.2.0. Floor: portfolio UI at joetao.me, flat and minimal yet interactive and smooth. Below that is slop.

## Must rules

1. One primary action maximum. One focal point. Remove other actions and focal points; if eliminating breaks business operation, demote to very very subtle.
2. Judge only the submitted surface. Infer desktop, mobile or tablet. Never assume unsubmitted screens are missing or will fail. Ambiguous scope escalates.
3. Visual grouping, hierarchy, uniform gaps and clean flat layout carry meaning. No tiny dot-separator text, meaningless eyebrows, divider lines, shadows or outlines when spacing can do the job.
4. Normal contemporary app scale. Hierarchy from grouping, colour and weight, not giant type.
5. Plus Jakarta Sans only. Weights 400 body, 500 button/nav, 600 title/label/number, 700 brand/hero, 800 Yoodo only. Mobile body 17/24, card description 16/23, meta and caption 16 weight 500, labels/buttons/nav 16.
6. Concentric radius: outer = inner + gap, nested corners share one centre. Inner proportion first: full-width mobile primary 56px tall, radius 20, label 17 weight 500. Other mobile primaries at least 48px. Tap targets at least 44px.
7. Optical gap: padding-block = target visual gap minus (line-height minus visual height)/2. Visual height .92em mixed case, .71em capitals/numbers.
8. Contrast: headings and numbers at least 7:1, body at least 4.5:1, every text, pill, number and active state checked against its real background in light and dark.
9. No layout shift, white flash or dvh-sized interactive elements. Freeze mobile card and sheet heights in px.
10. Plain human copy. Verb labels. No slop, no aphorisms. Error text says what is wrong and how to fix. Words over clever icons for ambiguous actions.
11. Shadow layered or none. Flat cards, rows, panels and buttons: `box-shadow:none`. Floating menu, modal, composer, toast and chip only: hairline edge, contact, penumbra, ambient layers, x offset 0, negative spread, ink tinted, opacity falls as blur grows. One big grey blur is dirty slop, banned. Tokens `--shadow-chip/composer/menu/modal` in tokens.json.
12. Motion transform and opacity only. Enter 220ms, view 320ms, media 420ms, press scale .985, exit 180ms. Reduced motion honoured. Thinking lines reveal one by one, fade up, current line shine, previous lines muted.
13. Human approval before repair, send, delete or anything leaves. Critique is LLM thinking simulating gaze, hesitation, doubt and control; deterministic checks are evidence only, never a weighted score.
14. Too much purple looks cheap. Dark purple sparingly, Yoodo brand only.

## Sync

Edit only `rules/joe-ui-standard.md` and `rules/tokens.json`, then run `node site/scripts/sync-joe-ui.mjs`. It regenerates the site shadow tokens, the repair prompt shadow lines, `rules/generated/shadow.css`, and, when `JOE_DESIGN_SYSTEM` points at a design-system folder, its tokens shadow object and components.css shadow vars. Portfolio `docs/joe-ui-standard.md` is a generated copy with a source note.
