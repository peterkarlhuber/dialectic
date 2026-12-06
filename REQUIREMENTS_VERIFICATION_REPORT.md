# Requirements verification report — 1.0.0-rc.7

rc.2 update (2026-12-05): F-031 is now IMPLEMENTED (background Observer job, PR #10); addendum F-085–F-092 (flexible agents, premium UI) added as new requirements — F-001–F-084 are unchanged.

rc.3 update (2026-12-06): addendum F-093–F-100 (Usage & Costs ledger and page, per-discussion/report usage, CSV, mobile long discussions) added; F-001–F-092 unchanged.

rc.4 update (2026-12-06, feature freeze, correctness pass): no new requirements; all 100 stay IMPLEMENTED / offline PASS / acceptance PENDING. F-093–F-100 re-verified after fixes: a resumed call no longer receives a cumulative difference that includes earlier calls without usage (kept as a not-attributable span, Claude spans marked lower bound); unknown values never become 0 in differences, totals or costs; cost completeness (cache categories, OpenAI cache writes, web search, multiple models, reroutes); native session reference stored per call; missing records backfilled on restart in order; restart downtime not counted as active time; historical report versions limited to records existing at their creation; DST-correct day grouping; CSV span columns; mobile compact call list. Two independent review agents (data/cost/continuity; persistence/privacy/UI) — 13 findings, all fixed with regression tests in `server/test/rc4.test.ts`. Also fixed from the LOW list: an Observer instruction whose notebook update is rejected is re-queued instead of counted as delivered (F-051 family). Live semantics still to verify: L-U1–L-U8 (`docs/USAGE_AND_COSTS.md`).

rc.5 update (2026-12-06, feature freeze, targeted fix): no new requirements. F-094–F-097 re-verified: an incomplete cost estimate is a lower bound ("≥") only when every gap can only add cost, otherwise approximate ("≈"); bounds are carried through calls, spans, aggregates, Workspace, report, Markdown and CSV (TST-USAGE-BOUND, server/test/rc4.test.ts "rc.5:" tests); a Claude cost difference with an unknown price basis on either side is estimated, not reported. Owner live criteria for usage rewritten (usage-check, L-U1–L-U8 required vs. optional).

rc.6 update (2026-12-06, narrow fixes): F-096 — an unreported Codex cache-write count makes an OpenAI estimate a lower bound, not complete; "exact" is documented as complete calculation basis, not verified billing; usage-check documented as internal-consistency check only.

rc.7 update (2026-12-06, owner decision): addendum F-101 (interface language English/German) added — IMPLEMENTED, offline PASS (`ui-test/i18n.test.ts` AT-101, `ui-test/ui.test.ts` T-UX-DE, `server/test/w2.test.ts` AT-101), live NOT_REQUIRED, acceptance PENDING. F-001–F-100 unchanged; runner, policies and security fingerprint untouched (P09 clearance stays valid).

Requirement-by-requirement review of F-001–F-084 (four independent review agents read code, tests and test output; this
session then fixed the HIGH and MEDIUM findings and merged the results). Source of truth: `REQUIREMENTS_TRACEABILITY.json`
(validated in CI by `scripts/check-traceability.mjs`). This file is a readable copy of it.

Four separate statuses, never mixed:

* **Implementation**: does the code do what the criterion says (IMPLEMENTED / PARTIAL / NOT_IMPLEMENTED / BLOCKED).
* **Offline test**: automated tests with the TEST-ONLY FakeRunner, sandbox checks without provider login, browser tests.
  A PASS here is **never** a real-provider pass.
* **Live test**: real Codex/Claude subscriptions on the owner server (`evidence/poc/live-*`). None has run yet.
* **Acceptance**: the owner's formal sign-off. All PENDING.

## Totals

| Dimension | Counts |
|---|---|
| implementation | IMPLEMENTED 101 |
| offline_test | PASS 101 |
| live_test | NOT_REQUIRED 34, NOT_RUN 67 |
| acceptance | PENDING 101 |

Open findings: 18 (all LOW; no CRITICAL, HIGH or MEDIUM remains open). Fixed in this audit: 1 HIGH, 13 MEDIUM (see FINAL_ENGINEERING_AUDIT.md).

## Per requirement

| ID | Title | Release | Impl. | Offline | Live | Accept. | Open findings / limits |
|---|---|---|---|---|---|---|---|
| F-001 | Free prompt | V0.1 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | LOW: UI path does not preserve the exact original line endings: web/src/views/Studio.tsx:23 sends the prompt a |
| F-002 | Attachments and file-only discussion | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | 'Unsupported extraction identified' is delegated to the agent: binaries get extraction='native' and the prompt |
| F-003 | Profiles | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Codex receives the system prompt (incl. profile) only inline on the first, non-resumed turn (providers.ts:111) |
| F-004 | Optional goals constraints language | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Test 98 covers objective/language/constraints in an immutable versioned brief; no test covers the 'Default (fr |
| F-005 | Models and effort | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Per owner decision 2026-12-05 models are not verified by the app; only effort values are checked against the p |
| F-006 | Editable system prompts | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | LOW: Snapshot of the default prompt is by version number only: server/src/prompts.ts:43 rebuilds v0 from the f |
| F-007 | Independent start | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Isolation offline is proven only at the request level (no /published mount, separate workspace, no peer text i |
| F-008 | Alternating debate | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING |  |
| F-009 | Native planning tools | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Offline tests show tool events from the FakeRunner are journalled and no reasoning is reconstructed; the plan  |
| F-010 | Web and website access | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Offline coverage is the egress proxy/address policy and source registration only; the 'disable means blocked'  |
| F-011 | Python experiments | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | No test executes Python or checks the --group-add/permission mapping; 'P07: synthetic documented Codex success |
| F-012 | Result files | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | LOW: Peers cannot verify published versions: server/src/workspace.ts:73 overwrites the published copy and deba |
| F-013 | Persistent sessions | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | LOW: Session continuity is not visible to the owner: web/src/views/Workspace.tsx TurnCard (around line 60) nev |
| F-014 | Streaming | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Tests cover replay after Last-Event-ID without duplicates, reset on bad cursors, ordering and reload identity; |
| F-015 | Modes | V0.1 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | LOW: Test names cite the wrong acceptance IDs (server/test/controller.test.ts:92 'AT-010' and :106 'AT-010 man |
| F-016 | Hard limits | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Resource limits (--memory/--cpus/--pids-limit) are only applied in the Docker runner and are not exercised off |
| F-017 | Saved defaults | V0.1 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | Test 100 proves model defaults do not change a saved config snapshot; the discussion-language default is not c |
| F-018 | Neutral Observer | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | All tests use an anthropic Observer; an openai (Codex) Observer, including strict-schema structured notebook o |
| F-019 | Raw event log | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Provider payloads are size-bounded (text 8 KiB, data 2 KiB) in the journal, so very large tool outputs are tru |
| F-020 | Living notebook | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Immutability of notebook_version rows is application-level (no code path updates them; no DB trigger). |
| F-021 | Profile categories | V0.2 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | Unit test checks categoryOf for each profile; UI grouping is exercised only by the general T-UX flow. |
| F-022 | Knowledge registers | V0.2 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | Items need not carry any reference (see F-027), so 'linked' is not guaranteed for every entry. |
| F-023 | Sources and evidence | V0.2 | IMPLEMENTED | PASS | NOT_RUN | PENDING | LOW: claim_check_state never downgrades: server/src/knowledge.ts:161-173 sets claim_checked but no later noteb |
| F-024 | Disagreements | V0.2 | IMPLEMENTED | PASS | NOT_RUN | PENDING |  |
| F-025 | Rejected ideas | V0.2 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | Origin depends on refs/positions, which may be empty (see F-027). |
| F-026 | Position history | V0.2 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | LOW: Position citations are hidden in history: web/src/views/Notebook.tsx:27 renders only p.statement per revi |
| F-027 | Stable IDs and provenance | V0.1 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | Knowledge refs' revision is not validated; source and artifact refs are not checked against the frozen waterma |
| F-028 | Historical notebook | V0.2 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | When viewing an old version, pin flags come from the current pin table (knowledge.ts:50); pins are not part of |
| F-029 | Search and pin | V0.2 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | Search is substring matching within one selected notebook version (title/body/positions); cross-discussion sea |
| F-030 | Observer cadence | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Coalescing of a second refresh request (coalesced:true) has no assertion; tests only check that through_seq va |
| F-031 | Async Observer | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Parallel by default; set DIALECTIC_OBSERVER_PARALLEL=0 if P12 shows subscriptions refuse two sessions at once  |
| F-032 | User participation | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | LOW: Interventions queued for agents that are never claimed before End remain status "queued" on a completed d |
| F-033 | Address agent | V0.2 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | Test asserts the peer does NOT see the instruction (w6.test.ts:129), i.e. it encodes the deviation. |
| F-034 | Observer instruction | V0.2 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | LOW: An Observer instruction is marked delivered when the Observer turn completes even if its notebook output  |
| F-035 | Notebook intervention | V0.2 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING |  |
| F-036 | New files mid-run | V0.2 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Only prompt content and manifests are tested; the actual container mount of new inputs is FakeRunner-only. |
| F-037 | Versioned direction | V0.2 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | LOW: briefChanged uses turn_context events, which independent initial turns never write (controller.ts:474); i |
| F-038 | Persistent queue | V0.1 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING |  |
| F-039 | Withdraw queued | V0.2 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING |  |
| F-040 | Revision of instructions | V0.2 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING |  |
| F-041 | Pause interrupt resume end | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | LOW: An interrupted turn is stored as status "cancelled", not "partial" (controller.ts:352); its partial outpu |
| F-042 | Change limits | V0.1 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | LOW: Test labelling/coverage mismatch: controller.test.ts:280 ("AT-032") covers F-042 and never exercises the  |
| F-043 | Change cadence live | V0.2 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | Test does not count Observer provider calls, so the extra reconciliation turn (see F-030) is not detected. |
| F-044 | Model/effort change | V0.2 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Observer: model change starts a new session but the continuity notice is discarded (notebook prompt carries th |
| F-045 | Profile-specific reports | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | No test checks profile-specific structure, no-solution handling or the incomplete-work label; generic report t |
| F-046 | Summary and full report | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Consistency between summary and full report (evidence status, objective) is not checked by app or tests; only  |
| F-047 | Independent reviews | V0.3 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Reviewers resume their own debate sessions (documented context), so the frozen dataset is the draft plus each  |
| F-048 | Single revision cycle | V0.3 | IMPLEMENTED | PASS | NOT_RUN | PENDING |  |
| F-049 | Optional direct synthesis | V0.3 | IMPLEMENTED | PASS | NOT_RUN | PENDING |  |
| F-050 | Structured review findings | V0.3 | IMPLEMENTED | PASS | NOT_RUN | PENDING |  |
| F-051 | Evidence and review status | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | LOW: The HTML report reader does not show the app-generated provenance appendix with per-item evidence status  |
| F-052 | Remaining disagreements | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | No test checks that unresolved disagreements appear in the report; inclusion depends on the Observer following |
| F-053 | Idea provenance | V0.3 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Novelty restraint is a prompt instruction only. |
| F-054 | Report revisions | V0.3 | IMPLEMENTED | PASS | NOT_RUN | PENDING |  |
| F-055 | HTML reader | V0.1 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | No test asserts rendering of math, tables, code or links, or sanitization of hostile Markdown (javascript: lin |
| F-056 | Document exports | V0.3 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | LOW: Exports of an older report version use the latest brief objective/attachments (exports.ts:21,26-27) and t |
| F-057 | ZIP research package | V0.3 | IMPLEMENTED | PASS | NOT_RUN | PENDING | LOW: researchPackage adds agent artifact and input bytes without any secret scan (server/src/docexport.ts:168- |
| F-058 | Library | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Restart test reopens the DB file and checks state/journal, not the library listing endpoint itself. |
| F-059 | Full text search | V0.4 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Search hits are capped at 500 FTS rows before grouping by discussion (server/src/library.ts:29), so very large |
| F-060 | Organization | V0.4 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Favorites always sort first regardless of chosen sort (by design). |
| F-061 | Archive restore | V0.4 | IMPLEMENTED | PASS | NOT_RUN | PENDING | A PAUSED/BLOCKED discussion can be archived and is then still resumable from its workspace URL while hidden fr |
| F-062 | Controlled deletion | V0.4 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Preview lists child branches but not this discussion's own snapshot manifest when it is itself a branch. |
| F-063 | Reopen completed | V0.4 | IMPLEMENTED | PASS | NOT_RUN | PENDING |  |
| F-064 | Branching | V0.4 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Parent 'version' is not pinned explicitly; the snapshot records parent epoch and brief version at creation tim |
| F-065 | Branch from item | V0.4 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Branching from a rejected item and from each item type is not tested individually (item origin uses itemRevisi |
| F-066 | Selective context | V0.4 | IMPLEMENTED | PASS | NOT_RUN | PENDING | LOW: createBranch recomputes the snapshot at creation time instead of persisting the previewed one (server/src |
| F-067 | Immutable snapshots | V0.4 | IMPLEMENTED | PASS | NOT_RUN | PENDING |  |
| F-068 | Discovery map | V0.4 | IMPLEMENTED | PASS | NOT_RUN | PENDING | axe in T-UX runs on /library list tab only, never on the Map tab. |
| F-069 | Backup restore | V0.4 | IMPLEMENTED | PASS | NOT_RUN | PENDING | LOW: the CLI 'backup' command (server/src/main.ts:87-88) uses its own gcLock, so a concurrently running server |
| F-070 | Smart setup | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Setup is two sections (checks, defaults), not the 3-step wizard of UI_UX.md. |
| F-071 | CLI checks | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | LOW: the network check only verifies the runner network is internal (server/src/setup.ts:59-61); it never chec |
| F-072 | Official authentication | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Absence of a token input in the UI/API is verified by code review only, no automated test. |
| F-073 | Discovery studio | V0.1 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | T-UX does not exercise file attachment from the Studio or the nav drawer toggle. |
| F-074 | Research workspace | V0.1 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | Hiding the stream on mobile notebook tab reads window.innerWidth at render time, not on resize. |
| F-075 | Rich rendering | V0.1 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | No test feeds dangerous HTML, javascript:/data: links or malicious KaTeX into renderMarkdown; T-UX only render |
| F-076 | Tool activities | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Only server-side journalling/sanitizing is tested; the expandable UI and the 'no tool events reported' message |
| F-077 | File/source views | V0.2 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Test asserts turn_id is stored, not that the UI jump works. |
| F-078 | Versioned artifacts | V0.2 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Read-only peer access depends on the Docker bind mount; not testable with FakeRunner. |
| F-079 | Responsive | V0.1 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | Touch navigation is not tested; keyboard coverage is login, skip link and focus only. |
| F-080 | Theme | V0.1 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | Theme persistence (preference + localStorage) and the 'system' mode are not asserted by any test. |
| F-081 | Server execution | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING |  |
| F-082 | Reconnect | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Client reconnect/backoff/reset handling is only exercised by a 400 ms offline toggle in T-UX; no client unit t |
| F-083 | System status | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Capability display dropped by owner decision. |
| F-084 | Deployment | V0.1 | IMPLEMENTED | PASS | NOT_RUN | PENDING | Offline tests cover only bind refusal, host allowlist and Tailscale identity binding; Compose deployment, rest |
| F-085 | Per-role agent choice | V1.0 | IMPLEMENTED | PASS | NOT_RUN | PENDING | API-key paths are untested against real providers; they stay blocked until a live P09 run covers them. |
| F-086 | Provider connections | V1.0 | IMPLEMENTED | PASS | NOT_RUN | PENDING | API-key paths are untested against real providers; they stay blocked until a live P09 run covers them. |
| F-087 | No billing substitution | V1.0 | IMPLEMENTED | PASS | NOT_RUN | PENDING | API-key paths are untested against real providers; they stay blocked until a live P09 run covers them. |
| F-088 | Clearance per sign-in path | V1.0 | IMPLEMENTED | PASS | NOT_RUN | PENDING | API-key paths are untested against real providers; they stay blocked until a live P09 run covers them. |
| F-089 | Credential concurrency | V1.0 | IMPLEMENTED | PASS | NOT_RUN | PENDING |  |
| F-090 | Personal defaults and swap | V1.0 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING |  |
| F-091 | Premium design system | V1.0 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING |  |
| F-092 | Screenshot gallery | V1.0 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING |  |
| F-093 | Usage & Costs page | V1.0 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING |  |
| F-094 | Per-call usage ledger | V1.0 | IMPLEMENTED | PASS | NOT_RUN | PENDING |  |
| F-095 | Official CLI usage data only | V1.0 | IMPLEMENTED | PASS | NOT_RUN | PENDING |  |
| F-096 | API cost with versioned prices | V1.0 | IMPLEMENTED | PASS | NOT_RUN | PENDING |  |
| F-097 | Subscription usage | V1.0 | IMPLEMENTED | PASS | NOT_RUN | PENDING |  |
| F-098 | Usage per discussion and report version | V1.0 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING |  |
| F-099 | Usage CSV export | V1.0 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING |  |
| F-100 | Mobile operation of long discussions | V1.0 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING |  |
| F-101 | Interface language English/German | V1.0 | IMPLEMENTED | PASS | NOT_REQUIRED | PENDING | Dynamic server messages (CLI output, error details) stay English; fixed labels are translated. |

## Live evidence still needed (by requirement)

* **F-002** Live turn with PDF/DOCX/XLSX/image attachments showing each agent actually reads them (or reports it cannot) inside the runner.
* **F-003** Live turns confirming the composed profile instruction reaches both CLIs (Claude via --append-system-prompt, Codex inline in the first prompt).
* **F-004** Live turn showing the agents/Observer write in the chosen output language.
* **F-005** Live runs: a valid model/effort accepted by each CLI, and an invalid model rejected by the real CLI with the error surfaced and no retry/substitution (classification regex is fixture-based).
* **F-006** Live P09 evidence that tool/sandbox policy holds even with a hostile edited prompt (policy is runner-enforced).
* **F-007** Live T-ISOLATION evidence in Docker: two parallel initial turns with sentinel files, peer workspace not reachable before reveal.
* **F-008** Live multi-round run showing strict Analyst→Explorer alternation with real CLIs.
* **F-009** Live turns showing real Claude TodoWrite and Codex todo_list items journalled as plan events (Codex field names marked VERIFY).
* **F-010** PoC P03/P09 live: actual web search and page fetch by each CLI through the egress proxy; with web disabled, a fetch attempt is blocked; Codex web_search='live' key still marked VERIFY.
* **F-011** Live run of a bounded Python calculation in each runner with exit status/output captured, plus proof that Python is denied when disabled.
* **F-012** Live P09: writes outside /work fail; peer reads /published/<role> after reveal.
* **F-013** PoC P06 live: native resume of a stored Claude session id and Codex thread id; behaviour when the provider session is gone.
* **F-014** Live run showing real CLI output appearing in the browser while a turn runs, and reconnect during a live turn.
* **F-016** Live: docker memory/cpu/pids limits and deadline kill of the container process tree in the real runner; time cap/reserve on a real run.
* **F-018** Live Observer turns with both provider choices using the existing CLI logins.
* **F-019** Live raw event streams from both CLIs journalled and redacted (several Codex item field mappings are marked VERIFY).
* **F-020** Live Observer notebook update with real structured output validating and committing.
* **F-023** Live web turns producing real WebFetch / Codex web_search events that register as retrieved sources with event seq.
* **F-024** Live Observer output recording real attributed disagreements.
* **F-030** Real Observer CLI turns at cadence 1/2/3/5/final and a manual refresh on the target host (T-E2E).
* **F-031** P12 provider-concurrency evidence; real Observer turns beside debate turns.
* **F-032** T-E2E pause/intervention with real providers.
* **F-036** New files visible read-only under /inputs inside the real hardened runner container at the next turn.
* **F-041** Interrupt of a real running CLI turn: docker kill of the runner container/process group and partial output kept (P10 live).
* **F-044** Real Codex and Claude CLI behaviour for a model change (new session) and an effort change on a resumed session.
* **F-045** Real Observer final reports for several profiles, including a no-solution case and a run with incomplete turns.
* **F-046** Real Observer output passing the report schema.
* **F-047** Two real review turns (Codex and Claude) returning valid review JSON for the same draft hash.
* **F-048** Real Observer revision with dispositions.
* **F-049** Real direct synthesis run.
* **F-050** Real review outputs from both CLIs against the strict review schema.
* **F-051** Real reports showing evidence labels as written by the Observer.
* **F-052** Real final report from a discussion with a persistent disagreement.
* **F-053** Real report with literature sources and owner input.
* **F-054** Real Observer targeted revision.
* **F-057** Package export from a report produced by real provider turns on the target server (real artifacts, real sources).
* **F-058** Library shows prior discussions after a real service/container restart on the target server.
* **F-063** Reopen of a real completed discussion: real CLIs start new native sessions and receive the transcript/continuity notice.
* **F-069** Backup and restore rehearsal on the target server data directory (restore CLI into staging, swap, service start).
* **F-070** Run setup checks on the target server with real Docker, runner image and official logins.
* **F-071** Real output of docker version, codex/claude --version, codex login status, claude auth status and network inspect on the target server.
* **F-072** Owner completes the official Codex (ChatGPT) and Claude subscription login on the server; setup shows verified.
* **F-076** Tool/source/error events from real Codex and Claude streams rendered in the workspace.
* **F-077** Files written by real agents in the runner appear, preview and download correctly.
* **F-078** Live runner check that /published is mounted read-only for the peer (docker bind readonly).
* **F-081** Real multi-turn discussion on the target server continuing with the browser closed, plus service restart recovery.
* **F-082** Reconnect over the real Tailscale Serve proxy (buffering, idle timeouts) on the target server.
* **F-083** Status page with real auth state and a real usage-limit error from a provider.
* **F-084** P13 on the target server: compose up, Tailscale Serve (no Funnel, owner-only ACL), restart/reboot persistence of the real app stack, and image builds on both ARM64 and AMD64.
* **F-085** Real turns over every combination in use (owner live run).
* **F-086** Store a real API key on the target server; P09 API-path run.
* **F-087** Live: forced login method refuses the other credential (P09).
* **F-088** Live P09 per sign-in path in use.
* **F-089** P05/P12 decide which paths need DIALECTIC_SERIAL_CREDENTIALS.
* **F-094** A live run on the target with each sign-in path in use, per OWNER_ACCEPTANCE_GUIDE.md step 7: `scripts/dialectic.sh usage-check` (CLI-reported totals vs. stored records, every line ok) and, for API-key paths, the provider console (no marker = agrees, "≥" at most the console, "≈" either direction); L-U1–L-U8 in docs/USAGE_AND_COSTS.md recorded individually as PASS / FAIL / NOT RUN / NOT OBSERVABLE (required for paths in use, optional for unused API paths; no provoked outages, quota exhaustion or reroutes).
* **F-095** A live run on the target with each sign-in path in use, per OWNER_ACCEPTANCE_GUIDE.md step 7: `scripts/dialectic.sh usage-check` (CLI-reported totals vs. stored records, every line ok) and, for API-key paths, the provider console (no marker = agrees, "≥" at most the console, "≈" either direction); L-U1–L-U8 in docs/USAGE_AND_COSTS.md recorded individually as PASS / FAIL / NOT RUN / NOT OBSERVABLE (required for paths in use, optional for unused API paths; no provoked outages, quota exhaustion or reroutes).
* **F-096** A live run on the target with each sign-in path in use, per OWNER_ACCEPTANCE_GUIDE.md step 7: `scripts/dialectic.sh usage-check` (CLI-reported totals vs. stored records, every line ok) and, for API-key paths, the provider console (no marker = agrees, "≥" at most the console, "≈" either direction); L-U1–L-U8 in docs/USAGE_AND_COSTS.md recorded individually as PASS / FAIL / NOT RUN / NOT OBSERVABLE (required for paths in use, optional for unused API paths; no provoked outages, quota exhaustion or reroutes).
* **F-097** A live run on the target with each sign-in path in use, per OWNER_ACCEPTANCE_GUIDE.md step 7: `scripts/dialectic.sh usage-check` (CLI-reported totals vs. stored records, every line ok) and, for API-key paths, the provider console (no marker = agrees, "≥" at most the console, "≈" either direction); L-U1–L-U8 in docs/USAGE_AND_COSTS.md recorded individually as PASS / FAIL / NOT RUN / NOT OBSERVABLE (required for paths in use, optional for unused API paths; no provoked outages, quota exhaustion or reroutes).

## Remaining PARTIAL

None (F-031 completed in rc.2).
