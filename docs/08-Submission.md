# Relay submission guide
Appscrip • Milestone 3 • Local evaluation

## What to open
Use the repository README for Windows setup and the two service READMEs for independent builds. The working dashboard runs at http://127.0.0.1:5173 and the API at http://127.0.0.1:8096. The Java simulator is optional. Avoid testing with client data.

## Actual architecture

```mermaid
flowchart LR
    Sim["Java Simulator<br/>.simulator/ local buffer"] -->|POST /api/v1/events & heartbeat| Api["Spring Boot API (Java 21)<br/>16 KB limit · InputChecks · SSE"]
    Op["Operator Browser<br/>React + TypeScript"] <-->|HTTP /api/v1 & SSE /stream| Proxy["Vite Dev or nginx Proxy"]
    Proxy <--> Api
    Api -->|short tx: fleet -> samples| DB[("MySQL 8.4 InnoDB<br/>samples · fleet · rules · cases_log<br/>active_incidents · notifications · change_log")]
    Worker["Scheduled Worker (same JVM)<br/>eval · inactivity scan · per-item notify"] <--> DB
    Worker -->|local delivery| Inbox[("demo_inbox")]
    Api -->|dedicated sse-publisher thread| Proxy
```

The API and worker share a process, while SSE broadcasting runs on its own dedicated `sse-publisher` thread so a slow browser tab cannot starve background jobs. The browser is built independently. The live stream signals changed records (coalescing large backlogs into `snapshot.refresh`) and falls back to 5-second HTTP polling so the dashboard remains usable even if SSE is blocked by a proxy. MySQL stores accepted readings before returning `202`. Worker transactions lock `fleet` before `samples` and commit decisions, evidence, and notification work together; `Api.accept()` retries transient deadlocks with fresh transactions. Each notification runs in its own short transaction so one failure never rolls back other delivered alerts. The demo inbox runs within MySQL and does not test real external email/SMS delivery.

## Key policy decisions
- **Delayed / replayed hazardous readings (>60s old or older than latest sample):** Stored in history with reason `History only` and no live alert, preventing reconnect bursts from flooding operators. For safety-critical hardware, add a separate client-approved "retrospective alert" flag rather than silently suppressing hazards.
- **Resolving while latest reading still violates the rule (or is stale):** Permitted with a prominent inline warning banner and recorded repair note so stuck sensors or active maintenance do not trap operators. Any fresh violation accepted after resolution opens a new incident.

## API reference for this release
All business routes use /api/v1. Read the design documents as intended scope. The following implementation details take precedence.

| Operation | Method and path | Behavior |
|---|---|---|
| Ingest | POST /events | eventId, deviceId, timestamp as UTC ISO date, eventType, payload and optional replay. 202 stored, 200 repeated, 409 conflicting ID, 413 above 16 KB. |
| Contact | POST /devices/{id}/heartbeat | Current server contact. Do not replay. |
| Fleet | GET /overview, /devices, /devices/{id} | Current totals and latest values. Devices are seeded as D1–D3. |
| History | GET /history/events or /history/incidents | Optional deviceId, limit 1–100 and cursor. Incident state can be OPEN, ACKNOWLEDGED or RESOLVED. Returns items, nextCursor and serverTime. Keep filters unchanged across pages. |
| Trace | GET /events/{id} | Sample and per-rule decisions. Historical suppression can appear directly on the sample. |
| Configure | GET or POST /rules, PATCH /rules/{id} | Editing submits complete settings and expectedVersion. Threshold units are determined by the metric. |
| Explain | GET /rules/{id}?version=1 | Omit version for current settings. |
| Work | GET /incidents/{id}, /incidents/{id}/evidence | Actions and the latest 100 evidence records. |
| Transition | POST /incidents/{id}/acknowledge or /resolve | expectedRevision and optional note. 409 means reload before acting. |
| Updates | GET /stream | SSE batches of committed changes and heartbeat messages. |
| Support | GET /operations | Pending, failed, last worker run and recent notifications. |
| Fault simulation | POST /demo/receiver?enabled=false | Local demo only. Restore with enabled=true. |

Occurrence and receipt times in responses are epoch milliseconds. Existing short list endpoints remain for compatibility. The history endpoints sort by timestamp and ID. A cursor remains stable for a static dataset. Under live writes, refresh the first page for newer items. Validation errors include a request identifier. This is not end-to-end distributed tracing.

## Verification record
Environment used: Windows, Java 24 targeting Java 21, Spring Boot 3.4.5, MySQL 8.0.46, Node 22, Chrome. The application and test databases used separate local servers.

| Check | Observed result |
|---|---|
| JUnit / MockMvc unit suite (`backend/src/test`) | 7/7 passed (both native Java 24→21 and inside JDK 21 Docker build): 16 KB/64 KB limits, error envelope (`503`/`500` without SQL leaks), `EVT_1001` underscore IDs, `95.0000` decimals, dynamic device IDs, missing `expectedVersion -> 422`, battery bounds, and readiness probe `503`/`200`. |
| Maven package and frontend production build | Both passed (`tsc --noEmit --strict` + `vite build`, `mvn -B -f backend/pom.xml package`, `javac --release 21 simulator/Simulator.java`). |
| Expanded workflow suite (`tests/workflow.mjs`) | Passed threshold boundary, `EVT_` underscore ID, unknown device `404`, **10× concurrent identical `eventId` race (1×202, 9×200)**, conflicting ID `409`, grouping, retry, evidence, transition history, `smoke_detected` false/true, `battery` `LT` fleet rule, missing `expectedVersion -> 422`, stale edit `409`, inactivity dedup **and re-alert after fresh contact**, 100-event burst, and late replay. |
| Contract suite (`tests/contracts.mjs`) | 449 distinct events and 23 incidents traversed at page size 7 with no duplicates. Invalid cursor, filter, size (`413`), and version checks passed. |
| Chrome E2E (`tests/browser.cjs`) | Passed pagination, cross-window live updates, offline control blocking, reconnect recovery, resolution, and 390 px mobile widths across all six screens. |
| Restart test (`tests/restart.mjs`) | Confirmed accepted `PENDING` reading survives JVM shutdown with worker disabled and completes after restart. (Not a forced mid-transaction crash.) |
| Docker Compose (`relaylocal`) | Built with `dependency:go-offline` caching, ran 7/7 JUnit tests inside Docker, passed `backend` healthcheck before starting nginx, served `5183`/`8106`, and persisted data across container recreation (see `docs/10-Docker.md`). |
| GitHub Actions CI | Run `53163827922` passed on Node 22 frontend build, JDK 21 backend + simulator build, and Docker Compose + image builds. |

## Reproduce tests safely
Use a separate database at 127.0.0.1:33842 with its own operations schema. Set SPRING_DATASOURCE_URL and OPS_PASSWORD for that instance and SERVER_PORT=8097 in the isolated backend terminal. Run a single test API and leave the simulator stopped. Do not use a public or client database.

1. Start the isolated API with local demo mode enabled. Verify no open incidents. Set TEST_API=http://127.0.0.1:8097/api/v1 in the test terminal.
2. Run node tests/workflow.mjs to create fixtures and exercise business behavior. Run node tests/contracts.mjs after the queue drains.
3. In frontend run npm ci and npm run build. Set API_TARGET=http://127.0.0.1:8097, then npm run preview on 4173. Confirm the preview points to test data.
4. In the tests directory install playwright-core locally with npm install --no-save playwright-core. Set CHROME_PATH if needed. Run node browser.cjs. It creates and closes a demo incident. Use only an isolated instance with no other active cases.
5. For the separate restart exercise stop the test API and follow the root README. The script starts the packaged JAR twice.

## Deployment decision
Ready for a local engineering demonstration. The Docker Compose stack with MySQL 8.4 was built and tested on Ubuntu in WSL 2. See 10-Docker.md for separate ports, commands and test results. No public deployment is provisioned. Authentication and access controls remain required before external use.

Before exposure, replace fixed demo identity with authenticated staff and per-device credentials. Enforce site permissions on reads, writes and live streams. Disable demo endpoints, restrict diagnostics, terminate TLS and add request rate limits. Protect and rotate secrets. Monitor database free space, queue age, repeated failures, receiver failures and stale worker heartbeat. Alert a named on-call owner and test recovery before rollout.

Pilot one site. Back up MySQL and rehearse restoration, retain previous frontend and API builds, and compare receipt counts, decision counts and latency. Roll back application builds together if commitments regress. Never assume legacy tables include newer data. Reconcile recent events before a data rollback. Use explicit versioned migrations before multi-instance deployment.

Remaining limitations include a local inbox, single-instance publication, capped evidence detail, no manual failed-job management UI, no sustained load benchmark and no tested database disaster recovery. Older readings can be retained without an alert. Agree on retrospective hazard handling with the client.
