# Known limitations (current: Phase 0)

* **No application yet.** Only the Phase 0 PoC harness exists. No product requirement F-001..F-084 is implemented or verified.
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
