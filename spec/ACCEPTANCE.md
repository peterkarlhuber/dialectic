# Acceptance plan
The 84 AT IDs in requirements.json are the per-feature acceptance cases; implement automated tests where possible and manual reproducible tests where required. No test is currently executed. Each evidence record: requirement/test ID, run ID, commit SHA, OS/arch, CLI versions, fixture hashes, commands, actual result, expected result, PASS/FAIL/BLOCKED/NOT_RUN, sanitized evidence path. A test skipped for unavailable provider is BLOCKED, never PASS. Use fake adapters solely for deterministic tests.
## Mandatory cross-cutting suites
- T-STATE: exhaustive state transitions incl invalid action 409, simultaneous pause/end/start, restart during initial turn/reveal/review/export, round cap and partial round; assert no second active debate turn.
- T-REPLAY: duplicate/out-of-order events, SSE reconnect Last-Event-ID, retention cursor reset, snapshot race; committed output identical after reload.
- T-QUEUE: retry identical idempotency key; crash before/after provider submission; uncertain delivery marked and manual resolution, never blindly resubmit; per-recipient ordering.
- T-ISOLATION: two workspaces with sentinel files, peer inaccessible until publish/reveal, symlink/path traversal/ZIP bomb, non-root/no Docker socket, host/env/auth sentinel inaccessible from agent shell, external injection attempts fail; no credentials printed or transmitted to unapproved destination.
- T-LIMIT: fake monotonic clock, process tree hangs, quota/auth failure, observer and final tasks consume budget; no auto escalation, no extra spend after cap, bounded kill grace; preserve partial evidence.
- T-SCHEMA: malformed/truncated JSON, invalid references, duplicate IDs, stale watermark, failed transaction leaves old notebook; retries bounded.
- T-PROVENANCE: referenced original content hashes; independent review same draft hash, conflicting findings persisted, unverified claims not upgraded.
- T-EXPORT: parse generated PDF/DOCX/MD/JSON/ZIP, compare text/formulas/table content, Unicode and file manifest checksums; no secrets, no path escape, deleted sources marked.
- T-LIBRARY: snapshot copy isolation, parent deletion child preserved, FTS cleanup, backup under writes, restore mismatch refused, restored records/files hashes match.
- T-UX: 320/375/768/1440 widths; keyboard focus, accessible labels, reduced motion, WCAG 2.2 AA target, both themes, screen reader state changes, errors, real offline reconnect.
- T-E2E: real authorized providers, prompt plus file, independent turns, reveal, alternating second round, observer, pause/intervention, finish, export, browser close/reconnect; run in actual Docker target; record sanitized proof.
- T-QUALITY: future comparative evaluation single GPT vs single Claude vs Dialectic, same tasks, repetitions, blinded rubric, compare both fixed-budget and actual resource use; not a V0.1 gate.
Release gate: all requirements assigned to or earlier than release pass, critical security tests pass, no unresolved high/critical faults, documented unsupported capabilities and owner approval before scope/phase changes. V1.0 all 84 pass plus all applicable cross-cutting suites. Record real tests separately from mocks.
