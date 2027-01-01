# Real Time Device Operations Platform
> **Design baseline note:** This planning document describes the initial target architecture. For the actual implemented stack and behavior, see [README.md](../README.md) and [08-Submission.md](08-Submission.md).

## Low level design • LLD 1.0
Companion to the HLD and Operations PRD 1.1 • Design only

The HLD shows how the platform fits together. This document explains how each part makes decisions. Read sections 1–3 for structure, 4–8 for behavior, 9–10 for screens and communication, and 11–12 for review. D1 is the Delhi machine. R1 means above 80°C. E2 is its first 95°C reading. I7 is the resulting incident.

## 1 • Module and responsibility diagram

    Figure L1   Who asks whom to do work

    Device requests ─▶ Intake controller ─▶ Event service ─▶ Device service
                                                │
                                           Pending event
                                                ▼
    Worker timer ─────▶ Event processor ──▶ Rule evaluator
                                                │ match
    Scanner timer ────▶ Inactivity check ────────┤
                                                ▼
    Operator actions ─▶ Incident controller ▶ Incident service
                                                │
                                  ┌─────────────┴────────────┐
                                  ▼                          ▼
                            Delivery job                Change record
                                  ▼                          ▼
                              Demo inbox                 Live stream

    Browser queries ─▶ Query controller ─▶ Read service ─▶ Saved records

A controller speaks HTTP. A service makes decisions. A repository reads or saves data. A DTO is a small bundle of fields allowed to cross the API boundary. For instance, an acknowledgement request can carry an expected version and a note. The server owns the action time and actor identity.

| Logical component | Information received | Responsibility and result |
|---|---|---|
| Device service | Registered ID, contact time | Maintain contact and latest reading separately. Calculate the connectivity badge. |
| Intake service | Device message | Check fields, identity and uniqueness. Save one pending event and return a receipt. |
| Rule administration | Operator settings | Validate scope, unit and condition. Save an immutable version and effective period. |
| Event processor | Claimed event | Choose eligible readings, select rule versions and save each outcome. |
| Rule evaluator | Reading and one condition | Return match or no match with a reason. It does not send messages. |
| Inactivity scanner | Current time and last fresh contact | Detect one continuous period of silence. |
| Incident service | Matching evidence or operator action | Create, group, acknowledge or resolve under a transaction. |
| Delivery worker | Saved delivery request | Send, retry or record terminal failure. |
| Read service and live publisher | Filters and committed changes | Return snapshots and push updates to connected screens. |
| Simulator | Device settings and fault controls | Sample, retain, retry and replay without changing original identities. |

### Proposed project organization
This is a map of future responsibilities. No project files or classes have been created.

    Figure L2   Folder map

    Operations platform
    ├── Backend • Java and Spring Boot
    │   ├── Device, event, rule and incident modules
    │   │   └── Each owns its controller, DTOs, service, entities and repository
    │   ├── Worker, notification and live update modules
    │   ├── Configuration, validation and common error handling
    │   ├── Database migration resources
    │   └── Unit and integration tests
    ├── Simulator • Java
    │   └── Sampling, local buffer, transport and fault controls
    ├── Frontend • React
    │   └── Screens, components, API client, live connection and types
    ├── End to end tests
    └── Documentation • design, setup, deployment and demo evidence

## 2 • Entity relationship diagram
An entity is something we remember. A row is one instance. A primary key (PK) uniquely identifies it. A foreign key (FK) points to a related row. Read 1 → many as one parent with zero or more children. A unique pair can occur only once.

    Figure L3   Core relationships

    Device 1 ──▶ many Events ──▶ many Decisions per event
    Device 1 ──▶ many Latest readings ──▶ one Event per device and type
    Rule   1 ──▶ many Rule versions ──▶ many Decisions per version

    Device 1 ──▶ many Incidents ◀── 1 Rule
                         │
                         ├──▶ zero or one Active incident link
                         ├──▶ many Evidence links ──▶ one Decision each
                         ├──▶ many Operator actions
                         └──▶ many Notifications

    Device 1 ──▶ many Outage markers ◀── 1 Rule

    Any committed screen change ──▶ Change log ──▶ Live publisher

An event can satisfy multiple rules. One incident can contain many events. The evidence link tells us exactly which decision connected an event to an incident. Silence has no triggering event, so its decision stores the last contact and scan time instead.

## 3 • MySQL data dictionary
Suggested logical tables for the full design. For the first milestone only devices and events are needed. Use InnoDB. Keep times in UTC with fractional seconds. Present local time with a zone label. Use text for public IDs, integer counters, decimals for comparable readings, JSON for original payloads and controlled labels for states.

| Table | Keys and important fields | Why it exists |
|---|---|---|
| Devices | Device ID PK, name, site, registered time, last fresh contact, last measurement time, revision | A device exists before it reports. A missing contact means Never seen. |
| Events | Event ID PK, device FK, type, payload, capture time, receipt time, replay flag, processing status, attempts, next attempt, lease owner and expiry, error, processed time | Permanent incoming record. Pending rows double as the event queue. |
| Latest readings | Device FK plus measurement type as PK, event FK, capture time | Find latest temperature without losing the latest battery reading. |
| Rules | Rule ID PK, current version number, created time | Stable identity across edits. |
| Rule versions | Rule ID FK plus version as PK, name, enabled, target device FK or all, type, field, operator, limit, unit, duration, named event, recipient, effective start and end | Reconstruct the instruction applicable at receipt. End time is exclusive. |
| Decisions | Decision ID PK, event FK when available, device FK, rule version FK, scan or event identity, outcome, reason, evaluated time, observed value or last contact | Explain matching, grouping and suppression. For an event with no eligible rule, store a summary reason with no version. |
| Incidents | Incident ID PK, device FK, rule FK, opening version, state, opened time, latest match time, match count, acknowledged time, resolved time, revision | Keep the issue even after it closes. |
| Active incidents | Device FK plus rule FK as PK, unique incident FK | Reserve one active slot for each device and rule. Release the slot on resolution. |
| Evidence | Incident FK plus decision FK as PK, unique decision FK | Connect a decision once. Use the decision to reach its event or silence evidence. |
| Actions | Action ID PK, incident FK, actor, previous and next state, time, note | Audit who handled the issue. |
| Outage markers | Device FK plus rule FK as PK, last contact used, alerted time | Prevent repeated alerts during the same silence even after manual resolution. |
| Notifications | Delivery ID PK, incident FK, action, recipient, status, attempts, next attempt, lease, last error, delivered time | Unique incident, action and recipient combination. Retry independently. |
| Change log | Change ID PK, entity kind, entity ID, revision, change type, committed change details, publication state | Prepare browser updates in the same transaction as business changes. |

**How to picture the rows.** After E2 and E3, D1 has two abnormal event rows. Latest temperature points to E3. Two matching decisions lead to two evidence links for I7. One active link connects D1 and R1 to I7. N1 is the only opening delivery. Resolving removes the active link while preserving the other records.

### Index and relationship decisions
- Index events by device, capture time and ID for stable history. Also index receipt time for the live feed. Use a due-work index on processing state and next attempt for events and notifications.
- Index incidents by state and latest match time, and by device, rule and resolution time. Index devices by last contact for scans. Each index speeds some reads but adds write cost.
- Enforce one evaluation per event and rule version. Give inactivity matches a stable identity using device, rule and last contact. Reuse this identity when retrying.
- Restrict deletion of reference rows with history. Disable a rule instead of erasing its past. Store site and demo operator as text for the prototype. Separate site, user and access tables become useful for multiple organizations.

## 4 • Ingestion flowchart

    Figure L4   One incoming sample

    Receive message
         │
         ├── Unsupported or malformed? ── yes ─▶ Reject with field and reason
         ▼
    Known device?
         ├── no ─▶ Reject unknown identity
         ▼
    Check unique event ID
         ├── Same ID, same content ─▶ Confirm existing event
         ├── Same ID, changed content ─▶ Conflict and investigation
         ▼
    Save pending event, contact if eligible, and change record
         ├── Commit fails ─▶ No success receipt. Device keeps the sample.
         ▼
    Confirm storage ─▶ Worker can process it later

### Field contract for E2
| Field | Example | Validation and ownership |
|---|---|---|
| Event ID | E2 | Simulator supplies a globally unique stable ID. Short names here are illustrative. |
| Device ID | D1 | Must refer to a registered source. |
| Capture time | 10:00:05 UTC on the demo date | Send full UTC date and time. Reject a clock over one minute ahead. |
| Event type | Temperature | Support temperature, battery and smoke detection. |
| Payload | 95 degrees Celsius | Require a finite value and supported unit. Battery must be 0–100 percent. Smoke requires a true or false indicator. |
| Replay indicator | No | Transport information, separate from the original reading. Exclude it from duplicate content comparison. |
| Received and processed times | 10:00:06 and 10:00:07 | Assigned by the server at separate stages. |

Compare the normalized device, type, timestamp and payload for duplicates. Database uniqueness handles two requests racing. The losing request rechecks the stored content. Do not refresh contact or add another job on a duplicate.

### Three clocks and two meanings of health
- Capture time answers when the sensor measured something. Receipt time answers when the platform heard about it. Processing time answers when rules ran.
- Update last contact on a live heartbeat or a new non-replay reading captured within ten seconds of receipt. Use server time for contact. Do not replay old heartbeats.
- Show Online for contact age below 30 seconds, Offline at 30 seconds or more and Never seen for no contact. A rule can have a different duration from this badge.
- A heartbeat can continue while measurements fail. Display last measurement age separately. A separate missing-measurement rule would be a future extension.

## 5 • Rule engine

    Figure L5   Evaluating a stored reading

    Pending event ─▶ Claim work ─▶ Compare with latest of same type
                                           │
                     Older or equal loser? ├──▶ Keep history, record reason
                                           ▼
                                  Advance latest reading
                                           │
                       Over 60s at receipt?├──▶ History only for alerting
                                           ▼
                                Select rules at receipt time
                                           ▼
                           For each enabled compatible rule
                                  ┌────────┴────────┐
                              No match             Match
                                  ▼                 ▼
                            Save reason       Group or open
                                  └────────┬────────┘
                                           ▼
                                 Mark event processed

A delayed sample may still be the latest known measurement. Show its capture time and age even if it is too old to alert. For equal capture times use the higher event ID in a fixed ordering. That tie-break is deterministic but cannot establish actual sensor order. A device sequence number would improve this later.

| Rule | Required choices | Positive example | Boundary or negative example |
|---|---|---|---|
| Threshold | Scope, numeric type, greater or less, limit, unit | 95°C above 80°C | 80°C does not exceed 80°C |
| Named event | Scope and event name | Smoke detected with true indicator | False indicator or unrelated type |
| Inactivity | Scope and positive duration | 30 seconds since last contact with duration 30 | 29 seconds or never seen |

1. Save each edit as a new version. A reading accepted under R1 version 1 uses that version even if the operator changes the threshold before processing. Use a consistent database time for the effective interval.
2. Evaluate all eligible rules. If two distinct rules match one event, each may have its own incident. A repeat under the same rule belongs to its active incident.
3. Record the matching version on each decision. Disabling stops newly accepted messages from matching. Existing incidents remain visible.
4. A job accepted before the latest resolution cannot create a new incident after that resolution. Compare the event receipt with the closure under the same device lock. Record a suppressed decision. Choose suppression on equal timestamps.

    Figure L6   Checking for silence every five seconds

    Seen before? ── no ─▶ Skip
         │ yes
    Duration reached? ── no ─▶ Wait
         │ yes
    Lock device and recheck latest contact
         ├── Fresh contact arrived ─▶ Stop
         ├── Already alerted for this last contact ─▶ Stop
         ▼
    Save outage marker and open or update incident together
         ▼
    Fresh contact later allows a new outage period

At 10:00:00 D1 reports. At 10:00:30 the condition becomes true. Under normal scheduling the scanner notices within five seconds. If Asha resolves while D1 stays silent, the marker prevents an immediate second alert. A new contact followed by another silence allows a new match.

## 6 • Incident lifecycle and concurrency

    Figure L7   Incident states

    First match ──▶ OPEN ── Asha accepts work ──▶ ACKNOWLEDGED
                      ↺                                ↺    │
                More evidence                    More evidence
                                                           │ repair verified
                                                           ▼
                                                        RESOLVED
                                                           │
                                     New eligible match ───┘
                                              ▼
                                      NEW incident ID

A normal reading updates the display without automatically closing the problem. An acknowledged incident is still active. Only a human can resolve it in this design. A warning should appear if the most recent value is still abnormal. The prototype allows manual closure. The next fresh violation can open a new incident.

    Figure L8   Two workers both see a violation

    Worker A with E2              MySQL              Worker B with E3
            │                  D1 unlocked                  │
            ├── lock D1 ─────▶ D1 locked ◀── request lock ──┤
            │                                               │ waits
            ├── open I7 and attach E2                       │
            ├── commit ──────▶ D1 available                 │
            │                     D1 locked ◀── acquire ────┤
            │                     I7 exists ───────────────▶│
            │                            attach E3 to I7 ◀──┤
            │                  D1 available ◀── commit ─────┤

A lock briefly gives one transaction the right to update a record. A transaction saves all its changes together or none. Use a consistent order of locks, starting with the device for incident changes. The unique active key provides a second safeguard. A lock prevents overlap but does not guarantee arrival order. Use a single ordered event processor for the prototype. When scaling, route a device to one ordered processing lane.

| Action | Allowed starting state | Changes saved together |
|---|---|---|
| First match | No active slot | Create incident, slot, evidence, opening notification and change record. |
| Additional match | Open or acknowledged | Add unique evidence, update count and latest time, publish change. No extra opening delivery. |
| Acknowledge | Open | Record actor, time, action, new state and revision. |
| Resolve | Acknowledged | Record note and time, action, new state and revision. Remove active slot. |

If Asha and another operator both click Acknowledge on revision 2, the first successful action advances the revision. The second sees a conflict and reloads the current state. No second action is added.

## 7 • Processing and retry design

    Figure L9   Durable work states for events and deliveries

    PENDING ─▶ CLAIMED ── success ─▶ COMPLETED or DELIVERED
                  │
            temporary failure or expired claim
                  ▼
             RETRY WAIT ── due ─▶ PENDING
                  │
            attempts exhausted
                  ▼
                FAILED ── reviewed manual retry ─▶ PENDING

1. Claim a small batch of due rows. Give each claim an owner, a unique attempt token and an expiry. This temporary reservation is called a lease.
2. Commit the claim quickly. Before a worker saves its results, verify that its token still owns the job. An expired worker must not overwrite the replacement worker.
3. For an event, commit decisions, incident effects, notification requests, dashboard changes and completion together. On failure roll back and record a retry separately.
4. Retry after 1, 5 and 30 seconds. That means one initial attempt plus three retries. Preserve the error and show failed work for manual inspection. Reclaim abandoned claims after expiry.
5. For delivery, call the receiver outside a database transaction. Include the same delivery key on every attempt. The demo inbox should remember delivered keys. A real provider may deliver twice if it receives the message but its reply is lost.
6. Keep burst replay bounded. One outstanding send per device is enough for the demo. Allow a fresh heartbeat during replay. If the server is busy, retain samples and delay further sends.

    Figure L10   Recovery after a worker crash

    API commits E2 ─▶ 202 returned ─▶ worker claims E2 ─▶ crash
                                                            │
    Existing E2 ◀──────────── MySQL retains the claim ───────┘
         │
    Lease expires ─▶ replacement claims E2 ─▶ one committed result

**Limit of the guarantee.** Accepted data survives an application restart assuming MySQL storage remains intact. The design allows repeated work with protected database effects. A destroyed database, exhausted simulator disk or permanent delivery failure needs separate recovery. Surface local disk errors instead of silently discarding readings.

## 8 • API contracts
An endpoint is an address for a particular operation. GET reads, POST submits and PATCH changes part of a record. The placeholder :id means the actual device, rule or incident identifier. These are interface designs, with no executable examples.

| Method and address | Caller and inputs | Expected result |
|---|---|---|
| POST /api/events | Device sends the fields from section 4 | 202 with ID and pending status, or 200 for identical retry |
| POST /api/devices/:id/heartbeat | Connected device sends fresh contact | 200 with last contact and current status |
| GET /api/devices | Dashboard supplies optional site, state, cursor and limit | 200 with devices, current states and next cursor |
| GET /api/devices/:id | Device view supplies ID | 200 with site, latest values, contact time and related issue summary |
| GET /api/events | Device, type, time range, order and cursor | 200 with readings, original and receipt times, processing status and next cursor |
| GET /api/rules | Rule screen supplies optional scope or enabled filter | 200 with current versions |
| POST /api/rules | Name, scope, condition, recipient and enabled state | 201 with rule ID and first version |
| PATCH /api/rules/:id | Changed fields and expected version | 200 with new version or 409 if stale |
| GET /api/incidents | State, device, rule and cursor | 200 with matching incident summaries |
| GET /api/incidents/:id | Incident ID | 200 with rule snapshot, evidence, actions, revision and delivery state |
| POST /api/incidents/:id/acknowledge | Expected revision and optional note | 200 with acknowledged incident or 409 |
| POST /api/incidents/:id/resolve | Expected revision and optional repair note | 200 with closed incident or 409 |
| GET /api/overview | Dashboard requests a fresh snapshot | 200 with totals, recent activity and server time |
| GET /api/stream | Browser opens SSE connection | Continuous events with entity ID, revision and change type |
| GET /actuator/health/liveness | Process monitor | Is the process responding? |
| GET /actuator/health/readiness | Traffic monitor | Can the API use MySQL? Report worker degradation separately. |

**Errors.** Use 400 for broken message syntax, 404 for unknown identity, 409 for conflicting data or stale action, 413 for a body over 16 KB, 422 for invalid fields, 429 for overload and 503 for unavailability. Return a readable reason, field where relevant and a trace ID. Do not expose internal stack traces. Devices quarantine permanent errors and retry timeouts or temporary failures.

**Lists.** Default to 50 items and cap requests at 100. A cursor marks the last time and ID already seen so the next page can continue reliably. Order the live feed by receipt time and measurement history by capture time. Show both when they differ.

**Live updates.** Publish event received, device updated, incident updated and notification updated after commit. Poll unsent change records every second for the demo. A duplicate push is harmless when the screen ignores older or equal revisions. On reconnect subscribe first, hold incoming changes, fetch the latest snapshot and apply only newer updates. Refresh on a stream gap. Publish connectivity changes on timer ticks even when there are no readings.

## 9 • Frontend wireframes
These are rough page layouts to agree on information and actions before visual styling. The examples show different moments in the same demonstration.

    Figure L11   Overview and live activity

    ┌────────────────────────────────────────────────────────────────┐
    │ Operations     Overview   Devices   Rules   Incidents   Health │
    │ Connected                                  Last sync 10:00:12 │
    ├────────────────────────────────────────────────────────────────┤
    │ Devices 3   Online 2   Offline 1   Never seen 0   Open 1       │
    │ Acknowledged 0                         Events in last 5 min 36 │
    ├────────────────────────────────────────────────────────────────┤
    │ Site [All]   Status [All]                 Search [          ] │
    │ D1   Delhi     Online       96°C       1 active       View    │
    │ D2   Mumbai    Online       74°C       0 active       View    │
    │ D3   Pune      Offline      70°C old   0 active       View    │
    ├───────────────────────────────┬────────────────────────────────┤
    │ Recent arrivals               │ Active incidents               │
    │ E3   D1   96°C   10:00:10     │ I7   Delhi   Above 80°C        │
    │ E2   D1   95°C   10:00:05     │ Open   2 matches   [Inspect]   │
    └───────────────────────────────┴────────────────────────────────┘

Select D1 to inspect measurements or I7 to handle the incident. D3 can be offline without an incident if no inactivity rule applies. The online, offline and never-seen counts should add up to the registered total.

    Figure L12   Device detail and event history

    D1   Delhi   Online                        [Back to devices]
    Last contact 10:00:11       Last measurement 10:00:10
    Temperature 96°C            Active incidents 1
    Type [Temperature]          Period [Last hour]
    Event    Captured    Received    Value    Processing
    E3       10:00:10    10:00:11    96°C     Grouped into I7
    E2       10:00:05    10:00:06    95°C     Opened I7
    E1       10:00:00    10:00:01    75°C     No match
    [Older events]                            [Open I7]

    Figure L13   Rule editor

    Rules    [New rule]     R1   High temperature   Enabled   [Edit]
    Name         [High temperature]      Scope      [D1 Delhi]
    Type         [Threshold]             Parameter  [Temperature]
    Comparison   [Greater than]          Limit      [80] [°C]
    Recipient    [Asha]                  Enabled    [Yes]
    Preview      Alert Asha when D1 reports above 80°C.
    [Cancel]                                          [Save rule]

Switching to inactivity replaces the comparison with duration. Named event shows a supported event selector. Disable save for incompatible units or an empty recipient and explain what to correct.

    Figure L14   Incident list and detail

    State [Active]     Device [All]     I7   D1   Open   [Inspect]
    ─────────────────────────────────────────────────────────────
    I7   High temperature     D1 Delhi          OPEN
    Rule R1 v1 above 80°C     Latest 96°C       Matches 2
    Evidence    E2 95°C       E3 96°C           [View readings]
    Delivery    N1 to Asha    Delivered
    Timeline    10:00:07 opened    10:00:12 evidence added
    Note        [                                               ]
    [Acknowledge]                     Resolve available afterward

    Figure L15   Health and investigation

    API responding     Database ready     Worker last seen 2s ago
    Waiting 3          Oldest 4s          Failed deliveries 1
    Find event [E2]                                      [Trace]
    E2 received → R1 v1 matched → I7 opened → N1 delivered
    Failed delivery N2     Receiver unavailable     Retries exhausted

Health details are for authorized support staff in a real deployment. A dedicated health page is optional. Logs and protected health endpoints still need to provide these answers.

## 10 • Error and accessibility states
| Situation | What the operator should see |
|---|---|
| Initial loading | Loading indicator rather than misleading zero totals |
| Device has never reported | Never seen and no measurement yet |
| No matches | No incidents for these filters and a clear filters action |
| Stream disconnected | Last synced time, stale warning, retained values and paused actions |
| Two operators update one issue | Current state and who changed it, with unsaved note preserved |
| Notification unavailable | Incident remains visible. Delivery retry time or final error appears separately. |
| Narrow screen | Stack summaries and show device cards. Keep actions reachable with keyboard and use text alongside color. |

## 11 • Review and testing map
A design review predicts outcomes. Actual evidence comes later from running the application.

| PRD | Review exercise | Expected proof |
|---|---|---|
| F01 | Show D1 online and overheating | Connectivity and incident severity are independent. |
| F02 | Run three simulated devices and vary one reading | Other devices continue unaffected. |
| F03 | Disconnect for 40 seconds, then replay | Eight saved readings at the example interval keep their original IDs. |
| F04 | Send invalid temperature then valid reading | One useful rejection and one accepted event. |
| F05 | Deliver 100 unique events plus 10 duplicates out of order | 100 unique records. The latest reading stays correct. Backlog drains. |
| F06 | Test 79, 80 and 81 above 80, smoke detection and silence | Only 81 crosses the threshold. Other rules follow their own conditions. |
| F07 | Race two distinct violations | One active slot, one incident and two evidence links. |
| F08 | Acknowledge, resolve and send another eligible match | History remains. A new incident is allowed. |
| F09 | Turn demo inbox off, then restore it | Incident persists and delivery retries with the same key. |
| F10 | Observe two browsers | New readings and operator actions appear without refresh. Measure the proposed two-second target for 95% of local updates. |
| F11 | Drop only the browser connection | Stale banner then correct snapshot without duplicate entries. |
| F12 | Stop worker after acceptance and during a claim | Pending or expired work recovers. No partial committed effects. |
| F13 | Investigate a missing alert | Trace shows rejection, duplicate, pending, mismatch, historical suppression or grouped evidence. |

Use JUnit for decision boundaries, MockMvc for HTTP contracts and Testcontainers with real MySQL for concurrency and rollback. Verify reconnection with two browsers. No test results have been assumed.

## 12 • Recommended learning and implementation order
1. **Draw the entities.** Explain why E2 twice means one event while E2 and E3 mean two events but one incident.
2. **Prove storage first.** Plan one device and one valid reading. Confirm the record should still be there after restarting.
3. **Add one threshold.** Walk 75, 95, 96 and 72 through the design. Predict each decision before looking at the screen.
4. **Complete the human workflow.** Identify exactly when I7 becomes acknowledged and when its active slot is released.
5. **Add silence and replay.** Test by advancing the clock on paper. Separate the status badge, the historical reading and the outage incident.
6. **Add the live screen and delivery.** Interrupt each channel individually. Explain which records still exist.
7. **Test failures and prepare handoff.** Record observed results, limitations and setup instructions. Update the diagrams to match the final implementation.

**Before starting code**, be able to answer where E2 survives a crash, why E3 cannot open another active I7, why old readings do not make D1 online and why a failed notification does not lose an incident. These four questions cover the most important design choices.
