# Open UI Agent, standalone site

Isolated from the portfolio. Own Cloudflare Pages project, own KV,
own secrets, own cron worker. Same Cloudflare account is fine.
Expected URL: `https://open-ui-agent.pages.dev` (if that project name
is taken, Cloudflare appends a suffix to the subdomain).

The portfolio copy at joetao.me/open-ui-agent stays live until this
site is verified, then the portfolio only links here.

## Routes

- `/` chat app, upload image or HTML, verdict, repair preview
- `/admin/` candidate rules, eval scores, approve or discard
- `POST /api/chat` NDJSON status, critique, repair stream
- `/api/feedback` shared episodes, public summary, admin actions

## Layout

- `public/` static pages, no build step
- `functions/api/` Pages Functions, `functions/_lib/` shared logic:
  learning storage, selective rule packs, reflection, frozen eval
- `workers/open-ui-learning/` daily 03:10 UTC cron worker:
  reflection, then eval, sequential, never self-promotes
- `tests/` and `workers/open-ui-learning/test.mjs` local mocks

Models: free Gemini only, best first, Helium, Hydrogen, Flash,
Flash-Lite fallback on busy or timeout. Paid Gemini stays blocked.

Font note: Plus Jakarta Sans loads from joetao.me font files, the
only portfolio dependency left. Self-host the two woff2 files under
`public/assets/fonts/` later to remove it.

## Joe steps, once

1. Create the Pages project. Either:
   - Git route, recommended: put this folder in its own GitHub repo,
     Cloudflare dashboard, Workers & Pages, Create, Pages, Connect
     to Git, pick the repo, project name `open-ui-agent`, build
     command empty, build output directory `public`, root `/`.
   - Direct upload route: Workers & Pages, Create, Pages, Upload
     assets, project name `open-ui-agent`. Dashboard drag and drop
     does not reliably include the `functions/` folder, so prefer
     the CLI from this folder instead:
     `npx wrangler pages deploy public --project-name open-ui-agent`
     Wrangler picks up `functions/` beside `public/` automatically.
2. Set secrets on the new project, Production and Preview:
   Settings, Variables and Secrets, add `OPEN_UI_AGENT` (Gemini API key)
   and `LEARNING_ADMIN_KEY` (long password Joe chooses).
   Never send either value to Muse, never commit them.
3. Bind KV. Namespace `open-ui-agent-episodes` already exists.
   Copy its Namespace ID from the KV list page, send the ID to
   Muse, or paste it yourself: uncomment the `[[kv_namespaces]]`
   block in `wrangler.toml`, replace `PASTE_NAMESPACE_ID_HERE`,
   redeploy. Same ID in `workers/open-ui-learning/wrangler.toml`.
   Dashboard alternative: project Settings, Bindings, KV namespace,
   variable name `EPISODES`, pick `open-ui-agent-episodes`. If the
   repo `wrangler.toml` is the source of truth, the file wins, so
   the ID must land in the file for Git deploys.
4. Deploy the cron worker after KV ID and secrets exist:
   `cd workers/open-ui-learning`,
   `npx wrangler secret put OPEN_UI_AGENT`,
   `npx wrangler secret put LEARNING_ADMIN_KEY`,
   `npx wrangler deploy`.
   Or authorise Muse through browser takeover so Joe signs in
   himself. Muse never receives secret values.
5. Verify: open the pages.dev URL, run one image check, open
   `/admin/`, enter the admin key, confirm summary loads.

## Local check

`npm test` runs both mock suites, no secrets, no network.
`npm run dev` serves Pages plus Functions locally with Wrangler.
