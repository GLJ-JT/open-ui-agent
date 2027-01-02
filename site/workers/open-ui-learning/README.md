# Open UI Agent learning worker

Plain version: user feedback is saved as JSON cases in KV. When the
same mistake appears 3 times, or 20 new cases arrive, this worker
runs at 03:10 UTC. An LLM reflects and proposes one small rule.
Frozen eval cases then examine that rule. Joe approves or discards
at `/admin/` on the standalone site. Nothing goes live by itself.

Deploy after the KV namespace ID is pasted into `wrangler.toml`
here and in the site root `wrangler.toml`, same ID both places:

    npx wrangler secret put OPEN_UI_AGENT
    npx wrangler secret put LEARNING_ADMIN_KEY
    npx wrangler deploy

Secrets are entered by Joe in the terminal or dashboard, never
sent to Muse and never committed.

Storage keys: `episode:<id>`, `lessons:candidates`, `eval:latest`,
`lessons:promoted`, `learning:state`.
