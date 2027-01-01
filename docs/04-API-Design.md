# 04   Detailed API design
> **Design baseline note:** This planning document describes the initial target contract. For the actual implemented endpoints and payload formats, see [08-Submission.md](08-Submission.md).

Appscrip • Relay device operations • Proposed contract 1.0 • Companion to database design 03

An API is an agreement between two programs. The simulator asks the backend to store a reading. The browser asks what happened. Both need to know what counts as success, when to retry and where to find the result.

## 1   Current behavior and transition
Milestone 1 accepts id, device, captured in epoch milliseconds and temperature at POST /api/events. It processes the sample immediately and returns 201 for a new event. GET /api/overview serves a polling dashboard. Acknowledge and resolve already exist without version checks. All remaining behavior below describes the target.

Use **/api/v1** before each business path below. This proposed prefix lets the old simulator and dashboard keep working during the change to asynchronous processing. Both versions should eventually share one write path. Do not send the same reading to both. Retire the original paths only after migrating both clients and the smoke checks. Management probes keep their full paths.

| Caller | Primary responsibility | Important limit |
|---|---|---|
| Device simulator | Send measurements and fresh heartbeats | No rule editing or incident actions |
| Operator | Monitor, define rules and handle cases | Cannot change stored readings or timestamps |
| Support engineer | Inspect decisions, queues and failed jobs | Retry controls restricted to authorized support |
| Live stream | Tell browsers which records changed | Cannot confirm delivery to a human |

For the local demo keep the service on loopback and identify the demo operator on the server. Roles above are intended boundaries. Before external use authenticate devices, enforce operator site access, protect support routes and restrict live updates to authorized sites.

## 2   Shared conventions
- Use JSON for requests and responses except the live stream. Times use UTC with a date and Z suffix, for example 2026-12-01T10:00:05Z. Use a current date during actual tests. Durations use seconds.
- IDs are opaque, case-sensitive strings up to 40 characters. Public names such as D1 and I7 are examples. A path segment in braces represents one real ID.
- GET reads. POST submits a new observation or action. PATCH edits specified fields. Leaving a field out preserves it. Clearing an optional field explicitly removes its value.
- Lists return items, nextCursor and serverTime. Default limit 50, valid range 1–100. Empty list returns 200 and zero items. Keep filters fixed while following a cursor. Sort by the requested timestamp descending, then ID descending. Devices and rules sort by ID ascending.
- Commands return the committed entity or receipt. A revision is the saved record version. Read the latest revision before changing an incident. A rule's version number serves the same purpose.
- Every error returns code, readable message, traceId and field errors where relevant. Never return stack traces, credentials or internal database errors.

## 3   Device messages
### POST /events
One sample per request. Maximum body 16 KB. The sender retains the original until it receives a positive receipt.

| Field | Required | Example | Validation |
|---|---|---|---|
| eventId | Yes | E2 | Unique across devices and unchanged on retry |
| deviceId | Yes | D1 | Registered source |
| timestamp | Yes | 2026-12-01T10:00:05Z | Full UTC capture time, at most 60 seconds ahead |
| eventType | Yes | temperature | temperature, battery or smoke_detected |
| payload | Yes | value 95, unit C | Temperature is finite Celsius, battery is 0–100 percent, smoke requires boolean detected |
| replay | No | false | Defaults to false. Transport metadata is excluded from duplicate comparison. |

A new sample returns **202 Accepted** with eventId, receivedAt, processingStatus PENDING and duplicate false after the durable commit. This confirms storage only. Identical retry returns 200 with the same ID, original receivedAt, current processingStatus and duplicate true. Changed source, time, type or normalized payload under the same ID returns 409 EVENT_ID_CONFLICT. No duplicate updates contact or creates work.

Storage uses devices, events and change_log. The worker updates latest_readings, decisions and, on a match, incidents, active_incidents, evidence and notifications. Store valid historical observations. Compare capture times per device and type, with event ID as tie-breaker. A superseded sample or one older than 60 seconds at receipt cannot create a live alert under the proposed policy. Record the reason.

### POST /devices/{id}/heartbeat
Send only while connected, with no body. Use receipt time. Return 200 with deviceId, lastContactAt and connectivity. Unknown source returns 404. A heartbeat updates devices and any visible connectivity change, without creating a measurement. Never replay queued heartbeats. On reconnection send a new heartbeat before buffered events.

## 4   Dashboard queries
All successful reads below return 200. Unknown individual records return 404. Invalid filters return 422. Each detail response includes the server time. A missing measurement is empty, never zero.

| GET path | Optional query fields | Response contents | Primary records |
|---|---|---|---|
| /overview | site | registered, online, offline, neverSeen, open, acknowledged, unique receipts in five minutes, recent feed, active summaries, snapshot time | devices, events, incidents |
| /devices | site, connectivity, search, cursor, limit | ID, name, site, status, last contact, latest values with age, active count and revision | devices, latest_readings, events, active_incidents |
| /devices/{id} | None | Device summary plus last measurement and related active incident IDs | Same sources |
| /events | deviceId, eventType, from, to, order, cursor, limit | Event ID, device, payload, capturedAt, receivedAt, replay, processing state and decision summary | events, decisions |
| /events/{id} | None | Original sample, receipt, processed time, rule versions checked, outcomes, reasons, incident links and trace ID | events, decisions, evidence |
| /rules | enabled, deviceId, kind, cursor, limit | Stable ID, current version, full settings, effective time | rules, rule_versions |
| /rules/{id} | version | Current or requested historical settings, including effective interval | rules, rule_versions |
| /incidents | deviceId, site, ruleId, state, cursor, limit | ID, site, device, condition, openedAt, lastMatchAt, state, count and revision | incidents, devices, rule_versions |
| /incidents/{id} | None | Summary, opening version, latest reading, recent evidence, actor timeline, delivery state and available actions | incidents, decisions, actions, notifications, latest_readings |
| /incidents/{id}/evidence | cursor, limit | Decision ID, event or silence snapshot, observed value, rule version and evaluatedAt | evidence, decisions, events |

Use inclusive from and exclusive to. Reject inverted intervals. Order events by receipt for live activity or capture for device history. State ACTIVE combines OPEN and ACKNOWLEDGED. Overview totals must count the complete filtered population even when the list shows only the first page.

## 5   Configure rules
**POST /rules** creates a rule and its first version together. Return 201 with ruleId, version 1 and saved settings. **PATCH /rules/{id}** requires expectedVersion and changed fields. Return 200 with the new version. A stale edit returns 409 RULE_VERSION_CONFLICT and currentVersion. Reload before resubmitting. Disable instead of deleting to preserve old incident explanations.

| Setting | Required behavior |
|---|---|
| name, recipient | Nonblank display name up to 100 characters and demo recipient up to 120 |
| targetDeviceId | D1 for one device or empty for all compatible devices |
| enabled | Boolean, initially true unless specified |
| kind THRESHOLD | Require measurement type, field value, comparison GT or LT, numeric limit and matching unit. Reject duration. |
| kind INACTIVITY | Require positive whole durationSeconds. Reject numeric and event conditions. |
| kind NAMED_EVENT | Require supported named event such as smoke_detected. Only detected true matches. Reject numeric and duration fields. |

Example submission in words: High temperature, D1, THRESHOLD, temperature, value, GT, 80, C, recipient Asha, enabled. Expect R1 version 1. Editing the limit to 100 with expectedVersion 1 produces version 2. An event received under version 1 still uses 80 even if processed later. A rule edit never rewrites evidence.

## 6   Operator commands
| POST path | Request | Success | Blocked case |
|---|---|---|---|
| /incidents/{id}/acknowledge | expectedRevision, optional note up to 500 characters | 200 with ACKNOWLEDGED, actor, time and new revision | Requires OPEN |
| /incidents/{id}/resolve | expectedRevision, optional repair note | 200 with RESOLVED, actor, time and new revision | Requires ACKNOWLEDGED |

Use server identity and time. Change incidents, actions, active_incidents and change_log together. Acknowledge keeps the active link. Resolve releases it. Return 409 STATE_CONFLICT with current state and revision for a stale or invalid action. Preserve any typed note in the browser. After a network timeout reload the incident before retrying. A repeated action must never add a second audit row.

## 7   Live updates and support
**GET /stream** opens a text/event-stream connection. Each message identifies changeId, changeType, entityId, revision and occurredAt. Publish event.received, event.processed, device.updated, rule.updated, incident.updated and notification.updated only after commit. A change is a signal to refresh the affected item. Avoid sending the same sensitive payload to every subscriber.

On reconnect, subscribe first, hold arriving changes, reload the filtered snapshot, apply newer revisions and discard older duplicates. If reload fails keep the stale banner. A stream ID alone cannot prove every database commit was seen. Refresh aggregate counts after changes and periodically for time-based totals.

| Support interface | Intended result |
|---|---|
| GET /actuator/health/liveness | 200 for responsive process. No requirement for a healthy database. |
| GET /actuator/health/readiness | 200 when able to accept data, 503 when required storage is unavailable |
| GET /api/v1/operations | Worker heartbeat, pending and failed counts, oldest age, delivery errors and recent failures. Restricted to support. |
| POST /api/v1/operations/retries | Optional support extension. Supply jobKind, jobId and reason. Accept only terminal failures. Return 202 for requeued work, 409 for an active job. Preserve original keys. |

A protected manual retry procedure is sufficient for the prototype. The optional retry route needs authorization and an audit record before release. Worker degradation can be visible while the API remains ready for safe ingestion.

## 8   Error and retry decisions
| HTTP | Meaning | Caller action |
|---|---|---|
| 400 | Invalid JSON or malformed cursor | Correct the request |
| 401 or 403 | Missing identity or insufficient access in secured deployments | Reauthenticate or request access |
| 404 | Device or resource unknown | Check registration or refresh the screen |
| 409 | Reused ID or stale state | Quarantine conflicting sample or reload affected record |
| 413 or 422 | Too large or wrong field combination | Show field error. Quarantine bad sample so replay continues. |
| 429 | Service busy | Respect Retry-After, reduce sending speed |
| 500, 503 or timeout | Processing or connection failure | Keep the same sample ID and retry later. For human actions check current state first. |

Server jobs use one attempt and retries after 1, 5 and 30 seconds. That limit applies to background jobs. A disconnected device retains unconfirmed readings across reconnects.

## 9   Contract review scenario
1. Create R1 and send E1 at 75°C. Expect an accepted receipt followed by a no-match decision.
2. Send E2 at 95°C twice. Expect 202 then 200, one Q2 and I7 revision 1.
3. Send E3 at 96°C. Expect I7 revision 2 with two evidence entries and one opening delivery.
4. Acknowledge revision 2. Expect revision 3. Repeat with revision 2 and expect 409.
5. Send E4 at 72°C. Expect the latest measurement to change. I7 remains acknowledged.
6. Resolve revision 3. Expect revision 4. Reload from another browser and confirm the action history.
7. Disconnect D2 for 40 seconds with a 30-second rule. Verify one outage decision with last contact and no event ID. Reconnect and reconcile the feed.

These are expected outcomes for future contract tests. They have not been executed against the proposed API.
