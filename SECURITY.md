# Security Policy

## Secrets

Never commit:

- Merlin bearer tokens
- Cloudflare API tokens
- `.dev.vars`
- `.env`
- Browser profile directories
- Wrangler cache directories

Use placeholders in examples and store real values in Cloudflare secrets, Cloudflare KV, or server-side environment files.

## Reporting

Open a private issue or contact the maintainer directly for vulnerabilities involving token leakage or authentication bypass.
