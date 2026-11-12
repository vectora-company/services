# Security Policy

This policy covers the `vectora-services` Cloudflare Worker: gateway, updates,
auth, billing, license, GDPR, profile, waitlist, memory buckets, registry, remote relay, organizations and
telemetry.

## Reporting a Vulnerability

If you find a security vulnerability, **do not open a public issue**. This
would expose the problem before a fix is available.

**How to report:**

1. Open a [GitHub Security Advisory](https://github.com/vectora-company/services/security/advisories/new) (private)
2. Include: affected route or module, vulnerability type, steps to reproduce,
   estimated impact

**What to include:**

- Commit or release tag where you observed it
- The request (method, path, headers without secrets) that triggers it
- Expected vs. observed behavior

**What NOT to include:**

- Real secrets, tokens, or credentials
- Full technical exploit before coordinating disclosure

**Disclosure process:**

1. Maintainer acknowledges receipt within 48h
2. Validates and reproduces the vulnerability
3. Develops and tests the fix
4. Publishes fix + coordinated advisory

---

## Secure Development Practices

All submitted code must follow:

- **Validate inputs**: parse every body, query and header with `zod` before
  using it; webhook payloads are verified against their signature before any
  processing
- **Authorization is code**: D1 has no row-level security, so every handler
  checks who is calling and what they may touch
- **Secrets out of git**: Worker secrets go through `wrangler secret put`,
  never into `wrangler.toml` or the repository (check `.gitignore` before any
  commit)
- **Least-privilege**: keep Cloudflare tokens scoped to this Worker and its
  D1, R2, KV and queues
- **Reviewed dependencies**: `pnpm audit` and the Snyk scan for known advisories
- **Special attention to**: `src/auth/`, `src/billing/`, `src/license/`,
  `src/oauth/`, `src/gateway/`, `src/gdpr/` and anything that builds SQL
