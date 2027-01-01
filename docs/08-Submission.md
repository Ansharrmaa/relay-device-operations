# Relay submission guide

Appscrip Forward Deployed Engineer assignment · Local prototype

## What to open

Start with the [README](../README.md) for the platform and required Java device simulator. Standard Compose uses ports 5173 and 8096. The Windows WSL launcher uses 5183 and 8106. Use private test data only.

## Actual architecture

```mermaid
flowchart LR
    Sim["Java Simulator<br/>.simulator/ local buffer<br/>optional X-Device-Key"] -->|POST /api/v1/events & heartbeat| Sec["Spring Security (Access.java)<br/>BCrypt · Sessions · CSRF · RBAC<br/>LoginThrottle · SHA-256 device_keys"]
    Op["Operator Browser<br/>React + TypeScript + Tailwind v4<br/>Deep Links · Ctrl+K · Bulk Actions<br/>Sparklines · CSV/JSON · Alerts"] <-->|HTTP /api/v1 & SSE /stream| Proxy["Vite Dev or nginx Proxy<br/>forwards X-Real-IP / X-Forwarded-For"]
    Proxy <--> Sec
    Sec --> Api["Spring Boot API (Java 21)<br/>CorrelationFilter · 16 KB limit<br/>Rate Limit & Backpressure 429"]
    Api -->|short tx: fleet -> samples| DB[("MySQL 8.4 InnoDB<br/>fleet · device_keys · runtime_state<br/>samples · rules · cases_log<br/>active_incidents · notifications<br/>retry_audit · change_log")]
    Worker["Parallel Device Worker (3 threads)<br/>fair ROW_NUMBER batch · inactivity scan<br/>2-phase notify outside DB locks"] <--> DB
    Worker -->|default| Inbox[("demo_inbox")]
    Worker -.->|optional OPS_WEBHOOK_URL<br/>Idempotency-Key + circuit breaker| Hook["External Webhook"]
    Api -->|dedicated sse-publisher thread| Proxy
```

The Java process handles HTTP requests and schedules the worker. A dedicated thread publishes Server-Sent Events (SSE). MySQL stores accepted readings before HTTP 202. The worker locks the device before the sample and commits decisions, evidence and pending notifications together. A separate transaction delivers each notification. This simplifies deployment and operations for a small site. The trade-off is that an API restart temporarily stops processing too.

## Protocol and recovery guarantees

1. **Device to API.** Each simulated device creates a UUID and stores its JSON in a local buffer file before sending HTTP POST to `/api/v1/events`. A temperature payload uses `value` and `unit` (C). Battery uses percent. Smoke uses a boolean `detected`. The [simulator](../simulator/Simulator.java) samples every five seconds.
2. **Duplicates.** The device keeps unconfirmed data and retries using the original ID. The database primary key limits each ID to one stored sample. Identical retries receive 200. Conflicting reuse receives 409. This is a guarantee about stored readings. An external recipient might still receive duplicate notifications without its own idempotency mechanism.
3. **Offline devices.** Sampling continues while disconnected. A fresh heartbeat on reconnect updates contact, then queued readings replay with their original timestamps. Replays do not count as fresh contact. A drain handles up to 120 files at a time. Pending files remain for later attempts. Permanent rejections and repeated 500, 502 or 504 responses can move files to `.bad` for inspection.
4. **Worker recovery.** Committed pending work survives a Java restart. Transient deadlocks are retried. Persistently failing jobs appear in Health. An operator can inspect the sample, rule version, decision and case evidence.
5. **Dashboard recovery.** SSE signals committed changes. With the stream unavailable, five-second HTTP polling refreshes the overview, visible first history page and selected detail. Reopening the stream also triggers a refresh, even with no new message. Older pages remain stable. A full connection loss leaves the previous view readable and disables actions. An incident is loaded by ID, independently of the current page. Edits submit the displayed revision.
6. **Notification boundary.** Delivery goes to a simulated recipient inbox in the same MySQL database. Pausing the receiver exercises retry scheduling without contacting another service. It cannot prove email or SMS delivery, provider timeouts or a provider's duplicate handling. Production delivery would need a provider adapter, incident-based idempotency, an escalation policy and a way to requeue failures.

## Key policy decisions
- **Delayed / replayed hazardous readings (>60s old or older than latest sample):** Stored in history with reason `History only` and no live alert, preventing reconnect bursts from flooding operators. For safety-critical hardware, add a separate client-approved "retrospective alert" flag rather than silently suppressing hazards.
- **Resolving while latest reading still violates the rule (or is stale):** Permitted with a prominent inline warning banner and recorded repair note so stuck sensors or active maintenance do not trap operators. Any fresh violation accepted after resolution opens a new incident.

## API reference for this release
All business routes use /api/v1. Read the design documents as intended scope. The following implementation details take precedence.

| Operation | Method and path | Behavior |
|---|---|---|
| Ingest | POST /events | eventId, deviceId, timestamp as UTC ISO date, eventType, payload and optional replay. 202 stored, 200 repeated, 409 conflicting ID, 413 above 16 KB. |
| Contact | POST /devices/{id}/heartbeat | Current server contact. Do not replay. |
| Fleet | GET /overview, /devices, /devices/{id} | Current totals, latest values, and per-device `sparklines` (latest 10 temperature points via `ROW_NUMBER()`). Devices are seeded as D1–D3; `POST /devices` adds D4+. |
| History | GET /history/events or /history/incidents | Optional deviceId, limit 1–100 and cursor. Incident state can be OPEN, ACKNOWLEDGED or RESOLVED. Returns items, nextCursor and serverTime. Keep filters unchanged across pages. |
| Trace | GET /events/{id} | Sample and per-rule decisions. Historical suppression can appear directly on the sample. |
| Configure | GET or POST /rules, PATCH /rules/{id} | Editing submits complete settings and expectedVersion. Threshold units are determined by the metric. |
| Explain | GET /rules/{id}?version=1 | Omit version for current settings. |
| Work | GET /incidents/{id}, /incidents/{id}/evidence | Actions and the latest 100 evidence records. |
| Transition | POST /incidents/{id}/acknowledge or /resolve | expectedRevision and optional note. 409 means reload before acting. |
| Updates | GET /stream | SSE batches of committed changes and heartbeat messages. |
| Support | GET /operations | Worker status, `lastRunAgeMs`, `waiting`, `failed`, `oldestPendingMs`, `maxPending`, `deviceRatePerSec`, pending/failed notification counts, recent deliveries, and demo inbox (when `demo=true`). Persisted via `runtime_state` for cross-process accuracy. |
| Actuator & Metrics | GET /actuator/health/liveness, /actuator/health/readiness, /actuator/metrics/** | Real Spring Boot Actuator probes (`readiness` includes `db` + custom `schema` indicator; returns `503 DOWN` during DB outage while `liveness` stays `200 UP`). Micrometer gauges/counters (`relay.events.*`, `relay.queue.pending`, `relay.worker.last_run_age_ms`) restricted to `ADMIN` in protected mode. |
| Device Admin (ADMIN) | POST /devices, POST /devices/{id}/rotate-key | Dynamically registers new devices (`D4+`) and rotates SHA-256 hashed keys in `device_keys` with zero restart (raw key returned once). |
| Auth (protected mode) | GET /auth/session, POST /auth/login, POST /auth/logout | Session state + CSRF token, BCrypt form login (`204`/`401`, throttled to `429 + Retry-After: 30` after 5 failures/60s), session-invalidating logout (`204`). |
| Recovery (ADMIN only) | GET /operations/failures/{events\|notifications}, GET /operations/retries, POST /operations/failures/{queue}/{id}/retry | Cursor-paginated failed jobs and `retry_audit` history; manual retry requires `expectedVersion` and `reason`, prevents duplicates via `FOR UPDATE`, blocks notification retry while receiver is paused (`409`). |
| Fault simulation | POST /demo/receiver?enabled=false | Local demo only (`ADMIN` in protected mode). Restore with enabled=true. |

### Database tables & key indexes
Core tables in `backend/src/main/resources/schema.sql`: `fleet`, `device_keys` (SHA-256 hashed per-device credentials), `runtime_state` (shared worker heartbeat & receiver flag), `samples` (`rule_snapshot`, `trace_id`, `idx_samples_device_received_id`, `idx_samples_queue`), `latest_readings`, `rules`, `rule_versions`, `cases_log` (`idx_cases_state`, `idx_cases_opened_id`), `active_incidents`, `decisions` (`uq_decisions_inactivity`), `links`, `actions`, `outage_markers`, `notifications` (`idx_notifications_queue`), `retry_audit` (`idx_retry_job`), `change_log`, `demo_inbox`, and `install_history`. Idempotent column & index upgrades run at startup via `Operations.java` so existing volumes migrate cleanly.

Occurrence and receipt times in responses are epoch milliseconds. Existing short list endpoints remain for compatibility. The history endpoints sort by timestamp and ID. A cursor remains stable for a static dataset. During live writes the first page refreshes automatically. Return to page one for newer items. Validation errors include a request identifier. This is not end-to-end distributed tracing.

### Reliability & edge-case hardening
- **Fenced webhook Phase-2 commit (`Worker.java`):** conditional `UPDATE notifications ... WHERE incident=? AND status='PENDING' AND due=? AND attempts=?`; `demo_inbox` insert and `notification.updated` event emit only when `updated == 1` so late commits cannot overwrite newer state. At-least-once post-HTTP-200 crash boundary is documented and mitigated with `Idempotency-Key: incident-{id}`.
- **Trusted reverse-proxy IP extraction (`Access.java`, `default.conf.template`, `compose.yaml`):** nginx forwards `X-Real-IP` and `X-Forwarded-For`; `Access.resolveClientIp(req, trustProxy)` honors them only when `ops.trust-proxy-headers=true` (`OPS_TRUST_PROXY=true` in Compose, `false` by default) so `LoginThrottle` isolates individual clients instead of locking out all users behind nginx.
- **Lock-free backpressure check (`Api.java`):** `SELECT COUNT(*) FROM samples WHERE status='PENDING'` runs outside `fleet FOR UPDATE`, while a non-locking existence lookup preserves idempotent `200` duplicate retries during overload.
- **Reconnect heartbeat guard (`simulator/Simulator.java`):** `needsReconnectHeartbeat` prevents `drain()` from replaying buffered events until `POST /devices/{id}/heartbeat` succeeds with `200`.
- **Serialized schema migrations (`Operations.java`):** removed `@Transactional` from DDL startup; schema changes run non-transactionally inside `GET_LOCK('relay_schema_migrate', 15)` / `RELEASE_LOCK(...)`, and DML seeding runs in its own `TransactionTemplate`.
- **Fail-closed demo flag (`application.properties`, `backend/run.ps1`):** `ops.demo=${OPS_DEMO:false}` so bare JAR launches disable demo endpoints unless explicitly opted in; `run.ps1` enables `OPS_DEMO=true` for local walkthroughs.

## Verification record

The release checks used local Docker Compose on Ubuntu under WSL 2, MySQL 8.4, Chrome and Node 22. The separate native Java build used JDK 24 targeting Java 21. These are observed checks on test data, not a capacity guarantee.

| Check | Result |
| --- | --- |
| Java, React and simulator | **20/20** Java unit tests passed (`AccessTests` 5 + `PlatformUnitTests` 15, incl. `resolveClientIpHonorsProxyHeadersOnlyWhenTrusted`, `backpressureRejectsBeforeAcquiringFleetRowLock`, `DeviceRateLimiter`, bounded `LoginThrottle`, `Notifier` circuit breaker, `CorrelationFilter`, and `SchemaHealthIndicator`). Strict TypeScript (`tsc --noEmit --strict`), Vite production build (Tailwind CSS v4), and `javac --release 21 simulator/Simulator.java` passed. |
| Bare-JAR fail-closed check & live webhook fence | Bare JAR booted with `OPS_DEMO` unset reported `demo=false` and `POST /api/v1/demo/receiver?enabled=false` returned **`404`**. `TEST_MODE=webhook node tests/backend-features.mjs` passed (`500 → 200` retry with identical `Idempotency-Key` and fenced Phase-2 commit). |
| Light enterprise UI + 10 standard ops features (`verify-10-features.cjs`, protected mode) | Passed **`ALL_10_FEATURES_VERIFIED=TRUE`** in headless Chrome (`0` console errors, `0` horizontal overflow at `390`, `768`, and `1440px`): **9/9** Overview `Trend` sparklines rendered from `/api/v1/overview.sparklines`, **`Pause live` / `Resume`** toggle, **`Alerts`** popover (`Sound chime`, `Browser popup`, `Test alert`), **`Ctrl+K` command palette** (`Hyderabad` → `/devices/D5`), **time-range URL sync** (`?range=1h`), **deep-link reload** (`/incidents/12`), **MTTA / MTTR / top noisy devices** strip, **bulk checkbox toolbar**, **`240px` widened site selector**, and live **CSV/JSON downloads** (`relay-incidents-*.csv/.json`, `relay-events-*.csv`). |
| Per-device rate limit (live MySQL) | With `--ops.device-rate-per-sec=1` (burst=2): `D1` got `202, 202, 429 (Retry-After: 1)`, duplicate retry stayed `200`, `D2` stayed `202`, and `D1` recovered `202` after 1.15s refill. |
| New backend engineering suites (`tests/backend-features.mjs`) | Passed all live checks against native MySQL 8.4: **backpressure `429 + Retry-After: 2`** with pre-backpressure dedup, **external webhook retry** (`500 → 200`) with stable `Idempotency-Key`, **dynamic `D4` onboarding + SHA-256 key rotation**, **`X-Request-Id` / `samples.trace_id` propagation**, **enriched decision reasons** (`No match (74.000 not > 80.000)`), **future-timestamp poisoning immunity** (`+55s` event did not suppress real `96°C`), **real Actuator Micrometer metric** (`relay.events.accepted`), **fair per-device batching** (35 `D1` events did not starve `D2` smoke), and **login brute-force throttling (`429 + Retry-After: 30`)**. |
| Live DB-outage `503` & recovery | Stopped the real `mysqld.exe` serving port `33846`: `/actuator/health/readiness` returned **`503 DOWN`**, `/actuator/health/liveness` stayed **`200 UP`**, and readiness recovered automatically to **`200 UP`** after restarting MySQL. |
| Load benchmark (`tests/load.mjs`, 8 clients, native MySQL) | **24 events:** `11.3 accept/s` (cold), drained `2.39s`, `0 failed`. **300 events:** **`97.7 accept/s`**, `p50=69.3ms`, `p95=156.3ms`, drained **`4.46s`**, **`0 failed`** *(down from 11.17s originally and 7.82s in Docker WSL)*. Earlier 600-event Docker run: `85.7 accept/s`, `13.12s`, `0 failed`. |
| Protected mode & failed-job recovery (`tests/recovery.mjs`) | Passed unauthenticated `401` (HTTP + SSE), bad password `401`, login/logout, CSRF `403`, Viewer/Operator/Admin RBAC `403`, per-device `X-Device-Key` checks, seeded failed event recovery, 4 auto attempts → `FAILED`, blocked retry while paused (`409`), **5× competing retries → `[202,409,409,409,409]`**, 1 audit row, and 1 inbox delivery. |
| Auth & Admin recovery browser E2E (`tests/auth-browser.cjs`) | Passed in headless Chrome: wrong password error, 390 px login screen, Viewer read-only + **Profile panel** + no `Admin` tab + sign out, device-key event + Operator acknowledge attribution + RBAC + no `Admin` tab + sign out, **`Admin` tab** (**dynamic device onboarding + one-time key display** + Admin recovery dashboard), 390 px mobile width across Overview/Health/Admin/Incidents/Rules, resolution attribution, and sign out. |
| Workflow | Ten concurrent submissions of one ID produced one acceptance and nine duplicates. Conflicting IDs, underscore IDs, unknown device `404`, rule boundaries (`No match (80.000 not > 80.000)`), delayed data, 100-event burst, smoke false/true, battery `LT` fleet rule, missing `expectedVersion -> 422`, stale edits, inactivity dedup and re-alert after fresh contact, notification retry, and resolution passed. |
| API contracts | Traversed **432 distinct events** (latest native run; **1,032** in earlier extended run) and 6 incidents across pages with zero duplicates. Invalid filters/cursors, size (`413`), and version checks passed. |
| Browser | Event pagination, two-window changes, read-only actions offline, recovery, resolution and six screens at 390 px passed. |
| History recovery | Chrome received changes to both Events and Incidents with the event stream blocked. A separate heartbeat-only stream reconnection refreshed the history without a new change message. |
| Older incident | From Overview, Chrome opened the oldest of 17 open cases. The evidence matched, the draft survived a new incident, and acknowledgement and resolution updated the selected case. |
| Three-minute device outage | D2 stopped reporting for 181 seconds and buffered 36 distinct readings. One inactivity incident opened. After reconnecting, all 36 IDs reached COMPLETED. The test resent all 36 original payloads, confirmed 36 duplicate responses and found one stored row per ID. Health showed zero failed jobs. |
| Restart | An event accepted while the worker was disabled remained pending across a Java process restart and completed with the worker enabled. A forced crash inside a transaction is untested. |

The simulator keeps sampling while its queue drains. Two additional readings were captured during recovery in the recorded test. MySQL held 38 distinct completed rows with the replay flag. The test compares the 36 IDs saved before reconnection individually, so it can detect a missing buffered event even if a new one arrives.

## Reproduce tests safely

Use a new extraction and a dedicated Compose project with a fresh volume. Do not aim these tests at an operator's local demo, client data or a public system. They write events, create rules and exercise the receiver. Keep other writers and the interactive simulator stopped.

1. In that extraction configure a private `.env` as in the README. Set `OPS_DEMO=true`, `API_PORT=18106` and `UI_PORT=15183`. Run `docker compose -p relaytests --env-file .env up -d --build --wait`. Check that the database has no active incidents or extra enabled rules.
2. Use Node 22, Chrome and JDK 21+. Run the following from the project root in PowerShell. On other operating systems use `export` for the environment variables, set `CHROME_PATH` to the Chrome executable and use `npm` instead of `npm.cmd`.

```powershell
$env:TEST_API='http://127.0.0.1:18106/api/v1'
$env:TEST_UI='http://127.0.0.1:15183/'
npm.cmd install --prefix tests --no-save --no-package-lock playwright-core@1.66.1
node tests/workflow.mjs
node tests/contracts.mjs
node tests/browser.cjs
node tests/dashboard.cjs
node tests/offline-replay.mjs
```

3. The workflow creates enough events for browser pagination. The dashboard test writes extra fixtures, disables its test rules and closes the associated cases. The replay test runs the actual simulator for just over three minutes in an isolated temporary directory. It checks the buffered IDs, deliberately resends them, then counts each ID across stored history. Do not interrupt it when the device is silent.
4. Run `docker compose -p relaytests --env-file .env down` after testing. This keeps the test volume. Choose a fresh project name and volume for a clean repetition.
5. For unit tests, run `mvn -B -f backend/pom.xml package` with JDK 21. The independent Windows restart test requires a packaged JAR, `JAVA_HOME`, `OPS_PASSWORD` and `SPRING_DATASOURCE_URL` for a disposable `operations` database on `127.0.0.1:33842` with user `ops`. Keep port 8097 free. Run `node tests/restart.mjs` from the project root. It starts and stops the test application twice.

## Deployment decision
Ready for a local engineering demonstration. The Docker Compose stack with MySQL 8.4 was built and tested on Ubuntu in WSL 2. See 10-Docker.md for separate ports, commands and test results. No public deployment is provisioned. Authentication and access controls remain required before external use.

Before exposure, replace fixed demo identity with authenticated staff and per-device credentials. Enforce site permissions on reads, writes and live streams. Disable demo endpoints, restrict diagnostics, terminate TLS and add request rate limits. Protect and rotate secrets. Monitor database free space, queue age, repeated failures, receiver failures and stale worker heartbeat. Alert a named on-call owner and test recovery before rollout.

Pilot one site. Back up MySQL and rehearse restoration, retain previous frontend and API builds, and compare receipt counts, decision counts and latency. Roll back application builds together if commitments regress. Never assume legacy tables include newer data. Reconcile recent events before a data rollback. Use explicit versioned migrations before multi-instance deployment.

Remaining limitations include a local inbox (no external email/SMS provider), single-instance SSE fan-out, in-memory user store (3 fixed roles via env vars; no dynamic user management or SSO), capped evidence detail (100 rows), no sustained multi-hour soak test, and no tested database disaster recovery. Older readings are retained without an alert pending client policy.

For scale, measure queue age, ingestion latency and MySQL lock waits before splitting services. Add stateless API replicas behind a load balancer only after coordinating schema migrations and providing fan-out of committed changes to every SSE publisher. Partition worker ownership by device to preserve ordering. If the database queue becomes the bottleneck, relay committed work through a durable broker with idempotent consumers. Use retention and archival policies to bound history growth.
