# Relay interview walkthrough

## Opening in plain language
A machine can repeat its last message or stop reporting altogether. Relay keeps the original readings and turns related problems into one case that an operator can own. I built a simulator to reproduce those failures without hardware.

## Five minute demo
1. Show the three sites and the separate React, Spring Boot and MySQL processes. Explain the difference between browser connectivity and device contact.
2. Check that D1 has no active temperature incident. Send 75°C, then 95°C and 96°C. Inspect one incident with two measurements. A retry of the same event ID would contribute no extra evidence.
3. Acknowledge the case. Send 72°C, return to Incidents and resolve with a repair note. Explain why the normal measurement does not close a work item automatically.
4. Start the required simulator using the [README](../README.md). After D2 reports, create a 30-second inactivity rule for D2 and enter `D2 off`. Show the growing buffer and single inactivity case. Wait at least 40 seconds for a short demo or three minutes for an extended test. Enter `D2 on` and check replay in Events.
5. Show Health and the local inbox. Explain how a paused receiver retries independently of the incident. No external notification is sent. Disable the test rule and enter `quit`.
6. Open a second browser. Acknowledge the inactivity incident while the first browser is offline. Restore the connection and show how it catches up. Close with the deployment limitations and the recovery test.

## Questions to practise
**Why Java and MySQL?** Spring Boot provides HTTP and timed tasks in one process. MySQL makes the case, evidence and delivery request succeed or fail together. A separate broker would add operational work that this small deployment has not yet justified.

**What does 202 guarantee?** Storage committed. Processing might still be waiting. A retry with the same ID returns the original receipt if the content agrees.

**What prevents two incidents?** The active slot is unique for each device and rule. Only one transaction can reserve it. Two different rules may correctly open two cases.

**What did a test reveal?** The first duplicate test found a deadlock. Ingestion and processing locked the device and sample in opposite orders. Both now lock the device first. Rerunning the workflow passed.

**What happens if a worker dies?** A committed pending sample survives a JVM restart. Incomplete database effects roll back. The restart experiment exercised the pending state. A controlled mid-transaction crash is still worth testing.

**Why SSE?** The browser mostly listens for changes. Human commands use HTTP. When the event stream goes down, the browser polls every five seconds. It fetches the first history page and selected details again when the stream reopens. Older history pages stay in place while an operator is reading.

**How do you inspect a case that has moved off the first page?** The selected incident has its own detail panel. It loads evidence and the current revision by ID. New cases cannot push the action buttons out of the panel. Updates send the selected revision so a competing change can be detected.

**What would you change before shipping?** Protected mode (`OPS_AUTH_ENABLED=true`) already adds Spring Security login, BCrypt, CSRF, RBAC (`admin`/`operator`/`viewer`), per-device keys, and the Admin failed-job recovery dashboard. Before production exposure, terminate TLS, replace in-memory credentials with SSO + managed secrets + site-level permissions, integrate a real notification provider with idempotency keys, add Flyway migrations and retention policies, and run disaster-recovery and sustained-load tests. Confirm how the client wants old hazardous readings handled.
