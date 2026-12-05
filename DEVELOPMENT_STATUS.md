# Development status

_Last updated: 2026-12-05 (session: Claude Code Web, Opus 5.5). Update this file at the end of every session._

| Item | Value |
|---|---|
| Current phase | **V1.0 code complete (unreleased)** — all owner-dependent gates pending (live PoC, target deployment, real E2E, sign-offs) |
| Current release version | none released; code at 1.0.0-dev (no release before live gates pass) |
| Last completed work packages | P0-A..C (offline parts), W1–W9 (server, brief/config, controller, observer/report/export, web UI, deploy, guides, Living Knowledge, reviewed synthesis + document exports, connected discovery, V1.0 hardening) |
| In progress | nothing in code; waiting for owner-run gates (deferred by owner) |
| Last stable commit | see `git log` on branch `claude/project-thread-xrwafd` (evidence JSON records the exact SHA) |
| Requirements implemented / verified | 0 / 84 VERIFIED; 84 IMPLEMENTED (none VERIFIED: verification needs real-provider evidence on the target) (see REQUIREMENTS_TRACEABILITY.json) |
| Failing tests | none (`npm test` 128/128, `npm run test:ui` 1/1 T-UX, `npm run typecheck` clean; all offline / fake provider) |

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

## Owner decision 2026-12-05: continue without the live test run
Peter instructed (project thread, 10:45 Europe/Vienna) to continue development without waiting for the live PoC run.
Consequences, kept explicit: all live gates stay **NOT_RUN**; production code that relies on CLI behaviour (adapters,
runner, controller turns) is built against the PoC adapters and documented CLI surface but is **unverified**; no
requirement depending on real provider behaviour may become VERIFIED; **no V0.1 release** (M1) before the live gates
pass on the target. This supersedes the CLAUDE.md sequencing rule only by explicit owner instruction.

## Owner decision 2026-12-05 10:49: autonomous to V1.0
Peter: "Bitte autonom bis version 1 abschließen. Alle meine Tests und ausführungen holen wir später nach."
→ Work continues through W2–W9 without stopping for owner runs/sign-offs. Owner-dependent items (live gates,
M0–M5 acceptance, target-host deployment, real-provider E2E) are collected under *Pending owner actions* and stay
NOT_RUN/pending; requirements whose acceptance needs real providers stay at most IMPLEMENTED, never VERIFIED.

## Technical blockers
* None in code. All remaining M0 gates depend on owner credentials / target host.

## Open findings
* SECURITY_REPORT #6 (seccomp namespace syscalls) accepted for PoC, revisit at M0 review.
* SECURITY_REPORT #7 residual (ICC on runner network; Docker embedded DNS).

## V0.1 code (W2–W5) — 2026-12-05
Setup checks, preferences, brief + attachments, config presets/snapshot, editable prompts, capability registry,
controller (independent/sequential start, reveal barrier, alternation, adaptive/fixed/manual, limits, pause/interrupt/
resume/end, restart recovery, UNKNOWN handling), Observer notebook + direct final report (labelled *not reviewed*),
Markdown/JSON export, React UI (Studio, Configure, Workspace, Notebook, Report, Library, Settings), Docker Compose +
Tailscale Serve deployment, guides. Independent review (13 findings, incl. 1 critical auth bypass) fixed with
regression tests — see SECURITY_REPORT.md "V0.1 review". Everything provider-facing is tested with the FakeRunner
only; **no real provider pass**.

## V0.2 code (W6) — 2026-12-05
Profile categories, registers with search/pins/history, disagreement and rejected handling, historical notebook,
sources (mentioned/retrieved from recorded events; claim-checked derived), versioned artifacts with preview/download,
Observer/notebook-item/targeted interventions, edit-before-claim and revisions, mid-run files and objective revisions,
live cadence and model/effort changes at the next turn. FakeRunner tests only.

## V0.3 code (W7) — 2026-12-05
Final synthesis draft → two independent reviews of the same draft hash → exactly one Observer revision disposing every
finding (re-entrant stages, budget-aware labels), structured findings table (migration v7), owner-requested report
revisions as jobs, provenance appendix, PDF/DOCX (formulas as disclosed LaTeX source) and ZIP research package with
SHA-256 manifest. Final reserve minimum relaxed to 1 min per planned final turn so the spec's quick preset (5 min,
4 turns) is valid.

## V0.4 code (W8) — 2026-12-05
FTS5 library search (migration v8: search_index, favorites, tags, manifests, branches) over brief versions, committed
messages, notebook items and reports, kept in the same transaction as the source rows and backfilled at start;
favorites/tags/filters/sort with a saved default view; archive/restore; controlled deletion (preview + versioned
confirm token, no cascade to branches, index/workspace/blob cleanup serialized with backups); reopen with explicit
added rounds/minutes into a new epoch (fresh native sessions, full transcript and workspace files carried over,
continuity notice, reports kept); branches from discussion/item/message with minimal/relevant/complete/custom context,
preview before launch, immutable snapshot (sha256 manifest + child-owned copies); discovery map tree; consistent
backup (VACUUM INTO + referenced blobs + manifest, credentials excluded) via UI/CLI and offline verified restore into
empty staging (`npm run server -- restore <backup> <staging>`). FakeRunner tests only.

## V1.0 code (W9) — 2026-12-05
System status page (F-083), profile validation, AT-003/AT-019 tests, 30-round long-run test, secret scan + dependency
audit (clean), independent review of V0.2–V0.4 code with 8 findings fixed (SECURITY_REPORT.md "V1.0").

## V1.0 release checklist (all owner-dependent, in this order)
1. Phase 0 live gates on the target (`poc/README.md`), then M0 acceptance.
2. Deploy on the target (`DEPLOYMENT_GUIDE.md`, `scripts/p13-deploy-check.sh`), run Setup checks until all verified,
   verify the model/effort pairs you want (one tiny real call each).
3. Real-provider end-to-end runs: one Quick discussion per profile family incl. review, reopen and branch; record
   evidence (`npm run poc -- report`) — only then may requirements move to VERIFIED.
4. Restore rehearsal on the target (`BACKUP_RESTORE_GUIDE.md`).
5. Owner release approval (M1…M5 sign-offs) → tag v1.0.0.

## Next concrete tasks
1. Owner: the release checklist above. Code: fix whatever the live gates reveal (adapter event shapes, Codex model
   echo, effort flags on resume, quota/auth classification).
2. Owner (later): live gates, deployment on target, real-provider E2E; replace synthetic Codex fixtures (P07).

## Key decisions
ADR-0001 runner isolation · ADR-0002 egress proxy · ADR-0003 runtime stack. Plan: `IMPLEMENTATION_PLAN.md`.
