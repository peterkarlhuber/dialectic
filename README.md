# Levuvo Dialectic

Two minds. New perspectives.

Private, self-hosted personal discovery workspace: two AI agents (OpenAI Codex and Anthropic Claude Code, through
their official CLIs and your own subscriptions) discuss your question while an Observer keeps a living notebook and
writes a reviewed report. Approved baseline: UJ-01–UJ-11 and F-001–F-084.

**Status: 1.0.0-rc.1 — release candidate, not released.** All requirements are implemented and pass offline tests and
CI; nothing is verified against real providers yet. The release waits for the owner steps in
`OWNER_ACCEPTANCE_GUIDE.md` (live PoC on the target server, deployment, real use, acceptance). See
`RELEASE_READINESS.md`.

## Install (owner server)
```sh
scripts/dialectic.sh install && scripts/dialectic.sh login && scripts/dialectic.sh poc && scripts/dialectic.sh up
```
Details: `INSTALLATION_GUIDE.md`. No public ports, no Tailscale Funnel, no API billing.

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
- Reports: `SECURITY_REPORT.md`, `TEST_REPORT.md`, `KNOWN_LIMITATIONS.md`, `CHANGELOG.md`; `docs/` analysis and ADRs
