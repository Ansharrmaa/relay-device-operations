# Real Time Device Operations Platform
> **Design baseline note:** This planning document describes the initial target architecture. For the actual implemented stack (Spring JDBC, `schema.sql`, Docker Compose, API contracts, and test evidence), see [README.md](../README.md) and [08-Submission.md](08-Submission.md).

## High level design • HLD 1.0
Design review copy • Java 21, Spring Boot, MySQL 8.4 and React • Companion to Operations PRD 1.1

**Read this first.** The PRD says what the operator needs. High level design explains which parts of the system provide it and how they communicate. Low level design explains what each part remembers and decides. No implementation is included.

## 1 • Follow one machine through the system
Imagine a Delhi warehouse machine called D1. Its normal reading is 75°C. Operator Asha wants to know when it exceeds 80°C. These numbers illustrate a demo rule, not equipment safety advice.

| Step | Real world | Software record | What Asha sees |
|---|---|---|---|
| 1 | D1 starts reporting | First contact for a registered device | Online |
| 2 | Asha chooses above 80°C | Rule R1, version 1 | Enabled rule |
| 3 | D1 sends E1 at 75°C | Reading stored, comparison false | 75°C and no incident |
| 4 | D1 sends E2 at 95°C | Incident I7 opens and delivery N1 is scheduled | Red alert and link to I7 |
| 5 | D1 repeats E2 after a lost reply | Same stored reading | Still one match |
| 6 | D1 sends a new E3 at 96°C | Second piece of evidence for I7 | One incident, two matches |
| 7 | Asha acknowledges | Action recorded with time and actor | Acknowledged |
| 8 | Technician fixes machine, E4 is 72°C | Latest reading changes | 72°C and still acknowledged |
| 9 | Asha verifies and resolves | Closure recorded, active link released | Resolved history |

**Four nouns to remember.** A device is the source. An event is one observation. A rule is a test. An incident is a problem someone must manage. A notification is a message about that problem. Losing the message must never erase the problem.

## 2 • System context
A boundary separates what you build from people and equipment outside the project.

    Figure H1   People and system boundary

     Simulated fleet          CENTRAL PLATFORM               Asha
    ┌───────────────┐       ┌───────────────────┐       ┌─────────────┐
    │ Delhi D1      │──────▶│ Receive and store │──────▶│ Live screen │
    │ Mumbai D2     │       │ Detect problems   │◀──────│ Rules, work │
    │ Pune D3       │       │ Track incidents   │       └──────┬──────┘
    └───────────────┘       └─────────┬─────────┘              │
                                      ▼                        ▼
                               Demo alert inbox          Technician
                                                         fixes machine

You build the simulator, platform, dashboard and demo inbox. A real technician, sensors and commercial messaging provider remain outside the prototype. Asha can operate the dashboard while D1 is disconnected. Connectivity between the browser and server is independent of connectivity between D1 and server.

## 3 • Architecture and data movement

    Figure H2   Components and communication

     Java simulator                            React browser
     Local saved readings                      Operator screens
           │                                        │    ▲
           │ HTTP readings and heartbeats           │    │ Live SSE
           ▼                                        ▼    │
    ┌──────────────────── Spring Boot API ────────────────┴───┐
    │ Validation  │  Queries  │  Operator actions  │  Updates │
    └───────────────────────────┬────────────────────────────┘
                                ↕ transactions
    ┌──────────────────────── MySQL ─────────────────────────┐
    │ Events and rules  │ Incidents │ Pending work │ Changes │
    └───────────────────────────┬────────────────────────────┘
                                ↕ claim and save work
    ┌────────────────── Spring Boot worker ─────────────────┐
    │ Event processor  │ Inactivity scanner │ Delivery jobs │
    └─────────────────────────────────────────────┬─────────┘
                                                  ▼
                                            Demo inbox

1. The simulator saves a reading locally before sending it. This is how it survives a network interruption.
2. The API is the entrance. It checks the message and commits it to MySQL. Acceptance means stored. Processing can follow later.
3. MySQL is the permanent record. Pending events form a queue, meaning work waiting its turn. No separate queue server is required.
4. The worker checks rules. It saves related changes together so a crash cannot leave half an incident.
5. The scanner checks for silence every five seconds. A silent machine cannot send an event telling you it is silent.
6. The delivery job contacts the demo inbox. A saved incident remains usable while the inbox is unavailable.
7. The API reads committed changes and signals the browser. The browser can always reload current information from the API.

### Why this design fits the assignment
| Choice | Benefit | Cost or alternative |
|---|---|---|
| One modular Spring Boot application | One set of business rules and one database transaction for related writes | Modules share releases. Separate services would require more coordination. |
| API and worker roles | Run together locally or separately to demonstrate a worker restart | Two processes need separate health checks when split. |
| MySQL with InnoDB | Unique keys, relationships and transactions protect data | Polling adds database load. Reconsider a broker if background traffic delays incoming messages. |
| HTTP requests | Straightforward to simulate, retry and inspect | More overhead per event than a persistent device messaging protocol. Consider MQTT for constrained hardware. |
| Server-Sent Events or SSE | The browser receives a continuous one-way stream. Actions use ordinary HTTP. | A stream may break. Reload current state after reconnection. WebSockets are an option for continuous two-way messaging. |
| React and TypeScript | Reusable tables, forms and status views | Separate frontend tooling. All backend processing and the simulator remain Java. |

**What the Java tools do.** Spring MVC routes requests. Jackson reads message fields. Bean Validation catches invalid input. Spring Data JPA and Hibernate connect Java records and objects to database rows. Flyway tracks schema changes. Spring scheduling runs timed checks. Actuator reports health. Maven organizes builds. These choices do not require a separate service for each tool.

## 4 • End to end sequence

    Figure H3   Time flows downward

    Device       API          MySQL         Worker       Browser     Inbox
      │           │             │              │             │          │
      ├── E2 ────▶│             │              │             │          │
      │           ├── save E2 ─▶│              │             │          │
      │           │◀── commit ──┤              │             │          │
      │◀── 202 ───┤             │              │             │          │
      │           │             │◀─ claim E2 ──┤             │          │
      │           │             │── R1 v1 ────▶│             │          │
      │           │             │              │ 95 > 80     │          │
      │           │             │◀─ save I7, evidence, N1    │          │
      │           │◀── changes ─┤              │             │          │
      │           ├──────── live update ────────────────────▶│          │
      │           │             │              ├──── send N1 ──────────▶│
      │           │◀──────── acknowledge I7 ─────────────────┤          │
      │           ├── save ────▶│              │             │          │

The screen update and delivery are independent after the incident commits. Either may arrive first. If the first reply is lost, D1 retries E2 with its original identity. It gets confirmation without creating another row.

## 5 • What happens when a connection breaks

    Figure H4   Device outage and replay

      CONNECTED ─── link fails ───▶ BUFFERING
          ▲                            │
          │                     keep sampling locally
          │                            │
          │                      link returns
          │                            ▼
      CAUGHT UP ◀── confirmed ─── REPLAYING
                                   │    ▲
                                   └────┘ retry unsent items

Walkthrough with a 30 second inactivity rule and a five second sample interval

| Time | Device D1 | Platform |
|---|---|---|
| 10:00:00 | Last good contact | Online |
| 10:00:05 | Offline, saves first sample | Still within grace period |
| 10:00:30–35 | Continues saving | Scanner opens one outage incident |
| 10:00:40 | Eight samples saved from seconds 5 through 40 | Still one outage |
| 10:00:41 | Sends fresh heartbeat, then saved readings | Online again. Existing incident waits for human resolution. |
| 10:00:45 | Normal sampling continues | Compare capture times before replacing the latest value. |

Only remove a saved item after a positive acknowledgement. A replayed sample is evidence about the past. A fresh heartbeat is evidence of current connectivity. For the proposed policy, recent replay may still trigger a rule if it is within 60 seconds and advances the latest reading. Older or superseded samples remain searchable. A five-minute outage could therefore hide a historical hazard from live alerts. Confirm this trade-off with the client.

    Figure H5   Browser recovery

    Live ── stream lost ──▶ Stale banner and last known values
                                        │
                              reconnect and subscribe
                                        ▼
    Live ◀── apply newer updates ◀── reload current screens

Keep the last sync time visible. Pause state-changing buttons while disconnected. Buffer incoming updates during reload, then discard older revisions. If the reload fails, keep the warning visible. A browser outage must never mark a device offline.

## 6 • Deployment and capacity

    Figure H6   Local demonstration

    One development machine
    ├── Java simulator and persistent local buffer
    ├── React development server and browser
    ├── Spring Boot API and worker roles
    ├── Java demo inbox with failure control
    └── MySQL container and persistent data volume

    Figure H7   Possible client deployment

    Devices ─────┐
                 ├─▶ HTTPS gateway ─▶ API replicas ──┐
    Staff browser┘           │                       ↕
                      Static frontend          Managed MySQL ─▶ Backups
                                                     ↕
                                            Ordered workers ─▶ Provider
    API, workers and database ─▶ Monitoring ─▶ Support team

- Start locally with one API and a single event processor. A shared application can use separate schedules for scanning and delivery so a slow inbox does not block ingestion.
- With three devices every five seconds the average is 0.6 readings per second, plus heartbeats. With 100 devices offline for five minutes, each saves 60 readings. That creates 6,000 delayed readings. A backlog shrinks only when processing exceeds new arrivals.
- Example estimate only. At 50 processed per second and 20 new per second, 6,000 waiting readings take about 200 seconds to clear. Measure on the target machine before committing to a capacity.
- Before deployment, authenticate devices individually and staff by role and site. Encrypt traffic, restrict management endpoints, protect secrets, agree on retention and test restoration. Remove simulator controls from the production environment.
- Multiple API replicas must each receive the changes needed by their connected browsers. Multiple workers need per-device ordering. Start with a pilot site and roll back the application if error rates or queue age rise sharply.

## 7 • How to review the design before coding
1. Draw H2 yourself. Point to the place where an accepted message survives a restart.
2. Walk through H3 with E2 twice. Explain why a lost reply is safe.
3. Cover the worker with your hand. Which actions continue? Ingestion can continue while capacity remains. Detection and delivery wait.
4. Cover the browser. The platform still receives events and evaluates rules.
5. Cover MySQL. The API cannot confirm new storage. Devices keep their unsent messages.
6. Read the LLD next. It defines the exact records, decisions, screens and failure checks behind these pictures.

**Open product decisions.** Confirm whether heartbeat alone means healthy, whether older hazards must generate retrospective alerts, whether resolution is allowed during an ongoing violation, and who receives each type of alert. The LLD gives prototype defaults so the design can be reviewed now.
