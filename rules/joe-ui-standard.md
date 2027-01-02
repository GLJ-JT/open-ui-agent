# Joe UI standard

Origin. This file and `rules/tokens.json` in `GLJ-JT/open-ui-agent` are the single source of truth for Joe Tao UI rules. Origin wins every conflict. Portfolio copies, design-system copies, site CSS and repair prompt lines are generated from here by `site/scripts/sync-joe-ui.mjs`. Never edit a copy.

Version 1.7.1. Floor: portfolio UI at joetao.me, flat and minimal yet interactive and smooth. Below that is slop.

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
13. Human approval before repair, send, delete or anything leaves. Critique is LLM thinking predicting gaze, hesitation, doubt and control; predicted gaze is never measured gaze, no eye tracking is claimed. Deterministic checks are evidence only. Dashboard dissection score is a before/after comparison under the same rubric and model standard, never a standalone grade or substitute for reasoning.
14. Too much purple looks cheap. Dark purple sparingly, Yoodo brand only.
15. Viewport fidelity. Submitted width, height and aspect travel with the verdict into repair, retry and preview. Desktop repair frame is 1440 wide at the submitted ratio, 1440x900 when no ratio was submitted; mobile frame is 390x844. Preview frame uses the submitted aspect, never a hardcoded ratio. Repair root declares its frame exactly; a deterministic gate flags wrong or undeclared ratio as a rescore critical.
16. Workbench, not report. No analysis sentences, validation essays or verdict banners as dashboard body copy. The decision is shown by ranking, size, position and state. Copy budget inside a dashboard: header and filter labels, KPI label/value/delta, chart title, axis and direct labels, one short alert line maximum, no paragraph over 12 words.
17. Preserve all data, chart-first. Every inventory section, metric, table column and value appears in the repair or is marked unread/human-input; a completeness checklist travels into the repair brief and a deterministic presence check searches inventory labels and values in the repair HTML before rescore, missing is critical. Original chart and table count is preserved; copy never replaces a chart or table.
18. Interaction affordance, honest preview. Filters, drilldown and selection show selected, hover and focus states. Repair has no scripts, so controls are labelled preview honestly in the shell and never fake a working filter or updated results. Dead primary action or dead filter is a rescore critical.

19. Workbench weight discipline. Dashboards and dense workbenches use weights 400 and 500 only; hierarchy comes from size, spacing and one grey ramp, not boldness. Weight 600 is reserved for exactly one main figure per screen. Weight 700 stays brand/hero, 800 Yoodo only. Dozens of 600 labels and numbers is shouting, even when each one looks fine alone. Portfolio and marketing surfaces keep rule 5 weights; density is what changes the rule.
20. Main chart dominance. A dashboard main chart takes at least two thirds of content width and 280-360px height. Its neighbour is a list or table, never a second chart competing at the same size. Stat cards share one height, 3 or 4 per row on desktop, numbers only with label and delta. Accent colour covers a few percent of the surface: the primary action, the selection, one key figure. More accent is decoration.
21. Deterministic density tokens. Rows 32px compact, 36px default, 40-44px touch. Sidebar 240-280px, top bar 56-64px, nav rows 32-36px with 2-4px gap. Radius by element size: tag/keycap 4-6px, row/input 8-10px, card 12-16px, panel 14-20px; Joe pill buttons and 14px inputs stay, concentric rule 6 still governs nesting. Icons 16 or 18px, stroke 1.5, muted or secondary colour, 8-10px gap to label; words still beat clever icons for ambiguous actions.
22. Three text roles, tabular figures. Ink, secondary, muted. Secondary sits between ink and muted for supporting values; no fourth grey, one ramp per surface. Every figure, KPI, table number and delta uses tabular numerals so columns do not jitter. Letter-spacing: 0 under 16px, +0.01em allowed on small muted labels, -0.02em at 40px and above, -0.03em at 56px and above.
23. Honesty gate. Invented thresholds, status words, baselines, rankings or health labels that the submitted screen and inventory do not support are critical, same as invented content. A status word may only repeat a status the source itself states. Dead primary, dead filter, fake-updated results and controls that pretend to work are critical; preview controls show state honestly and say so. If a number needs a baseline the source never gave, label human-input, never invent the baseline.
24. Joe conflicts win. Where borrowed craft rules disagree with Joe rules, Joe wins: Plus Jakarta Sans only, pill primary buttons, mobile body 17/24, mobile meta/caption 16 weight 500, layered shadow or none, optical gap over strict 4px grid. Borrowed density applies to desktop workbenches; it never shrinks mobile type or targets.

## Sources and credit

Rules 19-23 synthesise, in our own words, craft and honesty critique studied 2027-01-02 from unslop by Damir Sokolovsky (@heydamir), https://github.com/heydamir/unslop, CC BY 4.0, and anti-slop by miqdadbadjuber, https://github.com/miqdadbadjuber/anti-slop, MIT. Studied as text only; nothing installed or run. Joe rules above are the operative standard; the sources are credited here, not copied.

## Sync

Edit only `rules/joe-ui-standard.md` and `rules/tokens.json`, then run `node site/scripts/sync-joe-ui.mjs`. It regenerates the site shadow tokens, the repair prompt shadow lines, `rules/generated/shadow.css`, and, when `JOE_DESIGN_SYSTEM` points at a design-system folder, its tokens shadow object and components.css shadow vars. Portfolio `docs/joe-ui-standard.md` is a generated copy with a source note.


## Dashboard dissection workflow

Final clean sequence. Parallel only where pockets are independent; every dependent stage waits for its input. Separate short structured thinking sessions, never one blob. One attempt per model per stage; a failed stage never reruns the whole pipeline.

```text
inventory  ─┐
            ├─> synthesis ─> predicted gaze + score ─> keep/fix
blind brief ─┘        ─> greyscale workbench redesign ─> rescore
```

1. **Parallel pockets.** Inventory and blinded brief run at the same time because neither consumes the other. Inventory reads text and image sections in no required sequence: left panel, every header element, each bento/main section, element purpose, exact copy and stats, every metric value, table column and row value, filter option and primary action, exact chart and table counts. Cap 14 regions, 16 items per region. Blurred, cropped or ambiguous is marked unread, never guessed; inferred purpose is labelled inferred. The blinded brief is a separate LLM context that has not seen UI or copy, only brand/industry/category: user, job, biggest interest, current operational step, desired next step, likely interactions, business goal. Every claim carries confidence high, medium or low. Low confidence on user, job or desired next step escalates with a human question; no verdict is built on a guess.
2. **Synthesis.** Only after both pockets settle: data (inventory) plus context (brief) into ideal outcome, problematic status quo to happy situation, concrete journey.
3. **Predicted gaze and score.** Predicted eye journey, labelled prediction, not measurement: F-shape, largest item/text landing, highest contrast/brightness landing, temporal receipt, predicted alertness, mental-model triggers and minimal-effect elements, predicted end action, time, energy, mood, satisfaction, willingness and clarity, alignment with desired result. Score on the fixed five-part rubric with breakdown and why. Score is before/after only, same rubric, same model standard, never a standalone grade.
4. **Keep/fix.** Only from the gaze and score just decided: keep objective elements holding the score, name gaps dragging it down at element level with causes.
5. **Greyscale workbench redesign.** Only after keep/fix, at the submitted frame (rule 15), lightness only, brand and colour last, red error only: kept elements first, then fixes, workbench copy budget (rule 16), all data and chart/table count preserved (rule 17), filter states shown honestly (rule 18), workbench weights 400/500 with one 600 main figure (rule 19), main chart two thirds width 280-360px with list/table neighbour (rule 20), density and radius-by-size tokens (rule 21), three text roles, tabular figures, tracking tokens (rule 22), no invented thresholds/status/baselines (rule 23). Deterministic gate before rescore: frame ratio, inventory presence, report copy, dead primary/filter, chart replaced by prose, invented status/threshold words, workbench weight violations; any hit is a critical issue.
6. **Rescore and threshold.** Only after redesign, exactly the same rubric parts under the same model standard. Pass is improvement of 15 or more AND no critical issue, not an absolute mark. Maximum 2 redesign iterations. Still failing: present final UI, problems, critical issues, and label where professional human input is needed.
7. **Scope locked.** Desktop supplied, desktop only; mobile supplied, mobile only.

### Timeout budgets

Free models only, best first Helium, Hydrogen, Flash, Flash-Lite. 120s per model attempt inside a 240s stage cap, 30s reserved per later fallback so a hung model cannot starve the chain. A picked model is a ceiling: earlier models are skipped entirely, fallback only goes down from the pick, picked Flash attempts run 120/120s and picked Flash-Lite gets one full 120s attempt. Retry thinking lines name the exact failure and attempt limit: busy (503), quota busy (429), timed out after Ns, reply shape invalid, reply not valid JSON, network or upstream error. Never one vague combined label.

| Stage | Budget | Attempts if every model hangs |
|---|---|---|
| Inventory, parallel pocket | 240s | 120/60/30/30s |
| Blinded brief, parallel pocket | 240s | 120/60/30/30s |
| Synthesis, gaze, score, keep/fix | 240s | 120/60/30/30s |
| Critique fallback if dissection fails | 240s | 120/60/30/30s |
| Redesign repair, heartbeat every 10s | 360s total | 120s per attempt |
| Rescore, same rubric | 240s | 120/60/30/30s |

Parallel pockets wall time is the slower pocket, 240s worst case, not inventory plus brief. Critique is shown before redesign starts, so the user never waits on repair to see the verdict. Client watchdog is 735s before critique (parallel pockets + synthesis + critique fallback + buffer) and 615s from critique (360s repair + 240s rescore + buffer); nothing loads forever.
