# Known limitations (current: 1.0.0-rc.2, unreleased — owner live gates pending)

* **Not verified with real providers.** All controller/UI tests use the TEST-ONLY fake provider. No requirement has a
  live PASS; 1.0.0 must not be released before the live gates pass on the target host (RELEASE_READINESS.md).
* **Agent turns need a security clearance** imported from a live P09 PASS on the same environment; rebuilding the
  runner image, upgrading a CLI or editing a policy file makes it stale until P09 is run again.
* **One active discussion at a time** (parallel provider sessions unverified, P12).
* **No real provider pass yet.** All live gates that need a signed-in subscription are NOT_RUN: the development
  environment has no owner credentials, and paid/quota-consuming calls need owner authorization.
  P11 was executed with the real CLIs against empty credential volumes (no provider call billed).
* **Development environment ≠ target.** Sandbox evidence was produced on AMD64 in Claude Code Web with Docker,
  not on the owner's server. ARM64 is not tested.
* **Models and effort** are passed unchanged to the CLIs (owner decision 2026-12-05); Dialectic does not verify them
  itself. A rejection stops the discussion with a clear message; nothing is retried or substituted. `codex exec --json`
  does not echo the model in its events.
* **Codex without credentials does not fail fast**: it contacts the provider first. The app must use
  `codex login status` as preflight (implemented in harness).
* **Claude `sandbox_enabled:true` is not proof** of an active sandbox (observed with bubblewrap unable to start);
  command-level checks are required.
* **Quota exhaustion** cannot be provoked safely; detection is fixture-based only. Remaining quota is not
  reported by either CLI → shown as "unknown".
* `node:sqlite` is experimental in Node 22 (planned store); fallback documented in ADR-0003.
* Seccomp profile allows namespace syscalls required by bubblewrap (see SECURITY_REPORT #6).
* **Sources** are derived from provider events whose real shapes are not yet verified (Claude WebFetch tool calls,
  Codex `web_search` items); until the live gates run, a real retrieval may be recorded only as "mentioned".
  Claim-checked is derived (retrieved source cited for a supported/contradicted item), not a validation claim.
* **Effort change on a resumed session** relies on per-invocation CLI flags; unverified until P02/P03.
* **Artifact snapshots** version files up to 20 MB each and 100 MB per turn; larger files are listed as skipped.
  Agent work directories have no hard disk quota — use a separate filesystem for `DLX_DATA_DIR` if needed.
* **Live progress** while a turn runs shows the latest complete interim message, reasoning summary and tool step the
  CLI reports (marked provisional), not token-by-token text: structured turns stream raw JSON.
* **PDF/DOCX show formulas as LaTeX source** (disclosed in the document); typeset math only in the HTML reader.
* **Reviewers resume their debate sessions** (documented context) instead of fresh review sessions; they never see
  each other's review, but they do remember their own debate positions.
* **Reopen** starts fresh native agent sessions (new epoch) with the full transcript and copied workspace files;
  provider-side conversation memory from the earlier epoch is not resumed.
* **Backups** exclude the owner passphrase: after a restore a new passphrase must be set. Backups are written
  unencrypted to a private (0700) directory on the server; encrypt them when moving them off the host.
* **Restore** is an offline server command (staging + manual swap), not a one-click UI action, so a live data
  directory is never overwritten by the running app.
* **Full-text search** uses SQLite FTS5 `unicode61` tokenization (diacritics folded, no stemming, no CJK
  segmentation); text over 500 KB per record is indexed only up to that size.
* **Research package** with artifacts/inputs is limited to 300 MB of selected files; larger sets must be downloaded
  individually from the Files tab.
* **Backup manifest checksums are not signed**: they detect corruption and accidental edits, not deliberate forgery by
  someone with write access to the backup directory.
* **Quota**: remaining subscription quota is never shown as a number (neither CLI reports it); the status page shows
  "unknown" and the last usage-limit error.
* **Web access**: with web on, agents can reach any public HTTPS site through the egress proxy (private, metadata and
  non-443 targets are refused); there is no domain allowlist. Keep web off for confidential briefs.
* **AppArmor hosts** need the runner profile `poc/docker/apparmor-dialectic-runner` (installed by
  `scripts/dialectic.sh install`); without it the CLIs' sandbox fails closed and agent tools do not work.
* **Codex ChatGPT sign-in** is checked by setup and before PoC runs, not before every production turn (Claude is
  checked on every turn).
* **Observer** runs in parallel with the debate by default; whether your subscriptions allow two sessions at once is
  unverified until P12 (`DIALECTIC_OBSERVER_PARALLEL=0` falls back to between-turn updates).
* **API-key sign-in is untested against real providers.** The four sign-in paths are implemented and tested offline
  (argv, mounts, policies, key handling); every path stays blocked for real turns until a live P09 run covers it.
  API usage is billed by the provider; Dialectic shows which roles use it but cannot show prices or remaining credit.
* **Model ids are not verified** by the app: suggestions are the official ids of 2026-12-05; a wrong id is rejected by
  the CLI and blocks the discussion with its message.
* **Python switch**: when off, Python, Perl and (in the Codex sandbox) Node cannot run; the shell itself stays
  available when file reading/writing needs it.
* Residual LOW findings of the final audit (details per requirement in REQUIREMENTS_VERIFICATION_REPORT.md):
  multipart upload turns line breaks of a typed prompt into CRLF; the default prompt v0 is re-read from file (hash not
  re-checked); peers see only the latest published copy of a file, not its version hash; session continuity
  (resumed/rebuilt) is not shown in the UI; "claim-checked" is never downgraded; position references are not shown in
  item history; interventions never claimed before End stay "queued"; an Observer instruction counts as delivered even
  if that notebook update is rejected; a brief edited before start triggers a needless "direction revised" notice;
  an interrupted turn is stored as "cancelled" (partial text kept, not given to the peer); the HTML report reader does
  not show the app-generated provenance appendix (exports do); exports of an older report version use the current
  brief/notebook in the appendix; research packages do not secret-scan artifact bytes; a branch stores the context at
  creation, not the previewed one; the CLI backup command uses its own lock (it can abort, never corrupts); the setup
  network check does not probe the egress proxy; images and CI actions are pinned by tag, not digest.
* **Screenshots** in `docs/screenshots/` show FakeRunner sample data, not real provider output.
