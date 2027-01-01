# Security Policy

## Prototype boundary
Relay is a **local evaluation prototype** for real-time device operations. When `OPS_AUTH_ENABLED=true`, it enforces Spring Security session login (BCrypt hashing, `HttpOnly` + `SameSite=Strict` cookies, 30-minute timeout, CSRF protection, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`), role-based access (`admin`, `operator`, `viewer`), and constant-time per-device `X-Device-Key` authentication. It is still **not yet hardened for public internet exposure or real client production traffic** without TLS termination, external identity/secret management, rate limiting, and site-level multi-tenancy.

In particular:
- Protected mode is opt-in via `OPS_AUTH_ENABLED=true` (requiring six distinct 32–64 character credentials; startup fails fast otherwise). Admin failed-job recovery endpoints (`/api/v1/operations/failures/**`, `/api/v1/operations/retries`) always require an authenticated `ADMIN` session and are blocked even in demo mode (`HTTP 401`).
- Demo fault-injection endpoints (`/api/v1/demo/receiver`) and quick-send controls are disabled by default in Docker (`OPS_DEMO=false`) and must remain disabled outside local demos.
- Never commit `.env`, `.local/`, database dumps, credentials, or `.simulator/` buffers.

## Before external deployment
- Terminate TLS end-to-end, run with `OPS_AUTH_ENABLED=true` and `OPS_DEMO=false`, and move accounts/device keys to a managed identity provider and secrets store.
- Restrict `/api/v1/operations` to authorized support access and enforce per-site authorization on reads, writes, and SSE streams.
- Enforce rate limits, automated backups, log retention, and tested database restore procedures.

## Reporting a vulnerability
Please do **not** open a public issue containing credentials, exploit payloads against live infrastructure, or private data. Report security concerns privately to the repository maintainer via GitHub Security Advisories (once enabled) or direct contact.
