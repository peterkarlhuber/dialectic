# Changelog

## [Unreleased] — 0.0.1-poc (Phase 0)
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
