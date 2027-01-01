# 05   UI and UX design
> **Design baseline note:** This planning document describes initial wireframes. For the actual implemented dashboard, see `frontend/src.tsx` and [08-Submission.md](08-Submission.md).

Relay • Device operations • Low-fidelity wireframes and interaction specification

The first question on the dashboard is “Which machine needs my attention?” The next two are “What happened?” and “Who is handling it?” Give those answers priority over charts. These are screen plans, not implemented screens.

## 1   Navigation and user journeys
    Overview
    ├── Devices → Device detail → Reading detail → Incident detail
    ├── Events  → Reading detail → Rule version or incident
    ├── Rules   → New rule or edit → Preview → Save
    ├── Incidents → Incident detail → Acknowledge → Resolve
    └── Health → Event investigation or delivery failure

    Separate local demo tools → Simulator controls

The main user is Asha, who monitors multiple sites. A technician performs physical repairs outside the application. A support engineer investigates missing messages and failed deliveries. Keep the simulator and support controls separate from ordinary operator actions.

**Primary journey.** Asha sees a new Delhi alert, opens I7, checks E2 and E3, acknowledges responsibility, contacts a technician, checks the new 72°C reading and resolves with a note. On return to the list her site and time filters are unchanged.

**Secondary journey.** When a machine goes quiet, show last contact and the configured inactivity duration. If the browser loses contact with the server, show the last known view. These are separate problems.

## 2   Overview
    RELAY       Overview   Devices   Events   Rules   Incidents   Health
    All sites ▾                           Connected · Synced 10:00:12 UTC
    ─────────────────────────────────────────────────────────────────────
    3 registered     2 online     1 offline     0 never seen
    1 open          0 acknowledged             36 events in 5 minutes

    NEEDS ATTENTION                                      View all →
    I7    Delhi / D1    Above 80°C    Latest 96°C   OPEN    [Inspect]

    DEVICES                                  RECENT ARRIVALS
    D1  Delhi     Online    96°C    1 issue   10:00:11  D1  96°C  E3
    D2  Mumbai    Online    67°C    No issue  10:00:06  D1  95°C  E2
    D3  Pune      Offline   70°C    Last seen 09:58   [View activity]

- The example totals include earlier events outside the visible excerpt. Selecting a count opens the corresponding filtered list. Open and acknowledged are separate counts.
- A visible live connection indicator belongs in the header on every screen. Show the time zone. If D3 has no inactivity rule, it can be offline without an incident.
- New incidents appear in the priority area with a brief announcement. Never force navigation, move keyboard focus or interrupt a note being typed.
- Data comes from overview, devices and the live stream. Display placeholders until the first successful read. Do not show fake zeroes.

## 3   Devices and individual device
    Devices     Search by ID or name [           ]  Site [All]  State [All]
    ID   Name        Site      Contact         Latest      Active
    D1   Freezer 1   Delhi     Online · 1s     96°C        1   [View]
    D2   Freezer 2   Mumbai    Online · 3s     67°C        0   [View]

    ← Devices / D1   Freezer 1 · Delhi                ONLINE
    Last contact 10:00:21      Last measurement 10:00:20
    Temperature 72°C           Active issue I7  [Inspect]
    Measurement [Temperature]    Range [Last hour]
    Captured     Received      Value     Result
    10:00:20     10:00:21      72°C      Normal
    10:00:10     10:00:11      96°C      Grouped into I7
    10:00:05     10:00:06      95°C      Opened I7
    [Older readings]

The detail view shows a later point in time. Explain “A normal reading does not close an incident.” Keep the age of the last measurement visible even if heartbeats continue. Never seen displays a dash and “Waiting for first contact.” Offline values show their capture time with a stale label.

## 4   Live events and investigation
    Events     [Device] [Type] [Time range] [Pause display]
    Received     Captured    Source    Reading   Decision
    10:00:21     10:00:20    D1        72°C      No match
    10:00:11     10:00:10    D1        96°C      Grouped → I7

    Reading E3                                      [Close]
    Captured 10:00:10    Received 10:00:11    Processed 10:00:12
    R1 version 1    96°C exceeds 80°C
    Already active for this device → Grouped into I7  [Inspect]

Pause display freezes scrolling only. The server continues receiving data. Offer “Show 8 new readings” to resume. Limit the visible feed to 50 rows with older history available. Distinguish pending processing from no match. Label replay and explain suppression, for example “A newer sample was already received.” Show all matching rules independently.

## 5   Rule library and editor
    Rules                                                    [New rule]
    R1   High temperature    D1    Above 80°C    Enabled     [Edit]
    R2   Device silent       D2    30 seconds    Enabled     [Edit]

    Edit R1 · Version 1
    Name       [High temperature           ]    Enabled [Yes]
    Applies to [D1 · Freezer 1 · Delhi     ]
    Type       [Threshold                  ]
    Measure    [Temperature]  Condition [Greater than]  Limit [80] °C
    Recipient  [Asha                       ]
    Preview    Alert Asha when D1 reports above 80°C.
               A reading of exactly 80°C does not match.
    [Cancel]                                      [Save new version]

| Selection | Visible fields | Error or confirmation |
|---|---|---|
| Threshold | Measurement, comparison, number, read-only unit | “Enter a valid numeric limit.” Reject incompatible units. |
| Inactivity | Duration and time unit | “Enter at least one second.” Show converted duration in seconds. |
| Named event | Supported event selector | “Choose an event.” Preview smoke detected, not smoke cleared. |
| All compatible devices | Scope summary | Show the scope prominently before saving. |
| Disable | Impact summary | “Future readings will skip this rule. Existing incidents remain active.” |

Changing type clears irrelevant values before submission. Keep entered values on validation failure. For version conflicts show the saved version alongside the draft and let the user review changes. Saving should confirm the new version. Never imply that editing a rule recalculates past alerts.

## 6   Incident queue and resolution
    Incidents     [Active] [Site] [Device] [Rule]         Latest activity
    I7   D1 Delhi   High temperature   2 matches   OPEN      [Inspect]

    ← Active / I7                     OPEN          [Acknowledge]
    D1 · Freezer 1 · Delhi                              [View device]
    Triggered at 95°C        Limit above 80°C       Latest 96°C
    R1 version 1             Matches 2              Inbox delivered
    ──────────────────────────────────────────────────────────────────
    Evidence   E2   95°C     E3   96°C                [All evidence]
    Timeline   10:00:07 opened     10:00:12 further reading

    After acknowledgement
    ACKNOWLEDGED by Asha at 10:00:25
    Latest 72°C  ·  Verify the repair before closing.
    Resolution note [Cooling restored and checked                 ]
    [Cancel]                                     [Confirm resolution]

| Current state | Primary action | Result |
|---|---|---|
| Open | Acknowledge | Show actor and action time. Keep the incident active. |
| Acknowledged | Resolve | Show confirmation and optional note. Warn if the reading still violates the rule or is stale. |
| Resolved | View history | Preserve evidence and note. No further transition on this record. |

An inactivity case replaces the trigger temperature with last fresh contact, silence duration and detection time. A failed delivery gets a separate warning with the next retry. It never prevents acknowledgement. During a request disable the button. A 409 conflict refreshes current state and retains unsaved text. If the outcome is unknown, reload the timeline before another submission.

## 7   Health and simulator
    Health   Support access
    API responding    Database ready    Worker last seen 2s ago
    Waiting 3         Oldest 4s         Failed deliveries 1
    Investigate [E2             ]  [Trace]
    Stored → R1 v1 matched → I7 opened → N1 delivered

    Simulator   Local demonstration only
    D2 Mumbai    Reporting every 5s     Buffer 0
    [High reading] [Normal] [Smoke] [Repeat last] [Malformed]
    [Disconnect D2] [Reconnect D2] [Burst] [Pause receiver]
    Generated 18    Confirmed 18    Rejected 0    Buffered 0

Health can initially be a support view backed by diagnostics and logs. The simulator controls can be terminal commands. A graphical control panel is optional. A simulated device outage must affect only that device. The browser stays connected and shows the offline transition after the timeout.

## 8   Visual and responsive design
| Element | Design choice |
|---|---|
| Identity | Keep Relay from milestone 1. Dark navy text #152F40, background #F1F5F6, white surfaces, teal #006B62 for primary actions. |
| State | Open uses red with an alert icon, acknowledged uses amber with a clock, resolved uses green with a check. Always include text. |
| Typography | System sans serif. Page heading 30–36 px, section titles 20 px, body 16 px, table text 14 px. Align measurements and use tabular digits. |
| Layout | 8 px spacing increments, 24 px panel padding, 12 px corner radius. Desktop uses a wide work area and narrower activity column. |
| Accessibility | Visible focus order, descriptive button names, labels independent of placeholders, 44 px touch targets and at least 4.5 to 1 contrast for normal text. Verify during implementation. |

    Mobile example · 390 px
    RELAY                    [Menu]
    Delhi                 Connected
    Open 1            Acknowledged 0
    I7 · D1 · OPEN
    Above 80°C       Latest 96°C
    [Inspect incident              ]
    Device status                  ▾
    Recent activity                ▾

Below 720 px stack cards and use a full-screen detail view. At 720–1023 px use two summary columns and full-width tables. Above that keep incidents and activity visible side by side. Avoid hiding site, status or the primary action on small screens. Keep diagrams and dense inspection tables independently scrollable if needed.

## 9   States every screen needs
| Situation | Response |
|---|---|
| First load | Neutral placeholders. On failure offer Retry. |
| No devices | “No devices registered.” Distinguish this from no matching filters. |
| No incidents | “No active incidents for these filters.” Offer Clear filters. |
| Stream interrupted | “Connection lost. Showing data from 10:00:12 UTC.” Retain rows, pause edits and reconnect automatically. |
| Reconnecting | Show “Syncing changes” until both stream and fresh snapshot are ready. Preserve selection and drafts. |
| Authorization failure | Explain unavailable access. Avoid showing restricted data. |
| Server busy | Keep existing data. Show retry timing. Do not repeatedly submit an operator action. |

## 10   Usability acceptance checks
- A first-time operator can find the affected site, original trigger, current reading and next permitted action from one incident view.
- Keyboard-only navigation reaches every filter and action. A closed dialog returns focus to its opener. Announce connection and incident changes without reading every sensor update aloud.
- Opening a new incident in another window never clears an unfinished resolution note.
- At 390 px the operator can acknowledge and resolve without horizontal page scrolling. At desktop width time, source and condition are visible together.
- Disconnect a browser while another acknowledges I7. On reconnect the first browser shows exactly one updated case. Disconnect only D2 and confirm the header still reads Connected.

These wireframes specify layout and behavior. They have not been rendered as an interactive prototype or usability-tested.
