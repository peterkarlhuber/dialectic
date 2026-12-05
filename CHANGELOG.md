# Changelog

## [Unreleased]
### Added
- W1 groundwork (`server/`): node:sqlite store with migrations, version-checked discussion state machine,
  append-only event journal, SSE with Last-Event-ID replay/reset, durable idempotent intervention queue with
  UNKNOWN handling (tests T-STATE, T-REPLAY, T-QUEUE).
- W1 server: Fastify app with owner passphrase (scrypt), hashed session tokens, HttpOnly/SameSite=Strict/Secure
  cookie, CSRF token, Host and Origin allowlists, optional Tailscale identity binding (loopback only), login rate
  limit, security headers; REST routes for discussions, lifecycle actions (optimistic versions), interventions and
  SSE; `npm run server` entry with `set-password`, loopback/private bind enforcement, DB backup before migrations.

## 0.0.1-poc (Phase 0) — merged 2026-12-05 (PR #1)
### Added
- Spec analysis with contradictions, risks and terms findings (`docs/ANALYSIS.md`), ADR-0001..0003.
- Implementation plan with work packages to V1.0; generated requirements traceability (84 requirements).
- Phase 0 PoC harness (`poc/`): Codex/Claude adapters (argv builders, stream normalizers, result folding),
  bounded process runner (process-group kill, deadlines, env allowlist, no API-key fallback),
  hardened per-turn runner container + seccomp profile, egress proxy, schema validation (Ajv 2020-12),
  live gates P01–P14, sandbox checks, evidence records and report generator.
- Owner scripts: `scripts/poc-owner-setup.sh`, `scripts/p13-deploy-check.sh`.
### Security
- Independent review findings 1–15 addressed or documented (`SECURITY_REPORT.md`).
