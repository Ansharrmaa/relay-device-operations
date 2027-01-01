# Contributing

Thank you for helping improve Relay.

## Workflow
1. Create a short-lived branch from `main` (for example, `fix/deadlock-retry` or `docs/architecture-diagram`).
2. Keep commits focused and follow [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `test:`, `ci:`, `chore:`).
3. Open a pull request against `main` using the PR template and ensure CI passes.

## Local checks before opening a PR
- Backend: `mvn -B -f backend/pom.xml package`
- Frontend: `npm --prefix frontend ci && npm --prefix frontend run build`
- Simulator: `javac -d <temp-dir> simulator/Simulator.java`
- Compose config: `OPS_PASSWORD=placeholder docker compose -f compose.yaml config -q`

Run integration scripts in `tests/` **only** against an isolated test database, never against real or client data.

## Hygiene
- Never commit `.env`, `.local/`, `.simulator/`, `target/`, `frontend/node_modules/`, `frontend/dist/`, or `*.log`.
- Update `docs/` and `README.md` when behavior, API contracts, or setup steps change.
