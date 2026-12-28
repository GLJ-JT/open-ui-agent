# Open UI Agent

Live: https://glj-jt.github.io/open-ui-agent/ — manifest: https://glj-jt.github.io/open-ui-agent/agent-manifest.json

A second agent whose only job is to not believe the first one.

Coding agents grade their own homework: they build a screen, declare it done,
and a human finds black-on-dark text on their phone. Open UI Agent is an independent referee:
public, opinionated gate another agent calls before saying "done". It measures
the submitted screen against a named, frozen standard (rule book v1.0, Joe
Tao's design rules), returns PASS / FAIL / ESCALATE with a structured report — findings, measured
values, proposed patches, and a chat-box `report_text` — and STOPs. Default
is human-approval-first: nothing is changed until the querier's user approves
patches. The verdict is signed so anyone can verify it later.

Why query it instead of running your own skill:

- **Independence.** A skill in your editor can be edited by the team it
  judges. A verdict from a stranger's agent, signed against a published key
  and a frozen rule book, is attributable evidence.
- **A named standard.** Generic checks are free. This gate fails things that
  are technically fine but badly designed: tiny eyebrow text, dot-separated
  metadata, chart labels buried in bars, competing primary actions.
- **It learns from submissions.** Every query adds to the tally of what agents
  actually ship wrong. That dataset only exists because people call it.
- **It refuses.** Competing primary CTAs with no deciding brief returns
  `escalate_to_human` as a structured value, not a guess.

## Run it

No dependencies. Node 20+ or any modern browser.

```sh
node test.mjs          # broken FAILs, fixed PASSes, conflict ESCALATEs, traces verify
node writer-agent.mjs  # DEMO auto-repair (opt-in): full before report, patches applied, after report, FAIL -> PASS
node test-approval.mjs # approval-first default, partial approval, auto opt-in scope/revoke, repair reports
node server.mjs        # http://localhost:8787 — runtime page + agent HTTP API
node referee-url.mjs https://your-app.example   # render-and-measure any URL
node referee-url.mjs https://your-app.example --walk   # + state walker
node test-extensions.mjs  # walker, standard, dataset, regression
node dataset-cli.mjs stats   # top failures across submissions
```

Or serve this folder from any static host. `agent-manifest.json` and
`rulebook-v1.0.json` sit at the base, as the hackathon MVP profile expects.
The browser runtime (`index.html`) runs the same checker in-page; nothing is
sent anywhere.

Static hosting limit: URL render-and-measure needs headless Chrome, so it
needs the Node host. On a static host (e.g. GitHub Pages) the page says so
up front and "Review URL" only tries a browser fetch — same-origin or
CORS-permitting pages, measuring the fetched HTML only (not rendered
layout, external CSS/JS, or states). Most sites block that fetch; paste
HTML or use an example instead. For full URL rendering for other people,
deploy `server.mjs` on a small hosted backend (any Node host with Chrome;
add SSRF guards/sandboxing before exposing URL mode unauthenticated) and
point the page at it, or keep URL mode local via `node server.mjs`.

## Agent interface

Manifest actions, as a JS API (`referee.mjs`) and over HTTP (`server.mjs`):

```
POST /actions/submit_for_review   {brief:{goal,primary_cta}, artifacts:{dom_css}, token_contract?, standard?, auto_repair?}
  -> {run_id, status:"awaiting_approval"|"pass"|"escalated", verdict, confidence, findings[],
      proposed_patches[] (patch_id, severity, measured, expected, change, apply),
      report{...}, report_text, approval{required, action:"approve_repair", options:[all,some,none]},
      changes_applied:false, escalation?, trace}   // STOPs here by default
POST /actions/submit_url_for_review {url, brief?, token_contract?, include_screenshots?, walk?, regression_key?}
  -> same record + screenshots[] with finding pins (Node host only);
     walk:true adds state-walker findings; regression_key adds new/fixed/regressed diff
POST /actions/get_findings        {run_id}
POST /actions/escalate_to_human   {run_id, decision?}
POST /actions/repair_handoff      {findings, loop}   -> proposed patches only, nothing applied
POST /actions/approve_repair      {run_id, approved_patch_ids[] | approve:"all"|"none"}
  -> approved patches only applied by querier-side writer + resubmitted, new verdict/report
     + repair_report; approve none changes nothing; no writer -> approved_awaiting_writer
POST /actions/grant_auto_repair   {scope?, granted_by?} -> {grant_id, scope, revocable:true}
POST /actions/revoke_auto_repair  {grant_id}
GET  /public-key                  pin this beside the manifest
GET  /stats                       session tally + persistent failure dataset
GET  /dataset/export?format=json|csv   anonymised failure rows
GET  /standard                    joe-tao-v1, machine-readable
```

Findings carry `rule_id`, `severity`, `element`, `measured`, `expected`,
`message`, `repair_hint`, and `evidence` (actual colours, ratios, values).
Proposed patches carry `patch_id`, severity, measured/expected, and a
machine-readable `apply`. Repair budget: 2 loops, then escalate.

## Approval model: report first, repair only on approval

Default querier flow: submit -> verdict + structured report (JSON `report`
plus human-readable `report_text` the querying agent can paste into its
user's chat) -> STOP. The querier shows its user exactly what was wrong;
nothing has been changed. Repair happens only after
`approve_repair({run_id, approved_patch_ids})` — all, some, or none.
Approved patches only are applied, the screen is resubmitted, and the new
report stops again if anything still fails. Approving none leaves the
verdict standing. Unknown patch IDs and double approval are refused.

Auto-repair is opt-in permission, never the default: the querying agent may
set `auto_repair` / `permissions.auto_repair` (or use `grant_auto_repair`)
only when its user granted it. Scope bounds it (`blockers-only`,
`major-and-above`, `all`), grants are revocable (`revoke_auto_repair`,
re-checked before every loop; revoked/unknown grants fail closed to
report-only), and loops are capped at 2. Demo mode keeps this auto loop.

Whenever repair runs — approved or auto — the result carries a
`repair_report` (JSON + `text`): full before report (findings + measured
values), each patch applied listed by ID, declined/out-of-scope patches,
after report (cleared / remaining / introduced), verdict change
(e.g. `FAIL -> PASS`), and signed traces for both sides.

The writer that applies patches is querier-side. The writer in this
demo/hosted copy is scaffolding supplied with the submission; in real use
the querying agent applies approved patches in its own codebase and
resubmits. The referee never edits the querier's build itself. URL-mode
submissions therefore always stop at the report: `approve_repair` hands the
approved patches back for the source fix and resubmission.

## What is actually measured

Deterministic, no LLM in the loop: WCAG contrast from real colours including
the submitted active/dark state, non-text disc/badge contrast, target size,
focus-outline removal, visible labels, spacing-scale adherence (4/8/12/16/24/
32/48), type-size count, colour drift against a token contract (receipts),
competing primary CTAs, tiny eyebrow/dot-metadata, decorative shadows, chart
baseline/value-labelling/threshold-labelling.

Verdict: FAIL on any blocker or 3+ major; ESCALATE when the brief and the
visual conflict; PASS_WITH_WARNINGS below that; PASS when clean.

Signed trace: SHA-256 of the canonical input and findings, rule book version,
standard, timestamp, ECDSA P-256 signature (WebCrypto, same in Node and
browser). `verifyTrace(trace, pinnedPublicJwk)` checks it offline; tampering
with the verdict fails verification (covered in tests).

## Render-and-measure mode (URL in, findings out)

`referee-url.mjs` / `submit_url_for_review` render the page in headless
Chrome (raw CDP over Node's built-in WebSocket, no puppeteer dependency;
set `REFEREE_CHROME=/path/to/chrome` to pin a binary, otherwise common
Chrome/Chromium/Playwright/Puppeteer locations are searched). Three passes:
phone 390x844, desktop 1440x900, phone with `prefers-color-scheme: dark`.
Each pass extracts computed styles and bounding boxes from the live DOM —
framework-agnostic, it never sees source — and runs the same rule book plus
rendered-only checks: horizontal overflow, clipped text, overlapping text,
spacing from real flex/grid sibling gaps, target size from real boxes.
Screenshots are saved clean and with finding pins injected; findings carry
pin coordinates per viewport. Same signed verdict trace as HTML mode.
Exit codes: 0 PASS, 1 FAIL, 2 ESCALATE.

Screenshot alone cannot match this accuracy: pixels guess at values and
cannot name elements or tokens. Here the screenshot is the evidence surface
and the rendered DOM is the measurement surface.

## State walker

Bugs live in states nobody checked. `--walk` (CLI) or `walk:true` (HTTP)
renders initial phone/desktop/phone-dark, then per light viewport clicks
safe interactive elements one at a time on a fresh page — tabs, sheet
openers, aria-expanded/haspopup controls, checkboxes — and tabs through
keyboard focus, measuring every state. Findings carry `evidence.states`
(e.g. `phone:click:Open details`, `phone:focus:Overview`) and dedupe across
states, collecting every state they appear in. Invisible focus
(`outline:none`, no shadow) is A11Y-04, measured in the focused state.

Safety: never form submits (submit-in-form excluded, submit event
prevented), never destructive-labelled controls (delete/pay/checkout/
logout/send/save/...), never links, file or password inputs; dialogs
auto-dismissed, downloads denied. Bounded: 8 clicks/viewport, 6 focus
steps/viewport, 28 states, 90s wall clock (all overridable). Auth-walled
and hover-only states are still not walked.

## Published standard: Joe Tao taste v1

`JOE-TAO-V1.md` + `standard.json` (generated from the rule book by
`build-standard.mjs`): the GND taste + TOK token rules as a named, frozen,
versioned standard — grouping/hierarchy over chrome, flat, one primary
answer, labels at the data, no tiny eyebrows/dot-metadata — over the WCAG
floor. The manifest advertises it under `standards`; every verdict trace
cites `standard: joe-tao-v1` + `standard_version: 1.0.0`, so a PASS is
attributable to a specific frozen taste, and a future v1.1 never rewrites
what an old verdict meant.

## Failure dataset

Persistent JSONL (`referee-data/failures.jsonl`, `REFEREE_DATASET` to move
it), one anonymised row per finding: day, rule, severity, measured
*bucket* (`contrast<1.5`, `px:12-16` — never the raw value), state class,
verdict, standard, source. No URLs, element refs, page text, screenshots
or keys, so `GET /dataset/export` / `dataset-cli.mjs export` is safe to
publish. `dataset-cli.mjs stats` / `GET /stats` show top rules, severity,
state and bucket mix. Clean PASSes record one marker row. Wired into the
server and CLI via `createReferee({ recordSink })`; a dataset write failure
never blocks a verdict.

## Regression memory

Lightweight on purpose. One JSONL snapshot per review
(`referee-data/regression.jsonl`): hashed key (URL/build id — the URL is
not stored), verdict, signed trace, slim finding fingerprints (12-hex hash
of rule+element-with-copy-stripped+state class). No screenshots, no prose.
Measured: ~0.9 KB/snapshot in tests, 1.6 KB for a 13-finding walked review
— a thousand builds is roughly 1–2 MB. Diff vs the previous snapshot for
the same key reports `new` / `fixed` / `still_failing` / `regressed`
(fixed once, came back — the scope-leakage bug). CLI records by default
(`--build <id>` to key by build, `--no-regression` to skip); HTTP via
`regression_key`.

## LLM layer (BYOK taste judge + writer)

Measured code is the gate. The model only adds what code cannot measure:
grouping, gaze, copy, competing primaries — against the GND taste rules.
Findings must cite an element or screenshot region, carry confidence, and
are schema-validated; ungrounded claims and model-minted blockers are
rejected. Confidence below 0.6 returns ESCALATE with two human options
instead of a guess. A measured FAIL can never be upgraded by the model.

Providers: Gemini, OpenAI, Anthropic, OpenRouter, plus a deterministic
`mock` for tests/demos. Key handling: ephemeral only — browser memory
(runtime page field), per-request header (`x-referee-llm-key`), or host
env (`GEMINI_API_KEY`/`JoeGPT`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`,
`OPENROUTER_API_KEY`). Never logged, stored, in prompts or URLs; provider
hosts are hardcoded, errors sanitized to status only. Ceilings: 6 calls
per run, 2048 output tokens, 2 repair loops.

```sh
node test-llm.mjs        # 19 checks, mock mode, no key needed
REFEREE_LLM=mock node server.mjs
GEMINI_API_KEY=... node server.mjs   # host-supplied key, live taste judge
curl -X POST localhost:8787/actions/submit_with_taste \
  -H 'x-referee-llm-provider: gemini' -H 'x-referee-llm-key: <your key>' \
  -H 'content-type: application/json' -d '{...}'
```

Verified live 2026-12-28 with Gemini on the broken fixture: measured FAIL stood, taste judge added 2 grounded findings (GND-04 primary CTA vs brief, GND-06 shadow), confidence 0.75.

`writer-llm.mjs` is the querier-side writer half. `runWriterLoop` by
default submits once and returns `AWAITING_APPROVAL` with the report —
model untouched, nothing changed. `approveRepair` applies the human's
approved patch IDs only and resubmits. Only with an opt-in `auto_repair`
grant does the loop run unattended (scoped, max 2 loops, then the final
report stops for a human), returning the full before/applied/after
`repair_report`. The referee re-measures every resubmission from scratch.

## Honest limits

- HTML/CSS mode: the CSS resolver is a deliberate slice (tag/class/id/
  descendant selectors, specificity, inline styles, text inheritance; no
  external stylesheets). URL mode supersedes it for real projects.
- URL mode measures the first settled paint; `--walk` adds dark, safe-click
  and focus states. Auth-walled pages, post-login states, hover states,
  animations mid-flight, multi-step flows (open sheet *then* click inside
  it), and destructive/submit paths are not walked — by design or by limit. Canvas/WebGL/SVG chart internals are not measured
  (DOM bars are); text over images/gradients is flagged unmeasured rather
  than guessed, and counted in stats.
- A public deployment rendering arbitrary URLs needs SSRF guards and
  sandboxing beyond this demo host; do not expose `submit_url_for_review`
  unauthenticated on the open internet as-is.
- Approval state (run contexts, grants) lives in the referee process/page
  memory. A restart loses pending approvals — resubmit for a fresh report.
  Signed traces remain verifiable offline regardless.
- Taste judgment is an LLM opinion with grounding requirements, not a
  measurement. It is labelled `source: taste`, capped at major severity,
  and cannot clear a measured failure — but two models (or two runs) can
  disagree on grouping/gaze. Live provider behaviour is verified only
  when a real key is supplied; tests run the deterministic mock.
- Signing identity is only as strong as key pinning: publish `/public-key`
  beside the manifest and keep the private key stable across deploys, or
  traces prove integrity, not authorship.
- The failure dataset and regression store are local JSONL files on the
  Node host. A public deployment needs them on durable storage with
  rotation; the row format is already anonymised for publication.
- Manifest extension fields still need the organisers' conformance checker
  before hackathon submission (deadline 11 Jan 2027, 16:00 UTC).
