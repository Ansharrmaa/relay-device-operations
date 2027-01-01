# 06   Development task breakdown
> **Design baseline note:** This planning document tracked Milestone 1 tasks. For completed implementation and verification evidence, see [07-Implementation.md](07-Implementation.md) and [08-Submission.md](08-Submission.md).

Appscrip • Relay • Planning baseline after milestone 1

**Start with T01.** Preserve the current demonstration and record its results before changing the database. The first change that needs careful sequencing is support for multiple rules on one device. The current unique active-device constraint would incorrectly merge or block distinct issues.

## 1   Baseline and scope
The existing milestone includes a Java simulator, React dashboard, MySQL storage, fixed threshold, duplicate handling, grouping, acknowledge and resolve. It uses four tables, synchronous processing and two-second polling. Treat these as existing features awaiting regression checks. No new implementation or verification is claimed in this plan.

The original assignment suggests 8–12 hours for the whole prototype. The schedule below estimates remaining work independently. It assumes one developer familiar with the stack and excludes learning time. It is a forecast, not a deadline or a record of hours spent.

| Priority | Meaning |
|---|---|
| P0 | Core work needed to demonstrate the assignment and explain limitations |
| P1 | Additional quality, performance and usability work after the core path |
| Release gate | Required before exposing this local demo to real clients |

## 2   Ordered backlog
Each ID is a proposed work item. Dependencies are task IDs. Document links in the final column refer to the API and UX guides. Estimates are focused working hours.

### A   Protect the existing flow and prepare storage
| ID | Work and owner area | Needs | Hours | Acceptance evidence |
|---|---|---|---|---|
| T01 | Baseline and repeatable setup • integration | None | 0.5–1 | Start from documented prerequisites. Capture three devices, smoke results, current response examples and demo counts. Use isolated test data. |
| T02 | Upgrade schema safely • database | T01 | 1–2 | Back up the local demo. Rehearse a migration on a copy. Preserve IDs, old evidence, state and timestamps. Create a legacy 80°C rule. Confirm counts before and after. |
| T03 | Event contract and compatibility • API | T02 | 0.5–1 | Normal, battery and smoke samples validate. Identical retry is safe. Changed content returns conflict. Existing and new client formats have one shared ingestion path. |

**Migration checkpoint.** Map old temperature readings to typed payloads and convert epoch milliseconds to UTC. Only infer historical data supported by actual records. Label missing actor and delivery history as unknown. Create active links for unresolved cases. Verify a second rule on the same device can hold a separate slot before retiring the old uniqueness constraint. Rehearse restore on a copy. Keep the original intact until verified.

### B   Recoverable processing and simulation
| ID | Work and owner area | Needs | Hours | Acceptance evidence |
|---|---|---|---|---|
| T04 | Durable acceptance and worker • backend | T03 | 1–2 | Return success after storing pending work. Stop worker after acceptance and during a claim. Restart and recover one result. Expose exhausted retries. |
| T05 | Heartbeats, latest values and delayed data • backend | T04 | 0.5–1 | A late temperature never replaces a newer one. Battery gets its own pointer. A duplicate or replay cannot make a silent device online. |
| T06 | Simulator disconnect, save and replay • Java simulator | T03 | 1–2 | Simulate one disconnected device for 40 seconds. Keep eight samples at five-second intervals, reconnect with fresh heartbeat and drain confirmed samples. Other devices continue. Include duplicate, malformed and burst controls. |

### C   Rules and operator workflow
| ID | Work and owner area | Needs | Hours | Acceptance evidence |
|---|---|---|---|---|
| T07 | Rule editing and versions • API | T02 | 0.75–1.5 | Create, edit and disable all three rule types. Validate combinations. Concurrent stale edit returns 409. API §5. |
| T08 | Threshold and named-event decisions • worker | T04, T05, T07 | 0.75–1.5 | Compare 79, 80 and 81 against above 80. Only 81 matches. Smoke false stays normal. Historical decisions retain the correct version. |
| T09 | Inactivity scanner • worker | T05, T07 | 0.5–1 | Skip never-seen devices. Alert after 30 seconds within one scan. Rechecking the same silence creates no new match. Fresh contact resets eligibility. |
| T10 | Incident grouping, audit and evidence • API and database | T08, T09 | 1–2 | One active case per device and rule. Simultaneous matches add distinct evidence. Store actions and reject stale clicks. A delayed job cannot reopen an already closed issue. |
| T11 | Notification job and demo receiver • backend | T10 | 0.75–1.5 | Opening creates one logical delivery. Simulated receiver failure never hides I7. Restore receiver and verify retry or visible terminal error. |

### D   Browser and real-time workflow
| ID | Work and owner area | Needs | Hours | Acceptance evidence |
|---|---|---|---|---|
| T12 | Overview, devices and reading inspection • full stack | T05, T10 | 1–2 | UI §2–4. Show correct totals across all records, receipt and capture times, device history and decision reasons. |
| T13 | Operator rule form • React | T07 | 0.75–1.5 | UI §5. Change scope and condition without editing source. Preview boundaries. Preserve drafts and show version conflicts. |
| T14 | Incident queue and timeline • React | T10, T11 | 0.75–1.5 | UI §6. Inspect I7, see evidence, acknowledge, verify recovery, resolve and review the audit history. |
| T15 | Live updates and reconnect • full stack | T12, T13, T14 | 1–2 | Subscribe after committed changes. Interrupt browser only. Stale banner appears. Reconnect, refresh and reconcile without duplicate rows. Keep the selected view. |

### E   Operability and delivery
| ID | Work and owner area | Needs | Hours | Acceptance evidence |
|---|---|---|---|---|
| T16 | Health and diagnostic records • backend | T04, T11 | 0.5–1 | Process and readiness probes distinguish worker failure from storage failure. Trace why one event opened, grouped or failed to trigger. |
| T17 | Automated and manual regression • testing | T06, T15, T16 | 1–2 | Run the matrix below. Save observed outputs, latency and failures. Include concurrency and restart tests against MySQL. |
| T18 | Clean setup and handoff • documentation | T17 | 0.75–1.5 | Fresh checkout runs from README. Update architecture diagram to match reality. Hand off tests, deployment notes, limitations and a rehearsed demo. |

All T01–T18 are P0 at prototype depth. Subtotals are A 2–4 h, B 2.5–5 h, C 3.75–7.5 h, D 3.5–7 h and E 2.25–4.5 h. **Total estimate 14–28 focused hours** for the expanded plan. Measure actual progress after A before forecasting delivery.

## 3   Order and trade-offs
    T01 → T02 → T03 → T04 → T05 ─┬→ T08 ─┐
            │      └→ T06          └→ T09 ─┴→ T10 → T11
            └→ T07 feeds T08, T09 and T13            │
                                                      ▼
    T12 + T13 + T14 → T15       T04 + T11 → T16
             T06 + T15 + T16 → T17 → T18

Use the dependency column as the authoritative ordering. Add relevant tests while doing each task. T17 consolidates them.

**If only one 10-hour session remains**, time-box the following. This is a reduced demonstration plan, not a promise to finish the expanded backlog.

| Time | Focus | Stop and verify |
|---|---|---|
| 0–1 h | Baseline, safe test data and schema decisions | Existing smoke flow still works |
| 1–3 h | Rule storage, simple form, threshold and named event | Operator changes behavior from the browser |
| 3–5 h | Heartbeat, scanner and simulator replay | One outage, buffered readings and recovery |
| 5–7 h | Durable pending work, incident grouping and demo delivery | Worker restart and receiver failure are explainable |
| 7–8 h | Improve current dashboard with history, disconnect indication and refresh | Preserve polling if SSE is unfinished. State its actual delay. |
| 8–9 h | Test critical failures | Save reproducible evidence, list gaps |
| 9–10 h | README, diagram, deployment notes and demo | Clean launch and honest summary |

Cut optional charts, advanced navigation, graphical simulator controls and extra styling first. If a core requirement remains incomplete, record it explicitly. Do not substitute a diagram for a working feature.

## 4   Test coverage and proof
| PRD | Tasks | Test to demonstrate | Evidence to keep |
|---|---|---|---|
| F01 | T01, T12 | Three sites, never seen, offline and online | Screenshot and totals |
| F02 | T06 | Continuous values plus on-demand spike and smoke | Simulator log |
| F03 | T05, T06, T09 | 40-second outage and replay | Saved and confirmed ID counts |
| F04 | T03 | Invalid input followed by a valid sample | Responses and field errors |
| F05 | T03–T06 | 100 unique plus 10 repeated samples, mixed capture order | Unique count, newest value and drain time |
| F06 | T07–T09, T13 | Three rule types, boundary and version change | Rule settings and decisions |
| F07 | T10 | Race two matches under one rule, then trigger two different rules | Counts for slots and evidence |
| F08 | T10, T14 | Two clients acknowledge at once and one resolves later | One winning update and preserved timeline |
| F09 | T11 | Receiver unavailable then restored | Delivery key and attempt history |
| F10 | T12, T15 | Two open browsers reflect the same case | Measured update time and totals |
| F11 | T15 | Browser disconnect while another operator acts | Stale banner then reconciled view |
| F12 | T04, T11, T17 | Worker stopped before processing and during claim. Stop test DB separately. | Recovery and readiness results |
| F13 | T16, T18 | Explain an ignored event and a grouped event | Trace IDs, decision reasons and runbook |

For every run record date, machine, dataset, expected outcome, observed outcome and pass or fail. The two-second local update objective is a measurement target, not a confirmed result.

## 5   Beyond the prototype
| Priority | Work | Completion condition |
|---|---|---|
| P1 | Mobile refinement and accessibility | Keyboard and narrow-screen review completed |
| P1 | Advanced diagnostics and manual retry interface | Authorized operator can inspect and safely retry failed work |
| P1 | Load and retention evaluation | Measured throughput, storage growth and cleanup policy |
| Release gate | Identity, site permissions, device credentials, TLS and secrets | Cross-site access rejected and demo controls removed |
| Release gate | Backup, recovery, monitoring and rollout | Restore rehearsed, alerts assigned, rollback tested and pilot site approved |

## 6   Final submission checklist
- Working application and source including the Java simulator. Exclude credentials, data directories and dependencies.
- Architecture diagram showing actual storage, browser updates, replay and recovery paths.
- Decision notes explaining communication protocol, guarantees, alternatives and limitations.
- Tests with expected and observed results for normal behavior and failures.
- Run instructions verified on a clean environment with prerequisites, start, stop and troubleshooting.
- Deployment notes covering hosting, monitoring, scaling and rollback.

**Demo order.** Send 75°C, create above 80°C, send 95°C twice with the same ID, then 96°C with a new ID. Inspect one incident with two matches. Acknowledge, send 72°C and resolve. Disconnect D2, show replay, then demonstrate one recovery scenario. Finish by explaining the trade-offs.
