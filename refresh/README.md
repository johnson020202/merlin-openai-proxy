# Merlin token refresher

This refresher is part of an independent, unofficial project and uses Playwright to operate a normal logged-in Merlin browser session. See the repository `NOTICE` for third-party attribution.

This refresher is intended for AWS EC2 or another Linux server.

Cloudflare Worker remains the public API gateway. The refresher keeps a persistent Merlin browser profile, captures the normal `Authorization: Bearer ...` header from Merlin web requests, validates it, and writes it to Cloudflare KV key `MERLIN_AUTH_TOKEN`.

## Why this runs on a server instead of Cloudflare

Cloudflare Cron Workers cannot run a real browser login session. Merlin's current web token is issued through the logged-in web app and expires after roughly one hour. A small server with Playwright can keep a persistent browser profile and refresh the token without reading browser cookies or local storage.

## Setup

1. Install Node.js 20+.
2. Install dependencies:

```bash
npm install
npx playwright install chromium
```

3. Create `/etc/getmerlin2api-refresh.env` from `.env.example`.
4. First login run on a machine with a display:

```bash
set -a
. /etc/getmerlin2api-refresh.env
set +a
MERLIN_HEADLESS=false node /opt/getmerlin2api/refresh/merlin-token-refresh.mjs
```

5. After login succeeds, run headless:

```bash
set -a
. /etc/getmerlin2api-refresh.env
set +a
node /opt/getmerlin2api/refresh/merlin-token-refresh.mjs
```

## Cloudflare API token permissions

Use a scoped Cloudflare API token with permission to edit Workers KV Storage for the KV namespace used by the Worker.
