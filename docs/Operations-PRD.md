# Real Time Device Operations Platform

Product requirements and engineering guide • Version 1.1 • Java and MySQL • Proposed prototype for the Appscrip Forward Deployed Engineer assignment

A company needs one place to see which devices are reporting, spot problems and track who is handling them. The central platform receives readings, checks operator rules and tracks incidents until someone resolves them. A separate simulator stands in for the hardware.

**Start with one device.** Make it send a reading, restart the server and prove the reading is still visible. Then make a second reading trigger a real incident. This proves the most important data path before you spend time on charts or styling.

## 01  Product scope and users

The assignment sets the outcomes and suggests 8–12 hours. The stack, example numbers, screen layouts and precise behavior below are recommended design decisions. The schedule assumes familiarity with the tools. No implementation or test results are claimed here.

| Person | What they need to accomplish |
| --- | --- |
| Operator | Monitor several sites, configure rules, inspect the evidence, acknowledge work and close incidents. |
| Technician | Investigate and repair the physical equipment. The operator can record the outcome. A separate technician app is outside scope. |
| Engineer or evaluator | Start the system locally, simulate problems, trace decisions, run tests and assess recovery. |

### A complete example

A Delhi machine reports 75°C. The operator creates a rule for temperatures above 80°C. At 95°C the system opens INC-001 and shows an alert. Another reading of 96°C adds evidence to INC-001. The operator acknowledges it, contacts a technician and sees the next reading return to 72°C. After confirming the repair, the operator resolves INC-001. The history remains searchable by device.

**Acknowledged** means someone has seen the issue and is handling it. **Resolved** means the operator considers the work complete. A normal reading alone does not close an incident in this design.

### Scope boundaries

- Required outcome — working frontend, backend, simulator, configurable detection, incident handling, live updates, failure handling, diagnostics, tests and submission documents.
- Prototype choices — one company, seeded devices across multiple sites, one named demo operator, local notification receiver and manual resolution. No physical hardware, firmware or machine control.
- Before real client use — agree on device identities, reporting intervals, alert recipients, late data policy, access controls, storage duration and service targets. A local demonstration does not establish production readiness.
- Optional later — roles, maintenance windows, escalation, charts, CSV export, site maps and real email or SMS delivery. Add these only after the required demonstration passes.

## 02  Functional requirements and acceptance criteria

Each row describes an observable result. The IDs connect the product requirements to the tests and submission checklist.

| ID | Required behavior | How to accept it |
| --- | --- | --- |
| F01 | Show registered devices across locations. | Seed Delhi, Mumbai and Pune. Show ID, name, site, connectivity, last contact, latest value and active issue count. Show Never seen before first contact. |
| F02 | Simulate continuous device activity. | Run at least three virtual devices. Change readings and send a named event on demand without editing source files. |
| F03 | Disconnect, buffer and replay. | Disconnect one device while others run. It keeps sampling locally. Reconnect and verify the original IDs and capture times arrive. |
| F04 | Accept valid events and reject malformed ones. | Validate identity, timestamp, type and type-specific payload. Return a useful error for bad input. The next valid event still works. |
| F05 | Handle repeated, late and burst deliveries. | Repeated IDs have one effect, older readings stay in history and a burst drains without losing accepted events. |
| F06 | Let operators define rules. | Create, list, edit, enable and disable threshold, inactivity and named-event rules. Show validation errors and persist changes after refresh. |
| F07 | Detect incidents and group evidence. | Matching events create one active incident per device and rule. Repeated matches update count and evidence even after acknowledgement. |
| F08 | Track work through resolution. | Display rule, device, site, evidence, state and timestamps. Record operator actions. A subsequent fresh violation can open a new incident. |
| F09 | Notify the responsible operator. | Show a live alert and send one logical opening notification to the configured demo recipient. Display pending, delivered or failed status. |
| F10 | Provide a live dashboard. | New events, device states, alerts and operator actions appear without refresh. Show recent activity and operational totals. |
| F11 | Recover the browser connection. | Retain visible data with a stale warning. Reconnect automatically, retrieve missed changes and reconcile totals without duplicate rows. |
| F12 | Recover work after failures. | Demonstrate restart after acceptance, interrupted processing and unavailable notifications. Show retries and visible failures. |
| F13 | Explain system behavior. | Trace an event to its rule decision and incident or reason for no incident. Show health, errors and pending work. |

## 03  Screens and operator actions

A single React application with four main views is sufficient. Keep the simulator separate so it can continue working when the browser closes.

### Overview

- Header — show connection state and last successful sync time. Show a warning when disconnected and disable mutations until synchronization completes.
- Summary — registered, online, offline, never seen, open incidents, acknowledged incidents and events received in the last five minutes. Count unique accepted events by server receipt time.
- Device table — filter by site and connectivity. Keep connectivity separate from severity. An online machine can still be overheating.
- Activity feed — newest receipts first. Show capture time alongside arrival time on delayed events. Keep the latest 50 visible and offer older history separately.
- Active incidents — order by most recent activity. Use labels as well as color. Link each item to its evidence.

### Device details

Show the last reading per measurement type, last contact, recent readings ordered by capture time and related incidents. Show a clear empty state for devices that have never reported. Explain whether a reading came from replay.

### Rules

Ask for name, scope (one device or all compatible devices), rule type, condition, enabled state and recipient. Threshold rules need a numeric field, unit, comparison and limit. Inactivity needs a positive duration. Named-event rules need an exact event type. Show a plain-language preview before saving.

### Incident details

Show the rule version and condition at detection, triggering reading, later matches, count, timestamps, delivery status and action history. For inactivity, show the last contact and elapsed time. Offer Acknowledge for open incidents and Resolve for acknowledged incidents. Include an optional resolution note. Refresh after a conflicting update.

## 04  Communication and event contract

**HTTP** carries requests and responses. A device sends one JSON message per request. **SSE** pushes changes to the browser. The database is the source of truth when a live update is missed.

```
POST /api/events
Content-Type: application/json

{
  "eventId": "EVT-1001",
  "deviceId": "DEV-001",
  "timestamp": "2026-12-01T10:30:00Z",
  "eventType": "temperature",
  "payload": { "value": 95, "unit": "C" }
}
```

The timestamp is the device capture time. The server also records receivedAt and processedAt. Use UTC internally. Generate a new unique event ID for each sample and reuse it for retries. Use current timestamps during the demo.

| Input | Proposed validation and response |
| --- | --- |
| New valid reading | Require a known device, nonempty ID, supported type, valid UTC time and matching payload. Commit the event as pending before returning 202 Accepted. |
| Identical retry | Return 200 with the existing ID and duplicate flag. Never enqueue a second job. |
| Reused ID with different data | Return 409 and log a conflict. Compare normalized content, including capture time. |
| Invalid input | Return 400 for invalid JSON, 422 for invalid fields, 404 for an unknown device and 413 above the chosen 16 KB limit. |
| Server overloaded or unavailable | Return 429 or 503 when possible. Keep the sample locally and retry with increasing delays. A timeout may hide a successful commit, so reuse the ID. |

Support temperature in °C as a finite number, battery as a percentage from 0 to 100 and smoke_detected with a boolean detected field. Reject incompatible units. Flag timestamps over one minute in the future as invalid for this demo. Document clock assumptions.

### Simulator controls

- Start three devices sending every five seconds. Offer commands for normal, high, smoke, disconnect, reconnect, duplicate, invalid and burst.
- Keep unsent samples in a local file or SQLite table before transmission. Delete only after acceptance or confirmed duplicate. Quarantine permanent errors so one malformed event cannot block replay.
- During a simulated outage stop all network contact for that device. On reconnect send a fresh heartbeat first, then replay saved samples with limited concurrency. Log generated, buffered, confirmed and rejected counts.
- Send a heartbeat every five seconds while connected. A heartbeat confirms connectivity and does not count as a measurement. A device can be online while a sensor has stopped sending measurements.

## 05  Rules and incident behavior

### Decisions the assignment leaves open

These defaults make the demo predictable. Confirm them with a client before release.

| Situation | Proposed decision |
| --- | --- |
| Temperature threshold | Compare matching numeric payloads using the selected operator. For greater than 80, exactly 80 is normal. Support greater than and less than initially. |
| Named event | Match the exact type, for example smoke_detected with detected true. Unrelated events cannot trigger it. |
| Inactivity | Check every five seconds. A 30 second rule triggers at or after 30 seconds without fresh contact, within one scan under normal load. Skip never-seen devices. |
| Device status | Use 30 seconds since last fresh contact for the demo badge. Each inactivity rule has its own duration. Label both to explain differences. |
| Late readings | Store every valid unique event. Keep the newest capture time per device and type. Break equal times by ID. Older samples remain available as history. |
| Replayed hazards | For this prototype, readings older than 60 seconds at receipt or older than the current latest sample for the same type are history only. Record the reason. This can miss past hazards. Confirm whether retrospective alerts are needed. |
| Contact time | Update from a heartbeat or a new live sample captured within 10 seconds of receipt. Duplicates and historical replay cannot make a disconnected device appear online. |
| Rule changes | Version rules. Evaluate an event against the enabled configuration at acceptance. Do not scan old history on edits. Disabling stops future matches and leaves existing incidents available for manual closure. |
| Reopening | A fresh match accepted after resolution opens a new incident. A delayed job accepted before closure must not reopen it. For inactivity, require fresh contact before another outage can alert. |

### How to avoid duplicates

An event is one observation. An incident groups related observations. A notification tells someone about the incident. Each needs its own protection against duplicates.

- Enforce a unique event ID in the database, even when two requests arrive at the same moment.
- Allow only one open or acknowledged incident per device and rule using an active_incident table with primary key (device_id, rule_id) and a unique incident_id. Lock the device row before checking this table. Create or reuse the incident and attach evidence in one transaction. Resolution takes the same lock and removes the active link while preserving history.
- Make each incident and event link unique. Increase the matching count only when a new link is inserted.
- Use a unique notification key for incident, action and recipient. A delivery retry reuses the key. External delivery can still repeat if the receiver ignores the key.
- Record who acknowledged and resolved the incident, when, and any note. Use conditional updates so simultaneous clicks cannot overwrite completed work.

## 06  Architecture and engineering choices

Use one Java 21 Spring Boot application with API and worker profiles. Run both profiles together for development or separately for restart tests. Build the simulator as a separate Java program using HttpClient and a scheduled executor. A worker is a background process that checks unfinished work. A queue is the list of tasks waiting for it.

```
Simulated devices + local buffer
        |  HTTP events and heartbeats
        v
Spring API  <------ HTTP queries and actions ------ React dashboard
        |                                                ^
        v                                                |
MySQL      <---- worker and inactivity scanner           |
        |           |                                    |
        |           +-- notification jobs --> demo inbox |
        +-- committed changes --> API / SSE -------------+
```

For a simple two-process build, let the API poll committed change records every second and broadcast updates. Emit only after commit. On connection or reconnection subscribe first, fetch a fresh snapshot and reconcile updates by ID and revision. A full refresh of the current views handles gaps. Retain a bounded feed in the browser.

| Decision | Reason and alternative |
| --- | --- |
| React, Vite and TypeScript | Use React with Tailwind CSS. Keep TypeScript in the browser project. Document JSON fields and UTC timestamps so the frontend and Java API agree. |
| Java 21, Maven and Spring Boot | Spring MVC handles HTTP. Jackson maps JSON to Java records. Jakarta Bean Validation checks fields. Use Spring Boot Actuator for health and Micrometer for metrics. |
| MySQL 8.4 with InnoDB | Use Spring Data JPA and Hibernate for persistence, Flyway for schema migrations and MySQL Connector/J for connectivity. Use transactional services and unique keys for consistency. |
| MySQL pending work | Use Spring scheduling to poll pending records. Claim work in a short transaction with SELECT FOR UPDATE SKIP LOCKED and a lease. Start with a single event worker. A dedicated broker can be added later. |
| SSE | Expose GET /api/stream with Spring MVC SseEmitter. React uses EventSource for one-way updates and HTTP for actions. Reload the current snapshot on reconnect. |
| JUnit 5, MockMvc and Testcontainers | Test rule logic with JUnit, HTTP behavior with MockMvc and concurrency against MySQL in Testcontainers. Use Vitest for React and Docker Compose for local MySQL. |

### Data model

| Record | Essential fields and relationships |
| --- | --- |
| Device | ID, name, site, registered time, last fresh contact, last measurement. Derive connectivity from contact age. |
| Event | Unique ID, device, type, payload, captured, received, processing status, attempts, lease expiry, next attempt and error. Index device plus capture time and pending jobs by due time. |
| Latest reading | One row per device and measurement type, pointing to the newest event. Update only when the ordering key advances. |
| Rule version | Rule ID, version, scope, type, condition, unit, duration, recipient, enabled flag and effective interval. |
| Decision | Event or scan ID, rule version, outcome, reason, time and incident ID if matched. |
| Incident | ID, device, rule, opening version, state, first and latest match, count, acknowledged and resolved times. |
| Evidence and actions | Incident to event links, inactivity evidence and an append-only timeline of operator actions. |
| Notification and changes | Delivery key, recipient, status, attempts, retry time and error. Store dashboard changes with entity ID and revision. |

### API and live messages

| Interface | Purpose |
| --- | --- |
| POST /api/events | Accept one event and return its ID and acceptance status. |
| POST /api/devices/:id/heartbeat | Record fresh device contact. |
| GET /api/devices and GET /api/devices/:id | List connectivity and inspect a device. |
| GET /api/events | Filter by device, type and time. Page through results with a cursor and a bounded limit. |
| GET and POST /api/rules | List and create rules. |
| PATCH /api/rules/:id | Edit or disable by saving a new version. |
| GET /api/incidents and GET /api/incidents/:id | Filter by status or device and retrieve evidence and actions. |
| POST /api/incidents/:id/acknowledge or /resolve | Apply the named transition. Return 409 for an invalid transition and include current state. |
| GET /api/overview | Return current totals, recent activity and server time. |
| GET /actuator/health/liveness and /actuator/health/readiness | Enable probes and include the database in the readiness group. Report worker heartbeat separately. |
| SSE | Publish event.received, device.updated, incident.updated and notification.updated with IDs and revisions. |

## 07  Reliability and operational visibility

**Guarantee to aim for** — once acceptance is confirmed, an event survives an application restart while the database remains intact. Work may run more than once. Database constraints and transactions keep the visible effects consistent. This does not promise protection from database destruction or exactly-once external delivery.

### Processing sequence

1. Validate and insert the event with pending status in one transaction. Confirm only after commit.
2. Claim a small batch of due jobs with a time-limited lease. Start with one worker, processing in receipt order. Serialize updates for the same device when adding workers.
3. In one transaction check lease ownership, compare timestamps, evaluate rules, write decisions and evidence, enqueue notifications and live changes, and mark processing complete.
4. On a crash, reclaim expired leases. Retry transient failures after 1, 5 and 30 seconds. After three retries mark failed, retain the error and provide a documented manual retry command.
5. Process notification jobs independently. Let the demo receiver reject requests on demand. A failed notification must never roll back an incident.
6. Limit batch size and simulator concurrency. Track queue depth and oldest pending age. When overloaded, slow new senders while preserving accepted records.

### How to investigate a missing alert

Search by event ID. Check acceptance, capture and receipt times, pending status, rule version, comparison result and incident link. An existing incident may already hold the match. If the incident exists, inspect notification attempts and browser connection separately.

```
event=E42 device=D2 rule=R1 version=3 outcome=no_match value=80 limit=80
event=E43 device=D2 rule=R1 version=3 outcome=opened incident=I7
event=E44 device=D2 rule=R1 version=3 outcome=grouped incident=I7
incident=I7 delivery=N8 attempt=1 outcome=retry reason=receiver_down
```

Log errors with timestamps and correlation IDs. Track accepted, rejected, duplicate and failed counts, processing delay, pending age, worker heartbeat and failed deliveries. Expose degraded worker status separately so ingestion can continue safely during a short worker outage. Avoid recording credentials or full sensitive payloads.

### Suggested local performance checks

Measure on the machine used for evaluation. With three devices reporting every five seconds, aim for 95% of successful live updates to appear within two seconds of receipt. Try 100 unique buffered events plus 10 duplicate deliveries. Expect 100 stored events, zero duplicate effects and a backlog that returns to zero. Record actual timing and machine details. These are proposed tests, not measured capacity.

## 08  Step by step delivery plan

The following 12-hour allocation is a planning estimate for an experienced developer. If learning the stack, treat each row as a separate study session. Finish the exit check before adding polish.

| Stage and time | What to build in order | Exit check |
| --- | --- | --- |
| 1 • 30 min | Write the demo story, choose units and timeouts, sketch screens and define sample JSON. Create a repository and README. | Explain what a 95°C event should do, including a retry. |
| 2 • 60 min | Create frontend, backend, simulator, tests and docs folders. Start MySQL. Add migrations, seed three devices and expose health routes. | Restart the API and list the same three devices. |
| 3 • 75 min | Implement POST and GET events. Validate inputs and add the unique constraint. Build one simulator loop and a plain readings table. | Send one event twice. Refresh and find one stored row. |
| 4 • 90 min | Add pending processing, one threshold rule, the incident table and evidence. Wire rule creation and state changes through the API. | 75, 95 and 96 produce one incident with two matches. Acknowledge and resolve it. |
| 5 • 60 min | Add named-event and inactivity checks, heartbeat, contact times, offline buffering and replay. | One disconnected device raises one outage while others keep reporting. |
| 6 • 105 min | Build overview, device details, rule editor and incident workflow. Add SSE, stale banner and reconnect refresh. | Two browser windows agree after an action and after one reconnects. |
| 7 • 90 min | Add delivery jobs, demo inbox, retry limits, interrupted-job recovery, logging and error visibility. | Stop a worker after acceptance. Restart and verify one visible result. |
| 8 • 90 min | Automate critical checks below. Exercise duplicate races, replay, burst and notification failure. Fix defects before adding features. | Save test output and list anything still untested. |
| 9 • 60 min | Finish architecture notes, diagram, deployment plan, setup commands and limitations. Start from a clean environment and rehearse the demo. | Another engineer can follow the README without private configuration. |

### First coding session

1. Create one sample device DEV-001 in Delhi and a temperature rule above 80°C. Use a seed script so the demo is repeatable.
2. Send a 75°C reading manually. Read it back through the API. Restart and read it again.
3. Send 95°C under a new ID. Check the stored incident. Send the exact same request and confirm the evidence count stays at one.
4. Send 96°C with a different ID. Confirm two evidence rows and one active incident. Only then generalize to more sensors and build the complete UI.

### Suggested repository and command contract

These are target scripts to implement and document. They are not runnable until the project exists.

```
frontend/       React screens, live client and reconnect logic
backend/        API, migrations, rule logic, worker and notification adapter
simulator/      Java CLI, device loop, local buffer and fault controls
tests/          unit, integration and end-to-end checks
docs/           diagram, design decisions, deployment and demo evidence
.env.example    safe configuration names and local defaults
compose.yaml    local database and optional supporting services
README.md       prerequisites, setup, commands and limitations

# PowerShell from repository root. Use separate terminals for running services.
docker compose up -d db
.\mvnw.cmd clean verify
.\mvnw.cmd -pl backend spring-boot:run "-Dspring-boot.run.profiles=local,api,worker"

# Frontend terminal
npm --prefix frontend ci
npm --prefix frontend run dev

# Simulator terminal
java -jar simulator/target/simulator.jar
```

Create a Maven parent project with backend and simulator modules and commit the Maven wrapper. Package the simulator as an executable JAR named simulator.jar. Use Flyway on startup and seed demo devices only in the local profile. Include a Java demo notification receiver with a failure switch. Commit the frontend package lock. Node.js is needed only for frontend tooling. Document which terminals remain open, local URLs, how to copy the example configuration, required runtime versions and how to stop services. Keep destructive resets separate from normal startup.

## 09  Verification matrix

Use controlled timestamps for automated tests. Record actual results beside these expectations in the project repository. Run tests against an isolated database.

| Test and coverage | Action | Expected outcome |
| --- | --- | --- |
| T01 • F01 F02 F10 | Start three devices and watch two browser sessions. | Correct sites and live readings appear. Online plus offline plus never seen equals registered. |
| T02 • F04 | Send missing IDs, unknown device, string temperature and broken JSON, then valid data. | Clear errors, no invalid rows and next valid request accepted. |
| T03 • F05 F07 | Submit the same 95°C event concurrently ten times. Repeat its ID with a changed value. | One event, one matching link and one opening notification job. Changed content returns conflict. |
| T04 • F06 F07 | Configure above 80. Send 79, 80, 81, 82. Disable and send 90. | One incident, two matches. Disabled rule adds no evidence. |
| T05 • F06 | Configure smoke detection on D1. Send smoke on D2, then D1. | Only D1 triggers. Decision log explains scope. |
| T06 • F03 F06 | Disconnect D1 for 40 seconds with a 30 second inactivity rule. Reconnect and disconnect again. | One opening per outage if the previous incident was resolved. Saved samples return with original IDs. |
| T07 • F05 | Deliver 10:02, 10:00, 10:01 in that order. | History contains all three. Latest stays 10:02. Late decisions explain suppression. |
| T08 • F07 F08 | Acknowledge, send another violation, resolve and send a fresh violation. | First incident keeps its evidence and action history. Only the post-resolution violation creates a second incident. |
| T09 • F08 | Two operators act on the same state concurrently. | One valid transition. Stale action gets current state without overwriting history. |
| T10 • F11 | Disconnect browser only. Generate an incident and restore the connection. | Last known data stays labeled stale, then the new incident appears once and counts agree. |
| T11 • F12 | Stop worker before processing and again after claiming a job. Restart and wait for lease expiry. | Accepted events complete with no duplicate incident or missing evidence. |
| T12 • F09 F12 | Force receiver failure, inspect pending delivery, restore it and retry. | Incident remains actionable throughout. Delivery eventually succeeds or terminal failure is visible. |
| T13 • F05 F13 | Run the burst test and inspect queue depth and event IDs. | All confirmed unique IDs are present. Queue drains and latency is recorded. |
| T14 • F13 | Stop database, check readiness, restore it and retry buffered data. | Readiness reflects failure. No false success response. Recovery processes the retained samples. |

Automate rule boundaries and timeouts as unit tests. Use database integration tests for uniqueness, transitions and recovery. Record browser and simulator checks as repeatable manual steps when full automation exceeds the time budget.

## 10  From prototype to client deployment

### Deployment sequence

1. Package the frontend, API and worker. Use a staging environment with a separate managed MySQL database. Replace the demo inbox with a client-approved delivery integration.
2. Before external access, add operator sign-in, server-side site permissions and individual device authentication. Use encrypted connections, managed secrets and rate limits. Keep simulation controls out of production.
3. Agree on data retention and backups. Test restoring a backup. Run migrations in staging and verify old and new application versions can coexist during rollout.
4. Pilot one location. Compare device counts, readings and alert delivery with the client. Define who responds when the platform itself stops reporting.
5. Deploy gradually. Watch error rates, ingestion latency, oldest pending work, worker health, notification failures and disconnected device counts. Roll back the application if checks regress. Plan database recovery separately.
6. Measure bottlenecks before scaling. Add workers with per-device ordering, index common history queries and archive old data. Multiple live API instances need shared broadcasts. Evaluate a dedicated broker when database-backed jobs compete with ingestion.

### Questions for the client

- How many sites, devices, readings per second and hours of offline data must be supported?
- Which readings are safety-critical? Should a historical violation raise a separate retrospective alert?
- Who receives each alert, when should it escalate and how do maintenance periods affect detection?
- Can staff resolve an ongoing violation? How much event history must be retained? How much downtime or data loss is acceptable?

## 11  Demonstration and final handoff

### Five minute interview walkthrough

1. Show three devices and send a normal reading. Explain capture time and receipt time.
2. Create an above 80°C rule. Send 95°C, retry the same ID, then send a new 96°C reading. Show one incident with two matching events.
3. Acknowledge the incident, describe physical repair, send 72°C and resolve with a note. Show the timeline.
4. Disconnect a simulator for 40 seconds. While it buffers readings, show worker health and rule decisions. Reconnect and demonstrate replay without rolling back the latest reading.
5. Disable the notification receiver, trigger another incident and restore the receiver. Show retry status. Finish with the architecture diagram, test evidence and known limitations.

### Six submission checks

- Working application and source — include the frontend, API, worker, simulator, migrations, seed data and supporting services. Exclude secrets.
- Architecture diagram — update the diagram in this guide to match the actual code, including storage, retries and live delivery.
- Architecture notes — explain protocol, identity, timestamps, duplicate handling, reconnection, guarantees, alternatives and limitations. Mention deviations from this PRD.
- Tests — include runnable tests, manual failure steps, observed results and any known failures.
- Run instructions — verify from a fresh checkout with no existing database. Include sample data, commands, ports and troubleshooting.
- Deployment notes — describe hosting, access, monitoring, backups, scale, migration and rollback for a real client.

**Definition of done** — a reviewer can start the application locally, configure a rule, reproduce a failure, follow the incident through resolution and explain the result from stored evidence. Mark unimplemented guarantees explicitly. The PRD is a plan and does not replace the working submission.

## 12  Glossary

| Term | Plain meaning |
| --- | --- |
| Ingestion | Receiving and recording a message from a device. |
| Payload | The part of the message containing the actual reading. |
| API | The agreed way for programs to request data or actions from each other. |
| Threshold | A limit used to evaluate a measurement. |
| Idempotency | Repeating the same operation has no unwanted extra effect. |
| Buffer and replay | Save unsent readings locally and send them when contact returns. |
| Transaction | A group of database changes that all succeed together or all roll back. |
| Lease | A temporary claim on a job so another worker can recover it if the first one stops. |
| Concurrency | Multiple operations happening at overlapping times, such as two requests for the same event. |
| Observability | Using logs, measurements and stored decisions to understand system behavior. |
