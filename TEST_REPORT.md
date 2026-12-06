# Test report

Real-provider results are reported separately from mock/offline results. Source of truth: `evidence/poc/*.json`;
human-readable: `evidence/poc/REPORT.md` (`npm run poc -- report`).

## Phase 0 — 2026-12-05 (development environment: Claude Code Web, Ubuntu 24.04, x86_64, Docker 29.9.3, Node 22.23.5)

| Suite | Command | Result | Provider calls |
|---|---|---|---|
| Typecheck | `npm run typecheck` | PASS | none |
| Offline unit/fixture tests | `npm run poc -- mock-test` | 32/32 PASS | none |
| Container + native sandbox | `npm run poc -- sandbox-test` | 11/11 PASS | none |
| Live P11 (real CLIs, empty credentials) | `DIALECTIC_LIVE=1 npm run poc -- live-test --gate P11 --i-authorize-live-calls` | 3 PASS, quota NOT_RUN | none billed (no credential) |
| Live P01–P10, P12, P14 | owner-run | NOT_RUN | — |
| P13 deployment | `scripts/p13-deploy-check.sh` on target | BLOCKED here | — |

Notes
* Fixtures under `poc/fixtures/real/` are real CLI outputs without credentials; `synthetic/` ones are
  documentation-derived and labelled as such.
* A first sandbox-test run failed because of a harness bug (`/proc` is not mounted inside the Codex sandbox, so
  the capability check must run outside it); fixed and re-run. A first P11 run exposed a missing workspace
  ownership step and a too-coarse Codex classification; both fixed.

## W1 groundwork — 2026-12-05
| Suite | Command | Result |
|---|---|---|
| T-STATE (7), T-QUEUE (6), T-REPLAY (4) groundwork | `npm test` | 17/17 PASS (offline, no provider) |
These are foundation tests, not acceptance-test passes for any F-requirement.

## W1 server — 2026-12-05
| Suite | Command | Result |
|---|---|---|
| Server API + security (15): auth, cookie flags, rate limit, session revoke, Host/Origin/CSRF, Tailscale binding, discussions, 409 concurrency, interventions, 413, SSE via app, env/bind policy | `npm test` (`server/test/app.test.ts`) | 15/15 PASS (offline) |
| Backup before migration | `npm test` (`server/test/state.test.ts`) | PASS |
| Full suite | `npm test` | 65/65 PASS; `npm run typecheck` clean |
Offline only; no provider involved. Manual smoke: `npm run server -- set-password` + login over loopback.

## V0.1 code (W2–W5) — 2026-12-05
| Suite | Command | Result |
|---|---|---|
| Server, controller, observer, export, upload, SSE, security (incl. V0.1 review regressions) | `npm test` | 99/99 PASS |
| Browser UI T-UX (Playwright/Chromium: full flow on fake server, widths 320/375/768/1440, light+dark, keyboard, axe, reconnect) | `npm run build:web && npm run test:ui` | 1/1 PASS |
| Typecheck (server + web) | `npm run typecheck` | clean |
All provider turns in these suites come from the deterministic `FakeRunner`. **These are mock results; no real
provider end-to-end run has happened.** Live gates P01–P10, P12, P14 remain NOT_RUN.

## V0.2 code (W6) — 2026-12-05
| Suite | Command | Result |
|---|---|---|
| Full server suite incl. `server/test/w6.test.ts` (AT-021..026, 028, 029, 033..037, 039, 040, 043, 044, 077, 078) | `npm test` | 109/109 PASS |
| T-UX incl. notebook categories, pin, history, Files tab preview | `npm run build:web && npm run test:ui` | 1/1 PASS |
| Typecheck | `npm run typecheck` | clean |
Mock provider only; no real provider pass.

## V0.3 code (W7) — 2026-12-05
| Suite | Command | Result |
|---|---|---|
| Full server suite incl. `server/test/w7.test.ts` (AT-047..050, 053, 054, 056, 057; PDF parsed with pdfjs-dist, DOCX/ZIP with jszip, manifest hashes, determinism, redaction) | `npm test` | 115/115 PASS |
| T-UX incl. reviewed report, findings table, package options | `npm run build:web && npm run test:ui` | 1/1 PASS |
Mock provider only; no real provider pass.

## V0.4 code (W8) — 2026-12-05
| Suite | Command | Result |
|---|---|---|
| Full server suite incl. `server/test/w8.test.ts` (AT-059..069 / T-LIBRARY: FTS matching + deletion cleanup, filters/view, archive/restore, reopen epoch, branch snapshot isolation incl. parent deletion, backup under a concurrent writer, restore refusals on checksum/schema/count mismatch, API auth/CSRF) | `npm test` | 121/121 PASS |
| T-UX incl. library search highlight, favorite, tags, branch from notebook item with context preview, map, reopen dialog, backup; overflow + axe on Library/Settings | `npm run test:ui` | 1/1 PASS |
| Typecheck | `npm run typecheck` | clean |
Mock provider only; no real provider pass.

## V1.0 code (W9) — 2026-12-05
| Suite | Command | Result |
|---|---|---|
| Full server suite incl. `server/test/w9.test.ts` (AT-003, AT-019, AT-083, 30-round long run, review regressions H1/H2/L1/L2) | `npm test` | 128/128 PASS |
| T-UX incl. Status page (overflow + axe) | `npm run test:ui` | 1/1 PASS |
| Typecheck · secret scan · dependency audit | `npm run typecheck` · `npm run scan:secrets` · `npm run scan:deps` | clean · no findings · 0 vulnerabilities |
Mock provider only; **no real provider pass**. V1.0 release still requires the owner-run live gates, deployment on
the target, a real-provider end-to-end run and a restore rehearsal there (see DEVELOPMENT_STATUS.md).


## 1.0.0-rc.1 final audit — 2026-12-05
| Suite | Command | Result | Provider calls |
|---|---|---|---|
| Typecheck | `npm run typecheck` | PASS | none |
| Unit + integration (TEST-ONLY FakeRunner) | `npm test` | 140/140 PASS | none |
| Browser T-UX (Playwright, axe WCAG 2.2 AA light+dark, 320–1440 px, XSS probe, jump-to-turn) | `npm run test:ui` | 1/1 PASS | none |
| Container + native sandbox (incl. A05 tool switches) | `npm run poc -- sandbox-test` | 15/15 PASS (dev env, and CI Ubuntu 24.04 with AppArmor profile) | none |
| Secret scan / dependency audit / traceability | `npm run scan:secrets`, `npm run scan:deps`, `node scripts/check-traceability.mjs` | PASS | none |
| GitHub Actions CI | `.github/workflows/ci.yml` | 3/3 jobs green on the release branch | none |
| Live P01–P10, P12, P14; P13 | owner-run | NOT_RUN | — |

A FakeRunner pass is never a real-provider pass; requirement-level status: REQUIREMENTS_VERIFICATION_REPORT.md.

## 1.0.0-rc.7 — 2026-12-06 (interface language English/German, F-101)

| Suite | Command | Result | Provider calls |
|---|---|---|---|
| Typecheck | `npm run typecheck` | PASS | none |
| Unit + integration (TEST-ONLY FakeRunner) | `npm test` | 212/212 PASS | none |
| Browser T-UX + T-UX-DE + i18n | `npm run test:ui` | 5/5 PASS | none |
| Secret scan / requirements matrix | `npm run scan:secrets`, `node scripts/check-traceability.mjs` | no findings / OK, 101 | none |

New tests: `ui-test/i18n.test.ts` (AT-101, two tests), `ui-test/ui.test.ts` T-UX-DE, `server/test/w2.test.ts` AT-101.

## 1.0.0-rc.6 — 2026-12-06 (narrow follow-up fixes; feature freeze)

| Suite | Command | Result | Provider calls |
|---|---|---|---|
| Typecheck | `npm run typecheck` | PASS | none |
| Unit + integration (TEST-ONLY FakeRunner) | `npm test` | 208/208 PASS | none |
| Browser T-UX | `npm run test:ui` | 1/1 PASS | none |
| Secret scan / requirements matrix | `npm run scan:secrets`, `node scripts/check-traceability.mjs` | no findings / OK, 100 | none |

New test: "rc.6: Codex without a cache-write count is never a complete estimate" (`server/test/rc4.test.ts`). Changed expectation in `usage.test.ts`: the complete-estimate test now uses the current Codex shape with `cache_write_input_tokens`.

## 1.0.0-rc.5 — 2026-12-06 (targeted fix: cost bounds, owner usage criteria; feature freeze)

| Suite | Command | Result | Provider calls |
|---|---|---|---|
| Typecheck | `npm run typecheck` | PASS | none |
| Unit + integration (TEST-ONLY FakeRunner) | `npm test` | 207/207 PASS | none |
| Browser T-UX | `npm run test:ui` | 1/1 PASS | none |
| Secret scan | `npm run scan:secrets` | no findings | none |
| Requirements matrix | `node scripts/check-traceability.mjs` | OK, 100 requirements | none |
| Screenshot gallery | `npm run screenshots` | regenerated in `docs/screenshots/` | none |

New tests (`server/test/rc4.test.ts`, "rc.5:" prefix, 6, deterministic): cached input unknown → "≈" and the estimate
provably exceeds the true cost; gaps that only add cost (web-search count, long context, Claude 5-minute cache-write
assumption, unpriced model) → "≥"; Codex cache-write assumption and mixed gaps → "≈"; Claude cost difference with an
unknown price basis on either side → estimated, not reported; bounds in records, spans, aggregates, Markdown and CSV;
pre-rc.5 records read as "≈"; `usage-check` (CLI-reported totals vs. stored records, detects a wrong record).

## 1.0.0-rc.4 — 2026-12-06 (usage correctness & reliability pass, feature freeze)

| Suite | Command | Result | Provider calls |
|---|---|---|---|
| Typecheck | `npm run typecheck` | PASS | none |
| Unit + integration (TEST-ONLY FakeRunner) | `npm test` | 201/201 PASS | none |
| Browser T-UX (incl. mobile compact call log and chart caption at 390 px) | `npm run test:ui` | 1/1 PASS | none |
| Secret scan | `npm run scan:secrets` | no findings | none |
| Requirements matrix | `node scripts/check-traceability.mjs` | OK, 100 requirements | none |
| Screenshot gallery | `npm run screenshots` | regenerated in `docs/screenshots/` | none |

New tests: `server/test/rc4.test.ts` (18, deterministic): A=1000 / B without usage / C=3000 → no 2000 for C, span kept
once, D normal again; several gaps, never-sent calls, session start without usage, foreign native session; counter
reset, zero growth = known 0, unknown baseline field ≠ 0; native ref per call (controller run); Claude 1h split only
when provable, main-loop-only usage; cost completeness (cache categories, OpenAI cache write, web search, partial
multi-model, totals); Codex reroute; span outside the period; normalized time bounds and IANA/DST day grouping (API);
CSV span columns; restart backfill order and pre-ledger turns; historical report version vs. later records;
aggregates keep unknown parts visible; review findings (Claude lower bound, record order, borrowed native ref,
restart downtime, API vs. subscription spans); Observer instruction re-queued after a rejected notebook update.
Changed expectations in `usage.test.ts`: one (Codex web-search count is set by the recorder, unknown otherwise).

## 1.0.0-rc.3 — 2026-12-06 (Usage & Costs, mobile, RC.2 follow-ups)

| Suite | Command | Result | Provider calls |
|---|---|---|---|
| Typecheck | `npm run typecheck` | PASS | none |
| Unit + integration (TEST-ONLY FakeRunner) | `npm test` | 183/183 PASS | none |
| Browser T-UX (incl. Usage page at all widths/themes + axe, CSV, custom range, report usage, mobile sticky tabs at 390 px) | `npm run test:ui` | 1/1 PASS | none |
| Secret scan | `npm run scan:secrets` | no findings (349 files) | none |
| Requirements matrix | `node scripts/check-traceability.mjs` | OK, 100 requirements | none |
| Screenshot gallery (100 images) | `npm run screenshots` | written to `docs/screenshots/` | none |

New tests: `server/test/usage.test.ts` (16: CLI usage extraction for both providers, cumulative→delta after resume,
inconsistent/zero usage → not available, cost kinds, incomplete estimates, historical price version, every call kind
recorded exactly once incl. failed/quota/cancelled/restart, report-version as-of, migration from v10, filters, CSV
content and formula guard, API auth/validation), `server/test/rc3.test.ts` (brief edited before start → no
"direction revised" notice). Not covered offline: real CLI usage output (owner live run, OWNER_ACCEPTANCE_GUIDE.md step 7).

## 1.0.0-rc.2 — 2026-12-05 (flexible agents, premium UI)

| Suite | Command | Result | Provider calls |
|---|---|---|---|
| Typecheck | `npm run typecheck` | PASS | none |
| Unit + integration (TEST-ONLY FakeRunner) | `npm test` | 166/166 PASS | none |
| Browser T-UX (Chromium, 320/390/430/768/1024/1440, light+dark, axe WCAG 2.x A/AA, keyboard, reconnect, XSS) | `npm run test:ui` | 1/1 PASS | none |
| Secret scan | `npm run scan:secrets` | no findings | none |
| Screenshot gallery (76 images, 19 motifs × 4 variants) | `npm run screenshots` | written to `docs/screenshots/` | none |

New tests: `server/test/agents-flex.test.ts` (11: all role/provider/sign-in combinations, independent Observer, different
models of one provider, mixed sign-in, no billing substitution, credential queue, defaults/migration, frozen start,
key handling), `poc/test/runner.test.ts` (per-turn credential volume, CLI login policy, no key in env, `apiKeySource`
guard), `server/test/clearance.test.ts` (clearance per sign-in path), `server/test/observer-async.test.ts` (F-031).
Not covered offline: real CLI behaviour with API keys (live P09, owner).
