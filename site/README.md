# Open UI Agent, one clean Worker

Isolated from the portfolio. One Cloudflare Worker does everything:
static site, API, daily learning cron. Own KV, own secrets. Same
Cloudflare account is fine. No Pages project, no wrapper deploy.

Expected URL:
`https://open-ui-agent.<account-subdomain>.workers.dev`
(the subdomain is whatever Cloudflare assigned the account; a custom
domain can be attached later without code changes).

Portfolio temp copy removed. This Worker is the only Open UI Agent site.

## Routes

- `/` chat app, upload image or HTML, verdict, repair preview
- `/admin/` candidate rules, eval scores, approve or discard
- `POST /api/chat` NDJSON status, critique, repair stream
- `/api/feedback` shared episodes, public summary, admin actions
- `POST /api/learning/run` admin only, manual reflection+eval run
- Cron `10 3 * * *` (03:10 UTC daily) reflection, then eval,
  sequential, never self-promotes; Joe approves in `/admin/`

## Layout

- `public/` static pages, served as Worker static assets, no build
- `src/index.js` Worker entry: API routing, assets, scheduled cron
- `src/learning.js` reflection+eval run used by cron and manual run
- `functions/api/` chat and feedback handlers, `functions/_lib/`
  shared logic: learning storage, selective rule packs, reflection,
  frozen eval
- `tests/` local mocks: learning run, API, routing, scheduled

Models: free Gemini only, best first, Helium, Hydrogen, Flash,
Flash-Lite fallback on busy or timeout. Paid Gemini stays blocked.
A picked model is a ceiling: earlier models are skipped entirely,
fallback only goes down from the pick.

## Dashboard dissection sequence and timeout budgets

Parallel only where pockets are independent; dependent stages wait.

```text
inventory  ─┐
            ├─> synthesis ─> predicted gaze + score ─> keep/fix
blind brief ─┘        ─> greyscale workbench redesign ─> rescore
```

| Stage | Budget | Attempts if every model hangs |
|---|---|---|
| Inventory, parallel pocket | 240s | 120/60/30/30s |
| Blinded brief, parallel pocket | 240s | 120/60/30/30s |
| Synthesis, gaze, score, keep/fix | 240s | 120/60/30/30s |
| Critique fallback if dissection fails | 240s | 120/60/30/30s |
| Redesign repair, heartbeat every 10s | 360s total | 120s per attempt |
| Rescore, same rubric | 240s | 120/60/30/30s |

120s per model attempt inside a 240s stage cap, 30s reserved per
later fallback so a hung model cannot starve the chain. A picked
model is a ceiling: picked Flash attempts run 120/120s, picked
Flash-Lite gets one full 120s attempt. Retry thinking lines name
the exact failure and the attempt limit: busy (503), quota busy
(429), timed out after Ns, reply shape invalid, reply not valid
JSON, network or upstream error. Pass is rescore improvement of
15 or more AND no critical issue, maximum 2 redesign iterations.
Critique shows before redesign. Client watchdog: 735s before
critique (parallel pockets + synthesis + fallback, plus buffer),
615s from critique (360s repair + 240s rescore, plus buffer).
Origin rule: `rules/joe-ui-standard.md`.

Font note: Plus Jakarta Sans loads from joetao.me font files, the
only portfolio dependency left. Self-host the two woff2 files under
`public/assets/fonts/` later to remove it.

## Shadow rule

Layered or none. Flat cards, rows, panels and buttons get no shadow.
Floating menu, modal, composer, toast and chip use layered tokens:
hairline edge, contact, penumbra, ambient, x offset 0, negative
spread, ink tinted rgba(17,17,19,a), opacity .06 down to .025.
One big grey blur is a dirty shadow and fails critique. The rule
lives in the critique prompt and impeccable rule pack
(`functions/api/chat.js`, `functions/_lib/rule-packs.mjs`), the
repair token contract, the code scan `dirty_shadows` count, and
frozen eval cases `dirty-single-shadow-menu` and
`layered-shadow-floating-only`. Origin: `rules/joe-ui-standard.md` and `rules/tokens.json` at repo root. Origin wins every conflict. Run `node site/scripts/sync-joe-ui.mjs` after editing origin; it regenerates site shadow tokens, repair prompt lines and `rules/generated/`. Never edit generated copies.

## Deploy

Git connected (Workers Builds) settings for this repo:

- Root directory: `site`
- Build command: (empty, no build step)
- Deploy command: `npx wrangler deploy`
- Version command: `npx wrangler versions upload`

Or from this folder directly: `npx wrangler deploy`.

## Joe steps, once

1. Set secrets on the Worker `open-ui-agent`:
   Settings, Variables and Secrets, add `OPEN_UI_AGENT` (Gemini API
   key) and `LEARNING_ADMIN_KEY` (long password Joe chooses), both
   Encrypt. Or `npx wrangler secret put OPEN_UI_AGENT` and
   `npx wrangler secret put LEARNING_ADMIN_KEY`.
   Never send either value to Muse, never commit them.
2. Bind KV. Namespace `open-ui-agent-episodes` already exists.
   Copy its Namespace ID from the KV list page and send the ID to
   Muse, who uncomments the `[[kv_namespaces]]` block in
   `wrangler.toml` and pushes. Dashboard alternative: Worker
   Settings, Bindings, KV namespace, variable name `EPISODES`,
   pick `open-ui-agent-episodes`. If the repo `wrangler.toml` is
   the source of truth, the file wins on Git deploys, so the ID
   must land in the file.
3. Verify: open the workers.dev URL, run one image check, open
   `/admin/`, enter the admin key, confirm summary loads. Cron
   shows under Worker Settings, Trigger events.

## Local check

`npm test` runs both mock suites, no secrets, no network.
`npm run dev` serves the Worker locally with Wrangler.
