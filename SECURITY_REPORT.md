# Security report

Scope: Phase 0 PoC harness (`poc/`), runner image and policies; since W1–W5 also the V0.1 server, web UI and deployment.
Date: 2026-12-05. Evidence: `evidence/poc/` (JSON records with commit, host, versions).

## Controls implemented (technical, not prompt-based)

| Control | Where | Verified by | Result (dev env, AMD64, no provider login) |
|---|---|---|---|
| Non-root UID 10001, `--cap-drop ALL`, `no-new-privileges`, read-only rootfs, pids/mem/CPU limits | `poc/src/live.ts`, `Dockerfile.runner` | sandbox-test | PASS (CapEff 0, NoNewPrivs 1) |
| Narrow seccomp (Docker default + bubblewrap namespace syscalls only) | `poc/docker/seccomp-bwrap.json` | sandbox-test | PASS; default profile → sandbox fails **closed** |
| Codex command sandbox: `/auth` deny, workspace-only writes, no network | `poc/config/codex.dialectic.config.toml` via `-p dialectic` | sandbox-test (exact live layout, permissive base config) | PASS; without `-p dialectic` a permissive base config **leaks** (verified) → base config is also overwritten by setup |
| `/proc/<pid>/root` escape to `/auth` | native sandboxes | sandbox-test | PASS (codex: no /proc; srt: permission denied) |
| Claude Code Bash sandbox (`failIfUnavailable`, no unsandboxed retry, `/auth` deny + credentials deny), `--restricted`, permission deny rules for in-process file tools | `poc/config/claude.settings.json`, `claude.ts` | srt test (same runtime library) + init assertions; **live P09 pending** | srt PASS; in-process tool behaviour NOT_RUN |
| Per-turn policy assertion: `apiKeySource=none`, `permissionMode=dontAsk`, `sandbox_enabled=true` else abort | `live.ts` | code + unit tests | implemented |
| No API-billing fallback: forbidden env vars refused; Codex must report ChatGPT login before live runs | `runner.ts`, `cli.ts` | unit tests, live guard (blocked a run when `ANTHROPIC_BASE_URL` was set) | PASS |
| Internal runner network + egress proxy (public :443 only, rebinding-safe) | `egress-proxy.ts`, `cli.ts net-up` | unit tests + container test | PASS for denials; allowed path not testable here |
| Workspace control-file stripping before each turn (AGENTS.md, CLAUDE.md, .claude, .codex, .mcp.json, .git) | `live.ts` | code | implemented |
| Container reaping (label, `rm -f` in `finally`, startup reaper) | `live.ts`, `cli.ts` | real docker cancel test (abort at 50 ms and 3 s → container gone) | PASS |
| Redaction of keys/tokens/JWTs in events and evidence | `redact.ts` | unit tests | PASS |
| Telemetry opt-outs for both CLIs | `runner.ts`, image env, Codex features | Claude init `analytics_disabled:true` observed | PASS (Claude); Codex features disabled by config |

## Independent review (2026-12-05)
A separate review agent examined runner, adapters, proxy, policies and image. Findings and handling:

| # | Severity | Finding | Status |
|---|---|---|---|
| 1 | High | `/proc/<pid>/root` could bypass `/auth` deny | Tested: blocked in both sandboxes; added to sandbox-test and live P09 |
| 2 | High | Runner containers could outlive a cancelled/crashed turn | Fixed: labels, `rm -f` in `finally` with retries, startup reaper, async kill |
| 3 | High | Live Codex policy file might not be the one tested | Verified `-p dialectic` layers the file; sandbox-test now uses the exact live layout with a permissive base; setup also writes the policy as base config |
| 4 | Medium | Claude/Codex result folding too permissive | Fixed: exit code, `result/success`, truncation, missing structured output |
| 5 | Medium | Billing source checked only once | Fixed: per-turn init assertion + Codex ChatGPT preflight |
| 6 | Medium | Seccomp allows namespace syscalls to all code in the container (kernel attack surface) | **Open / accepted for PoC**: required by bubblewrap. Mitigation: patched host kernel. Alternative (gVisor runtime) listed for owner decision if P09 or target constraints require |
| 7 | Medium | Proxy could reach the host's public IP; runner containers share a network | Partly fixed: `EGRESS_DENY_IPS`; agent commands have no network at all. Inter-container ICC left on (proxy must be reachable) — residual |
| 8 | Medium | Agent could plant CLI control files for the next turn | Fixed: stripping before every turn |
| 9–15 | Low | UTF-8 chunk split, pre-aborted signal, NaN deadline, `-v` colon parsing, proxy timeouts/caps/6to4/Teredo, redaction gaps | Fixed |

## Open security gates
* **Live P09** on the target host (decisive for Claude in-process tools Read/WebFetch). FAIL ⇒ every live release blocked.
* AppArmor (Ubuntu userns restriction) and kernel version on the target host.
* Residual: Docker embedded DNS inside the internal network (trusted CLI process only).

## V0.1 review (2026-12-05) — server, web, deploy
An independent review agent examined the V0.1 code; findings 1–3 were confirmed with scripts. All fixed with tests.

| # | Severity | Finding | Fix / test |
|---|---|---|---|
| 1 | Critical | `/%61pi/...` skipped auth (hook checked raw URL, router decodes) → all GET routes readable | Auth decided on matched route **and** decoded/normalized path (`isApiPath`); test with `%61pi`, `%2561pi`, case, `//`, `%2F`, dot segments, HEAD |
| 2 | High | Submitted turn that failed/timed out/was cancelled could be re-sent by plain resume | `submitted` recorded; such slots need explicit acknowledgement (`needsAck`); UI button "Acknowledge and resume" |
| 3 | High | Sequential mode marked interventions delivered without sending them | No intervention claim in sequential round 1; delivered in round 2 (test) |
| 4 | Medium | BLOCKED from PREFLIGHT / interrupted FINALIZING had no resume point | PREFLIGHT and FINALIZING are resume states (test) |
| 5 | Medium | Notebook job stuck "running" after crash | `recover()` fails running jobs with event (test) |
| 6 | Medium | Manual refresh while PAUSED could run beside another discussion | `busyGate` counts queued/running jobs; refresh in PAUSED checks it (test) |
| 7 | Medium | Healthcheck failed with identity binding / ts.net-only hosts | Loopback `/api/health` without Tailscale header exempt (returns no data) (test) |
| 8 | Low | No `.dockerignore` (secrets/data into build context) | Added |
| 9 | Low | SSE outlived logout/expiry/password change | Session re-checked each heartbeat (read-only), stream reset (test) |
| 10 | Low | Withdrawn interventions sent to final report | Excluded |
| 11 | Low | Notebook/report message refs not epoch/watermark-checked | Epoch ≤ current (reopen keeps history, V0.4) + completion seq ≤ watermark required |
| 12 | Low | One login limiter for all clients behind Serve | Per Tailscale identity + global ceiling (test) |
| 13 | Low | Synchronous docker calls blocked the server | Async `dockerOut`, `prepareDirsAsync`, `containerGoneAsync` |

Checked OK by the review: Markdown sanitizing + CSP, download headers, upload/ZIP validation, runner mounts, initial
isolation, publish step, interrupt registration, atomic observer updates, compose (loopback, no public ports, socket
only in app).

Residual: the app container holds the Docker socket (root-equivalent on the host) — by design as the trusted
controller (ADR-0001); runners never get it.

## V0.4 (W8) security notes
* **Deletion** is authenticated + CSRF-protected, needs a confirm token bound to the discussion version (stale preview
  → 409) and is refused while the discussion or one of its jobs runs. Blob removal checks references across all
  discussions (branch copies survive) and is serialized with backups (a running backup postpones clean-up).
* **Full-text search** never passes user syntax to FTS5: terms are quoted (`"…"`), only a trailing prefix `*` is added.
  Snippet markers are rendered as React text with `<mark>` (no HTML from content).
* **Branches** can only copy items, messages and files that belong to the parent (resolved server-side); the snapshot
  is stored with its SHA-256 and re-verified when shown.
* **Backups** exclude the owner passphrase hash and login sessions (deleted from the copy, then `VACUUM` to drop freed
  pages); provider auth is in separate volumes. Backup directories are 0700, files 0600/0400, and no filesystem path is
  returned by the API. **Restore** is an offline CLI that only writes into an empty staging directory, verifies every
  checksum, SQLite integrity, schema version, row counts and blob references, and removes partial output on failure.

## V1.0 (W9) independent review of V0.2–V0.4 code — 2026-12-05
| # | Severity | Finding | Fix (regression test) |
|---|---|---|---|
| R1 | High | Reopened discussion with final review could never finish: review finding IDs (`RA1`…) collided with the first epoch's (primary key), dispositions could overwrite old findings | Epoch-prefixed IDs from epoch 2 (`E2-RA1`), disposition update scoped to the draft report (w8 "review fix H1") |
| R2 | High | Agent-made unreadable directory (e.g. `mktemp -d`, 0700) made `publish` throw after a committed turn; resume re-sent the same turn to the provider (duplicate subscription call) | Committed slot (`done`) never calls the provider again, only redoes publish/snapshot/advance (`turn_post_commit_resumed`); unreadable entries are skipped and journalled (`publish_incomplete`) (w9 "review fix H2") |
| R3 | Medium | Reopen copy could be half-finished and then treated as done | Copy into `.copying` and rename on success; skipped entries journalled and named in the agents' continuity notice |
| R4 | Medium | ZIP package loaded all artifact versions into memory (OOM risk) | Selected artifacts + inputs capped at 300 MB before any blob is read (413 with guidance) |
| R5 | Low | Package paths could collide after sanitizing; second file silently dropped | Collision suffix `~2`, original name recorded in `manifest.renamed` (w9 "review fix L1/L2") |
| R6 | Low | Restore trusted `manifest.database.file`; no foreign-key check | Fixed file name enforced; `PRAGMA foreign_key_check`; documented that manifest checksums detect corruption, not forgery |
| R7 | Low | Synchronous backup stalled the server; GC lock never effective | Blob copy/hash asynchronous with the lock held across awaits; GC additionally sweeps unreferenced blobs |
| R8 | Low | Export finishing after the discussion was deleted left an orphan blob | Existence check, blob store and row insert in one synchronous transaction; orphan sweep as backstop |

Checked without findings: cross-discussion access, SQL/FTS injection, XSS in new views and downloads, symlink handling,
secrets in backups/status, delete safety.

## V1.0 scans — 2026-12-05
* Dependencies: `npm audit` → 0 vulnerabilities (info/low/moderate/high/critical all 0).
* Secrets: `npm run scan:secrets` (tracked + untracked files; forbidden file types) → no findings; Git history checked
  for key patterns and database/credential files → only deliberate fake test values (marked `secret-scan: allow-fake`).


## Final engineering audit (1.0.0-rc.1, 2026-12-05)
Independent security review agent plus CI. Full list: FINAL_ENGINEERING_AUDIT.md. No CRITICAL or HIGH finding.

| # | Severity | Finding | Status |
|---|---|---|---|
| S1 | (audit A01) | Clearance not enforced technically | Fixed: `server/src/clearance.ts`, check before every provider turn, fingerprint-bound, revocable; tests `clearance.test.ts` |
| S2 | MEDIUM | Python switch off: Codex shell could still run `node -e` / `perl -e` | Fixed: Perl locked like Python; Node denied inside the Codex sandbox; sandbox-test check |
| S3 | MEDIUM | No disk/memory bound on agent output snapshots | Fixed for snapshots (20 MB/file, 100 MB/turn); hard quota for work dirs documented as a deployment option |
| S4 | LOW | Fingerprint gaps (runtime-config copies, tool mapping, network flag) | Fixed |
| S5 | — (CI) | AppArmor `docker-default` blocks bubblewrap → sandbox fails closed on Ubuntu | Fixed: `poc/docker/apparmor-dialectic-runner` (docker-default + mount/pivot_root/userns), part of the fingerprint, CI-verified on Ubuntu 24.04 with restricted user namespaces |
| S6 | LOW | Egress allowlist limits (rc.3 correction: earlier text said "no domain allowlist", which was out of date). Enforced: suffix host allowlist `EGRESS_ALLOW_HOSTS` in the proxy (sandbox-test: non-listed host → 403). Not covered: provider-side web tools (Claude WebSearch, Codex hosted `web_search`); allowlisted hosts can still receive data; suffix match admits subdomains | Accepted risk, documented (RELEASE_READINESS.md, KNOWN_LIMITATIONS.md) |
| S7 | LOW | Codex ChatGPT login checked in setup/PoC, not per production turn | Open, documented |
| S8 | LOW | Base images / CI actions pinned by tag | Open, documented |

Unchanged and re-checked: login/session/CSRF, Markdown rendering (now with an XSS browser test), uploads and ZIP
checks, downloads, restore, redaction, proxy address filtering. Every provider call goes through
`Controller.runAgentTurn`, which checks the clearance before the turn row is created.
