# Device operations database design
> **Design baseline note:** This planning document describes the initial target schema. For the actual implemented tables (`fleet`, `samples`, `cases_log`, `links`, etc.), see `backend/src/main/resources/schema.sql` and [08-Submission.md](08-Submission.md).

MySQL 8.4 • InnoDB • Design review 1.0 • Companion to the PRD, HLD and LLD

**Start here.** D1 sends 95°C and then 96°C. Asha needs to see two readings, one problem and one opening alert. The database must preserve those different counts even after a retry or restart. This guide traces them through 13 tables. No database has been created.

## 01   Follow the data first
Imagine four paper registers. One lists machines and readings. One lists instructions and their results. One tracks repairs. One records messages waiting to be sent. Each database table is a more precise version of one of these registers.

| Group | Tables | Question answered |
|---|---|---|
| Measurements | devices, events, latest_readings | What happened, where and when? |
| Detection | rules, rule_versions, decisions | What did we check and why? |
| Work | incidents, active_incidents, evidence, actions, outage_markers | Is someone handling it and what proves it? |
| Delivery | notifications, change_log | Who should hear about it and what should refresh? |

All sample times are UTC on 1 December 2026. Short identifiers make links easy to follow. The main snapshot is 10:00:23, before Asha acknowledges I7. Later actions are explicitly dated. Rows are excerpts rather than a complete database export.

| Captured | Event | D1 value | Decision | What changes |
|---|---|---|---|---|
| 10:00:00 | E1 | 75°C | Q1 no match | First temperature appears. |
| 10:00:05 | E2 | 95°C | Q2 opens I7 | Add evidence, active slot and N1. |
| Same E2 sent again | E2 | 95°C | No new decision | Confirm the original event. |
| 10:00:10 | E3 | 96°C | Q3 groups into I7 | Evidence count reaches two. |
| 10:00:20 | E4 | 72°C | Q4 no match | Latest pointer changes. I7 stays open. |

**Try this before continuing.** How many unique readings did D1 send? Four. How many broke the rule? Two. How many problems should Asha handle for D1? One. A separate D2 outage illustrates silence.

## 02   Complete entity relationship diagram
An entity is something we record. Read every arrow from a parent to its children. The same name in two places means the same table. This diagram shows relationships. The next register gives the exact keys, including optional and multi-column links.

    MEASUREMENTS
    devices ──▶ events ───────────────┐
       └──────────────────────────────┴──▶ latest_readings

    CONFIGURATION
    rules ────────────────────────────┐
    devices (optional target) ────────┴──▶ rule_versions

    DETECTION AND EVIDENCE
    devices ──────────────────────────┐
    events (except silence) ──────────┼──▶ decisions ────┐
    rule_versions (except summary) ───┘                  │ 0 or 1
                                                         ▼
                                                      evidence
                                                         ▲
    INCIDENT MANAGEMENT                                  │ 1 or more
    devices ──────────────────────────┐                  │
    rules ────────────────────────────┼──▶ incidents ────┘
    rule_versions (opening version) ──┘        ├──▶ active_incidents  0 or 1
                                              ├──▶ actions           0 to 2
                                              └──▶ notifications     0 to many
    devices ──────────────────────────┐
    rules ────────────────────────────┴──▶ outage_markers  0 or 1 per pair

    PUBLICATION
    devices, events, rules, incidents, notifications
                   · · · logical references · · · ▶ change_log

### Relationship register
For every line, a parent may have zero children unless a minimum is stated. A required link means each child has exactly one parent. An optional link means zero or one. Combined keys must match on the same parent row.

| Parent | Child and linking columns | Meaning |
|---|---|---|
| devices | events via device_id | Required. One machine sends many readings. |
| devices | latest_readings via device_id | Required. One current pointer per type. |
| events | latest_readings via device_id, event_type, event_id | Required. One event can occupy at most one current pointer. |
| rules | rule_versions via rule_id | Required. A saved rule has at least one version. |
| devices | rule_versions via target_device_id | Optional. Empty targets all compatible devices. |
| devices | decisions via device_id | Required even when the device is silent. |
| events | decisions via device_id, event_id | Optional. One event can be checked by several rules. |
| rule_versions | decisions via rule_id, version_no | Optional only for an event summary. |
| devices | incidents via device_id | Required. Many historical incidents per device. |
| rules | incidents via rule_id | Required. Same identity survives edits. |
| rule_versions | incidents via rule_id, opening_version | Required. The opening condition never changes. |
| incidents | active_incidents via device_id, rule_id, incident_id | Exactly one slot when active and zero after resolution. |
| incidents | evidence via incident_id | At least one supporting decision per incident. |
| decisions | evidence via decision_id | A matching decision supports one incident. A non-match supports none. |
| incidents | actions via incident_id | Zero, one or two transitions in this lifecycle. |
| devices and rules | outage_markers via two separate keys | Both required. One marker per pair. |
| incidents | notifications via incident_id | One opening job per recipient. |
| Five kinds of source | change_log via entity_kind and entity_id | Logical only. The application verifies the source. |

**Many to many example.** A temperature event might trigger both a warning rule and a critical rule. It would have two decisions. Each can point through evidence to a different incident. Conversely one incident can collect many readings.

### Learn the symbols and data types
- PK means primary key, the address of one row. A composite PK uses several columns together. D1 and temperature together locate one latest reading.
- FK means foreign key, a reference to an existing parent. Unique means another row cannot use the same key. An index is a lookup shortcut. It adds storage and write work.
- Required, key and defaulted fields cannot be empty unless marked optional. Optional means NULL, shown as a dash in samples. NULL means unknown or inapplicable. Zero is an actual reading.
- Time is DATETIME(6) in UTC. The default now uses server time. Other required values are supplied explicitly. Optional fields default to NULL. Auto PK means the database assigns the number.
- Text lengths are maximum characters. Use consistent case-sensitive identifiers across related tables. Decimal measurements permit three fractional digits. JSON samples are written in plain English for readability.
- A default of 1 on a revision means the first saved version. A newer revision wins on the dashboard. A revision is separate from a historical rule version.

## 03   Column guide and sample records
Read each example column from top to bottom as one complete sample row. The key or default column specifies whether a value is required, optional, supplied by a key or filled automatically.

### 1. devices — A machine registered at a site
One row per device, even before its first message. D1 is online in our example. Its latest measurement and last contact are deliberately different.

| Column | MySQL type | Key or default | Example | Meaning |
|---|---|---|---|---|
| device_id | VARCHAR(40) | PK | D1 | Stable label assigned at registration. |
| name | VARCHAR(100) | required | Freezer 1 | Friendly name shown to Asha. |
| site | VARCHAR(100) | required | Delhi | Location label. Several devices may share a site. |
| registered_at | DATETIME(6) | now | 09:00:00 | When the platform added the device. |
| last_contact_at | DATETIME(6) | optional | 10:00:21 | Server time of last valid fresh contact. Empty means never seen. |
| last_measurement_at | DATETIME(6) | optional | 10:00:20 | Greatest capture time among measurements. A heartbeat leaves it alone. |
| revision | BIGINT unsigned | 1 | 8 | Increase on visible changes so a stale screen cannot overwrite newer data. |

**Keys and lookups.** Device list and silence scans use site, last_contact_at and device_id.

### 2. events — Permanent inbox and processing queue
One row per unique observation. This row represents the first high reading. A duplicate delivery of E2 gets the original receipt. It does not earn another row.

| Column | MySQL type | Key or default | Example | Meaning |
|---|---|---|---|---|
| event_id | VARCHAR(40) | PK | E2 | Globally unique sample identity supplied by the simulator. Preserve on retry. |
| device_id | VARCHAR(40) | FK devices | D1 | Source of this observation. |
| event_type | VARCHAR(32) | required | temperature | Allowed types are temperature, battery and smoke_detected. |
| payload | JSON | required | value 95, unit C | Original structured reading. Celsius is numeric, battery is 0–100 percent, smoke carries a boolean. |
| captured_at | DATETIME(6) | required | 10:00:05 | When the device measured it. Reject more than a minute ahead. |
| received_at | DATETIME(6) | now | 10:00:06 | When the server accepted it. Never change this on retry. |
| is_replay | BOOLEAN | false | false | First delivery came from an offline buffer if true. Excluded from content comparison. |
| status | VARCHAR(16) | PENDING | COMPLETED | Pending, claimed, retry wait, completed or failed. |
| attempts | INT unsigned | 0 | 1 | Number of processing claims, including the first. |
| next_attempt_at | DATETIME(6) | optional | — | Time a delayed retry becomes eligible. New pending work is eligible immediately. |
| lease_owner | VARCHAR(64) | optional | — | Worker that currently owns the claim. |
| lease_token | VARCHAR(40) | optional | — | Unique claim identity used to reject a stale worker. |
| lease_until | DATETIME(6) | optional | — | When another worker may recover abandoned work. |
| last_error | VARCHAR(500) | optional | — | Safe diagnostic summary of the last failure. |
| processed_at | DATETIME(6) | optional | 10:00:07 | Set only after the result commits successfully. |
| revision | BIGINT unsigned | 1 | 3 | Version of this event’s processing display. |

**Keys and lookups.** Index device_id, captured_at, event_id for history. Index received_at, event_id for arrivals and status, next_attempt_at for work. Index status, lease_until for expired claims.

### 3. latest_readings — Fast access to the newest sample
One pointer for each device and reading type. D1 can have a temperature row and a battery row. The actual value stays in events. E4 is now latest even though E2 opened the incident.

| Column | MySQL type | Key or default | Example | Meaning |
|---|---|---|---|---|
| device_id | VARCHAR(40) | PK part, FK devices | D1 | Whose current reading is shown. |
| event_type | VARCHAR(32) | PK part | temperature | Which measurement is current. |
| event_id | VARCHAR(40) | FK events | E4 | Winning observation. Compare capture time first and ID second. Read the time from events. |

**Keys and lookups.** PK device_id + event_type. Composite FK device_id + event_type + event_id to the matching unique tuple on events prevents pointing at another sensor or type.

### 4. rules — Permanent rule identity
One row per rule, regardless of how often the operator edits it. R1 stays R1 when its limit changes. Read the latest version by greatest version_no, using the version table’s primary key.

| Column | MySQL type | Key or default | Example | Meaning |
|---|---|---|---|---|
| rule_id | VARCHAR(40) | PK | R1 | Stable reference shared by versions, incidents and active slots. |
| created_at | DATETIME(6) | now | 09:30:00 | Time the operator first saved the rule. |

**Keys and lookups.** Keep only identity and creation time here. Deriving the current version avoids a circular reference when creating the first version.

### 5. rule_versions — Exact instructions at a point in time
One immutable configuration per edit. R1 version 1 remains available after version 2 is created. Only the closing time of the prior version changes.

| Column | MySQL type | Key or default | Example | Meaning |
|---|---|---|---|---|
| rule_id | VARCHAR(40) | PK part, FK rules | R1 | Which rule owns this instruction. |
| version_no | INT unsigned | PK part | 1 | Positive consecutive number within the rule. |
| name | VARCHAR(100) | required | High temperature | Operator-facing label at the time. |
| enabled | BOOLEAN | true | true | Disabled versions never open a new match for later receipts. |
| target_device_id | VARCHAR(40) | optional FK devices | D1 | Empty means all compatible registered devices. |
| kind | VARCHAR(20) | required | THRESHOLD | Threshold, named event or inactivity. |
| event_type | VARCHAR(32) | optional | temperature | Temperature or battery for thresholds, smoke_detected for named events, empty for silence. |
| field_name | VARCHAR(32) | optional | value | Numeric payload field for thresholds only. |
| comparison | VARCHAR(8) | optional | GT | GT means strictly greater, LT strictly less. Thresholds only. |
| limit_value | DECIMAL(12,3) | optional | 80.000 | Numeric threshold. Equality is normal for GT and LT. |
| unit | VARCHAR(8) | optional | C | C or percent, matching the sensor type. Thresholds only. |
| duration_seconds | INT unsigned | optional | — | Positive number required only for inactivity. |
| recipient | VARCHAR(120) | required | Asha | Configured demo inbox destination when an incident opens. |
| effective_from | DATETIME(6) | required | 09:30:00 | First instant this version applies. |
| effective_to | DATETIME(6) | optional | — | First instant it no longer applies. Empty for the current version. |

**Keys and lookups.** PK rule_id + version_no. Unique rule_id + effective_from. Index target_device_id, enabled, kind for candidates. Lock the parent rule while replacing a version.

### 6. decisions — Explanation of what the engine decided
One evaluation of a rule version against an event or an inactivity period. An event with no eligible rule may have a single summary. Record inactivity decisions on detection, not on every idle scan.

| Column | MySQL type | Key or default | Example | Meaning |
|---|---|---|---|---|
| decision_id | VARCHAR(40) | PK | Q2 | Identifier used by the evidence link. |
| evaluation_key | VARCHAR(200) | unique | event/E2/R1/1 | Stable retry key. Use distinct namespaces for events, summaries and outages. Outages include device, rule and last contact. |
| device_id | VARCHAR(40) | FK devices | D1 | Device being evaluated, including when it is silent. |
| event_id | VARCHAR(40) | optional FK events | E2 | Present for event decisions. Absent for inactivity. |
| rule_id | VARCHAR(40) | optional FK part | R1 | Rule considered. Empty only for an event-level summary. |
| version_no | INT unsigned | optional FK part | 1 | Exact instruction used. Both version fields must be filled or both empty. |
| outcome | VARCHAR(24) | required | OPENED | OPENED, GROUPED, NO_MATCH, SUPPRESSED or NO_RULE. |
| reason | VARCHAR(250) | required | 95 exceeds 80 | Readable explanation, including why a message was ignored. |
| observed_value | DECIMAL(12,3) | optional | 95.000 | Numeric comparison value. For smoke use original payload, for silence use contact time. |
| last_contact_at | DATETIME(6) | optional | — | Snapshot of the last contact for inactivity only. |
| evaluated_at | DATETIME(6) | now | 10:00:07 | When the decision was made. |

**Keys and lookups.** PK decision_id. Unique evaluation_key. Index event_id and device_id, evaluated_at. Pair rule_id + version_no points to rule_versions. A device and event pair must match events.

### 7. incidents — Problem tracked by the operator
One row per problem episode. I7 remains available after resolution. This sample is taken before acknowledgement, with two pieces of evidence.

| Column | MySQL type | Key or default | Example | Meaning |
|---|---|---|---|---|
| incident_id | VARCHAR(40) | PK | I7 | Stable reference for the entire issue. |
| device_id | VARCHAR(40) | FK devices | D1 | Affected machine. |
| rule_id | VARCHAR(40) | FK rules | R1 | Rule used to group related matches. |
| opening_version | INT unsigned | FK part | 1 | Version that first opened this incident. |
| state | VARCHAR(16) | OPEN | OPEN | OPEN, ACKNOWLEDGED or RESOLVED. |
| opened_at | DATETIME(6) | now | 10:00:07 | Server time of first committed detection. |
| last_match_at | DATETIME(6) | required | 10:00:12 | Most recent matching decision time, not most recent normal reading. |
| match_count | BIGINT unsigned | 1 | 2 | Number of distinct evidence links. Recount to verify the cached total. |
| acknowledged_at | DATETIME(6) | optional | — | When someone accepted responsibility. |
| resolved_at | DATETIME(6) | optional | — | When someone confirmed closure. |
| revision | BIGINT unsigned | 1 | 2 | Advance on new evidence or a state change. |

**Keys and lookups.** Index state, last_match_at and device_id, rule_id, resolved_at. Pair rule_id + opening_version references rule_versions. Add a unique device_id + rule_id + incident_id tuple for active links.

### 8. active_incidents — One occupied slot per device and rule
A temporary lookup for an open or acknowledged problem. It blocks a second active incident even when two workers see high readings. Delete only this link when closing I7.

| Column | MySQL type | Key or default | Example | Meaning |
|---|---|---|---|---|
| device_id | VARCHAR(40) | PK part | D1 | First half of the reserved slot. |
| rule_id | VARCHAR(40) | PK part | R1 | Second half of the reserved slot. |
| incident_id | VARCHAR(40) | unique FK part | I7 | Current unresolved incident. Acknowledging leaves the slot occupied. |

**Keys and lookups.** PK device_id + rule_id. Unique incident_id. Composite FK device_id + rule_id + incident_id references incidents. That single FK guarantees that all three values belong together.

### 9. evidence — Which decision proves which problem
One link per matching decision. A second row links I7 to Q3. Following Q2 leads to E2 and to the original version of R1.

| Column | MySQL type | Key or default | Example | Meaning |
|---|---|---|---|---|
| incident_id | VARCHAR(40) | PK part, FK incidents | I7 | The issue being explained. |
| decision_id | VARCHAR(40) | PK part, FK decisions | Q2 | A decision with OPENED or GROUPED outcome. |

**Keys and lookups.** PK incident_id + decision_id. Unique decision_id ensures a decision cannot count twice or support two incidents. Check matching device, rule and outcome in the same transaction.

### 10. actions — Human work history
One row for each successful operator transition. The example is the next step after the open snapshot. System opening and grouping are already in decisions.

| Column | MySQL type | Key or default | Example | Meaning |
|---|---|---|---|---|
| action_id | VARCHAR(40) | PK | A1 | Unique audit entry. |
| incident_id | VARCHAR(40) | FK incidents | I7 | Which problem changed. |
| actor | VARCHAR(120) | required | Asha | Server-selected demo identity. A real deployment would reference an authenticated account. |
| from_state | VARCHAR(16) | required | OPEN | Verified state before the change. |
| to_state | VARCHAR(16) | required | ACKNOWLEDGED | Next permitted state. |
| acted_at | DATETIME(6) | now | 10:00:25 | Same instant used for the corresponding incident timestamp. |
| note | VARCHAR(500) | optional | Technician contacted | Optional explanation of the investigation or repair. |

**Keys and lookups.** Index incident_id, acted_at. Unique incident_id + to_state works because a resolved incident never reopens. A new issue has a new ID.

### 11. outage_markers — Memory of a continuing outage
One row per device and inactivity rule that has alerted. Here D2 in Mumbai stopped reporting under R2. Even after a manual closure, continuing silence must not create a fresh incident on every scan.

| Column | MySQL type | Key or default | Example | Meaning |
|---|---|---|---|---|
| device_id | VARCHAR(40) | PK part, FK devices | D2 | Silent machine. |
| rule_id | VARCHAR(40) | PK part, FK rules | R2 | Which inactivity limit was reached. |
| last_contact_at | DATETIME(6) | required | 09:59:45 | Contact that preceded this outage. Do not change it on every scan. |
| alerted_at | DATETIME(6) | now | 10:00:15 | Detection time, at least the configured duration after contact. |

**Keys and lookups.** PK device_id + rule_id. Check that the rule is inactivity. Update the marker together with the matching decision and incident. A newer contact permits the next outage.

### 12. notifications — Saved delivery requests
One opening delivery per incident, action and recipient. This record survives an inbox outage. Reuse the same ID across all attempts.

| Column | MySQL type | Key or default | Example | Meaning |
|---|---|---|---|---|
| delivery_id | VARCHAR(40) | PK | N1 | Stable delivery key used by the receiver for deduplication. |
| incident_id | VARCHAR(40) | FK incidents | I7 | Incident that caused the message. |
| action_kind | VARCHAR(16) | OPENED | OPENED | Only opening messages in this prototype. |
| recipient | VARCHAR(120) | required | Asha | Destination copied from the opening rule version so later edits do not redirect retries. |
| status | VARCHAR(16) | PENDING | DELIVERED | Pending, claimed, retry wait, delivered or failed. |
| created_at | DATETIME(6) | now | 10:00:07 | Created together with I7. |
| attempts | INT unsigned | 0 | 1 | Count of delivery attempts. |
| next_attempt_at | DATETIME(6) | optional | — | Scheduled retry time when waiting. |
| lease_owner | VARCHAR(64) | optional | — | Worker currently sending. |
| lease_token | VARCHAR(40) | optional | — | Unique attempt identity. |
| lease_until | DATETIME(6) | optional | — | Expiry for recovering an interrupted claim. |
| last_error | VARCHAR(500) | optional | — | Most recent safe failure explanation. |
| delivered_at | DATETIME(6) | optional | 10:00:08 | Time the inbox confirmed success. |
| revision | BIGINT unsigned | 1 | 3 | Version for dashboard delivery updates. |

**Keys and lookups.** Unique incident_id + action_kind + recipient. Index status, next_attempt_at and status, lease_until. Never hold a database lock while waiting for an external receiver.

### 13. change_log — Dashboard updates waiting to be published
One row per visible change. Change 2 tells the browser to refresh I7 after E3. This is an update queue, not the authoritative history of human work.

| Column | MySQL type | Key or default | Example | Meaning |
|---|---|---|---|---|
| change_id | BIGINT unsigned | auto PK | 2 | Increasing row identifier. Do not assume allocation order equals commit order. |
| entity_kind | VARCHAR(24) | required | incident | Device, event, incident, rule or notification. |
| entity_id | VARCHAR(40) | required | I7 | ID of the record the screen should refresh. |
| revision | BIGINT unsigned | required | 2 | Version of the affected record after the change. |
| change_type | VARCHAR(40) | required | incident.updated | Name of the live update. Keep names consistent with the API. |
| details | JSON | required | match count 2 | Small, safe update summary. Retrieve authoritative details through the API. |
| created_at | DATETIME(6) | now | 10:00:12 | Saved in the same transaction as the change. |
| published_at | DATETIME(6) | optional | 10:00:13 | Empty means pending. Filled after publication, not proof every browser received it. |

**Keys and lookups.** Unique entity_kind + entity_id + revision + change_type. Index published_at, change_id. Entity ID is a logical reference to different tables, not a MySQL foreign key. A single publisher handles the prototype.

## 04   See the tables working together
### Find the reason for an alert

    I7 ──▶ evidence ──▶ Q2 ──▶ E2 ──▶ D1 in Delhi
      │                    └──▶ R1 version 1, above 80°C
      ├──▶ evidence ──▶ Q3 ──▶ E3 at 96°C
      └──▶ N1 ──▶ Asha received the opening alert

Asha sees 72°C now and wonders why the incident is open. The latest pointer leads to E4. The original evidence still leads to E2 and E3. Both answers are correct because they refer to different moments.

### Compare three rules
| Rule and version | Scope | Condition | Receiver | Result |
|---|---|---|---|---|
| R1 v1 | D1 Delhi | Temperature above 80°C | Asha | E2 and E3 support I7 |
| R2 v1 | D2 Mumbai | No contact for 30 seconds | Ravi | Q5 opens I8 at 10:00:15 |
| R3 v1 | All compatible | Smoke detected is true | Asha | No alert from a false indicator |

For R2, D2 last contacted the server at 09:59:45. Q5 has no event ID. Its reason records 30 seconds of silence. Evidence links I8 to Q5. D2 and R2 reserve the I8 slot. N2 goes to Ravi. A marker prevents another alert at 10:00:20. If D2 returns at 10:01:00, another silence can qualify at 10:01:30. A still-active I8 collects evidence. A resolved I8 allows a new incident.

### Walk through I7 from opening to closure
| Time | Change | State and revision | Active slot | Evidence | Audit |
|---|---|---|---|---|---|
| 10:00:07 | E2 processed | OPEN 1 | D1 + R1 → I7 | Q2 | N1 scheduled |
| 10:00:12 | E3 processed | OPEN 2 | Same | Q2, Q3 | No second delivery |
| 10:00:21 | Normal E4 accepted | OPEN 2 | Same | Q2, Q3 | Latest reading becomes E4 after processing |
| 10:00:25 | Asha takes responsibility | ACKNOWLEDGED 3 | Same | Q2, Q3 | A1 technician contacted |
| 10:01:00 | Asha confirms repair | RESOLVED 4 | Released | Q2, Q3 | A2 cooling restored |
| 10:02:00 | A new 93°C sample qualifies | New I9 OPEN 1 | D1 + R1 → I9 | New Q6 | N3 scheduled |

A2 links to I7 and records ACKNOWLEDGED to RESOLVED. The original row keeps both timestamps. I9 has its own timestamps. If an old job accepted before closure finishes late, record suppression rather than opening I9 from that old job.

### Change the rule without changing history
Suppose Asha raises R1 to 100°C at 11:00:00. Version 1 ends exactly then and version 2 begins. A 95°C event received at 10:59:59 uses version 1 even if processed at 11:00:03. A 95°C event received exactly at 11:00:00 uses version 2 and is normal. The rule ID stays R1. An already open incident remains until manually closed.

## 05   What prevents mistakes
### Constraints MySQL should enforce
- All primary and unique keys in section 03. Use matching column types, lengths and collations on foreign keys. Add unique parent keys on events for the device and event pair and for the device, type and event triple. These additional keys let MySQL check the full relationships.
- Restrict parent deletion and key changes while referenced. Keep device IDs stable and disable rules rather than deleting history. Closing an incident explicitly removes its temporary slot. It never deletes evidence.
- Check allowed states and types. Use OPEN, ACKNOWLEDGED and RESOLVED. For job states use PENDING, CLAIMED, RETRY_WAIT, FAILED and either COMPLETED for events or DELIVERED for messages.
- For OPEN both action times are empty. For ACKNOWLEDGED only acknowledgement is set. For RESOLVED both are set. Opening precedes or equals acknowledgement, which precedes or equals resolution. Last match cannot precede opening. Counts and revisions start at one.
- Allow only OPEN to ACKNOWLEDGED and ACKNOWLEDGED to RESOLVED in actions. Enforce positive durations, end after start, paired rule version fields and nonempty recipient. Enforce the condition combinations below. Check missing values explicitly.
- A claimed job requires owner, token and expiry. Clear all three when released. Retry waiting requires next attempt time. Only successful jobs have a completion or delivery timestamp. Reject empty IDs and unsupported event types.

| Rule kind | Required condition fields | Must remain empty |
|---|---|---|
| THRESHOLD | Numeric event type, value field, GT or LT, limit, matching unit | Duration |
| NAMED_EVENT | Supported event type, for example smoke_detected | Numeric field, comparison, limit, unit, duration |
| INACTIVITY | Duration in seconds greater than zero | All measurement fields including event type |

### Rules the Java services must coordinate
A foreign key checks that a parent exists. It cannot on its own check that an operator is allowed to close an incident, that a reading is newer or that a rule was enabled at a particular time.

| Operation | What must succeed together | Failure result |
|---|---|---|
| Accept event | Validate payload, insert pending event, update fresh contact if eligible, record visible changes | No acceptance until storage commits. A repeated ID with changed content is a conflict. |
| Process event | Verify lease, lock device, compare latest, select applicable rule versions, save decisions, links, counts, jobs, changes and completion | Roll back all effects and retry. |
| Detect silence | Lock device, recheck last contact, verify marker and save marker plus incident effects | A racing heartbeat prevents a false alert if already committed. |
| Change incident | Lock device then incident, check expected revision, save action and timestamps, release slot on resolution, record change | A stale click returns current state. No extra audit row. |
| Edit rule | Lock rule, close old version and open the next at the same instant | No missing or overlapping interval. |
| Send notification | Claim briefly, send outside the transaction, then verify claim and record result | Retry the same ID. An external provider may deliver twice without deduplication. |

**Why two workers cannot open I7 twice.** The first locks D1, finds no slot and creates I7. The second waits, then sees the slot and adds evidence. Even if a second insert is attempted, the device and rule primary key rejects it. Increment the count only when a new link is inserted. Begin with one ordered event worker. A lock alone does not guarantee arrival order.

### Timing and recovery defaults
- Fresh heartbeat or new non-replay sample within ten seconds of receipt updates contact. Never seen means no contact yet. Offline starts at 30 seconds. Scan every five seconds. A separate inactivity rule can use a different threshold.
- Compare capture times within the same device and type. Break ties by stable event ID order. Keep older samples in history. A sample older than 60 seconds at receipt can advance an outdated display with an age label but cannot trigger a live alert. This prototype may miss historical hazards. Confirm with the client.
- Retry after 1, 5 and 30 seconds. After four total attempts expose a failed row for review. Recover expired claims with a new token. The original worker must not commit with its old token.
- Publish only committed changes. A duplicate update is safe when the screen checks revisions. Reload current state after reconnect. Do not use the highest allocated change ID as proof that all lower IDs have committed.

## 06   Why these 13 tables
**Normalization** means keeping a fact in one authoritative place. A machine name belongs to devices. The measured value belongs to events. An incident links to evidence instead of storing a growing list of event IDs in one cell.

**Deliberate copies** have a purpose. The match count speeds up lists and can be checked against evidence. The recipient preserves the original delivery destination. An inactivity decision keeps the last contact as it appeared at detection. The latest reading pointer avoids reading the entire history.

**Refinements to the earlier LLD.** The current rule version comes from the highest version number rather than a second pointer on rules. Latest capture time comes from the linked event. Pending events and notifications carry their own job fields. No separate jobs table is needed. Site, actor and recipient remain text for the single-company prototype. A client deployment would need authenticated users and site access policies.

### Review before implementation
| Test on paper | Expected database result |
|---|---|
| Same E2 ten times | One event, one Q2, one evidence link for Q2 |
| E2 reused with 99°C | Conflict. Original 95°C stays unchanged |
| E1 arrives after E4 | E1 is stored but cannot move the latest pointer backward |
| D1 battery arrives after E4 | A second latest pointer for battery. Temperature still points to E4 |
| D1 points to an event belonging to D2 | Composite foreign key rejects the mismatch |
| Two acknowledgement clicks | One A1 and one revision change |
| Worker crashes before opening finishes | Either the full result commits or the pending event is recovered |
| Notification receiver fails | I7 remains visible. N1 waits or fails with a recorded reason |
| R1 threshold edited | Old I7 still points to version 1 |
| D2 stays silent across repeated scans | One marker for D2 and R2 and no repeated opening for that same outage |

### Suggested learning order
1. Draw devices, events and latest_readings. Explain E4 versus E2.
2. Add rules, rule_versions and decisions. Explain Q2 using the exact R1 version.
3. Add incidents, active_incidents, evidence and actions. Walk I7 through resolution.
4. Add outage_markers and explain why silence has no event ID.
5. Add notifications and change_log. Explain why a failed inbox and a disconnected screen do not erase I7.

**Design status.** These are proposed constraints and illustrative records. The review checks are expected outcomes. No schema, migration, application or test has been executed.
