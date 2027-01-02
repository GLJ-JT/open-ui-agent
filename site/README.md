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
- `POST /api/jobs` background check, returns job id; `GET /api/jobs/:id`
  polls events and reconnects after leaving the browser;
  `DELETE /api/jobs/:id` cancels
- `/api/feedback` shared episodes, public summary, admin actions
- `POST /api/learning/run` admin only, manual reflection+eval run
- Cron `10 3 * * *` (03:10 UTC daily) reflection, then eval,
  sequential, never self-promotes; Joe approves in `/admin/`

## Layout

- `public/` static pages (`index.html` shell, `app.css`, `app.js`,
  `admin/`), served as Worker static assets, no build
- `src/index.js` Worker entry: API routing, assets, scheduled cron
- `src/learning.js` reflection+eval run used by cron and manual run
- `functions/api/` chat and feedback handlers only; `functions/_lib/`
  holds the logic split by job: `models.mjs` routing/transport,
  `prompts.mjs` prompt assembly, `gates.mjs` deterministic checks,
  `stages.mjs` stage calls and repair loop, plus learning storage,
  selective rule packs (deltas only), reflection, frozen eval
- `tests/` local mocks: learning run, API, routing, scheduled

Models: publisher keys are free Gemini plus optional free GLM, paid
stays blocked on Joe's keys. BYOK: a visitor may add their own key
for any registry provider (OpenAI, Anthropic, OpenRouter, DeepSeek,
Qwen, Mistral, xAI, Groq, Together, Fireworks, Moonshot, NVIDIA,
SiliconFlow, Cohere, Gemini, GLM, or a custom public
OpenAI-compatible endpoint) in Your API key; it is stored only in
their browser, sent only with their check to that provider, never
stored or logged server-side, and Auto runs their provider first.
Registry and transports: `functions/_lib/providers.mjs`. Stage routing:
inventory and blind brief start on Flash-Lite (cheap reading, fall
back up only if busy), synthesis, critique and repair start on
Helium. A picked model is a ceiling for every stage: no stage uses
a model better than the pick. Busy 429/503 backs off exponentially
(2s, 4s, 8s, cap 16s) before switching model. Pockets stagger:
brief starts 1.5s after inventory so they do not hit free quota in
the same instant. Same screen + question + ceiling + prompt
version returns a cached verdict from KV (7 days) and from
localStorage on the device, zero model calls.

Server job limits, honest: background run uses `ctx.waitUntil`,
which Cloudflare may still cut on very long runs; the job then
reports interrupted on poll instead of pretending, and a rerun of
a completed same screen returns from cache. KV event appends batch
every 2s and KV is eventually consistent, so polling can lag the
live stream by a few seconds. Job payload, including the image,
lives in KV only while running (1h TTL, deleted on completion).

## Dashboard dissection sequence and model timing

Parallel only where pockets are independent; dependent stages wait.

```text
inventory  ─┐
            ├─> synthesis ─> predicted gaze + score ─> keep/fix
blind brief ─┘        ─> greyscale workbench redesign ─> rescore
```

No artificial model time cap (Joe, 2027-01-02): each attempt runs
until Gemini returns or errors, with no `AbortSignal.timeout`, no
stage cap and no client watchdog. Thinking retry lines report how
long the previous model actually tried, for example "Helium busy
(503) after 137s, next model only", never an "up to" limit. Repair
heartbeat every 10s reports elapsed time only. The user stop button
still aborts a run. Honest limit: Cloudflare or Gemini platform
limits may still cut a very long request; that surfaces as an
upstream error or timeout, labelled with elapsed time, never faked.
Pass is rescore improvement of 15 or more AND no critical issue,
maximum 2 redesign iterations. Critique shows before redesign.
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
lives in Joe core rule 11 (`functions/_lib/prompts.mjs` via generated
blocks), the
repair token contract, the code scan `dirty_shadows` count, and
frozen eval cases `dirty-single-shadow-menu` and
`layered-shadow-floating-only`. Origin: `rules/joe-ui-standard.md` (intention), `rules/tokens.json` (numbers) and `rules/registry.json` (routing) at repo root. Origin wins every conflict. Run `node site/scripts/sync-joe-ui.mjs` after editing origin; it validates registry against MD and tokens, regenerates conditional prompt blocks (`functions/_lib/generated-prompt-blocks.mjs`: core/workbench/mobile/form/motion), site shadow tokens in `site/public/app.css`, repair prompt lines in `site/functions/_lib/prompts.mjs`. Runtime classifies once after inventory; critique, repair, rescore and gates all read that context. Never edit generated copies.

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
   Optional second provider: `OPEN_UI_AGENT_GLM` (free GLM Flash on
   z.ai) is tried only after the Gemini chain is busy/quota, or
   alone when GLM is picked in the model selector. Without it,
   behaviour is Gemini only.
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
