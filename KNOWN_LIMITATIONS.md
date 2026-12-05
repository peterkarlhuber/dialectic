# Known limitations (current: V1.0 code complete, unreleased — owner live gates pending)

* **V0.1 code exists but is unreleased and unverified with real providers.** All controller/UI tests use a fake
  provider. No requirement is VERIFIED; V0.1 must not be released before the live gates pass on the target host.
* **One active discussion at a time** (parallel provider sessions unverified, P12).
* **No real provider pass yet.** All live gates that need a signed-in subscription are NOT_RUN: the development
  environment has no owner credentials, and paid/quota-consuming calls need owner authorization.
  P11 was executed with the real CLIs against empty credential volumes (no provider call billed).
* **Development environment ≠ target.** Sandbox evidence was produced on AMD64 in Claude Code Web with Docker,
  not on the owner's server. ARM64 is not tested.
* **Codex model/effort echo:** `codex exec --json` does not report the model in its events; verification of
  model/effort for Codex depends on live P02/P07 analysis.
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
* **Artifact snapshots** cover files up to 50 MB each (published set capped at 200 MB / 2000 files per role).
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
