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
| .\docker-local.ps1 up | Build and start the containers. Run after source changes. |
| .\docker-local.ps1 start | Reuse built images after stopping or rebooting. |
| .\docker-local.ps1 status | Show the three services. |
| .\docker-local.ps1 verify | Check the Java API, nginx page and three devices through the proxy. |
| .\docker-local.ps1 restart | Restart the backend only. |
| .\docker-local.ps1 down | Stop and remove the containers while retaining database data. |

A hidden WSL process waits for the frontend to stop. It keeps Ubuntu available when no terminal is open. The launcher generates .local/compose.env on first use. Keep this file private and retain it with the existing volume. The source archive excludes it. A new installation generates its own password. The local launcher enables demo controls. Do not expose this unauthenticated build publicly.

To use the separate Java simulator with Docker, set $env:API_URL='http://127.0.0.1:8106/api/v1' before running java simulator/Simulator.java. Without the override it targets the native API on port 8096.

## Observed verification
- Both Dockerfiles built from source. MySQL passed an authenticated query before the API started. The browser received the React site and API through nginx.
- The workflow through port 5183 passed threshold boundaries, duplicate and conflicting IDs, incident grouping, notification retries, independent rules, stale edits, silence detection, burst ingestion and delayed replay.
- The API contract test traversed 106 distinct events and four incidents before the browser exercise. Oversized requests and invalid cursors were rejected.
- The Chrome test passed pagination, cross-window updates, offline action blocking, reconnection and mobile widths. It created and resolved a fifth incident.
- After removing and recreating all three containers, the latest event ID and five incidents persisted. Both the proxy and readiness endpoint responded. Test data is retained in the Docker volume.

This is a local demonstration. No public hosting, authentication or external email delivery was added.
