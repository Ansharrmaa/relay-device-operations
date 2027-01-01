# Relay interview walkthrough

## Opening in plain language
A machine can repeat its last message or stop reporting altogether. Relay keeps the original readings and turns related problems into one case that an operator can own. I built a simulator to reproduce those failures without hardware.

## Five minute demo
1. Show the three sites and the separate React, Spring Boot and MySQL processes. Explain the difference between browser connectivity and device contact.
2. Check that D1 has no active temperature incident. Send 75°C, then 95°C and 96°C. Inspect one incident with two measurements. A retry of the same event ID would contribute no extra evidence.
3. Acknowledge the case. Send 72°C, return to Incidents and resolve with a repair note. Explain why the normal measurement does not close a work item automatically.
4. Start the required simulator using the [README](../README.md). After D2 reports, create a 30-second inactivity rule for D2 and enter `D2 off`. Show the growing buffer and single inactivity case. Wait at least 40 seconds for a short demo or three minutes for an extended test. Enter `D2 on` and check replay in Events.
5. Show Health and the local inbox. Explain how a paused receiver retries independently of the incident. No external notification is sent. Disable the test rule and enter `quit`.
6. Open **`Ctrl+K`** to jump straight to a device (`/devices/D5`) or incident (`/incidents/12`), show **`Pause live`** so rows stay still during triage, show **MTTA / MTTR / top noisy devices** + **bulk acknowledge/resolve** + **CSV/JSON export** on **Incidents**, and demonstrate **all-device sparklines** on **Overview**.
7. Open a second browser. Acknowledge an incident while the first browser is offline. Restore the connection and show how it catches up. Close with the deployment limitations and the recovery test.

## Questions to practise
**Why Java and MySQL?** Spring Boot provides HTTP and timed tasks in one process. MySQL makes the case, evidence and delivery request succeed or fail together. A separate broker would add operational work that this small deployment has not yet justified.

**What does 202 guarantee?** Storage committed. Processing might still be waiting. A retry with the same ID returns the original receipt if the content agrees.

**What prevents two incidents?** The active slot is unique for each device and rule. Only one transaction can reserve it. Two different rules may correctly open two cases.

**What did a test reveal?** The first duplicate test found a deadlock. Ingestion and processing locked the device and sample in opposite orders. Both now lock the device first. Rerunning the workflow passed.

**What happens if a worker dies?** A committed pending sample survives a JVM restart. Incomplete database effects roll back. The restart experiment exercised the pending state. A controlled mid-transaction crash is still worth testing.

**Why SSE?** The browser mostly listens for changes. Human commands use HTTP. When the event stream goes down, the browser polls every five seconds. It fetches the first history page and selected details again when the stream reopens. Older history pages stay in place while an operator is reading.

**How do you inspect a case that has moved off the first page?** The selected incident has its own detail panel. It loads evidence and the current revision by ID. New cases cannot push the action buttons out of the panel. Updates send the selected revision so a competing change can be detected.

**What would you change before shipping?** Protected mode (`OPS_AUTH_ENABLED=true`) already adds Spring Security login, BCrypt, CSRF, RBAC (`admin`/`operator`/`viewer`), SHA-256 DB-backed device keys (`POST /api/v1/devices` & `/rotate-key`), bounded `LoginThrottle` (`429 + Retry-After: 30`, proxy-aware via `OPS_TRUST_PROXY`), a read-only **Profile** panel, and a dedicated **Admin** tab (device onboarding/key rotation + failed-job recovery). The backend also includes fair per-device `ROW_NUMBER()` batching, lock-free global queue backpressure (`OPS_MAX_PENDING`, `429 + Retry-After: 2`), optional per-device token-bucket rate limiting (`OPS_DEVICE_RATE_PER_SEC`, `429 + Retry-After: 1`), `GET_LOCK`-serialized DDL startup, fail-closed `OPS_DEMO=false` default, `rule_snapshot` version pinning, `CorrelationFilter`/MDC tracing, Spring Boot Actuator + Micrometer metrics, `/api/v1/overview` per-device `sparklines`, and an optional webhook notifier with fenced Phase-2 commits, `Idempotency-Key`, and circuit breaker. The simulator also blocks replay drain until its reconnect heartbeat returns `200`.

**What does the frontend add for real operations teams?** Built with React, TypeScript, and Tailwind CSS v4: light enterprise layout with animated connectivity/chart motion (`prefers-reduced-motion` aware), per-device `Trend` sparklines for every row on Overview, URL-synced deep links (`/devices/D5?range=1h`, `/incidents/12`), `Ctrl+K` command palette, `Pause live` / `Resume` stream buffering, `15m`/`1h`/`6h`/`24h`/`All` time-range filtering, MTTA/MTTR/top-noisy-device analytics, bulk Acknowledge/Resolve with per-row `expectedRevision`, formula-safe CSV/JSON export, and opt-in sound/browser alerts.

**How would you scale to 10×–100× load (Redis, replicas, Kafka)?** Today one JVM handles intake + `3` parallel device workers (`~97.7 accept/s`, `300` events drained in `4.46s`, `0` failed). To scale horizontally:
1. **Separate API and Worker pods** so ingestion scales independently of evaluation.
2. **Coordinate DDL migrations** with Flyway/Liquibase (single-runner startup instead of boot-time checks).
3. **Add Redis** for shared `HttpSession`, distributed rate limiting, and Pub/Sub fan-out to replace single-JVM `SseEmitter` broadcasts.
4. **Partition workers by `deviceId`** (or use **Kafka** keyed by `deviceId`) to scale evaluation while preserving per-device ordering.
5. **Add MySQL read replicas** for heavy dashboard/history queries (using GTID/primary fallback for read-your-own-write after ACK/resolve) plus **monthly retention/archival** for `samples`/`decisions`.

**Before external exposure:** Terminate TLS, replace env-var accounts with DB-backed users/SSO/MFA and site-level permissions, use managed secrets (Vault/KMS), test backup/restore and a mid-transaction crash kill, and confirm with the client how delayed (>60s) hazardous readings should be handled.
