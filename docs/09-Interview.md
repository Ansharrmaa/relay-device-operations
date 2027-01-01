# Relay interview walkthrough

## Opening in plain language
A machine can repeat its last message or stop reporting altogether. Relay keeps the original readings and turns related problems into one case that an operator can own. I built a simulator to reproduce those failures without hardware.

## Five minute demo
1. Show the three sites and the separate React, Spring Boot and MySQL processes. Explain the difference between browser connectivity and device contact.
2. Check that D1 has no active temperature incident. Send 75°C, then 95°C and 96°C. Inspect one incident with two measurements. A retry of the same event ID would contribute no extra evidence.
3. Acknowledge the case. Send 72°C, return to Incidents and resolve with a repair note. Explain why the normal measurement does not close a work item automatically.
4. Create a 30-second inactivity rule for D2. Start the simulator, wait for contact and enter D2 off. During the silence show a rule version and a reading trace. Wait 40 seconds, then enter D2 on and check the saved readings.
5. Open a second browser. Acknowledge an incident while the first browser is offline. Restore the connection and show how it catches up. Close with the deployment limitations and the recovery test.

## Questions to practise
**Why Java and MySQL?** Spring Boot provides HTTP and timed tasks in one process. MySQL makes the case, evidence and delivery request succeed or fail together. A separate broker would add operational work that this small deployment has not yet justified.

**What does 202 guarantee?** Storage committed. Processing might still be waiting. A retry with the same ID returns the original receipt if the content agrees.

**What prevents two incidents?** The active slot is unique for each device and rule. Only one transaction can reserve it. Two different rules may correctly open two cases.

**What did a test reveal?** The first duplicate test found a deadlock. Ingestion and processing locked the device and sample in opposite orders. Both now lock the device first. Rerunning the workflow passed.

**What happens if a worker dies?** A committed pending sample survives a JVM restart. Incomplete database effects roll back. The restart experiment exercised the pending state. A controlled mid-transaction crash is still worth testing.

**Why SSE?** The browser mostly listens for changes. Human commands use HTTP. On reconnect the browser reloads the saved state, so a missed live message need not corrupt the display.

**What would you change before shipping?** Add identity and authorization first. Then test real notification delivery, disaster recovery and sustained load. Confirm how the client wants old hazardous readings handled. Avoid promising exactly-once delivery to an external service.
