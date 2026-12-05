# Levuvo Dialectic

Two minds. New perspectives.

Private, self-hosted personal discovery workspace. Approved product baseline: UJ-01–UJ-11 and F-001–F-084. Status: **V0.3 code complete, unreleased** — server, web UI and deployment exist and pass offline tests with a fake provider; live provider gates (`poc/`) await owner execution, so nothing is verified against real providers yet. See `DEVELOPMENT_STATUS.md`.

Start with `CLAUDE.md` and `spec/README.md`. The real CLI proof of concept is a mandatory release gate. All approved functionality remains in the V1.0 scope; no silent feature removal or provider/billing fallback.

## Repository map
- `spec/` approved product specification (do not modify silently)
- `DEVELOPMENT_STATUS.md` current state and next steps (start here when resuming)
- `IMPLEMENTATION_PLAN.md`, `REQUIREMENTS_TRACEABILITY.json` plan and requirement status
- `server/` Fastify/SQLite backend (`server/src`, tests in `server/test`)
- `web/` React/Vite UI; `ui-test/` browser tests (T-UX)
- `deploy/` Docker Compose, app image, `.env.example`
- `INSTALLATION_GUIDE.md`, `DEPLOYMENT_GUIDE.md`, `USER_GUIDE.md`, `BACKUP_RESTORE_GUIDE.md`, `TROUBLESHOOTING.md`
- `poc/` Phase 0 harness (`poc/README.md` for owner steps)
- `evidence/poc/` sanitized test evidence and generated report
- `docs/` analysis and ADRs; `SECURITY_REPORT.md`, `TEST_REPORT.md`, `KNOWN_LIMITATIONS.md`, `CHANGELOG.md`
