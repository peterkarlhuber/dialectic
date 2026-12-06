# Final engineering audit — 1.0.0-rc.1

Date: 2026-12-05. Baseline: external audit at commit `2ba5b33`. Branch: `claude/project-thread-9aa50l`.
Scope: code, tests, deployment, PoC harness, documentation. No real provider call was made and none is made by CI.

## Result in one paragraph
All external audit findings A01–A07 are addressed (A02 by owner decision). An independent audit by four review agents
(three for requirements F-001–F-084, one for security) found 1 HIGH, 13 MEDIUM and ~25 LOW issues; the HIGH and all
MEDIUM ones are fixed with regression tests. The first CI run found one more real problem that a local run could not
show: on hosts with AppArmor, Docker's default profile stops the CLIs' sandbox from starting (it fails closed). A
dedicated runner AppArmor profile fixes it. **The release is still blocked** by owner-only steps: no live gate
has run, so no requirement has a real-provider pass and the security clearance (P09) cannot be granted yet.

## External audit findings A01–A07

| ID | Finding | Status | How |
|---|---|---|---|
| A01 | Security clearance not enforced technically | **Fixed** | `server/src/clearance.ts`: a provider turn starts only with a stored clearance imported from a live P09 PASS record (clean 40-hex commit, all checks PASS) whose environment fingerprint matches the running one: Docker host, architecture, runner image (CLI versions), policy files incl. seccomp and AppArmor profile, runner code incl. tool-permission mapping, network/proxy/limits/AppArmor settings, network `internal` flag. Checked in `Controller.runAgentTurn` before the turn row exists, so resume, reopen, branch, Observer, reviews and report revisions cannot bypass it; also checked at start/resume/reopen for a clear error. Revoke is immediate. No circular dependency: the PoC harness never needs a clearance. Tests: `server/test/clearance.test.ts`. |
| A02 | Model verification | **Replaced by owner decision (2026-12-05 13:54)** | Model and effort go unchanged to the CLI; a CLI rejection blocks the discussion with a clear message; never retried, never substituted. The capability registry, probes and verification status were removed. Test: AT-005 in `controller.test.ts`. |
| A03 | `runner.prepare` not awaited in probe | **Fixed by removal** | The probe code no longer exists (A02). |
| A04 | Egress proxy created by PoC and Compose | **Fixed** | One owner: `deploy/compose.infra.yaml` (project `dialectic`, labelled). `npm run poc -- net-up` runs that compose file and refuses unlabelled foreign resources with the same names; idempotent (CI runs it twice). |
| A05 | Tool permissions only by prompt | **Fixed** | Python/Perl locked to a group added per turn only when allowed; when off, Codex also denies Node inside its sandbox; file writing off → Codex read-only permission profile / Claude read-only mount; web off → Codex `web_search="disabled"`, Claude without WebSearch/WebFetch; shell off for Codex when no tool needs it; Claude Bash only with Python. Checked by `npm run poc -- sandbox-test` (15 checks, Docker, no provider). |
| A06 | No CI | **Fixed** | `.github/workflows/ci.yml`, three jobs, `contents: read`, no secrets, no provider calls (details in RELEASE_READINESS.md). |
| A07 | Inconsistent versions | **Fixed** | `1.0.0-rc.1` in package.json, app image tag/labels, status page and API, docs, traceability. No final 1.0.0 tag. |

## Findings from this audit and their handling

Fixed (each with a regression test unless noted):

| Sev. | Requirement | Finding | Fix |
|---|---|---|---|
| HIGH | F-030 | A notebook refresh queued before End waited forever and blocked every other discussion | Queued refreshes are dropped when the discussion leaves the states that can run them, and on restart |
| MED | F-030/F-043 | Observer always ran one extra turn (watermark counted its own events) | Runs only when new debate material exists |
| MED | F-033 | Targeted instructions never reached the peer as public context (PROTOCOL.md) | Peer sees them, clearly marked as not its task |
| MED | F-004/F-017 | "Default" output language followed later setting changes | Pinned into the brief at creation |
| MED | F-013 | A dead native session was retried forever | Failed resume drops the session; next attempt rebuilds from the transcript |
| MED | F-014 | Only "Working… N events" while a turn ran | Shows the latest interim message / reasoning summary / tool step, marked provisional |
| MED | F-027 | Notebook items without any link accepted | At least one valid reference required |
| MED | F-056 | Tables flattened in PDF/DOCX | Real tables |
| MED | F-077 | "Jump to turn" scrolled to a hidden element | Switches tab and focuses the turn (browser test) |
| MED | F-068 | Invalid ARIA tree in the discovery map | Plain nested lists; axe now runs on the map |
| MED | F-080 | Contrast only checked in light theme | axe runs in both themes |
| MED | security | Python off still allowed `node -e` / `perl -e` via the Codex shell | Node denied in the sandbox, Perl locked like Python (sandbox-test) |
| MED | security | No bound on artifact snapshots (memory/disk) | 20 MB per file, 100 MB per turn, skipped files reported; disk quota for the work dir documented |
| LOW | security | Fingerprint gaps | Hashes the mounted runtime-config copies, `providers.ts`, AppArmor profile/setting, network `internal` flag |
| LOW | F-045/F-052/F-075 | Untested report content / XSS | Redone attempts no longer reported as incomplete; app-generated "Remaining disagreements" section; XSS probe in the browser test |
| LOW | F-070/F-073/F-074 | Stale banner, dangling `aria-controls`, nav/sidebar not collapsible on desktop | Fixed |
| — | found by CI | AppArmor `docker-default` blocks bubblewrap → sandboxed tools fail closed on Ubuntu hosts | `poc/docker/apparmor-dialectic-runner`, loaded by `scripts/dialectic.sh install`, part of the fingerprint |
| — | found while fixing | Report-revision route rejected every real request (integer path param without coercion) | Fixed + test |

Remaining open (all LOW, listed per requirement in REQUIREMENTS_VERIFICATION_REPORT.md and KNOWN_LIMITATIONS.md):
19 requirement findings, plus security LOWs: egress allowlist limits (rc.3 correction: the proxy does enforce a suffix host allowlist; provider-side web tools are outside it — see SECURITY_REPORT.md S6), Codex
ChatGPT-login check only in setup and the PoC (Claude is checked every turn), images/actions pinned by tag, not digest.
F-031 stays PARTIAL: the Observer runs between debate turns instead of in parallel (allowed by the criterion only if
provider concurrency requires it; P12 has not run).

## PoC gates P01–P14
No false PASS and no mixing: live records are only written by `live-test` (kind `live`), offline and sandbox records
carry their own kinds, and `check-traceability.mjs` refuses a live PASS without an `evidence/poc/live-*` record.

| Gate | Status |
|---|---|
| P01–P10, P12, P14 | NOT_RUN live (owner subscriptions + authorization needed) |
| P09 sandbox part | PASS locally (15/15, `evidence/poc/sandbox-2026-12-05T13-18-25-606Z`) and in CI with the AppArmor profile; the live part (real CLIs signed in) NOT_RUN |
| P11 | real CLIs with empty credentials: auth/preflight PASS, quota part NOT_RUN |
| P13 | NOT_RUN (needs the owner server: Tailscale, reboot) |

## Verification performed
* `npm run typecheck` clean; `npm test` 140/140; `npm run test:ui` 1/1 (T-UX incl. axe in both themes, 320–1440 px,
  XSS probe, jump-to-turn); `npm run poc -- sandbox-test` 15/15; secret scan and dependency audit clean.
* CI on GitHub: see RELEASE_READINESS.md for the run and job results.
