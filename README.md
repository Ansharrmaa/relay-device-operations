# Appscrip • Relay operations

Independent applications, one repository. The React site calls /api/v1 through a proxy. The Java API talks to MySQL. The simulator is optional and runs separately.

## Local Windows setup
Use JDK 21+, Maven 3.9, Node 22 and MySQL Server 8. The included MySQL launcher assumes mysql.exe and mysqld.exe in the same folder on PATH. From the project root open separate PowerShell terminals.

1. Database — run .\local-db.ps1 only when the project database is stopped. It starts a private MySQL data directory in .local on 127.0.0.1:33841. Keep this folder private. It contains data and credentials. Wait for ready for connections.
2. Backend — run .\backend\run.ps1 from the root. Check http://127.0.0.1:8096/actuator/health/readiness and http://127.0.0.1:8096/api/v1/overview. No frontend build is required.
3. Frontend — run npm.cmd --prefix frontend ci once, then npm.cmd --prefix frontend run dev. Open http://127.0.0.1:5173. The dev proxy targets the API on 8096.
4. Optional simulator — java simulator/Simulator.java in an interactive terminal. Type D2 off, D2 on, D1 high, D3 smoke, D1 repeat, D1 burst or quit. Each active device normally produces one reading every five seconds. A .simulator folder retains unconfirmed messages.
5. Stop simulator, frontend, API and finally database with Ctrl+C in their launching terminals. If already running, use the links instead of starting duplicates.

## Three-minute demo
- Stop automatic sampling for a predictable walkthrough. On Overview choose Delhi. Send 75, 95 and 96°C. Open Incidents. The original 80°C rule groups the two high readings into one case with two links.
- Inspect, acknowledge, then send 72°C. The human resolves the incident from the incident detail. Check Health for delivery status.
- In Rules create an inactivity rule for D2 with a 30-second duration. Start the simulator, wait for first contact and enter D2 off. After 40 seconds inspect the case, then enter D2 on and check replay. The dashboard badge uses a separate fixed 30-second threshold.
- Health can pause the simulated receiver. A new alert stays visible while delivery retries. Restore the receiver before the last retry.

## Independent deployment
Docker Engine and Compose were tested on Ubuntu in WSL 2. From Windows PowerShell in this project run .\docker-local.ps1 up for the first build. Open http://127.0.0.1:5183/ and use port 8106 for the API. The launcher uses its own Compose project, credentials and MySQL volume, so the native setup above can run independently. See docs/10-Docker.md for lifecycle commands and verification.

For other Docker hosts (macOS / Linux / Windows), copy `.env.example` to `.env`, set `OPS_PASSWORD` to a strong private value (keep `OPS_DEMO=false` outside local demos), and run:

```sh
docker compose --env-file .env up --build
```

The default configuration uses ports `5173` and `8096`, waits until backend readiness passes before starting nginx, and disables demo controls. Override `UI_PORT` and `API_PORT` in `.env` to avoid conflicts. Use `docker compose down` to stop without deleting the volume.

## Upgrade and recovery
The original four tables stay untouched. On initial startup in an existing database, the new schema imports devices, readings, cases and evidence in one transaction. install_history records successful import. Old and new applications must not write concurrently. Archive the database before the first upgrade. Rehearse restore on another instance. A rollback to old tables lacks new readings, so export new data and reconcile before rolling back. A fresh empty database gets the same three devices and an 80°C default rule.

## Tests
Use a separate test database and a dedicated API with demo mode enabled and no active incidents, simulator or other writers. Set TEST_API to its full URL ending in /api/v1 and run node tests/workflow.mjs. It writes fixtures, changes demo receiver state and creates disabled test rules. Do not run against client data. The restart test requires a packaged JAR, JAVA_HOME, OPS_PASSWORD and SPRING_DATASOURCE_URL pointing to an isolated MySQL instance on 127.0.0.1:33842. Stop the test API first, then run node tests/restart.mjs from the project root.

Review docs/07-Implementation.md for differences between planning and implementation.
