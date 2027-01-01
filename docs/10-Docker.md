# Appscrip Docker deployment

Docker Engine 29.1.3, Compose 2.40.3 and Buildx were installed in the existing Ubuntu 24.04 distribution under WSL 2. Docker Desktop is not needed. The Windows launcher invokes Docker inside Ubuntu as root. Run it only from the trusted project folder.

## Open the local demo
- Dashboard and nginx API proxy — http://127.0.0.1:5183/
- Spring Boot readiness — http://127.0.0.1:8106/actuator/health/readiness
- MySQL 8.4 is internal to the Compose network. The relaylocal_mysql_data volume belongs to this deployment only.

## PowerShell commands
From the Appscrip project folder use one command at a time.

| Command | Effect |
|---|---|
| .\docker-local.ps1 up | Build and start the containers in demo mode. Run after source changes. |
| .\docker-local.ps1 up -Auth | Enable protected mode (`OPS_AUTH_ENABLED=true`) with six generated private credentials in `.local/compose.env`, then build and start. |
| .\docker-local.ps1 start | Reuse built images after stopping or rebooting. |
| .\docker-local.ps1 status | Show the three services. |
| .\docker-local.ps1 verify | Check the Java API, nginx page and three devices through the proxy. |
| .\docker-local.ps1 restart | Restart the backend only. |
| .\docker-local.ps1 down | Stop and remove the containers while retaining database data. |

A hidden WSL process waits for the frontend to stop. It keeps Ubuntu available when no terminal is open. The launcher generates .local/compose.env on first use. Keep this file private and retain it with the existing volume. The source archive excludes it. A new installation generates its own password. The local launcher enables demo controls. Do not expose this unauthenticated build publicly.

To use the separate Java simulator with Docker, set $env:API_URL='http://127.0.0.1:8106/api/v1' before running java simulator/Simulator.java. Without the override it targets the native API on port 8096.

## Other Docker hosts

Follow the [standard Compose path](../README.md#1-start-the-platform) on a host with Docker Compose v2. The default API and UI ports are 8096 and 5173. Both are bound to loopback. The default demo setting is off. On a private demo only, set `OPS_DEMO=true` in the deployment's `.env` and run the Compose startup command again. This exposes the test buttons and simulated receiver controls. The command-line simulator runs on the host with a JDK and the correct `API_URL`.

## Verification

The [submission test record](08-Submission.md#verification-record) covers the release checks. The isolated deployment used temporary database volumes and separate ports to avoid writing fixtures into the normal demo. Both Dockerfiles built from source. MySQL passed an authenticated query before the backend started. Chrome reached the React site, API and event stream through nginx.

The WSL launcher retains its own volume across `down` and `up`. A previous persistence check confirmed the latest event and five cases survived recreation. A generic Compose deployment uses a separate volume for each project name. Preserve the matching password and back up data before upgrades.

The prototype is local. There is no hosted public URL, staff login, device authentication or external email service.
