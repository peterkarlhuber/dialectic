# Development status

_Last updated: 2026-12-05 (session: Claude Code Web, Opus 5.5). Update this file at the end of every session._

| Item | Value |
|---|---|
| Current phase | **Phase 0 — M0 Technical Proof of Concept** |
| Current release version | none (0.0.1-poc harness only) |
| Last completed work packages | P0-A, P0-B (offline/sandbox part), P0-C (offline part) |
| In progress | P0-D prepared, live gates waiting for owner; **W1 groundwork** (store, state machine, journal, SSE replay, intervention queue) — `server/` |
| Last stable commit | see `git log` on branch `claude/project-thread-xrwafd` (evidence JSON records the exact SHA) |
| Requirements implemented / verified | 0 / 84 VERIFIED; 4 IN_PROGRESS (F-019, F-038, F-081, F-082 — W1 groundwork) |
| Failing tests | none (`npm test` 49/49: PoC 32 + server 17; sandbox-test 11/11 PASS) |

## PoC gate status (details: `evidence/poc/REPORT.md`)
* Live (real provider): **NOT_RUN** for P01–P10, P12, P14 (owner credentials + authorization required). P11 executed
  with real CLIs against empty credential volumes: auth/preflight checks PASS, quota part NOT_RUN → gate NOT_RUN.
* P13: BLOCKED here (needs target host + Tailscale) → `scripts/p13-deploy-check.sh`.
* Offline evidence PASS for P02, P07–P12; sandbox evidence PASS for P09 (dev environment, AMD64).

## Pending owner actions / sign-offs
1. ~~Terms acknowledgement~~ — **accepted by owner 2026-12-05** (project thread): automated personal use of own
   ChatGPT and Claude subscriptions via the unmodified official CLIs (docs/ANALYSIS.md §2.1). Owner also authorized
   Claude to push and merge.
2. **Run Phase 0 live on the target server** (`poc/README.md`): `scripts/poc-owner-setup.sh`, then
   `DIALECTIC_LIVE=1 npm run poc -- live-test --all --i-authorize-live-calls` (≈26 small turns on your subscriptions),
   `npm run poc -- report`, `scripts/p13-deploy-check.sh`; push or send back `evidence/poc/`.
3. **M0 acceptance** after reviewing the report.
4. Later at M1: accept the interim *direct, not reviewed* report in V0.1 (spec conflict C3).

## Technical blockers
* None in code. All remaining M0 gates depend on owner credentials / target host.

## Open findings
* SECURITY_REPORT #6 (seccomp namespace syscalls) accepted for PoC, revisit at M0 review.
* SECURITY_REPORT #7 residual (ICC on runner network; Docker embedded DNS).

## Next concrete tasks
1. Owner runs live gates; analyse evidence; replace synthetic Codex fixture with sanitized real captures (P07);
   confirm Codex web search config key (`web_search = "live"`) and effort values (P02/P03).
2. W1 continued: Fastify app shell with owner session auth + CSRF + Tailscale identity check, REST routes for
   discussions/brief/interventions/events (SSE) using `server/src/*`, snapshot+cursor route, backups before migration.
   Done so far: `server/src/{db,migrations,state,events,sse,interventions}.ts` with T-STATE/T-REPLAY/T-QUEUE tests.
3. After M0 acceptance: W2/W3 production adapters from `poc/src/adapters`.

## Key decisions
ADR-0001 runner isolation · ADR-0002 egress proxy · ADR-0003 runtime stack. Plan: `IMPLEMENTATION_PLAN.md`.
