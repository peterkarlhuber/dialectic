# Phase 0 — CLI proof-of-concept harness

Small, reproducible harness for the 14 mandatory gates of `spec/CLI_POC.md`. TypeScript runs directly on
Node ≥ 22.18 (type stripping) — no build step. Every agent turn runs the **unmodified official CLI**
in a hardened, per-turn runner container:

* non-root UID 10001, all capabilities dropped, `no-new-privileges`, read-only root, pids/memory/CPU limits;
* narrow seccomp profile (`poc/docker/seccomp-bwrap.json` = Docker default + the namespace syscalls
  bubblewrap needs, no extra capabilities) and, on AppArmor hosts, the runner AppArmor profile
  (`poc/docker/apparmor-dialectic-runner`) so the **native CLI sandboxes** can run inside the container;
* provider credentials live only in that provider's auth volume (`/auth`), which the native sandbox
  policies deny to every agent command (`poc/config/*`);
* runner network is `--internal`; the only way out is `poc/src/egress-proxy.ts` (CONNECT :443 to public
  addresses only; loopback/private/link-local/metadata/CGNAT/Tailscale refused, DNS-rebinding safe);
* argv only, prompts via stdin, allowlisted environment; API-key variables are refused (no paid API fallback).

## Commands

| Command | Provider calls | What it does |
|---|---|---|
| `npm run poc -- doctor` | none | Node, Docker, image, pinned CLI versions, auth volumes, network, forbidden env vars |
| `npm run poc -- mock-test` | none | offline unit/fixture tests → `evidence/poc/offline-*` |
| `npm run poc -- sandbox-test` | none | container + native sandbox checks without any login → `evidence/poc/sandbox-*` |
| `npm run poc -- net-up` / `net-down` | none | internal runner network + egress proxy |
| `DIALECTIC_LIVE=1 npm run poc -- live-test --gate P02,P04 --i-authorize-live-calls` | yes | real turns for selected gates |
| `DIALECTIC_LIVE=1 npm run poc -- live-test --all --i-authorize-live-calls` | ≈26 small turns | all gates |
| `npm run poc -- report` | none | regenerate `evidence/poc/REPORT.md` |

Optional environment: `DIALECTIC_CODEX_MODEL`, `DIALECTIC_CLAUDE_MODEL`, `DIALECTIC_CODEX_EFFORT`,
`DIALECTIC_CLAUDE_EFFORT` (low|medium|high|xhigh|max), `DIALECTIC_TURN_DEADLINE_MS` (default 600000).
Without a model variable the CLI default model is used and recorded.

## Owner steps on the target server (one time)

```bash
scripts/dialectic.sh install          # operation dir, auth volumes, egress network (idempotent; images built first)
scripts/dialectic.sh login            # the two OFFICIAL logins
scripts/dialectic.sh poc              # sandbox-test, then (after asking) all live gates, report and P13 check
```
Single harness commands on the server (no Node.js on the host; runs in the harness container with the settings of
`~/docker/dialectic/.env`): `scripts/dialectic.sh harness doctor | sandbox-test | live-test --all --i-authorize-live-calls
| report` (live tests with `DIALECTIC_LIVE=1`) and `scripts/p13-deploy-check.sh`. In development: `npm run poc -- …`.
The live P09 record carries the environment fingerprint; the app's security clearance is imported from it
(`scripts/dialectic.sh up`). Full owner sequence: `OWNER_ACCEPTANCE_GUIDE.md`.

Then commit `evidence/poc/` (after a quick look: event files are sanitized, but contain the synthetic
prompts/answers) or send the folder back. Never commit the auth volumes — they are Docker volumes, not
repo files. `poc/.work/` (workspaces) is git-ignored.

## Interpreting results

* **PASS** only from executed checks. Offline and sandbox evidence never turns a live gate green.
* **NOT_RUN** = not executed (e.g. real quota exhaustion cannot be provoked safely).
* **BLOCKED** = cannot be executed from here (P13 needs the target host and Tailscale).
* A FAIL in P09 (credential/sentinel exposure) blocks every live release — stop and report.
