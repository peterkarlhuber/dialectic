# Levuvo Dialectic

Two minds. New perspectives.

Private, self-hosted personal discovery workspace: two AI agents discuss your question while an Observer keeps a living
notebook and writes a reviewed report. Each role (Analyst, Explorer, Observer) chooses its own provider (OpenAI via the
Codex CLI or Anthropic via Claude Code), sign-in method (your subscription or an API key), model and effort.
Approved baseline: UJ-01–UJ-11, F-001–F-084, addenda F-085–F-092 (2026-12-05) and F-093–F-100 (Usage & Costs, mobile; 2026-12-06).

Screenshots (sample data, FakeRunner): [`docs/screenshots/README.md`](docs/screenshots/README.md)

**Status: 1.0.0-rc.7 — release candidate, not released.** Interface in English or German (switch in the sidebar or Settings). All requirements are implemented and pass offline tests and
CI; nothing is verified against real providers yet. The release waits for the owner steps in
`OWNER_ACCEPTANCE_GUIDE.md` (live PoC on the target server, deployment, real use, acceptance). See
`RELEASE_READINESS.md`.

## Install (owner server)
Host needs only Docker with Compose (no Node.js/npm). Source in `~/src/dialectic`, operation in `~/docker/dialectic`.
```sh
docker build -t dialectic-app:local -f deploy/Dockerfile.app .            # + runner and harness images, see the guide
scripts/dialectic.sh install && scripts/dialectic.sh login && scripts/dialectic.sh poc && scripts/dialectic.sh up
sudo tailscale serve --bg --https=443 http://127.0.0.1:8787               # by hand, tailnet only
```
Details: `INSTALLATION_GUIDE.md`; updates: `~/docker/dialectic/update.sh` (`deploy/update.sh`). No public ports, no Tailscale Funnel. API billing only for roles you explicitly set to an API key (never automatic).

## Develop
```sh
npm ci && npm run typecheck && npm test && npm run test:ui     # offline, TEST-ONLY fake provider
npm run poc -- sandbox-test                                    # needs Docker + the runner image, no provider
```
Start with `CLAUDE.md`, `spec/README.md` and `DEVELOPMENT_STATUS.md`.

## Repository map
- `spec/` approved product specification (do not modify silently)
- `DEVELOPMENT_STATUS.md` current state; `REQUIREMENTS_TRACEABILITY.json` requirement status (readable: `REQUIREMENTS_VERIFICATION_REPORT.md`)
- `FINAL_ENGINEERING_AUDIT.md`, `RELEASE_READINESS.md`, `OWNER_ACCEPTANCE_GUIDE.md`
- `server/` Fastify/SQLite backend; `web/` React/Vite UI; `ui-test/` browser tests
- `poc/` Phase 0 harness (runner image, policies, live gates); `evidence/poc/` sanitized evidence
- `deploy/` Docker Compose, app image, `.env.example`; `scripts/dialectic.sh` owner command
- Guides: `INSTALLATION_GUIDE.md`, `DEPLOYMENT_GUIDE.md`, `USER_GUIDE.md`, `BACKUP_RESTORE_GUIDE.md`, `TROUBLESHOOTING.md`
- Usage and API cost capture: `docs/USAGE_AND_COSTS.md`
- Reports: `SECURITY_REPORT.md`, `TEST_REPORT.md`, `KNOWN_LIMITATIONS.md`, `CHANGELOG.md`; `docs/` analysis and ADRs
