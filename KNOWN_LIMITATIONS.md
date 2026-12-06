# Known limitations (current: 1.0.0-rc.7, unreleased — owner live gates pending)

* **Not verified with real providers.** All controller/UI tests use the TEST-ONLY fake provider. No requirement has a
  live PASS; 1.0.0 must not be released before the live gates pass on the target host (RELEASE_READINESS.md).
* **Agent turns need a security clearance** imported from a live P09 PASS on the same environment; rebuilding the
  runner image, upgrading a CLI or editing a policy file makes it stale until P09 is run again.
* **German interface (F-101): dynamic server texts stay English.** Fixed labels from the server (setup checks,
  sign-in paths, report status, notebook categories) are translated; free-form details such as CLI output, error
  messages and check details are shown as the server reports them (English). Agent output follows the discussion
  language, not the interface language.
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
* **Web access** (with web on for a discussion): the runner has no direct network; all its HTTPS traffic goes through
  the egress proxy, which refuses private, metadata, CGNAT and non-443 targets and every host outside the suffix
  allowlist `DIALECTIC_EGRESS_ALLOW_HOSTS` (default in `deploy/compose.infra.yaml`: provider/sign-in hosts plus
  research sources such as Wikipedia, arXiv, DOI/Crossref, NIH, GitHub; sandbox-test checks that `example.com` gets 403).
  Limits: (1) **provider-side web tools are outside the proxy** — Claude's WebSearch and Codex's hosted `web_search`
  run on the provider's servers and can reach any site the provider allows; the proxy only governs fetches made from
  inside the runner (e.g. Claude WebFetch, shell `curl`). (2) An allowlisted host can still receive data (e.g. a
  query string or a GitHub gist). (3) The allowlist is suffix-based, so every subdomain of an allowed domain is
  allowed. It reduces exfiltration paths; it is not full exfiltration protection. Keep web off for confidential briefs.
* **AppArmor hosts** need the runner profile `poc/docker/apparmor-dialectic-runner` (installed by
  `scripts/dialectic.sh install`); without it the CLIs' sandbox fails closed and agent tools do not work.
* **Codex ChatGPT sign-in** is checked by setup and before PoC runs, not before every production turn (Claude is
  checked on every turn).
* **Observer** runs in parallel with the debate by default; whether your subscriptions allow two sessions at once is
  unverified until P12 (`DIALECTIC_OBSERVER_PARALLEL=0` falls back to between-turn updates).
* **API-key sign-in is untested against real providers.** The four sign-in paths are implemented and tested offline
  (argv, mounts, policies, key handling); every path stays blocked for real turns until a live P09 run covers it.
  API usage is billed by the provider; Dialectic estimates cost from its price list but cannot show remaining credit.
* **Model ids are not verified** by the app: suggestions are the official ids of 2026-12-05; a wrong id is rejected by
  the CLI and blocks the discussion with its message.
* **Python switch**: when off, Python, Perl and (in the Codex sandbox) Node cannot run; the shell itself stays
  available when file reading/writing needs it.
* Residual LOW findings of the final audit (details per requirement in REQUIREMENTS_VERIFICATION_REPORT.md):
  the default prompt v0 is re-read from file (hash not re-checked); peers see only the latest published copy of a
  file, not its version hash; "claim-checked" is never downgraded; position references are not shown in item history;
  an interrupted turn is stored
  as "cancelled" (partial text kept, not given to the peer); the HTML report reader does not show the app-generated
  provenance appendix (exports do); research packages secret-scan text artifacts but not binary ones; a branch stores the context
  at creation, not the previewed one; the CLI backup command uses its own lock (it can abort, never corrupts); the
  setup network check does not probe the egress proxy; images and CI actions are pinned by tag, not digest.
  Fixed since rc.1/rc.2 and removed from this list: multipart CRLF in typed prompts, interventions left "queued"
  (now "not delivered"), session continuity shown in the UI, exports of older report versions use the brief of their
  own time, needless "direction revised" notice when the brief is edited before start (rc.3), Observer instruction counted
  as delivered although its notebook update was rejected (rc.4: re-queued).
* **Usage & Costs** (details in `docs/USAGE_AND_COSTS.md`): only what the CLIs report is recorded. Cumulative
  semantics were checked against the official docs/source of the pinned CLIs (rc.4) but are unverified live
  (assumptions L-U1–L-U8). Codex reports no model and no cost, so OpenAI API cost is always an estimate; Claude's
  `total_cost_usd` is itself a client-side estimate. When earlier calls of a resumed session reported no usage, the
  known difference is shown only as a not-attributable total (no per-call, per-phase, per-model or per-day split);
  after a killed Claude call it is a lower bound because Claude Code saves totals only on a normal exit. A Codex
  counter reset that leaves every value above the previous total cannot be detected (difference too small).
  Long-context surcharges and cache-write durations that the CLI does not report are not priced exactly: such amounts
  are shown "≥" (lower bound) when every gap can only add cost and "≈" (incomplete basis, may be too high or too low)
  otherwise (rc.5); incomplete records from before rc.5 are shown "≈". Calls before the rc.3 upgrade are not in the ledger ("not recorded"). At most 100,000 calls per page
  view/CSV (narrow the period). Subscription quota is never shown as a number. PoC/live-gate calls are not in the
  ledger.
* **Screenshots** in `docs/screenshots/` show FakeRunner sample data, not real provider output.
