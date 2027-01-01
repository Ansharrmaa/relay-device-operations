# Implementation notes from milestone 2

For the current release, see the [submission guide](08-Submission.md) and [Docker instructions](10-Docker.md).

## Follow a reading
1. React in frontend/src.tsx shows the dashboard on port 5173. The browser sends /api/v1 requests through the proxy in vite.config.ts. The backend can be replaced independently.
2. The Java simulator is another client. It saves each reading in .simulator before transmitting. It removes a file only after confirmation and moves permanent rejections to .bad files.
3. Api.java checks the message. A unique event ID protects against duplicates. A 202 receipt means the reading is in MySQL. Detection can finish later.
4. Worker.java picks up pending readings. It locks the device before the sample, so intake and processing use the same order. All database effects commit together. A crash before commit leaves pending work available again.
5. A rule version records what the operator wanted at receipt time. The processor checks thresholds and smoke. A separate timer checks silence every five seconds. A fresh heartbeat or a recent non-replay reading updates contact.
6. The device and rule combination selects one active incident. Two high temperatures add two evidence links. A distinct smoke rule can open a separate issue for that machine.
7. A notification row goes to a local demo inbox. The dashboard learns about changed records through SSE, reloads the authoritative snapshot and refreshes every five seconds as a fallback.
8. Acknowledge and resolve record the operator action and check the incident revision. Resolving releases the active slot without deleting the case.

## Development checklist and evidence
- T01–02. Backed up the original demo schema and restored on an isolated MySQL instance. Original regression checks passed. Imported three devices, eight original samples, one resolved case and two evidence links on the main instance. Original tables remain in place.
- T03–06. Temperature intake, rejection, replay, background processing and heartbeat route implemented. Manually observed the Java simulator retain two disconnected samples and drain them after reconnection. Automatic normal measurements serve as contact while running.
- T07–11. Threshold, named event and inactivity rules are available. Tested the 80°C boundary, duplicate conflict, separate active cases, stale rule edits, repeated silence, evidence, stale actions, resolution and paused inbox recovery.
- T12–15. The frontend builds to its own dist directory. Chrome checks covered six screens at a 390 px viewport, two-window recovery, HTTP polling and stream reconnection. A full accessibility audit remains outstanding.
- T16–17. Readiness and liveness probes, decision trace and queue status implemented. Corrected a lock-order deadlock seen during a duplicate retry. The isolated workflow passed after correction including 100 burst requests, 10 duplicates, zero pending and failed work at the end and a late reading. Packaged JAR accepted a pending sample with worker disabled and completed it after restart. A crash during a transaction and a database outage were not injected.
- T18. The frontend and backend have separate source folders, Dockerfiles and setup instructions. Native builds ran on Windows with Java 24 targeting release 21, MySQL 8.0.46 and Node 22.19. Local Docker Compose checks used MySQL 8.4 on Ubuntu under WSL 2. A client-hosted deployment remains outside the prototype.

## Differences from the design documents
- Versioned API only. Previous demo clients must use the updated simulator and frontend. The original four tables remain as historical sources. New tables use fleet, samples, cases_log and links for devices, events, incidents and evidence. Operations.java imports once. Use one instance for schema setup.
- The backend uses Spring JDBC and SQL initialization (`schema.sql` plus idempotent index checks in `Operations.java`) instead of JPA and Flyway. Processing uses short MySQL transaction locks (`fleet` → `samples`) instead of explicit leases. One worker instance is intended. Times in responses are epoch milliseconds. Rule edits submit full settings and `expectedVersion`. The API enforces a 16 KB limit on `POST /api/v1/events` (64 KB on other write routes) and returns a standardized `{code, message, traceId, fields}` error envelope via `InputChecks.java`.
- Cursor pagination (`/api/v1/history/events`, `/api/v1/history/incidents`), historical rule lookup (`/api/v1/rules/{id}?version=`), and per-notification transactions are implemented. Failed notifications remain visible after three retries. Delivery is a local database inbox (`demo_inbox`), not email or SMS. See `docs/08-Submission.md` for the latest implementation and verification summary.
- The project is an unauthenticated local prototype with a fixed operator and three registered devices. Before any external exposure, implement device identity and operator access controls, disable demo functions, protect diagnostics, configure TLS, manage secrets, limit inputs, test restore and measure capacity. Do not publish the current demo to an open network.
