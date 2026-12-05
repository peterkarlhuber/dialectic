# Specification analysis (Phase 0 entry)

Date: 2026-12-05 · Analyst: Claude Code (Opus 5.5) · Spec baseline: `spec/` at commit `18811b1`

This document separates **binding product requirements**, **proposed technical decisions** and **unverified technical assumptions**, and lists contradictions, risks and simplifications found while reading the complete specification. It does not change the approved product baseline. Items that need an owner decision are marked **[OWNER]**.

## 1. Classification

| Category | Source | Authority |
|---|---|---|
| Binding product requirements | UJ-01..UJ-11 (`spec/DECISIONS.md`), F-001..F-084 (`spec/requirements.json`), security requirements in `spec/SECURITY.md` | Approved; may not be changed without owner decision |
| Proposed technical decisions | `ARCHITECTURE.md` (Fastify/React/SQLite/SSE, adapter contract, REST routes), `DATA_MODEL.md`, `PROTOCOL.md` state names, phase allocation in `requirements.json`, `presets.json` budgets/efforts, schemas | Approved for planning; may be refined with ADR if a simpler/safer option meets the same requirement |
| Unverified assumptions | Everything in `CLI_POC.md` P01–P14; model IDs; effort labels; native resume; structured output; parallel sessions; credential isolation; web tools; subscription automation terms | Must be proven by real evidence before dependent production code |

Counts verified from `spec/requirements.json`: 84 requirements; V0.1 = 46, V0.2 = 19, V0.3 = 8, V0.4 = 11. All `required_for: V1.0`.

## 2. Findings from official documentation (read 2026-12-05)

Sources: <https://code.claude.com/docs/en/legal-and-compliance>, <https://code.claude.com/docs/en/authentication.md>, <https://code.claude.com/docs/en/sandboxing.md>, <https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan>, <https://learn.chatgpt.com/docs/non-interactive-mode.md> (redirect target of developers.openai.com/codex/noninteractive), <https://learn.chatgpt.com/docs/permissions.md>, <https://learn.chatgpt.com/docs/sandboxing.md>. Installed `--help` output of `@openai/codex@0.174.0` and `@anthropic-ai/claude-code@2.1.337` (npm `latest` on 2026-12-05).

### 2.1 Terms / subscription use (P02 precondition)

* **Anthropic**: OAuth (subscription) authentication "is designed to support ordinary use of Claude Code and other native Anthropic applications". Third-party developers may not offer Claude.ai login in their own apps, route requests through plan credentials *on behalf of their users*, or "collect, store, or intermediate Claude.ai credentials or session tokens". The same page states this "does not prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription". `claude -p` signed in with a plan draws from subscription limits (support article, updates of 2026-06-15 and 2026-10-07). Advertised limits "assume ordinary, individual usage".
  * Interpretation (not legal advice): Dialectic is a single-owner, self-hosted tool that launches the **unmodified** official binary which the **owner himself** signed in to via Anthropic's own flow; the app never reads, stores or forwards the token. This appears to fit the permitted case. Residual risk: heavy automated usage vs. "ordinary individual usage". **[OWNER]** acknowledgement required (see `DEVELOPMENT_STATUS.md` → pending sign-offs).
  * Consequence for design: the app must **never** read `~/.claude/.credentials.json`, never accept tokens in the UI (already F-072), never use `--bare` (bare mode ignores OAuth and would require an API key), and never set `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN`/`apiKeyHelper` (these outrank subscription OAuth → silent API billing). The runner must strip these variables (enforced + tested).
* **OpenAI**: `codex exec` reuses saved CLI authentication; docs call ChatGPT-managed auth for automation "advanced", intended for trusted runners, and say API keys are the right default for automation. `auth.json` must be treated like a password and refreshed in place. No explicit prohibition for personal use of one's own ChatGPT plan with `codex exec` was found. `CODEX_API_KEY` would switch to API billing → runner strips it. **[OWNER]** acknowledgement required.

### 2.2 Verified CLI surface (from installed `--help`, no provider call)

| Capability | Codex 0.174.0 | Claude Code 2.1.337 |
|---|---|---|
| Non-interactive | `codex exec [PROMPT|-]` | `claude -p` |
| Machine-readable stream | `--json` (JSONL: `thread.started`, `turn.started`, `turn.completed` with `usage`, `turn.failed`, `item.started/updated/completed`, `error`) | `--output-format stream-json --verbose` (`system/init`, `assistant`, `user`, `result`, optional partial messages) |
| Structured final output | `--output-schema FILE`, `-o FILE` | `--json-schema JSON` |
| Model | `-m MODEL` | `--model MODEL` |
| Effort | `-c model_reasoning_effort=...` (values to be verified live) | `--effort low|medium|high|xhigh|max` |
| Resume | `codex exec resume <ID> [PROMPT]` | `--resume <ID>`, `--session-id <uuid>` (we can pre-assign IDs) |
| Native sandbox | bubblewrap + seccomp, permission profiles (beta) with filesystem `deny`, network on/off/domain proxy | bubblewrap sandbox for Bash only; `sandbox.credentials` deny/mask; Read/Edit/WebFetch/WebSearch run **outside** the sandbox and are governed by permission rules; `--restricted` confines file tools to working dirs |
| Auth status | `codex login status` (exit 1 when logged out) | `claude auth status` (JSON, `loggedIn`, `authMethod`, `loginExpiresAt`) |
| Dangerous flags we must never use | `--dangerously-bypass-approvals-and-sandbox`, `danger-full-access` | `--dangerously-skip-permissions`, `--fallback-model` (silent model substitution, violates F-005), `--max-budget-usd` (API-only notion) |

### 2.3 Real local observations (no provider credential, no paid call) — see `evidence/poc/`

* Claude Code without login emits a well-formed stream: `system/init` (contains `model`, `session_id`, `sandbox_enabled`), an `assistant` message with `"error":"authentication_failed"`, `"api_error":"no_credential"`, and a `result` with `"is_error":true` **but `"subtype":"success"`**. Classification must therefore rely on `is_error`/`api_error`, not `subtype`.
* Codex without login and without network **does not fail fast**: it emits `thread.started`, `turn.started`, then repeated `error` "Reconnecting… n/5" events and finally "waiting for network" indefinitely. The application-level deadline + process-group kill (P10) is mandatory, and repeated `error` events must not be treated as terminal.
* Codex warns that `codex exec` rejects approval requests; the adapter must pass `-c approval_policy="never"` together with a restrictive sandbox, so commands outside policy fail instead of hanging.
* Codex permission profile with `"~/.codex" = deny`, `":minimal" = read`, workspace write, `network.enabled=false` was run with `codex sandbox` as an unprivileged user: reading `auth.json` → `Permission denied`; writing outside workspace → `Read-only file system`; DNS/network → fails; Python `2+3` → `5`. This is real evidence for the **Codex command sandbox** (P09 partial), not for a live agent session.
* Claude Code `system/init` reports `"analytics_disabled": false` by default → the runner must set the documented opt-outs (no telemetry by default, SECURITY.md).

## 3. Contradictions and ambiguities

| # | Finding | Resolution |
|---|---|---|
| C1 | F-001 lists decision UJ-01, but free prompt belongs to UJ-03/UJ-04. | Cosmetic mapping issue; keep ID as-is in traceability, note it. No product impact. |
| C2 | `presets.json` efforts ("Extra High", "Medium") are display labels; Claude exposes `low..max`, Codex effort values unverified. | Build a verified capability table at runtime (`discover()`); map labels only to verified values; unsupported pair → reject before start (F-005). |
| C3 | F-047/F-048 (dual review) are V0.3, but OBSERVER_REPORTS says default V1.0 behavior is reviewed. V0.1 report is direct-only. | Already anticipated in IMPLEMENTATION.md: V0.1 report labelled "Direct synthesis – not reviewed" (F-049 wording). Requires owner milestone acceptance at M1. |
| C4 | `session-config.schema.json` fixes analyst provider `openai`, explorer `anthropic`; Observer configurable — consistent with UJ. Observer using the *same* provider account as a debating agent means two concurrent sessions on one subscription. | P12 must measure whether concurrent sessions on one account are permitted/rate-limited; fallback is "safely queue" (spec-allowed). |
| C5 | ARCHITECTURE says "one active debate session in V0.1"; F-007 requires parallel initial turns. | Not a conflict: one *discussion* active, two parallel *turns* inside round 1. |
| C6 | P13 requires a Tailscale + Docker target; Claude Code Web has Docker but no Tailscale and no owner credentials. | P13/P14 are executed by the owner on the server with the prepared scripts; marked BLOCKED here. |
| C7 | Claude Code sandbox covers Bash only; WebFetch runs in the CLI process with full network. SECURITY.md requires blocking private/metadata destinations for all agent networking. | Add an outer layer: runner container whose only egress is a small allowlisting egress proxy that refuses private/loopback/link-local IPs (ADR-0002). Tested in P09. |
| C8 | "No third-party MCP by default" vs. Claude/Codex built-in plugins and skills. | Runner uses isolated `CLAUDE_CONFIG_DIR`/`CODEX_HOME`, `--strict-mcp-config` with empty config, `--disable-slash-commands`, `--setting-sources ""` style isolation; verify in P07 init event (`mcp_servers: []`). |

## 4. Main technical risks (ranked)

1. **Credential isolation (P09)** — the CLI process must read its own token while tools it spawns must not. Mitigation: native sandbox deny on the config dir (verified for Codex command sandbox), Claude `sandbox.credentials` deny + `Read` permission deny + `--restricted`, separate container per provider so one agent can never reach the other provider's token, plus egress proxy. Residual risk: CLI in-process tools (Claude Read/WebFetch) are governed by permission logic, not by the OS. If live tests show a bypass → release blocked, owner decision.
2. **Subscription terms / limits** — see 2.1. Unknown quota numbers; CLIs expose token usage but not remaining quota. UI must show "unknown".
3. **Nested sandbox in Docker** — bubblewrap inside an unprivileged container may need `enableWeakerNestedSandbox` (Claude) or relaxed seccomp/AppArmor. Must be measured on the target host (ARM64/AMD64). Fallback: rely on the container as the sandbox for agent commands and run the CLI's auth in a *separate* broker — not possible without intermediating tokens → would be a blocker, not a silent downgrade.
4. **Hanging CLIs** (observed with Codex) — deadline + process-group kill + classification.
5. **Structured output reliability** — both CLIs offer schema-constrained final output; verify live. Fallback: fenced JSON block + Ajv validation, bounded retry only if authorized.
6. **Native resume across container restarts** — session files live in the provider config dir volume; verify P06.

## 5. Simplifications adopted (no scope change)

* TypeScript executed directly by Node 22 type stripping (no build step for PoC/backend); `tsc --noEmit` only for checking.
* `node:sqlite` (built-in, FTS5 available — verified) instead of a native SQLite addon → no native compilation for ARM64/AMD64. Experimental status recorded as a risk; fallback `better-sqlite3`.
* Single Node process (Fastify + controller) + one runner container image per provider; no queue service.
* Mock agents only behind a test-only adapter flag; production adapter list contains only `codex` and `claude`.
