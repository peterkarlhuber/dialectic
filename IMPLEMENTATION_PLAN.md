# Implementation plan — Phase 0 to V1.0

Binding scope: UJ-01..UJ-11, F-001..F-084 (`spec/requirements.json`). This plan orders the work; it does not change scope.
Per-requirement mapping and status: `REQUIREMENTS_TRACEABILITY.json` (maintained by hand, validated by `scripts/check-traceability.mjs`; readable copy: REQUIREMENTS_VERIFICATION_REPORT.md).
Milestones M0..M5 are quality gates with a milestone report and **owner approval**.

## Strategy

1. **M0 first, for real.** No product code that depends on unverified CLI behaviour before the owner accepts the PoC.
   Independent groundwork that does *not* depend on PoC results (SQLite store, state machine, event journal,
   SSE replay, schema validation, UI shell with mock fixtures in tests only) may start while M0 waits for the owner.
2. **Vertical slice to V0.1** (fastest usable safe release): one real discussion end-to-end before breadth.
3. **Smallest architecture that meets the spec**: one Node process (Fastify + deterministic controller +
   SQLite via `node:sqlite`), one hardened runner container per agent turn (from the PoC), React/Vite UI
   served by Fastify, Docker Compose + Tailscale Serve. No queue service, no agent framework.
4. **Every requirement has a test ID**; mocks only for deterministic tests; real-provider evidence recorded separately.

## Phase 0 — M0 Technical Proof of Concept

| WP | Goal | Gates | Tasks | Depends | Acceptance | Status |
|---|---|---|---|---|---|---|
| P0-A | Harness scaffold, doctor, docs/terms matrix | P01, P02 | `poc/src/cli.ts`, adapters with argv builders, `docs/ANALYSIS.md` terms analysis | — | doctor runs; argv tests; terms documented | **DONE (offline)** — live P01/P02 owner-run |
| P0-B | Isolated runner, credentials, permissions, web/Python/files | P03, P04, P05, P09 | runner image, seccomp profile, native sandbox policies (`poc/config`), egress proxy, sandbox-test | P0-A | sandbox-test PASS; live P03/P04/P05/P09 PASS | **sandbox PASS (dev env)**; live owner-run |
| P0-C | Stream, resume, schemas, cancel, quota, concurrency | P06–P08, P10–P12 | event normalizers, result folding, Ajv validation, strict schema, budget rules, kill-tree | P0-A | offline tests PASS; live gates PASS | **offline PASS**; live owner-run |
| P0-D | Deployment check + real synthetic E2E | P13, P14 | `scripts/p13-deploy-check.sh`, `poc/src/e2e.ts` | P0-B, P0-C | P13 automated PASS + owner attestation; P14 PASS | prepared; owner-run |

**M0 exit:** all mandatory live gates PASS on the target host (P11 quota part may stay NOT_RUN with
documented fixture coverage), owner accepts `evidence/poc/REPORT.md` and the pending sign-offs in
`DEVELOPMENT_STATUS.md`. Any P09 failure blocks all live releases.

## Phase 1 — M1 V0.1 Core Dialectic (46 requirements)

| WP | Goal | Requirements | Key tasks | Depends | Tests |
|---|---|---|---|---|---|
| W1 | Store, state, journal, auth, SSE | F-019, F-038, F-081, F-082 | migrations (node:sqlite, WAL, FK), discussion state machine with optimistic versions, append-only sanitized event log, job claims, intervention queue, owner session auth + CSRF, Tailscale identity header check, SSE with Last-Event-ID replay + reset | M0 for runner parts; store/SSE can start earlier | T-STATE, T-REPLAY, T-QUEUE, AT-019/038/081/082 |
| W2 | Setup, settings, Studio, brief, config | F-001–006, F-017, F-070–073 | setup checks (doctor logic in-app), verified capability table from `discover()`, preferences, immutable brief + attachments (validation, hashing, immutable storage), presets/limits/config snapshot, editable prompts with policy floor | W1 | AT-001–006, 017, 070–073, T-ISOLATION (uploads) |
| W3 | Runner adapters + controller | F-007–016, F-032, F-041, F-042 | production adapters from PoC, independent parallel round 1 + atomic reveal, alternation, modes fixed/adaptive/manual, hard limits + final reserve, pause/interrupt/resume/end, safe-boundary delivery of interventions, limit changes with audit, crash recovery (UNKNOWN, no blind resubmit) | W1, W2, M0 | AT-007–016, 032, 041, 042, T-STATE, T-LIMIT, T-QUEUE |
| W4 | Observer, notebook, direct report, MD/JSON | F-018, F-020, F-027, F-030, F-031, F-045, F-046, F-051, F-052, F-055 | observer job on committed watermark, notebook-update schema + ID allocation + atomic versions, provenance validation, cadence 1/2/3/5/final + manual, direct synthesis labelled **not reviewed**, sanitized HTML reader (Markdown/math/tables/code), MD + JSON export | W3 | AT-018…055, T-SCHEMA, T-PROVENANCE, T-EXPORT (MD/JSON) |
| W5 | Workspace UI, library, theme, deployment | F-058, F-074–076, F-079, F-080, F-083, F-084 | React/Vite UI per `spec/UI_UX.md` + tokens (Inter local, light/dark/system, role colours + names/icons), workspace stream + notebook sidebar/mobile tab, tool activity, library with title search, status page, Compose + Tailscale Serve, backups of DB before migrations | W1–W4 | AT-058…084, T-UX (320/375/768/1440, a11y), T-E2E (real) |

**M1 exit:** all 46 V0.1 requirements VERIFIED, T-E2E with real providers on the target, owner acceptance of
the interim *direct (not reviewed)* report (spec C3).

## Phase 2 — M2 V0.2 Living Knowledge (W6, 19 requirements)
F-021–026, F-028, F-029, F-033–037, F-039, F-040, F-043, F-044, F-077, F-078: profile categories, registers,
sources/evidence, disagreements, rejected ideas, position history, historical notebook, search/pin, targeted
addressing, observer instructions, notebook interventions, mid-run files, versioned objectives, withdraw/revise,
live cadence, model/effort change at safe boundary, file/source views, versioned artifacts.
Tests: T-SCHEMA, T-PROVENANCE, T-QUEUE + AT IDs.

## Phase 3 — M3 V0.3 Reviewed Synthesis (W7, 8 requirements)
F-047–050, F-053, F-054, F-056, F-057: dual independent reviews on the same draft hash, exactly one revision
cycle, optional direct mode, structured findings, idea provenance, immutable report versions, PDF/DOCX/MD/JSON,
ZIP package with SHA-256 manifest. Local deterministic generators only. Tests: T-EXPORT, T-PROVENANCE.

## Phase 4 — M4 V0.4 Connected Discovery (W8, 11 requirements)
F-059–069: FTS5 search, organization, archive/restore, controlled deletion, reopen with new epoch, branching
(from discussion and from item), selective context, immutable snapshots, discovery map (list + tree), backup/restore.
Tests: T-LIBRARY.

## Phase 5 — M5 V1.0 Personal Production Release (W9)
84/84 VERIFIED, all cross-cutting suites, real-provider E2E on the target (ARM64/AMD64 as available),
security/privacy/dependency/secret scans, restore rehearsal, long-run and parallelism tests, documentation set,
owner release approval.

## Cross-cutting rules
* Real-provider results are recorded separately from mock results; mocks never make a requirement VERIFIED
  when the acceptance depends on provider behaviour.
* Each WP: analyse → simplest solution → tests first where practical → implement → run tests → review
  (independent review agent where it adds value) → security check → fix → regression → docs → small commits.
* `DEVELOPMENT_STATUS.md` is updated at the end of every work session.
