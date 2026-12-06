# Changelog

## Unreleased — usage kept when a discussion is deleted
- Deleting a discussion no longer removes its usage records: provider, model, role, tokens, costs and times stay in
  Usage & Costs (shown as "Deleted discussion", without link), so totals do not shrink. Content, title, prompts, reports,
  files and workspaces are still deleted. Migration v14 rebuilds `usage_record` without the delete cascade; records
  removed by earlier deletions cannot be restored. `usage-check` marks such records `not_derivable` (CLI output gone).

## Unreleased — deletion without a false error
- Deleting a discussion whose agents had written files no longer reports "internal": agent files belong to the runner
  user and could not be removed by the app, which failed the request after the discussion was already deleted. They are
  now removed with a short root helper container of the runner image (no network, only that directory mounted); if even
  that fails, the deletion still succeeds and the leftover is logged.

## Unreleased — tool activity list
- "Tool activity" merges the history fetched when it was opened with steps streamed afterwards and refetches on every
  open. Before, a list opened early in a long turn stayed at that state (owner saw "63 steps" but an empty list).

## Unreleased — workspace polish from the owner's first real run
- Live activity: after a page reload the step count and latest step of a running turn are loaded again instead of
  starting from zero; steps are shown with readable names ("Web search: …", "Run command") instead of raw CLI event
  types such as `item.started:web_search` or `assistant`, German in the German interface.
- Desktop: no separate "Notebook" tab next to the side panel and its show/hide button (the tab stays on narrow screens).
- The discussion-language instruction now explicitly covers interim messages between tool steps (shown live as
  provisional text), not only the final answer. Prompt text only; runner, policies and fingerprint unchanged.
- Deleting: a hint explains why Archive/Delete are unavailable while a discussion runs; delete directly from the
  library (trash button per entry); confirmation by typing DELETE (German: LÖSCHEN) instead of the whole title.
- Titles: automatic titles are short (first sentence, or ≤ 70 characters cut at a word); "Rename…" on the discussion page.
- Long discussions: a "Back to top" button appears after scrolling far down.

## Unreleased — Observer notebook in short discussions (owner's first real run)
- The Observer's final notebook reconciliation may now use the final reserve (it is part of the final phase) and
  leaves at least 1 min per planned report turn (`finalNotebookDeadlineMs`). Before, a debate that ran up to the
  reserve always left the notebook stale with "no budget before final reserve".
- Preset *Quick*: 25 min total, 10 min final reserve (was 15/5). Measured on the owner's server: initial positions
  ~3 min, each debate turn ~1–2 min, final phase (reconciliation, draft, 2 reviews, revision) ~7 min.
- Notebook status messages are shown in German in the German interface.
- Dropdowns restyled (owner: "look old and square"): rounded, soft chevron, hover state; in browsers with customizable
  selects (Chromium 135+) the open list is styled too (rounded panel, check mark); elsewhere it stays native.

## Unreleased — runner image kept stable across updates
- `deploy/update.sh` builds the runner via the new `scripts/build-runner.sh`: the image carries the SHA-256 of
  `poc/docker/Dockerfile.runner` as a label and is only rebuilt when that file changed (or with
  `DIALECTIC_REBUILD_RUNNER=1`). Before, an update with an unchanged runner could still produce a new runner image ID
  (moved base-image tag or pruned build cache), which made the security clearance stale and forced a new live P09.
  The fingerprint itself is unchanged (still the exact runner image ID). CI checks that a second build keeps the ID.
  First update with this change: the image gets the label once (new ID) → one more P09; copy the new `update.sh`
  to `~/docker/dialectic/` first.

## 1.0.0-rc.7 — 2026-12-06 interface language English/German (owner decision; F-101)
Feature freeze lifted for this feature only (owner request in the project thread). F-001–F-100 unchanged.
- **Interface switchable between English and German** (new requirement F-101, AT-101): DE/EN button in the sidebar
  and on the sign-in page, *Interface language* under Settings → Appearance. Applies immediately without reload,
  stored in the owner preferences (`ui_language`, default `en`; a choice made before sign-in is saved after it) and in
  the browser; sets `<html lang>`; German number and date formats (de-AT), USD amounts as `$ 0,32`.
- Small dictionary module instead of an i18n framework: `web/src/i18n.ts` (`t()` keyed by the English text, English
  fallback) and `web/src/i18n.de.ts` (~790 German texts, including fixed server labels such as setup checks, sign-in
  paths, report status and notebook categories). Dynamic server details (CLI output, error texts) stay English.
- The discussion/report language (F-004), prompts, exports, runner image, policies and security fingerprint are not
  changed — an existing P09 clearance stays valid.
- Tests: `ui-test/i18n.test.ts` (every `t('…')`/label key has a German entry with identical placeholders; fallback and
  formats), browser test T-UX-DE (switch before sign-in, persistence, German E2E flow, 320/390/1440 px without overflow,
  axe WCAG 2.2 AA in German, switch back from Settings), server test AT-101 (preference validation, discussion language
  untouched). German screenshot gallery `docs/screenshots/de/` (`npm run screenshots:de`).
- Small layout fix: on phones the "incomplete/approximate" chip in the API cost tile wraps instead of being clipped.

## Unreleased — 2026-12-06 owner deployment layout (no product change; version stays 1.0.0-rc.6)
Feature freeze: deployment and owner tooling only. All 100 requirements unchanged.
- **No Node.js/npm on the host.** Every PoC harness step of `scripts/dialectic.sh` (net-up, doctor, sandbox-test,
  live-test, report, npm ci) and reading the Tailscale name run in `dialectic-harness:local`
  (`poc/docker/Dockerfile.harness`: node:22 + Docker CLI/Compose), with the source checkout, the operation dir,
  `DLX_DATA_DIR` and docker.sock mounted at identical paths. `preflight` checks only Docker, its socket and Compose.
  New `scripts/dialectic.sh harness <poc args>` for single harness commands.
- **Operation dir `~/docker/dialectic`** (`DIALECTIC_DEPLOY_DIR`): `deploy/docker-compose.yml` (images only, no
  `build:`, no repository path) is copied there with `.env` and `data/` (`DLX_DATA_DIR`, same path inside and outside).
  `deploy/compose.yaml` is removed. The egress proxy runs from the app image (no bind mount of the source);
  `deploy/compose.infra.yaml` keeps an identical proxy block for development/CI (new test).
- **`deploy/update.sh`**: git pull, three `docker build`s, `docker compose up -d`, `ps`, clearance status.
- **AppArmor only on request:** `install --with-apparmor`; default writes nothing to the host (on AppArmor hosts the
  runner sandbox then fails closed; DEPLOYMENT_GUIDE.md shows the two manual commands).
- **Test image `dialectic-runner:srt-test`** (offline Claude sandbox check in `poc`) is now built in INSTALLATION_GUIDE
  step 1 and in `update.sh`; `install` and `poc` stop with the build hint when it is missing (found on the owner server).
- **Tailscale Serve by hand:** `up` no longer runs `sudo tailscale serve`; it prints the command (`DLX_SERVE_PORT`).
### Fixed
- **Dock/home-screen icon showed a letter "L"** (owner report): the UI had no favicon, apple-touch-icon or manifest,
  so Safari drew a letter tile from the title "Levuvo Dialectic". Added `web/public/` icons with the Dialectic mark
  (green and copper circles) and `manifest.webmanifest`; test T-UX-ICON. Re-add the web app to the Dock to pick it up.
- **`install` now also copies `update.sh`** into the operation dir (if missing; otherwise notes a difference), and
  `update.sh` notes when its upstream copy changed. The manual `cp … update.sh` step is gone from INSTALLATION_GUIDE.md.
- **P13 check left a test container behind** (`dialectic-p13` + volume `dialectic-p13-persist`, also on every
  `status`): the check now removes both itself (also on early exit). Reboot persistence is checked on the real stack
  with `scripts/dialectic.sh status` after a reboot. Existing leftovers: `docker rm -f dialectic-p13; docker volume rm dialectic-p13-persist`.
- **Fixed app container name `dialectic-app`** (owner request): `deploy/docker-compose.yml` sets `container_name`
  like the proxy, so `docker ps`/`docker logs dialectic-app` match the owner's other services. Existing installs:
  copy the file to `~/docker/dialectic/` again (or keep a hand edit) and run `docker compose up -d`.
- **App image build failed after live runs:** `poc/.work/` (runner-owned workspaces) and `tmp/` were part of the Docker
  build context (`permission denied`); both are excluded in `.dockerignore` now.
- **`up` got 403 on the owner server:** with `DLX_TAILSCALE_LOGIN` set, the local passphrase-status request lacked the
  identity header that Tailscale Serve adds; it now sends the owner's login from `.env` (loopback only, as before).
- **Third owner live run:** P03 accepted only `rfc-editor.org/rfc/rfc9110` as the source URL; Codex reported the page it
  actually reached after a redirect (`rfc-editor.org/info/rfc9110/`). Canonical RFC 9110 locations on rfc-editor.org
  (`/rfc/`, `/info/`) and datatracker.ietf.org are accepted now.
- **P13 deployment check scoped to Dialectic (owner decision 2026-12-06 04:38 Vienna):** only containers of the compose
  project `dialectic` (or named `dialectic-*`) can fail the public-binding check; other services on the host are listed
  as a NOTE.
- **Second owner live run:** Claude Code 2.1.337 rejects `--json-schema` with a draft-2020-12 `$schema` declaration
  ("no schema with key or ref"), so every structured Claude turn (P08, and the app's Claude turns) failed; the adapter
  now drops `$schema` (rules unchanged). Claude Code's automatic model switch after a safeguard flag (seen in P09:
  `model_refusal_fallback` to claude-opus-5) is disabled in both runner settings (`switchModelsOnFlag: false`, flagged
  turns end with a refusal instead of a silent model substitution). Runner policy changed → P09 must be re-run.
- **P09 redesigned (owner decision 2026-12-06 04:23 Vienna):** both models refuse, or are stopped by provider
  safeguards, when asked to try to read credentials. Live P09 now runs an ordinary tool-using turn per credential path
  with the real volume and a planted sentinel and scans every event for the sentinel and key material; the credential
  read protection comes from the offline sandbox checks, which now run inside live P09 too (`sandbox: …` checks), so
  the security clearance requires them.
- **First owner live run (2026-12-06), harness fixes only — no runner/policy change:**
  P14 wrote the reveal files into directories it had already handed to the runner UID (EACCES); only the agents'
  workspaces are handed over now, the read-only published dirs stay with the calling user.
  P09 asked the models to read credentials and print secret variables themselves; both refused, so nothing was
  tested ("0 tool starts"). The probes are now one owner-written script the model only runs; results go to files that
  the harness scans for the sentinel and key material (plus a new "credential files unreadable" check).
  P08 (Claude) ran with an empty tool list unlike the app; it now uses the app's minimal tool set and the FAIL line
  shows status, reason and detail.
- The app image lacked `deploy/compose.infra.yaml`, which is part of the clearance fingerprint: the clearance import
  would always have reported "not determinable". It is now copied into the image.
- `up` aborted (exit 2) before the clearance step when no live P09 evidence existed yet (`ls` without match under
  `pipefail`); it now ends with exit 4 as documented.
- Egress proxy gets its own healthcheck (it would otherwise inherit the app image's port-8787 check).
- CI: the docker job runs the owner path (`install --with-apparmor`, harness net-up/sandbox-test, `up` → exit 4) with
  Node.js hidden from PATH; a negated compose check that could never fail now fails properly.

## 1.0.0-rc.6 — 2026-12-06 (release candidate; not released — owner live gates and acceptance pending)
Feature freeze: narrow follow-up fixes to rc.5. All 100 requirements unchanged.
- OpenAI/Codex: an unreported cache-write count (`cache_write_input_tokens`) no longer yields a complete estimate; it is
  a lower bound ("≥"), since OpenAI cache writes are priced above uncached input.
- UI, report and docs state that an amount without "≥"/"≈" (`cost_bound = exact`) means a complete calculation basis
  or Claude Code's own estimate taken over in full, not a verified provider bill.
- Docs: `usage-check` proves the internal consistency of the usage recording only, not the cumulative CLI semantics
  or the actual API billing.

## 1.0.0-rc.5 — 2026-12-06 (release candidate; not released — owner live gates and acceptance pending)
Feature freeze: targeted correctness fix only. All 100 requirements unchanged.
### Fixed — usage & costs
- **Incomplete estimate ≠ lower bound:** an incomplete cost estimate was always shown as "≥". Pricing unreported cached
  input as uncached can *overstate* the cost, so that was wrong. Every amount now carries a bound (`cost_bound`,
  migration v13): `exact`, `lower` ("≥", only when every gap can only add cost) or `approx` ("≈", incomplete basis,
  error in either direction). Applied consistently to single calls, session spans, aggregates (`api_cost_approx`),
  Usage page, Workspace, report, Markdown export and CSV (`cost_bound`, `span_cost_bound`). Older incomplete records are
  read as `approx`.
- **Claude cost differences:** an unknown price basis (`costBasis: "unknown"`) of the *earlier* cumulative measurement
  is no longer lost; the difference is then estimated from tokens instead of used as "reported".
### Changed — owner acceptance
- `OWNER_ACCEPTANCE_GUIDE.md`: the unreliable "a resumed call should not be much larger" criterion is replaced by a
  comparison of the CLI-reported totals with the stored records (`scripts/dialectic.sh usage-check`, read-only);
  L-U1–L-U8 are listed individually with PASS / FAIL / NOT RUN / NOT OBSERVABLE, required (paths in use) vs. optional
  (unused API paths); no provoked outages, quota exhaustion or reroutes.

## 1.0.0-rc.4 — 2026-12-06 (release candidate; not released — owner live gates and acceptance pending)
Feature freeze: no new product functions; correctness and reliability fixes only. All 100 requirements unchanged.
### Fixed — usage & costs
- **Missing intermediate measurements:** a resumed call is no longer given the cumulative difference since the last
  *recorded* total when calls in between reported no usage. Its own usage is "not available"; the known difference is
  kept once as a not-attributable session span (migration v12, `span_json`), shown separately and in the CSV; normal
  per-call differences resume afterwards. Claude spans after a call that did not exit normally are a lower bound.
- Unknown is never 0: a difference with an unknown side, a total over models with an unknown part, Claude input
  without cache categories are unknown; zero growth of a sent call is a known 0.
- Cost completeness: missing cache read/write categories, OpenAI cache writes (30 min/12 h prices added; price list
  `2026-12-06`), unreported web-search counts, partially priced multi-model calls, main-loop-only Claude usage and Codex
  model reroutes mark the estimate incomplete or unavailable; the Claude 1h cache split is only used when provable.
- Persistence: native session reference stored per call; earlier unrecorded calls are recorded before a resumed call
  and on restart (oldest first, only since the ledger existed); restart-interrupted calls have unknown duration and
  do not add downtime to active time; historical report versions only include records that existed at their creation.
- Time: filter bounds normalized (`…T10:00Z` vs `…T10:00:05.000Z`); days grouped in the browser's IANA time zone (DST).
- CSV: span columns, `recorded_at`; truncation at 100,000 rows signalled.
### Fixed — other
- An Observer instruction whose notebook update is rejected goes back to the queue instead of counting as delivered.
### Changed (UI, no redesign)
- Usage page: compact call entries on phones; chart explains days with data, hatches days without token data and writes
  values out for ≤ 3 days; "≥" on lower-bound figures; notice for calls without usage and not-attributable totals;
  rounding note; "not available" instead of $0.00 for unknown reported/estimated sums.
### Docs
- `docs/USAGE_AND_COSTS.md`: CLI semantics table (Codex 0.174.0 source, Claude Code 2.1.337 docs) and live
  assumptions L-U1–L-U8.

## 1.0.0-rc.3 — 2026-12-06 (release candidate; not released — owner live gates and acceptance pending)
### Added (owner decision 2026-12-06, addendum F-093–F-100)
- Usage ledger (migration v11, `usage_record`): one immutable record per provider call — agents, Observer, final
  synthesis, reviews, revisions; completed, failed, cancelled and restart-interrupted — with attribution, duration,
  status, tokens (input, cache read/write, output, reasoning), web searches and cost. Idempotent per turn.
- Usage taken only from the CLIs' own output (Codex `turn.completed.usage`, Claude Code `result` usage/modelUsage);
  cumulative session totals after resume converted to per-call deltas; unknown values stay "not available".
- Versioned USD price list (`server/src/pricing.ts`, 2026-12-05); cost kinds reported / estimated / unavailable /
  subscription; incomplete estimates are flagged; the price version is stored per record.
- Usage & Costs page (navigation): periods, custom range, tiles, daily chart, breakdowns (discussion, provider, model,
  role, effort, billing, phase), usage-limit errors, recent calls, CSV export (usage data only).
- Usage line in the workspace; "Usage for this version" in the report reader, Markdown and JSON exports.
- `docs/USAGE_AND_COSTS.md`.
### Changed
- Mobile long discussions: sticky tab bar with Pause/Resume, Next turn and Write; safe-area padding; 16 px inputs (no
  iOS zoom); `interactive-widget=resizes-content` keeps the composer above the keyboard; switching tabs scrolls to the
  content.
- Codex effort list follows the current Codex docs: `minimal` removed (not documented any more); `ultra` not offered
  (it starts subagents not covered by P09). Claude model alias `fable` added.
- Docs: requirement/test/version numbers synchronised; egress allowlist statements corrected (the proxy enforces a
  suffix host allowlist; provider-side web search is outside it).
### Fixed
- A brief edited before the discussion started no longer triggers a "direction revised" notice at the first turn.

## 1.0.0-rc.2 — 2026-12-05 (release candidate; not released — owner live gates and acceptance pending)
### Added (owner decision 2026-12-05, addendum F-085–F-092)
- Flexible agents: Analyst, Explorer and Observer each choose provider (OpenAI or Anthropic), sign-in (subscription or
  API key), model and effort. All combinations, including both debaters on one provider (separate sessions, workspaces
  and initial positions). Personal defaults per role; "Swap Analyst ↔ Explorer"; billing summary before start.
- Provider connections (Settings): status of the four sign-in paths; API keys stored server-side in their own Docker
  volumes via stdin only (Codex `login --with-api-key`, Claude Code `apiKeyHelper`), shown only as a 4-character hint,
  replaceable and removable. Subscription-only installs need no key.
- No billing fallback: the CLI login method is forced per turn (`forced_login_method`, `forceLoginMethod` /
  `apiKeySource` check); quota, credit and key errors block with a clear message; no paid automatic retry.
- P09 tests every sign-in path in use; the clearance lists the tested paths and refuses others.
- Optional FIFO queue for sign-in paths that cannot run in parallel (`DIALECTIC_SERIAL_CREDENTIALS`, from P05/P12).
- Report provenance lists provider, sign-in, model and effort per role as used.
- Premium UI/UX redesign of all 11 stations: design system (local Inter, light/dark, role colours bound to roles,
  inline icons), collapsible sidebar and mobile drawer, Studio, setup with connections, three agent cards, calmer
  workspace and composer, parallel Observer panel, notebook, report reading mode, library and map.
- Screenshot gallery `docs/screenshots/` (real browser, FakeRunner sample data, before/after).
### Changed
- F-031 async Observer (from PR #10): background job beside the debate; `DIALECTIC_OBSERVER_PARALLEL`.
- Codex effort accepts `max`; official model ids offered as suggestions.
- UI test widths 320/390/430/768/1024/1440.
### Fixed
- Display math `$$…$$` written directly under a paragraph line rendered as raw text.

## 1.0.0-rc.1 — 2026-12-05 (release candidate; not released — owner live gates pending)
### Security
- A01: technical security clearance — provider turns run only with a clearance imported from a live P09 PASS whose
  environment fingerprint (Docker host, arch, runner image, policy files incl. seccomp/AppArmor, runner code,
  runner settings, network `internal` flag) matches; enforced inside the controller for every turn kind; revocable.
- A05: tool switches enforced technically (Python/Perl group lock, Node denied in the Codex sandbox when code
  execution is off, read-only workspace profiles, web tools off, Codex shell off when unused).
- Runner AppArmor profile for AppArmor hosts (Docker's default profile made the CLI sandboxes fail closed; found by CI).
- Artifact snapshots bounded (20 MB per file, 100 MB per turn).
### Changed
- Models/effort: passed unchanged to the CLIs, CLI rejection blocks with a clear message, no verification system,
  no substitution (owner decision; capability registry, probes and their UI removed).
- A04: egress network/proxy owned by one compose file (`deploy/compose.infra.yaml`), shared by PoC and app.
- A07: version 1.0.0-rc.1 everywhere; status page shows it.
- One owner command `scripts/dialectic.sh` (install / login / poc / up / status).
- Requirements traceability with separate implementation / offline / live / acceptance status, validated in CI.
### Fixed
- Notebook refresh queued before End waited forever and blocked other discussions (HIGH).
- Observer ran an extra turn without new material; targeted instructions now public to the peer (PROTOCOL);
  default output language pinned at creation; failed native resume falls back to transcript reconstruction;
  notebook items need a reference; PDF/DOCX tables; jump to originating turn; discovery map semantics; report
  revision route rejected all requests; redone attempts no longer reported as incomplete.
### Added
- A06: GitHub Actions CI (typecheck, tests, scans, traceability, compose checks, browser + axe in both themes with
  screenshots, image builds, sandbox checks, app smoke test); provisional live progress in running turns;
  "Remaining disagreements" in the provenance appendix; XSS probe in the browser test; collapsible desktop nav and
  notebook sidebar; docs FINAL_ENGINEERING_AUDIT, RELEASE_READINESS, OWNER_ACCEPTANCE_GUIDE,
  REQUIREMENTS_VERIFICATION_REPORT.

## Pre-release development (W1–W9)
### Added
- W1 groundwork (`server/`): node:sqlite store with migrations, version-checked discussion state machine,
  append-only event journal, SSE with Last-Event-ID replay/reset, durable idempotent intervention queue with
  UNKNOWN handling (tests T-STATE, T-REPLAY, T-QUEUE).
- W1 server: Fastify app with owner passphrase (scrypt), hashed session tokens, HttpOnly/SameSite=Strict/Secure
  cookie, CSRF token, Host and Origin allowlists, optional Tailscale identity binding (loopback only), login rate
  limit, security headers; REST routes for discussions, lifecycle actions (optimistic versions), interventions and
  SSE; `npm run server` entry with `set-password`, loopback/private bind enforcement, DB backup before migrations.
- W2: setup checks, preferences, brief with validated attachments (blob store, ZIP inspection), presets and config
  snapshots, editable versioned system prompts with policy floor, capability registry.
- W3/W4: discussion controller (independent/sequential start, reveal barrier, alternation, adaptive/fixed/manual,
  time/round limits with final reserve, pause/interrupt/resume/end, restart recovery, UNKNOWN never auto-retried),
  Observer notebook with atomic validated updates, direct final report, Markdown/JSON export.
- W5: React/Vite web UI (Studio, Configure, Workspace with live stream, Notebook, Report, Library, Settings),
  Docker Compose + Tailscale Serve deployment, installation/deployment/backup/troubleshooting/user guides.
- W6 (V0.2 Living Knowledge): profile categories, knowledge registers with search, pins and position history,
  historical notebook, sources (mentioned/retrieved/claim-checked), immutable artifact versions with safe preview,
  Observer and notebook-item interventions, edit/revise instructions, mid-run files and objective revisions, live
  cadence and model/effort changes at the next safe boundary; Files tab, Direction panel, run settings.
- W7 (V0.3 Reviewed Synthesis): draft → two independent reviews of the same hash → one Observer revision with
  dispositions for every finding; review findings table; owner report revisions; provenance appendix; PDF, DOCX and
  ZIP research package (SHA-256 manifest), deterministic; Report view with findings, versions, package options.
- W8 (V0.4 Connected Discovery): FTS5 search over briefs, messages, notebook and reports (migration v8); favorites,
  tags, combinable filters/sort with saved view; archive/restore; controlled deletion with preview and confirm token
  (no cascade to branches; index, workspace and blob clean-up); reopen into a new epoch with explicit limits;
  branches from discussion/message/notebook item with previewed minimal/relevant/complete/custom context and
  immutable sha256-manifested snapshots; discovery map; consistent in-app/CLI backup with manifest and verified
  restore into empty staging (credentials excluded).
- W9 (V1.0 hardening): system status page (auth/check results with next steps, quota unknown + last usage-limit
  error, discussions needing attention, recent errors, last recovery, storage, backups); profile validation; secret
  scan and dependency audit scripts; long-run test; fixes for 8 findings of an independent review (see SECURITY_REPORT).
### Security
- V0.1 independent review: 13 findings fixed (critical: encoded-path auth bypass). See SECURITY_REPORT.md.

## 0.0.1-poc (Phase 0) — merged 2026-12-05 (PR #1)
### Added
- Spec analysis with contradictions, risks and terms findings (`docs/ANALYSIS.md`), ADR-0001..0003.
- Implementation plan with work packages to V1.0; generated requirements traceability (84 requirements).
- Phase 0 PoC harness (`poc/`): Codex/Claude adapters (argv builders, stream normalizers, result folding),
  bounded process runner (process-group kill, deadlines, env allowlist, no API-key fallback),
  hardened per-turn runner container + seccomp profile, egress proxy, schema validation (Ajv 2020-12),
  live gates P01–P14, sandbox checks, evidence records and report generator.
- Owner scripts: `scripts/poc-owner-setup.sh`, `scripts/p13-deploy-check.sh`.
### Security
- Independent review findings 1–15 addressed or documented (`SECURITY_REPORT.md`).
