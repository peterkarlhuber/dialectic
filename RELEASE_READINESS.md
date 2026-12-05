# Release readiness — 1.0.0-rc.2

**Verdict: release candidate, NOT releasable as 1.0.0 yet.** The code is complete and checked offline and in CI.
The final release is blocked only by owner-run steps that cannot be done without your server and subscriptions.

## Release blockers (all need the owner — see OWNER_ACCEPTANCE_GUIDE.md)
| # | Blocker | Why it blocks |
|---|---|---|
| 1 | Live PoC gates P01–P10, P12, P14 not run | No real-provider evidence: event shapes, resume, effort flags, sources, quota/auth detection are built against the documented CLI surface but unconfirmed |
| 2 | No security clearance | Without a live P09 PASS on the target the app refuses every agent turn (by design, A01) |
| 3 | P13 target deployment not checked | Tailscale ACL, no Funnel, reboot persistence, ARM64 build on the real host |
| 4 | Real end-to-end use, restore rehearsal | Acceptance criteria that need real providers stay live NOT_RUN |
| 5 | Formal acceptance | All 92 requirements PENDING (F-001–F-084 + addendum F-085–F-092) |
| 6 | API-key sign-in paths untested live | Only paths a live P09 covered may run; API paths are optional |

## What is ready
| Area | State |
|---|---|
| Requirements | 92 IMPLEMENTED, offline test PASS 92/92, live PASS 0/63 (29 need no live test) — REQUIREMENTS_VERIFICATION_REPORT.md |
| Audit A01–A07 | all fixed (A02 by owner decision) — FINAL_ENGINEERING_AUDIT.md |
| Open findings | 0 CRITICAL, 0 HIGH, 0 MEDIUM; LOW only (KNOWN_LIMITATIONS.md) |
| Tests | typecheck clean; 166/166 unit+integration (FakeRunner); browser suite T-UX 1/1 (320/390/430/768/1024/1440 px, both themes, axe WCAG 2.2 AA, XSS probe); sandbox 15/15 |
| CI | GitHub Actions, every push and PR, green on the release branch (jobs below) |
| Installation | one command `scripts/dialectic.sh` (install / login / poc / up / status), idempotent, no public port, no Funnel |

## CI (`.github/workflows/ci.yml`)
Permissions `contents: read`; no secrets; no provider login or call. Artifacts: JUnit report, 36 UI screenshots
(mobile + desktop, light + dark), sandbox evidence.

| Job | Covers |
|---|---|
| Typecheck, tests, scans, matrix, deploy config | `npm ci` from the lockfile, typecheck, 140 tests, secret scan, `npm audit`, traceability rules, compose config validation + "nothing published", shell syntax |
| Frontend build, browser + accessibility tests | Vite build, Playwright Chromium T-UX with axe in both themes, screenshots |
| Images, container sandbox and egress checks | runner/srt/app images built, AppArmor profile loaded, `net-up` twice (idempotent), sandbox-test 15 checks, app smoke test (health on loopback, clearance reported missing) |

Not executable in CI and reported as NOT_RUN in the job summary: live gates, P13, ARM64 build.

Branch protection for `main` (recommended, set in GitHub → Settings → Branches): require a pull request, require the
three CI checks above to pass, no force pushes, no deletions.

## Residual risks (accepted until you decide otherwise)
* **Web access on = data can leave to any public HTTPS site.** The egress proxy blocks private, metadata and
  non-443 targets but has no domain allowlist; a prompt injection could put brief content into a URL. Keep web off
  for confidential briefs.
* **Runner AppArmor profile** allows mount/userns inside the runner so the CLIs' own sandbox can start; the container
  still has no capabilities, no-new-privileges, seccomp, read-only root and a non-root user (CI-verified on Ubuntu 24.04).
* **Disk**: agent work directories have no hard quota (snapshots are capped). Put `DLX_DATA_DIR` on its own
  filesystem or volume if disk exhaustion is a concern.
* **Codex billing guard per turn**: ChatGPT sign-in is checked by setup and the PoC; Claude is checked on every turn.
* **Pinning**: base images and CI actions by tag, not digest.
* Unverified CLI behaviour until the live gates run (blocker 1).
