# Relay | Real-time device operations

An operator monitors three simulated devices, defines rules and investigates incidents. Acknowledge means someone has taken responsibility. After checking the equipment, record the repair and resolve the incident. The software tracks that work. It does not repair the hardware.

> **Note:** Devices appear **Offline** on the deployed URL when no external simulator is streaming — this is expected by design because the device simulator runs separately ([simulator/Simulator.java](simulator/Simulator.java)).

| Component | Location | Role |
| --- | --- | --- |
| Dashboard | [frontend](frontend/) | React 18, TypeScript, Tailwind CSS v4, live SSE + HTTP fallback, `Ctrl+K` quick jump, deep links, bulk actions, CSV/JSON export, analytics (MTTA/MTTR), and per-device sparklines |
| API and worker | [backend](backend/) | Java 21, Spring Boot, validation, rules and background processing |
| Storage | [compose.yaml](compose.yaml) | MySQL 8.4 with a persistent volume |
| Device simulator | [simulator/Simulator.java](simulator/Simulator.java) | Required part of the assignment. Run it separately to demonstrate offline buffering and replay. |

Start with the [implemented architecture, test record and trade-offs](docs/08-Submission.md). The [HLD](docs/01-High-Level-Design.md) explains the earlier design choices and alternatives.

## 1. Start the platform

Choose one setup. Run commands from the directory containing `compose.yaml`. Install a JDK 21 or newer on the host for the simulator. Docker builds both applications, so the Docker paths require no local Node, Maven or MySQL installation. Use a private machine with the listed ports free. Demo mode (`OPS_AUTH_ENABLED=false`) has no login; **protected mode** (`OPS_AUTH_ENABLED=true`) enables Spring Security login, role-based access (`admin`, `operator`, `viewer`), CSRF protection, per-device `X-Device-Key` auth, and the Admin recovery dashboard.

### Docker Compose on Linux, macOS or Windows

Use Docker Engine with Compose v2 and access to the image and dependency registries on first build. Start in a new extraction of the source. Copy the example once.

```sh
cp .env.example .env
```

In PowerShell use `Copy-Item .env.example .env`. Edit `.env` before starting.

- Set `OPS_PASSWORD` to a new private random value, such as 32 random hexadecimal characters. Keep this value with the database volume. Never submit the file.
- For protected mode (login + RBAC + device keys + admin recovery), set `OPS_AUTH_ENABLED=true` and provide six distinct 32–64 character printable ASCII credentials for `OPS_ADMIN_PASSWORD`, `OPS_OPERATOR_PASSWORD`, `OPS_VIEWER_PASSWORD`, `OPS_KEY_D1`, `OPS_KEY_D2`, and `OPS_KEY_D3`. Startup fails fast if any credential is missing, weak, or reused.
- Optional: set `OPS_MAX_PENDING` (default `5000`) for global queue `429 + Retry-After: 2` shedding, `OPS_DEVICE_RATE_PER_SEC` (default `0`, disabled) for per-device token-bucket `429 + Retry-After: 1` rate limiting, `OPS_TRUST_PROXY=true` when running behind nginx (set automatically by `compose.yaml` so `LoginThrottle` uses `X-Real-IP` / `X-Forwarded-For`), and `OPS_WEBHOOK_URL` / `OPS_WEBHOOK_SECRET` to deliver alerts via HTTP webhook (`Idempotency-Key` + circuit breaker) instead of the local MySQL `demo_inbox`.
- For the local walkthrough below set `OPS_DEMO=true`. This enables the reading buttons and the demo inbox controls. Both bare-JAR `application.properties` and `compose.yaml` default to `false` (fail-closed) so demo controls stay disabled unless explicitly enabled. Re-run the startup command after changing the setting.
- Leave `UI_PORT=5173` and `API_PORT=8096` unless they are occupied. Use the chosen ports in all URLs below.

```sh
docker compose --env-file .env up -d --build --wait
docker compose --env-file .env ps
```

Open [the dashboard](http://127.0.0.1:5173/) and [API readiness](http://127.0.0.1:8096/actuator/health/readiness). Expect three registered devices and status `UP`. On an empty database the devices show **Never seen** until the first reading. Check [the proxied overview](http://127.0.0.1:5173/api/v1/overview) if the page loads without data.

To inspect startup failures run `docker compose --env-file .env logs --tail 60 backend frontend`. Stop with `docker compose --env-file .env down`. This retains the MySQL volume.

### Windows with Docker Engine already installed inside WSL Ubuntu

For this alternative run the bundled launcher in PowerShell. It uses the Ubuntu distribution and a separate Compose project. It creates private credentials under `.local/` and enables local demo controls automatically.

```powershell
.\docker-local.ps1 up
.\docker-local.ps1 verify
```

To enable protected mode (login, RBAC, device keys, and Admin recovery) with auto-generated private credentials in `.local/compose.env`, run `.\docker-local.ps1 up -Auth`.

Open [the WSL dashboard](http://127.0.0.1:5183/). The API listens on port **8106**. Stop with `.\docker-local.ps1 down`. See [Docker notes](docs/10-Docker.md) for lifecycle and storage details.

### Windows without Docker

Use JDK 21+, Maven 3.9, Node 22 and MySQL Server 8 with `mysql.exe` and `mysqld.exe` on PATH. In separate PowerShell terminals run the following in order.

1. Run `.\local-db.ps1` once and wait for ready for connections on port 33841. It creates a private database in `.local/`.
2. Run `.\backend\run.ps1`. Check [readiness](http://127.0.0.1:8096/actuator/health/readiness).
3. Run `npm.cmd --prefix frontend ci`, then `npm.cmd --prefix frontend run dev`. Open [the local dashboard](http://127.0.0.1:5173/). The native development configuration enables demo controls.
4. After the walkthrough, stop the simulator first, then the frontend, API and database with Ctrl+C in their terminals.

## 2. Dashboard highlights & incident walkthrough

The light enterprise console (built with React, TypeScript, and Tailwind CSS v4) supports:

- **Overview:** action banner with one-click **`Acknowledge #id`**, 6 live KPI cards, animated connectivity/queue graphics, sortable & searchable fleet table with **real-data `Trend` sparklines for all devices**, active incidents with inline **`Ack`**, and live activity feed (`All` / `Matched` / `Replay`).
- **Devices & Events:** interactive SVG temperature chart with animated draw, marching dashed threshold line, pulsing breach halos, hollow amber `Replay` markers, **`15m` / `1h` / `6h` / `24h` / `All`** time-range selector, event trace panel, and **CSV / JSON export** (formula-injection safe).
- **Incidents:** SRE analytics strip (**MTTA**, **MTTR**, active backlog, clickable **top noisy devices**), checkboxes + **bulk Acknowledge / Resolve** toolbar with shared note, evidence + chronological timeline, and **CSV / JSON export**.
- **Productivity & alerts:** **`Ctrl+K` / `⌘K`** command palette, **URL-synced deep links** (`/devices/D5?range=1h`, `/incidents/12`, `/events?range=15m`), **`Pause live` / `Resume · N new`** stream toggle, opt-in **Sound chime & Browser notifications** popover, and keyboard shortcuts (`R` refresh, `1–7` switch tabs).

On a fresh local demo with the simulator still stopped, select **D1** on Overview.

1. Send **75°C**. The default temperature rule triggers above 80°C. No incident opens.
2. Send **95°C** and **96°C**. Wait for the first case to show two matches. Select **Inspect** to see both readings and the rule version.
3. Select **Acknowledge**. In Overview send **72°C** to represent recovery. Return to Incidents, inspect the acknowledged case, add a repair note and choose **Confirm resolution**.
4. Open Health to inspect delivery. The receiver writes to a local MySQL inbox. No email or SMS leaves this application. To demonstrate a failure, pause the inbox, create a new incident, then restore it promptly. The worker retries after about 1, 5 and 30 seconds. Exhausted retries are recorded as failed. The incident remains visible throughout.

## 3. Run the required simulator

The initial dashboard check can run alone. For the full evaluation, launch the Java simulator on the host in a separate terminal. Use the port of the **backend**, including `/api/v1` in the address.

**Standard Compose or native Windows** uses port 8096 by default.

```sh
java simulator/Simulator.java
```

**WSL launcher** uses port 8106. In PowerShell run both lines together.

```powershell
$env:API_URL='http://127.0.0.1:8106/api/v1'
java simulator/Simulator.java
```

For a custom port in a POSIX shell use `API_URL=http://127.0.0.1:8096/api/v1 java simulator/Simulator.java` with your port. A previously set `API_URL` overrides the default. In protected mode (`OPS_AUTH_ENABLED=true`), also set `OPS_KEY_D1`, `OPS_KEY_D2`, and `OPS_KEY_D3` in the simulator terminal so each device sends its matching `X-Device-Key` header. Keep the same terminal and working directory during the demonstration.

1. Wait for D1, D2 and D3 to send readings. Each device samples every five seconds.
2. Create an enabled **No contact** rule for D2 with a duration of **30 seconds**. Type `D2 off` in the simulator terminal. Watch the buffered count grow. One inactivity incident should appear after the threshold and the next worker scan.
3. Wait at least three minutes for the extended demonstration. Enter `D2 on`. The heartbeat restores contact and the saved events replay. Check Events for replay entries and Health for a drained queue. A fresh sample can arrive during the drain.
4. Try `D1 high`, `D1 repeat` or `D1 burst`. A repeat reuses the event ID. To test `D3 smoke`, first create a **Smoke detected** rule. Enter `quit` to stop. Disable the inactivity rule when finished.

The dashboard's offline badge uses a fixed 30-second threshold. Rule durations are independently configurable. Superseded readings and samples already over 60 seconds old at receipt stay in history without opening a live incident. See [the protocol and limitations](docs/08-Submission.md).

## 4. Verify or deploy

- [Reproduce the API, browser, restart and three-minute replay tests](docs/08-Submission.md#reproduce-tests-safely). These tests write fixtures. Use a disposable database.
- [Deploy for free (TiDB Cloud Starter + Render + Vercel)](docs/11-Free-Deploy.md) or [deploy the frontend](frontend/README.md) and [deploy the backend](backend/README.md) separately. Route `/api/` to the backend and disable HTTP buffering for the event stream.
- [Deployment, monitoring and scaling](docs/08-Submission.md#deployment-decision) and [demo rehearsal](docs/09-Interview.md).

## Upgrade and recovery
The original four tables stay untouched. On initial startup in an existing database, the new schema imports devices, readings, cases and evidence in one transaction. install_history records successful import. Old and new applications must not write concurrently. Archive the database before the first upgrade. Rehearse restore on another instance. A rollback to old tables lacks new readings, so export new data and reconcile before rolling back. A fresh empty database gets the same three devices and an 80°C default rule.
