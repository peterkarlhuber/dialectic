# Security report

Scope: Phase 0 PoC harness (`poc/`), runner image and policies. No application exists yet.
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
