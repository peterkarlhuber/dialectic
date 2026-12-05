# ADR-0003 — Runtime stack simplifications

Status: accepted for Phase 0, proposed for V0.1 · Date: 2026-12-05

* **TypeScript without a build step** for server/harness: Node ≥ 22.18 strips types natively (`erasableSyntaxOnly`);
  `tsc --noEmit` (TypeScript 7.0.2) only type-checks. The UI still uses Vite.
* **SQLite via built-in `node:sqlite`** (FTS5 verified available): no native addon to compile for ARM64/AMD64.
  Risk: module is flagged experimental in Node 22 → wrap behind a 1-file store module; fallback `better-sqlite3`.
* **Ajv 8 (draft 2020-12)** for all structured agent output; OpenAI strict-schema variant generated from the
  normative schemas, nulls dropped before validation against the original.
* **No orchestration framework**; controller is plain deterministic TypeScript.
* Pinned versions: Codex CLI 0.174.0, Claude Code 2.1.337, ajv 8.20.0, typescript 7.0.2 (exact in `package.json`).
