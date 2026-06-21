# Merlin OpenAI Proxy

OpenAI-compatible Cloudflare Worker proxy for Merlin AI, with optional server-side token refresh into Cloudflare KV.

This is an independent, unofficial project. It is not affiliated with Merlin AI, Foyer, OpenAI, Cloudflare, or Microsoft. See [NOTICE](NOTICE) for attribution and third-party notices.

## Features

- `GET /health`
- `GET /v1/models`
- `POST /v1/chat/completions`
- Streaming and non-streaming Chat Completions responses
- Cloudflare KV-backed upstream Merlin bearer token
- Optional Playwright refresher for AWS EC2 or any Linux server

## Architecture

```text
OpenAI-compatible client
  -> Cloudflare Worker
  -> Cloudflare KV: MERLIN_AUTH_TOKEN
  -> Merlin web API: /arcane/api/v2/thread/unified
```

Token rotation:

```text
Linux server with Playwright
  -> persistent Merlin browser profile
  -> capture normal Merlin Authorization bearer token
  -> validate token
  -> update Cloudflare KV
```

Cloudflare-only refresh is not currently enough for this flow because Merlin web tokens depend on an interactive logged-in browser session.

## Setup

Install dependencies:

```bash
npm install
```

Create a Cloudflare KV namespace:

```bash
wrangler kv namespace create MERLIN_AUTH_KV
```

Copy the namespace id into `wrangler.toml`:

```toml
[[kv_namespaces]]
binding = "MERLIN_AUTH_KV"
id = "your-kv-namespace-id"
```

Set a client-facing API token:

```bash
wrangler secret put AUTH_TOKEN
```

Write the current Merlin bearer token into KV:

```bash
wrangler kv key put MERLIN_AUTH_TOKEN "<merlin-bearer-token>" --binding=MERLIN_AUTH_KV --remote
```

Deploy:

```bash
wrangler deploy
```

## Use

```bash
curl https://your-worker.example.workers.dev/v1/chat/completions \
  -H "Authorization: Bearer <client-token>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "gemini-2.5-flash-lite",
    "messages": [{"role":"user","content":"Reply with exactly OK"}]
  }'
```

Streaming:

```json
{
  "stream": true,
  "model": "gemini-2.5-flash-lite",
  "messages": [{"role":"user","content":"Reply with exactly OK"}]
}
```

## Models

The model list is controlled by `MERLIN_MODELS` in `wrangler.toml`. Model ids should be verified from the logged-in Merlin model picker.

## Token Refresher

See [refresh/README.md](refresh/README.md).

The refresher is designed for AWS EC2 or another Linux server:

```bash
npm install
npx playwright install chromium
node refresh/merlin-token-refresh.mjs
```

For scheduled refresh, use:

```text
deploy/systemd/getmerlin2api-refresh.service
deploy/systemd/getmerlin2api-refresh.timer
```

## Security

- Do not commit Merlin bearer tokens.
- Do not print upstream Merlin tokens in logs.
- Use Cloudflare KV for token rotation.
- Keep the client-facing `AUTH_TOKEN` separate from the upstream Merlin bearer token.
- Give the refresher a least-privilege Cloudflare API token scoped to Workers KV edit access.

## License

MIT

See [NOTICE](NOTICE) for third-party attribution and trademark notes.
