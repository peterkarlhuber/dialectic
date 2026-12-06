# Release readiness — 1.0.0-rc.7

**Verdict: release candidate, NOT releasable as 1.0.0 yet.** The code is complete and checked offline and in CI.
The final release is blocked only by owner-run steps that cannot be done without your server and subscriptions.

## Release blockers (all need the owner — see OWNER_ACCEPTANCE_GUIDE.md)
| # | Blocker | Why it blocks |
|---|---|---|
| 1 | Live PoC gates P01–P10, P12, P14 not run | No real-provider evidence: event shapes, resume, effort flags, sources, quota/auth detection are built against the documented CLI surface but unconfirmed |
| 2 | No security clearance | Without a live P09 PASS on the target the app refuses every agent turn (by design, A01) |
| 3 | P13 target deployment not checked | Tailscale ACL, no Funnel, reboot persistence, ARM64 build on the real host |
| 4 | Real end-to-end use, restore rehearsal | Acceptance criteria that need real providers stay live NOT_RUN |
| 5 | Formal acceptance | All 101 requirements PENDING (F-001–F-084 + addenda F-085–F-092, F-093–F-100, F-101) |
| 6 | API-key sign-in paths untested live | Only paths a live P09 covered may run; API paths are optional |
| 7 | Usage/cost capture untested live | Token fields and cumulative-after-resume semantics were checked against the official docs/source of the pinned CLIs (rc.4) but not live; assumptions L-U1–L-U8 in docs/USAGE_AND_COSTS.md, each to be recorded PASS / FAIL / NOT RUN / NOT OBSERVABLE via `scripts/dialectic.sh usage-check` (OWNER_ACCEPTANCE_GUIDE.md step 7) |

## What is ready
| Area | State |
|---|---|
| Requirements | 100 IMPLEMENTED, offline test PASS 100/100, live PASS 0/67 (33 need no live test) — REQUIREMENTS_VERIFICATION_REPORT.md |
| Audit A01–A07 | all fixed (A02 by owner decision) — FINAL_ENGINEERING_AUDIT.md |
| Open findings | 0 CRITICAL, 0 HIGH, 0 MEDIUM; LOW only (KNOWN_LIMITATIONS.md). rc.4: independent usage review (2 agents, 13 findings incl. 1 HIGH, 3 MEDIUM) — all fixed with regression tests. rc.5: external review finding (incomplete estimate shown as lower bound; Claude cost basis of the earlier measurement lost) — fixed with regression tests |
| Tests | typecheck clean; 201/201 unit+integration (FakeRunner); browser suite T-UX 1/1 (320/390/430/768/1024/1440 px, both themes, axe WCAG 2.2 AA, XSS probe, Usage page incl. mobile call list, mobile long discussion); sandbox 15/15 (CI) |
| Screenshots | 100 images in `docs/screenshots/` (sample data, FakeRunner) |
| CI | GitHub Actions, every push and PR, green on the release branch (jobs below) |
| Installation | one command `scripts/dialectic.sh` (install / login / poc / up / status), idempotent, no public port, no Funnel |

## CI (`.github/workflows/ci.yml`)
Permissions `contents: read`; no secrets; no provider login or call. Artifacts: JUnit report, UI screenshots
(mobile + desktop, light + dark), sandbox evidence.

| Job | Covers |
|---|---|
| Typecheck, tests, scans, matrix, deploy config | `npm ci` from the lockfile, typecheck, all unit/integration tests, secret scan, `npm audit`, traceability rules, compose config validation + "nothing published", shell syntax |
| Frontend build, browser + accessibility tests | Vite build, Playwright Chromium T-UX with axe in both themes, screenshots |
| Images, container sandbox and egress checks | runner/srt/app images built, AppArmor profile loaded, `net-up` twice (idempotent), sandbox-test 15 checks, app smoke test (health on loopback, clearance reported missing) |

Not executable in CI and reported as NOT_RUN in the job summary: live gates, P13, ARM64 build.

Branch protection for `main` (recommended, set in GitHub → Settings → Branches): require a pull request, require the
three CI checks above to pass, no force pushes, no deletions.

## Residual risks (accepted until you decide otherwise)
* **Web access on = data can leave to allowlisted hosts and through provider-side search.** The egress proxy
  enforces a suffix host allowlist (`DIALECTIC_EGRESS_ALLOW_HOSTS`, CI checks that a non-listed host gets 403) and
  blocks private, metadata and non-443 targets. It does not cover provider-side tools (Claude WebSearch, Codex hosted
  `web_search`), which run on the provider's servers, and an allowlisted host can still receive data. Keep web off
  for confidential briefs.
* **Runner AppArmor profile** allows mount/userns inside the runner so the CLIs' own sandbox can start; the container
  still has no capabilities, no-new-privileges, seccomp, read-only root and a non-root user (CI-verified on Ubuntu 24.04).
* **Disk**: agent work directories have no hard quota (snapshots are capped). Put `DLX_DATA_DIR` on its own
  filesystem or volume if disk exhaustion is a concern.
* **Codex billing guard per turn**: ChatGPT sign-in is checked by setup and the PoC; Claude is checked on every turn.
* **Pinning**: base images and CI actions by tag, not digest.
* Unverified CLI behaviour until the live gates run (blocker 1).
