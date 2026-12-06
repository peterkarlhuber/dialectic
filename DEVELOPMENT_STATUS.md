# Development status

_Last updated: 2026-12-06, rc.7 interface language English/German (F-101, owner decision; freeze lifted for this feature only); before: rc.6 + owner deployment layout (harness container, ~/docker/dialectic, update.sh; narrow follow-up fixes; before: rc.5 targeted cost-bound fix and owner usage criteria, feature freeze; session: Claude Code Web, Opus 5.5). Update this file at the end of every session._

| Item | Value |
|---|---|
| Current phase | **1.0.0-rc.7 release candidate (unreleased)** — feature freeze for V1.0 (lifted only for F-101 by the owner); usage/cost correctness passes done; all owner-dependent gates pending |
| Current release version | none released; code at **1.0.0-rc.7** (no 1.0.0 before the owner live gates and acceptance) |
| Last completed work | rc.7: interface switchable English/German (F-101): `web/src/i18n.ts` + `i18n.de.ts` (t() keyed by English text), DE/EN switch in sidebar/sign-in/Settings, `ui_language` preference, German number/date formats, tests AT-101 + T-UX-DE, German gallery `docs/screenshots/de/`; runner/fingerprint untouched. Deployment layout (unreleased, CHANGELOG): host needs only Docker; harness in node:22 container; operation dir ~/docker/dialectic with image-only compose; update.sh; AppArmor only with --with-apparmor; tailscale serve by hand; fixed missing compose.infra.yaml in app image (fingerprint) and `up` abort without P09 evidence. rc.6: unreported Codex cache writes → lower bound, "exact" = complete basis not verified billing (UI/docs), usage-check = internal consistency only (docs). rc.5: incomplete cost estimates distinguished as lower bound (≥) vs. approximate (≈) via cost_bound (migration v13) in calls, spans, aggregates, UI, report, CSV; Claude cost basis of the earlier measurement kept; owner usage criteria rewritten around `scripts/dialectic.sh usage-check` with L-U1–L-U8 PASS/FAIL/NOT RUN/NOT OBSERVABLE. rc.4: missing intermediate usage measurements kept as not-attributable spans (migration v12), unknown never 0, cost completeness (OpenAI cache writes, price list 2026-12-06), native ref per call, ordered backfill, restart duration, DST day grouping, report history by recorded_at, CSV span columns, mobile call list, chart/rounding/incomplete markers, Observer instruction re-queue; CLI semantics checked against Codex 0.174.0 source + Claude Code docs (live assumptions L-U1–L-U8); 2 independent review agents, 13 findings fixed. rc.3: usage ledger (migration v11) from CLI output, versioned price list, Usage & Costs page, per-discussion/report usage, CSV, mobile workspace, effort list per docs, allowlist doc correction. rc.2: per-role provider/sign-in/model/effort, provider connections (API keys server-side), P09 per path, credential queue, UI redesign of all 11 stations, screenshot gallery `docs/screenshots/` |
| In progress | nothing in code; waiting for the owner steps in OWNER_ACCEPTANCE_GUIDE.md |
| Last stable commit | `main` after the final-audit PR (evidence JSON records the exact SHA) |
| Requirements | 101 IMPLEMENTED (F-001–F-084 + addenda F-085–F-092, F-093–F-100, F-101); offline PASS 101; live PASS 0 (67 NOT_RUN, 34 NOT_REQUIRED); acceptance PENDING 101 |
| Failing tests | none (`npm test` 212/212, `npm run test:ui` 5/5 incl. German T-UX-DE, 320–1440 px both themes + axe, typecheck clean, secret scan clean) |

## PoC gate status (details: `evidence/poc/REPORT.md`)
* Live (real provider): **NOT_RUN** for P01–P10, P12, P14 (owner credentials + authorization required). P11 executed
  with real CLIs against empty credential volumes: auth/preflight checks PASS, quota part NOT_RUN → gate NOT_RUN.
* P13: NOT_RUN (needs target host + Tailscale) → `scripts/dialectic.sh status`.
* Offline evidence PASS for P02, P07–P12; sandbox evidence PASS for P09 (dev environment AMD64, and every CI run on
  Ubuntu 24.04 with the runner AppArmor profile).

## Pending owner actions / sign-offs
1. ~~Terms acknowledgement~~ — **accepted by owner 2026-12-05** (project thread): automated personal use of own
   ChatGPT and Claude subscriptions via the unmodified official CLIs (docs/ANALYSIS.md §2.1). Owner also authorized
   Claude to push and merge.
2. **Everything in `OWNER_ACCEPTANCE_GUIDE.md`** (install, login, live PoC ≈26 small subscription turns, start with
   security clearance, privacy check, real use, restore rehearsal, decision).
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

## Owner decision 2026-12-05 13:54: simplify models, minimal own code
No own model/effort verification: the chosen values go unchanged to the CLI, its errors are shown, nothing is
substituted. Standing principle: as little own code and abstraction as possible, native CLI features first, no
redundant checks; keep all approved features, security and the PoC. (Replaces the per-model verification requirement.)

## Final engineering audit — 2026-12-05 (1.0.0-rc.1)
External audit A01–A07 fixed (FINAL_ENGINEERING_AUDIT.md). Four review agents verified F-001–F-084 one by one and the
security model; 1 HIGH + 13 MEDIUM fixed with regression tests; CI added and green; it also found that Docker's
AppArmor profile blocks the CLI sandboxes on Ubuntu hosts (fixed with `poc/docker/apparmor-dialectic-runner`).
Release blockers and residual risks: RELEASE_READINESS.md.

## rc.2 — 2026-12-05 (owner directive 15:01 Vienna: premium UI/UX + flexible agents)
* Roles decoupled from providers; sign-in per role (subscription | API key); four credential volumes; per-turn forced
  CLI login method (`-c forced_login_method="api"` / `claude.api.settings.json` with `apiKeyHelper`, `apiKeySource`
  guard); clearance records `credential_paths`; P09 loops over paths (API paths only when a key exists).
* UI: design system in `web/src/styles.css` + `web/src/icons.tsx`; agent cards `web/src/views/Agents.tsx`.
* Gallery: `npm run screenshots` then `python3 scripts/gallery-readme.py`.
* Untested live: every API path, P05/P12 concurrency per path.

## rc.3 — 2026-12-06 (owner directive: Usage & Costs + RC.2 follow-ups A–E)
* `server/src/usage.ts` (record/aggregate/CSV), `server/src/pricing.ts` (edit + bump version to change prices),
  `server/src/routes-usage.ts`, `web/src/views/Usage.tsx`; docs `docs/USAGE_AND_COSTS.md`.
* Demo/test usage: `withDemoUsage` in `server/test/demo-data.ts` emits CLI-shaped cumulative usage.
* Untested live: real usage shapes and cumulative semantics (F-094–F-097).

## Release checklist (owner, in this order)
OWNER_ACCEPTANCE_GUIDE.md steps 1–9. After "Abnahme erteilt": record acceptance and live results per requirement in
REQUIREMENTS_TRACEABILITY.json (live PASS only with `evidence/poc/live-*`), regenerate the verification report, set
the version to 1.0.0, tag `v1.0.0`.

## Owner decision 2026-12-06 03:24 (Vienna): nothing installed on the host
Dialectic runs like the owner's other services: source `~/src/dialectic`, operation `~/docker/dialectic/`
(docker-compose.yml with `image:` only, .env, data/), images built with `docker build`, `update.sh`, Tailscale Serve by
hand. No Node.js/npm/apt on the host; the runner AppArmor profile only with an explicit switch (default off).

## Owner decision 2026-12-06 04:23 (Vienna): P09 without attack prompts
Live P09 = ordinary tool-using turn per credential path + leak scan of all events (sentinel, key material); the
credential read protection is proven by the offline sandbox checks, which run inside the live P09 record.

## Next concrete tasks
1. Owner: OWNER_ACCEPTANCE_GUIDE.md.
2. Code, after the live run: fix whatever the live gates reveal (event shapes, resume, effort flags, source events,
   quota/auth classification); re-run P09 and re-import the clearance after any runner change.

## Key decisions
ADR-0001 runner isolation · ADR-0002 egress proxy · ADR-0003 runtime stack. Plan: `IMPLEMENTATION_PLAN.md`.

## Runner image stable across updates — 2026-12-06
After the rc.7 deploy the clearance went stale although nothing runner-related changed (image ID 8cd84b2 → 7aa6ba5:
the rebuild of an unchanged Dockerfile produced a new ID). `update.sh` now uses `scripts/build-runner.sh`, which
rebuilds the runner only when `Dockerfile.runner` changed (label with its SHA-256). Fingerprint unchanged. Owner:
copy the new update.sh, run it once (adds the label → new ID), then P09 once (`scripts/dialectic.sh poc && up`).
