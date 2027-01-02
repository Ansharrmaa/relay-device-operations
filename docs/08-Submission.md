# Relay — Submission Guide

This document collects the six required deliverables for the **Real-Time Device Operations Platform (Relay)** assignment in one place: working app links, architecture diagram, engineering notes and trade-offs, test record, run instructions, and production deployment notes.

## 1. Working Application

| Environment | URL | Notes |
| --- | --- | --- |
| Live Dashboard (Vercel) | https://relay-device-operations.vercel.app/ | React + TypeScript + Tailwind CSS v4, proxies `/api/*` same-origin to Render |
| Live Backend Liveness (Render) | https://relay-backend-yqd6.onrender.com/actuator/health/liveness | Returns `200 UP` without querying the database (used by UptimeRobot keep-alive) |
| Live Backend Readiness (Render) | https://relay-backend-yqd6.onrender.com/actuator/health/readiness | Checks DB connectivity + required schema tables (`503 DOWN` if DB is unreachable) |
| Local Docker Compose | http://127.0.0.1:5173/ (UI), http://127.0.0.1:8096/ (API) | Runs MySQL 8.4, nginx proxy, backend, and worker locally |
| GitHub Repository | https://github.com/Ansharrmaa/relay-device-operations | Public source, CI workflow, Dockerfiles, and docs |

The live cloud instance runs in **protected mode** (`OPS_AUTH_ENABLED=true`) against **TiDB Cloud Starter** (MySQL-compatible, AWS Singapore `ap-southeast-1`) seeded with 9 devices (`D1`–`D9`), 6 rules, 80 readings, and 5 incidents. Login credentials for `admin`, `operator`, and `viewer` are sent separately in the submission email and are not committed to Git.

---

## 2. Architecture Diagram

```mermaid
flowchart LR
    Sim["Java Simulator<br/>local disk buffer (.simulator/)<br/>optional X-Device-Key"]
    Browser["Operator Browser<br/>React + TypeScript + Tailwind v4<br/>SSE + 5s HTTP poll fallback"]
    Proxy["Reverse Proxy<br/>Vercel rewrite / nginx / Vite<br/>same-origin /api/*"]
    Sec["Spring Security (Access.java)<br/>BCrypt sessions + CSRF + RBAC<br/>LoginThrottle + SHA-256 device_keys"]
    Api["Spring Boot API (Java 21)<br/>CorrelationFilter + 16 KB limit<br/>rate limit + 429 backpressure"]
    DB[("MySQL 8.4 / TiDB Cloud<br/>fleet · device_keys · runtime_state<br/>samples · rules · rule_versions<br/>cases_log · active_incidents · decisions<br/>notifications · retry_audit · admin_audit<br/>change_log · demo_inbox")]
    Worker["Parallel Worker (3 threads)<br/>fair ROW_NUMBER() batching<br/>inactivity scan + 2-phase notify"]
    Inbox[("demo_inbox<br/>(default local sink)")]
    Hook["External Webhook<br/>(optional OPS_WEBHOOK_URL)<br/>Idempotency-Key + circuit breaker"]

    Sim -->|"POST /api/v1/events & heartbeat"| Sec
    Browser <-->|"HTTP + SSE /stream"| Proxy
    Proxy <--> Sec
    Sec --> Api
    Api -->|"short tx: lock fleet → insert sample"| DB
    Worker <-->|"claim, evaluate, commit"| DB
    Worker -->|"default"| Inbox
    Worker -.->|"if configured"| Hook
    Api -->|"sse-publisher thread reads change_log"| Proxy
```

### How a reading moves through the system

1. **Buffer & send:** The device writes a JSON event with a UUID to local disk before calling `POST /api/v1/events`. If the network drops, it keeps buffering and retries later with the exact same `eventId`.
2. **Auth & validation:** `CorrelationFilter` attaches/propagates `X-Request-Id`. `EventLimit` rejects payloads over 16 KB (`413`). `Access` verifies either the session cookie + CSRF token (dashboard) or the device's `X-Device-Key` hash in `device_keys` (simulator).
3. **Backpressure & idempotency:** Before locking the device row, the API checks whether the `eventId` already exists (returning `200 OK` for identical retries or `409` on payload conflict) and checks the pending queue depth against `OPS_MAX_PENDING` (`429` + `Retry-After: 2` when overloaded). That way duplicate retries still succeed even during load spikes.
4. **Durable accept:** Inside a short DB transaction, the API locks the `fleet` row, stores the `samples` row with status `PENDING` and a snapshot of active rules, and returns `202 Accepted`. Accepted means committed to disk.
5. **Fair parallel processing:** Three worker threads claim pending events using `ROW_NUMBER() OVER (PARTITION BY device ORDER BY received, id)` so one noisy device flooding 300 events cannot starve another device's live smoke alert. Each event evaluates against the rule versions active at receipt time, writes explicit explanations (`No match (74.000 not > 80.000)` or `Opened (95.000 > 80.000)`), and commits incident + evidence + pending notification together.
6. **Live push with fallback:** A dedicated `sse-publisher` thread tails `change_log` and pushes updates over Server-Sent Events (`/api/v1/stream`). If the proxy cuts SSE connections (as Vercel's edge rewrite does) or the network drops, the UI automatically stays current with 5-second HTTP polling and refreshes immediately on reconnect.
7. **Two-phase notifications:** Delivery runs outside rule-evaluation locks. Phase 1 leases a pending notification for 10 seconds. Phase 2 sends either to `demo_inbox` or to an optional HTTP webhook (3s timeout, `Idempotency-Key: incident-{id}`, circuit breaker). The final update is fenced with `WHERE incident=? AND status='PENDING' AND due=? AND attempts=?` so a stalled call cannot overwrite newer state.

---

## 3. Architecture Notes and Trade-Offs

These are the practical decisions made for this build, what else was considered, and where each choice pays off or falls short.

| Decision | Why I picked it | Alternative considered | Trade-off |
| --- | --- | --- | --- |
| **Single Spring Boot binary (API + worker + SSE)** | One codebase, one rule engine, easy to run locally or in a 512 MB container, and one DB transaction keeps incidents, evidence, and notifications consistent. | Separate API, worker, and notification microservices from day one. | An API restart briefly pauses background processing too. Worth splitting only after queue lag or contention actually shows up in metrics. |
| **MySQL / InnoDB as the durable queue** | Zero extra infrastructure. `PENDING` rows survive JVM restarts, unique keys prevent duplicate incidents, and `FOR UPDATE` guards concurrent claims. | Kafka / RabbitMQ / SQS. | Polling adds DB load at higher throughput. Right choice for a site/fleet prototype; add a broker when DB queue writes compete with ingestion. |
| **Spring JDBC instead of JPA/Hibernate** | Explicit SQL makes locking order (`fleet → samples`), `ROW_NUMBER()` fair batching, keyset pagination, and fenced `UPDATE`s obvious and predictable. | Spring Data JPA / Hibernate. | More hand-written SQL, fewer ORM shortcuts, but zero surprise lazy queries or N+1 issues. |
| **HTTP ingestion + local disk buffer** | Easy to debug with `curl`, trivial retry semantics, works through normal proxies and free cloud tiers. | MQTT broker. | More HTTP header overhead per message than MQTT. A real constrained-sensor deployment would put an MQTT bridge in front of the API. |
| **SSE + 5-second HTTP polling fallback** | Updates flow one way (server → browser); operator actions stay plain REST calls with CSRF and revision checks. Polling keeps Vercel working when SSE closes early. | WebSockets. | Single-instance in-memory SSE fan-out doesn't share across multiple API replicas yet (needs Redis pub/sub or Postgres LISTEN/NOTIFY to scale out). |
| **Suppress alerts on stale/replayed readings (>60s old or older than latest reading)** | Prevents a reconnecting device from dumping 40 old warnings onto an operator all at once. Replays stay searchable with `History only`. | Fire live alerts for every replayed sample. | A real safety-critical client might want a separate "retrospective breach" report so old hazards are reviewed without waking the on-call desk. |
| **Allow resolving even if latest reading still violates (with warning)** | A stuck sensor or active maintenance shouldn't lock operators out of closing a ticket. The UI warns clearly and saves the repair note; any fresh violation opens a new incident. | Hard-block resolution until readings return to normal. | Relies on operator judgment and the saved repair note for accountability. |
| **Two-layer DB + proxy protection for login** | `LoginThrottle` uses `X-Real-IP` / `X-Forwarded-For` only when `OPS_TRUST_PROXY=true`, preventing spoofed headers while isolating clients behind nginx/Vercel. | Rate-limiting only on `req.getRemoteAddr()`. | Without Redis, throttle counters are per JVM instance and cap tracked keys in memory. |
| **Same-origin `/api/*` proxy rewrite on Vercel** | Keeps session cookies (`HttpOnly`, `Secure`, `SameSite=Strict`) and CSRF headers first-party without opening wildcard CORS. | Calling Render directly cross-origin from Vercel. | Vercel edge rewrites shorten long-lived SSE connections, which is why the 5s polling fallback matters. |
| **Dedicated `admin_audit` & `retry_audit` tables** | Gives admins a clear paper trail of device registrations, key rotations, enable/disable toggles, rule changes, and manual failed-job retries. | App logs only. | Doesn't yet cover user login/logout history or RBAC changes (because users currently live in env vars). |
| **Micrometer metrics via `ADMIN`-only `/api/v1/operations/metrics`** | Works cleanly behind Vercel's `/api/*` rewrite without exposing `/actuator/metrics/**` publicly. | Scraping `/actuator/prometheus` directly. | Good for in-app admin visibility; a real deployment would still pair it with Prometheus/Grafana scraping from an internal network. |
| **Non-transactional DDL under `GET_LOCK`** | MySQL implicitly commits DDL, so running migrations inside `@Transactional` hides races. `GET_LOCK('relay_schema_migrate', 15)` serializes startup checks across boots. | Flyway / Liquibase. | Acceptable for single-service startup and TiDB compatibility, but Flyway run as a release job is safer before multi-replica rollouts. |

### Honest limitations in the current build

- **Local inbox by default:** No real email/SMS provider is wired in. An optional webhook adapter exists (`OPS_WEBHOOK_URL`), with `Idempotency-Key` and circuit breaker, to prove external retry handling.
- **At-least-once webhook window:** If the JVM crashes *after* a webhook returns `200` and *before* Phase 2 commits `DELIVERED`, the notification can fire twice. Receivers must deduplicate on `Idempotency-Key: incident-{id}`.
- **Fixed env-var users:** Three roles (`admin`, `operator`, `viewer`) are configured via environment variables. There is no UI for adding users, resetting passwords, or SSO/OIDC.
- **Cross-region latency on the free demo:** TiDB Cloud Starter is in Singapore (`ap-southeast-1`) while the free Render service is in Oregon, so uncached page loads take ~1.5–5s (cached overview hits ~1.3s). Co-locating both in Singapore removes most of that round-trip delay.
- **Single-instance SSE & throttle memory:** Running two API replicas requires Redis/broker fan-out for SSE and shared login-throttle state.

---

## 4. Tests and Verified Results

The project covers unit tests, live API workflow and contract tests, failure injection (DB outage, paused receiver, webhook `500 → 200`, backpressure, rate limit), load testing, 3-minute offline replay, and headless Chrome checks at desktop (`1440px`), tablet (`768px`), and mobile (`390px`).

### Summary of verified checks

| Area | What was tested | Observed result |
| --- | --- | --- |
| **Unit tests (JUnit 5)** | `AccessTests` (5) + `PlatformUnitTests` (15): auth/CSRF, trusted-proxy IP parsing, bounded `LoginThrottle`, `DeviceRateLimiter`, lock-free backpressure check, `CorrelationFilter`, `EventLimit` (`413`), `Notifier` circuit breaker, `SchemaHealthIndicator` (`UP`/`DOWN`) | **20/20 passed** locally and inside Render's Docker build |
| **Frontend build & strict TS** | `tsc --noEmit --strict` + Vite production build (`frontend/`) | **Passed** (`411.46 kB` JS, `117.42 kB` gzip; `0` errors) |
| **Live RBAC on cloud deployment** | Probed `/operations/metrics`, `/operations/audit`, `/devices/keys`, and `POST /devices/D1/enabled` as `viewer`, `operator`, and `admin` | `viewer`: **`403 / 403 / 403 / 403`** · `operator`: **`403 / 403 / 403 / 403`** · `admin`: **`200`** on reads (`toggle` skipped to keep live DB clean) |
| **Live cloud UI & responsive QA** | All 3 roles tested on Vercel + Render + TiDB: Devices sidebar search, Incidents `7d/30d/All` + `Print / PDF report` + `Severity` pills + `Active only` chip, Admin metrics/keys/audit panels, India map (`1,029` pts + islands), mobile `390px` layout | **0 runtime console errors**, **0 horizontal overflow** at `1440px` and `390px` |
| **Idempotency & concurrency** | 10 simultaneous POSTs with the same `eventId`; conflicting payload reuse; 5 simultaneous manual retries of one failed job | **1 accepted (`202`) + 9 duplicates (`200`)**; conflict → **`409`**; 5 retries → **`[202, 409, 409, 409, 409]`** with 1 audit row |
| **Fair batching & poisoning guard** | 35 `D1` events flooded right before `D2` smoke event; clock-skewed event at `now + 55s` followed by live `96°C` | `D2` smoke was not starved behind `D1`; future timestamp did not suppress the live `96°C` alert |
| **Backpressure & rate limiting** | Queue at `OPS_MAX_PENDING` (`5000`); `OPS_DEVICE_RATE_PER_SEC=1` (burst `2`) | Returns **`429 + Retry-After`** while duplicate retries still return `200`; `D2` unaffected by `D1`'s rate limit |
| **External webhook retry** | Test server returned `500` then `200` (`TEST_MODE=webhook node tests/backend-features.mjs`) | Retried with identical `Idempotency-Key`, Phase-2 fenced commit succeeded |
| **Live DB outage recovery** | Stopped local `mysqld.exe` while backend stayed up | `/actuator/health/readiness` → **`503 DOWN`**, `/liveness` stayed **`200 UP`**, auto-recovered to **`200 UP`** on DB restart |
| **3-minute offline replay** | `D2` silenced for `181s` (`36` buffered readings), then reconnected | `1` inactivity incident opened; all `36` IDs replayed to `COMPLETED`; re-sending all `36` returned `36` duplicates (`1` row each); `0` failed jobs |
| **Process restart durability** | Accepted event with worker disabled, restarted Java process, re-enabled worker | Pending row survived restart and processed to `COMPLETED` |
| **Load benchmark** | `tests/load.mjs`, 8 concurrent clients, native MySQL 8.4, 300 events | **`97.7 accept/s`**, `p50=69.3ms`, `p95=156.3ms`, drained in **`4.46s`**, **`0` failed** *(down from `11.17s` initially)* |
| **Fail-closed bare JAR** | Booted JAR with `OPS_DEMO` unset | `demo=false`; `POST /api/v1/demo/receiver?enabled=false` returned **`404`** |
| **API pagination contracts** | Cursor traversal across **432** distinct events (latest run; **1,032** in earlier extended run) + invalid filters/cursors | **0 duplicates**, invalid sizes return `413`, missing `expectedVersion` returns `422` |

### How to run tests safely

Run integration tests only against a **disposable** test database (they write rules, events, and failures):

```sh
# 1. Fast unit & frontend checks (no DB required)
mvn -B -f backend/pom.xml test
npm --prefix frontend run build
javac --release 21 simulator/Simulator.java

# 2. Disposable Docker test stack (writes fixtures)
docker compose -p relaytests --env-file .env up -d --build --wait
```

In PowerShell (adjust ports to match your disposable stack):

```powershell
$env:TEST_API='http://127.0.0.1:18106/api/v1'
$env:TEST_UI='http://127.0.0.1:15183/'
npm.cmd install --prefix tests --no-save --no-package-lock playwright-core@1.66.1
node tests/workflow.mjs
node tests/contracts.mjs
node tests/browser.cjs
node tests/dashboard.cjs
node tests/offline-replay.mjs   # runs real simulator offline for ~3 minutes
```

Tear down with `docker compose -p relaytests --env-file .env down`.

---

## 5. Run Instructions

See the [Quick Start section in README.md](../README.md#quick-start) for Docker Compose, Windows WSL, native Windows without Docker, and simulator commands.

### Key API endpoints

All application endpoints live under `/api/v1`:

| Group | Method & path | Purpose |
| --- | --- | --- |
| Ingest | `POST /events`, `POST /devices/{id}/heartbeat` | Store reading (`202` new, `200` duplicate, `409` conflict, `413` >16 KB, `429` overload/rate limit) or update contact |
| Reads | `GET /overview`, `/devices`, `/devices/{id}`, `/events/{id}` | Fleet snapshot (with per-device sparklines), device readings, and per-rule decision trace |
| History | `GET /history/events`, `/history/incidents` | Cursor-paginated history (`deviceId`, `state`, `cursor`, `limit`) |
| Rules | `GET /rules`, `POST /rules`, `PATCH /rules/{id}`, `GET /rules/{id}?version=n` | Versioned rule CRUD (`expectedVersion` required on edits) |
| Incidents | `GET /incidents/{id}`, `GET /incidents/{id}/evidence`, `POST /incidents/{id}/acknowledge`, `POST /incidents/{id}/resolve` | Evidence, timeline, and optimistic-locked transitions (`expectedRevision`) |
| Live | `GET /stream` | SSE change notifications + heartbeat |
| Auth | `GET /auth/session`, `POST /auth/login`, `POST /auth/logout` | Session state, CSRF token, BCrypt login (throttled `429` after 5 failures/60s) |
| Health & Ops | `GET /operations`, `/actuator/health/liveness`, `/actuator/health/readiness` | Worker health, pending/failed counts, probes |
| Admin (`ROLE_ADMIN`) | `GET /operations/metrics`, `GET /operations/audit`, `GET /operations/failures/{events\|notifications}`, `GET /operations/retries`, `POST /operations/failures/{queue}/{id}/retry` | Live Micrometer counters/gauges, audit log, and audited manual retry |
| Device Admin (`ROLE_ADMIN`) | `GET /devices/keys`, `POST /devices`, `POST /devices/{id}/rotate-key`, `POST /devices/{id}/enabled` | Key rotation timestamps, dynamic onboarding, zero-restart SHA-256 key rotation, pause/resume toggle |

---

## 6. Deployment, Monitoring, and Scaling for a Real Client

### What is deployed today (free evaluation setup)

- **Vercel** hosts the static Vite build (`frontend/`) and rewrites `/api/*` to Render so cookies and CSRF stay same-origin.
- **Render** runs the Dockerized Java backend + worker (`render.yaml`, 512 MB RAM JVM flags, `DB_POOL_MAX=8`, `OPS_COOKIE_SECURE=true`, `OPS_TRUST_PROXY=true`, `OPS_DEMO=false`).
- **TiDB Cloud Starter** hosts the MySQL-compatible database over TLS (`VERIFY_IDENTITY`).
- **UptimeRobot** pings `/actuator/health/liveness` so Render stays awake without burning TiDB Request Units.

See [docs/11-Free-Deploy.md](11-Free-Deploy.md) for the exact step-by-step free setup.

### How I would deploy this for a paying client

1. **Co-locate compute and database in one region/VPC.** Put the API, worker, and managed MySQL 8.4 (Primary + Standby Multi-AZ) in the same region and private subnet. That eliminates the Oregon→Singapore TLS latency and keeps DB ports off the public internet.
2. **Separate API and worker processes.** Run the API horizontally behind a TLS load balancer (with SSE buffering disabled) and run workers as a dedicated deployment so ingestion traffic and rule-evaluation spikes can scale independently.
3. **Use real migrations and managed secrets.** Replace startup `GET_LOCK` DDL with **Flyway** running once as a pre-deploy job. Store DB credentials, signing keys, and webhook secrets in AWS Secrets Manager / GCP Secret Manager with rotation procedures.
4. **Replace demo auth and inbox.** Back user accounts with SSO/OIDC (or a managed IdP) and per-site RBAC so teams only see their own facilities. Replace `demo_inbox` with a real paging provider (PagerDuty/Opsgenie/SES/Twilio) using `Idempotency-Key` and escalation rules.
5. **Backups & rollback drills.** Enable automated daily MySQL backups + point-in-time recovery, and run a quarterly restore drill on a separate instance. Keep the previous Docker image tag ready for rollback, and remember that schema changes must stay backward-compatible across rolling deploys.

### What to monitor and alert on

| Signal | Metric / Source | Why it matters / alert threshold |
| --- | --- | --- |
| API availability | `/actuator/health/readiness` | Alert if `503` persists > 1 min (DB or schema problem) |
| Queue depth & age | `relay.queue.pending`, `oldestPendingMs` | Rising age means workers are falling behind ingestion |
| Worker liveness | `relay.worker.last_run_age_ms` | Alert if > 15s (stuck poll loop or dead worker) |
| Overload / shedding | `relay.events.rejected.overload`, `rejected.rate_limit` | Spike indicates burst beyond capacity or a misbehaving sensor |
| Failed jobs & deliveries | `/operations/failures/events`, `/notifications` | Any terminal `FAILED` item needs owner triage |
| DB pool saturation | `hikaricp.connections.active` / `max`, MySQL lock waits | Sustained saturation precedes request timeouts |
| Disk & table growth | `samples`, `decisions`, `change_log`, `cases_log` | Plan retention/archival before storage fills |

### Scaling path (add complexity only when metrics ask for it)

- **10s–100s of devices:** Single DB + separated API & worker containers is plenty. Tune HikariCP, add read replicas for heavy dashboards/exports, and schedule archival of old `samples` / `decisions`.
- **1,000s of devices:** Put stateless API replicas behind a load balancer, add **Redis pub/sub** (or a broker) so every API replica broadcasts SSE events, move `LoginThrottle` and per-device rate limits into Redis, and partition worker claims by device hash to preserve ordering while scaling horizontally.
- **High-burst / constrained hardware:** Terminate devices at an **MQTT broker** or ingestion gateway pushing into Kafka/SQS, with idempotent consumer workers writing batched telemetry to MySQL (or TimescaleDB/ClickHouse for long-term time-series charts while keeping MySQL for transactional incident state).
