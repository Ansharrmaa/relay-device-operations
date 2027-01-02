# Relay — Real-Time Device Operations Platform

Relay is a monitoring and incident-response console for distributed devices. Sensors send telemetry (temperature, battery, smoke) and heartbeats. Operators define versioned rules, investigate why alerts opened or stayed quiet, acknowledge ownership, record repairs, and resolve incidents. Acknowledging an alert only records ownership — the software tracks investigation and recovery, it doesn't fix physical hardware.

## Live Demo

- **Dashboard:** https://relay-device-operations.vercel.app/
- **Backend liveness probe:** https://relay-backend-yqd6.onrender.com/actuator/health/liveness
- **GitHub repository:** https://github.com/Ansharrmaa/relay-device-operations

> Devices on the public demo show **Offline** when no external simulator is streaming. That is expected because the Java simulator runs separately (`simulator/Simulator.java`) so you can test disconnects, local buffering, and replay. Demo credentials are shared directly with reviewers and are never stored in this repo.

## Submission Deliverables

Everything requested for review is mapped below:

| # | Deliverable | Where to look |
| --- | --- | --- |
| 1 | Working application (frontend, backend, DB, simulator) | [frontend/](frontend/), [backend/](backend/), [simulator/](simulator/), [live URL](https://relay-device-operations.vercel.app/) |
| 2 | Architecture diagram | [Submission guide — Architecture](docs/08-Submission.md#2-architecture-diagram) |
| 3 | Architecture notes, alternatives & trade-offs | [Submission guide — Architecture notes](docs/08-Submission.md#3-architecture-notes-and-trade-offs) |
| 4 | Tests (normal behavior + failure scenarios) | [Submission guide — Test record](docs/08-Submission.md#4-tests-and-verified-results) |
| 5 | Run instructions | [Quick start below](#quick-start) and [Docker notes](docs/10-Docker.md) |
| 6 | Deployment, monitoring & scaling notes | [Submission guide — Production deployment](docs/08-Submission.md#6-deployment-monitoring-and-scaling-for-a-real-client) and [Free cloud setup](docs/11-Free-Deploy.md) |

## Repository Layout

| Path | Stack | What it does |
| --- | --- | --- |
| `frontend/` | React 18, TypeScript, Vite, Tailwind CSS v4 | Operations console: fleet map, device charts, rules editor, incidents, events trace, health, and admin tools |
| `backend/` | Java 21, Spring Boot, Spring JDBC, Spring Security | Ingestion API, rule engine, parallel worker, notification sender, SSE publisher, RBAC, and Actuator probes |
| `simulator/Simulator.java` | Plain Java 21 | Simulates field devices with local disk buffering, outage replay, bursts, repeats, and smoke/temperature events |
| `compose.yaml` | Docker Compose + MySQL 8.4 + nginx | Local full-stack setup with persistent DB volume and reverse proxy |
| `render.yaml` / `frontend/vercel.json` | Render Docker + Vercel static rewrite | Free cloud deployment config with same-origin `/api/*` proxy |
| `tests/` | JUnit (in `backend/`), Node.js, Playwright | Unit tests, API workflow/contract tests, load test, auth/recovery tests, replay test, and browser checks |

## Quick Start

Pick whichever setup fits your machine. You only need JDK 21+ on the host if you want to run the separate device simulator.

### Option A — Docker Compose (Linux, macOS, Windows)

Requires Docker Engine with Compose v2. No local Node, Maven, or MySQL install needed.

```sh
cp .env.example .env
# PowerShell: Copy-Item .env.example .env
```

Edit `.env` before starting:

- **`OPS_PASSWORD`**: set a random DB password (for example 32 hex chars). Keep the same value if you reuse the volume. Never commit `.env`.
- **`OPS_AUTH_ENABLED`**: `false` opens straight into demo mode (no login). Set `true` to turn on login, BCrypt sessions, CSRF, RBAC (`admin`, `operator`, `viewer`), and per-device `X-Device-Key` headers. When `true`, provide six distinct 32–64 char values for `OPS_ADMIN_PASSWORD`, `OPS_OPERATOR_PASSWORD`, `OPS_VIEWER_PASSWORD`, `OPS_KEY_D1`, `OPS_KEY_D2`, and `OPS_KEY_D3` — startup intentionally fails if any are weak or reused.
- **`OPS_DEMO`**: defaults to `false` (fail-closed). Set `true` only for a local walkthrough so the quick reading buttons and demo inbox pause control appear.
- Optional settings: `OPS_MAX_PENDING` (default `5000`, returns `429 + Retry-After: 2`), `OPS_DEVICE_RATE_PER_SEC` (default `0`, disabled), `OPS_WEBHOOK_URL` / `OPS_WEBHOOK_SECRET` (optional outbound HTTP delivery instead of `demo_inbox`).

Start everything:

```sh
docker compose --env-file .env up -d --build --wait
docker compose --env-file .env ps
```

Check:
- Dashboard: http://127.0.0.1:5173/
- API readiness: http://127.0.0.1:8096/actuator/health/readiness (expect `{"status":"UP"}`)
- Proxied API check: http://127.0.0.1:5173/api/v1/overview

If something fails to come up:
```sh
docker compose --env-file .env logs --tail 60 backend frontend
```

Stop (keeps the MySQL volume):
```sh
docker compose --env-file .env down
```

### Option B — Windows with Docker inside WSL Ubuntu

Creates a separate project with private generated credentials under `.local/` and local demo controls enabled:

```powershell
.\docker-local.ps1 up
.\docker-local.ps1 verify
```

Pass `-Auth` (`.\docker-local.ps1 up -Auth`) to enable protected mode with auto-generated credentials in `.local/compose.env`. Dashboard runs at http://127.0.0.1:5183/ and API at port `8106`. Stop with `.\docker-local.ps1 down`.

### Option C — Windows without Docker

Requires JDK 21+, Maven 3.9+, Node 22, and MySQL 8 (`mysql.exe` / `mysqld.exe` on PATH). Run in separate PowerShell windows:

1. `.\local-db.ps1` (waits until MySQL is ready on port `33841`)
2. `.\backend\run.ps1` (verify http://127.0.0.1:8096/actuator/health/readiness)
3. `npm.cmd --prefix frontend ci && npm.cmd --prefix frontend run dev` (open http://127.0.0.1:5173/)

## Run the Device Simulator

Keep the simulator in its own terminal. Point `API_URL` at the **backend** port including `/api/v1`:

```sh
# Standard Docker Compose or native Windows (port 8096)
java simulator/Simulator.java
```

```powershell
# WSL launcher (port 8106)
$env:API_URL='http://127.0.0.1:8106/api/v1'
java simulator/Simulator.java
```

If `OPS_AUTH_ENABLED=true`, also export `OPS_KEY_D1`, `OPS_KEY_D2`, and `OPS_KEY_D3` in that terminal.

Useful interactive commands once running:
- `D2 off` — stops heartbeats and readings for D2; files keep buffering locally.
- `D2 on` — sends a fresh heartbeat first, then replays buffered events with original timestamps.
- `D1 high` / `D1 repeat` / `D1 burst` — test threshold breaches, idempotent retries, and bursts.
- `D3 smoke` — trigger a smoke alert (create a **Smoke detected** rule first).
- `quit` — exit cleanly.

## Short Walkthrough

On a fresh local demo database (3 seeded devices `D1`–`D3` and one default `> 80°C` rule; the cloud demo currently holds 9 seeded devices `D1`–`D9`):

1. On **Overview**, send `75°C` for `D1`. No incident opens; Events shows `No match (75.000 not > 80.000)`.
2. Send `95°C` and `96°C`. One incident opens with 2 matches. Click **Inspect** to verify both readings and the rule version.
3. Click **Acknowledge**. Send `72°C` to mimic recovery, then open **Incidents**, add a short repair note, and resolve it.
4. Open **Health** and pause the demo inbox to force a notification retry failure (`1s → 5s → 30s`), then restore it. Exhausted items appear in **Admin → Admin recovery** for manual audited retry.

## Dashboard Highlights

- **Overview:** Priority alert banner (CRITICAL first), live KPI strip, India fleet map (Data{Meet} composite boundary with Andaman & Nicobar and Lakshadweep), sortable device table with per-device sparklines, active incidents, and activity feed.
- **Devices:** Searchable fleet sidebar, latest temperature/battery/smoke cards, interactive SVG trend chart with threshold line and replay markers, and `15m / 1h / 6h / 24h / All` window selector.
- **Incidents:** Executive summary (`7d / 30d / All`) with MTTA, MTTR, active backlog, top noisy devices, and `@media print` PDF/report view; `CRITICAL / WARNING / INFO` severity tiers; `Active only` filter; bulk acknowledge/resolve; CSV/JSON export.
- **Events, Rules, Health & Admin:** Trace view for why every event matched or did not match; versioned rule editor (clean read-only view for non-admins); live worker & delivery diagnostics; and an Admin console with live Micrometer metrics, device onboarding, `Last rotated` key metadata, enable/disable pause toggles, 2-click `Rotate key` confirmation, failed-job recovery, and `admin_audit` history.
- **Productivity:** `Ctrl+K` quick jump (plus mobile search icon), URL-synced deep links (`/devices/D5?range=1h`, `/incidents/12`), `Pause live / Resume` toggle, and opt-in sound/browser alerts.

## Running Tests

Unit tests run without Docker or a database:

```sh
mvn -B -f backend/pom.xml test
npm --prefix frontend run build
```

Full integration, replay, recovery, and browser tests write fixture rows, so point them only at a disposable test stack. Exact commands are in [docs/08-Submission.md#4-tests-and-verified-results](docs/08-Submission.md#4-tests-and-verified-results).

## Documentation Index

- [Submission guide (architecture, decisions, tests, scaling)](docs/08-Submission.md)
- [Free cloud deployment guide (TiDB + Render + Vercel)](docs/11-Free-Deploy.md)
- [Docker Compose notes](docs/10-Docker.md)
- [API design](docs/04-API-Design.md) & [Database design](docs/03-Database-Design.md)
- [Walkthrough / interview notes](docs/09-Interview.md)
- [High-level design baseline](docs/01-High-Level-Design.md)
