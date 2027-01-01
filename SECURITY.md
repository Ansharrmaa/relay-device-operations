# Security Policy

## Prototype boundary
Relay is currently a **local evaluation prototype** for real-time device operations. It is **not hardened for public internet exposure or real client production traffic**.

In particular:
- Operator and device authentication, role-based access control, and site-scoped authorization are not yet implemented.
- Demo fault-injection endpoints (`/api/v1/demo/receiver`) and quick-send controls are disabled by default in Docker (`OPS_DEMO=false`) and must remain disabled outside local demos.
- Never commit `.env`, `.local/`, database dumps, credentials, or `.simulator/` buffers.

## Before external deployment
- Add operator identity (SSO/auth) and per-device credentials with TLS end-to-end.
- Remove or hard-disable demo routes and restrict `/api/v1/operations` to authorized support access.
- Enforce rate limits, secret management, automated backups, and tested database restore procedures.

## Reporting a vulnerability
Please do **not** open a public issue containing credentials, exploit payloads against live infrastructure, or private data. Report security concerns privately to the repository maintainer via GitHub Security Advisories (once enabled) or direct contact.
