# Relay submission guide
Appscrip • Milestone 3 • Local evaluation

## What to open
Use the repository README for Windows setup and the two service READMEs for independent builds. The working dashboard runs at http://127.0.0.1:5173 and the API at http://127.0.0.1:8096. The Java simulator is optional. Avoid testing with client data.

## Actual architecture
    Java simulator + local buffer ──────── HTTP ───┐
                                                   ▼
    Operator → React → Vite or nginx proxy ⇄ Spring Boot API
                      HTTP and SSE                 ↕
                                            MySQL InnoDB
                                                   ↕
                               Scheduled Java worker in same JVM
                              ├── Measurement evaluation
                              ├── Inactivity scans
                              └── Notification job → MySQL demo inbox

The API and worker share a process. The browser is built independently. The live stream signals the browser to fetch updated state. A five-second refresh also covers expiring contact times. The database stores accepted readings before acknowledging them. A worker transaction locks the device before the sample and commits decisions, evidence and notification work together. An interrupted transaction rolls back. The original sample remains pending. The demo inbox runs within MySQL and does not test real external delivery.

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
| Maven package and frontend production build | Both completed. Maven packaging alone does not run the separate Node workflows. |
| Workflow suite | Passed threshold boundary, repeated and conflicting IDs, grouping, action history, notification retry, smoke, independent rules, stale edits, inactivity, burst and late replay. |
| Contract suite | 339 test events and 16 incidents traversed at page size 7 with distinct IDs. Invalid cursor, filter, size and version checks passed. |
| Chrome against frontend production preview | Passed older/newer navigation and incident actions across two isolated browser contexts. One went offline, blocked actions, then recovered the other operator's update. |
| Mobile layout | All six screens fit a 390 px viewport in the tested states. This is a width check, not a complete accessibility audit. |
| Previous milestone | Restart test confirmed processing after acceptance with the worker disabled. Not a forced mid-transaction crash. |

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
