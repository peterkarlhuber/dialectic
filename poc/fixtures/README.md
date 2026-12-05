# Fixtures

* `real/` — captured from the pinned official CLIs in the development container **without** a provider
  credential (no provider call was billed). Paths are synthetic test-user paths. Sanitized.
  * `claude-2.1.337-print-no-credential.jsonl` — `claude -p --output-format stream-json --verbose`, not logged in.
  * `codex-0.174.0-exec-no-network.jsonl` — `codex exec --json -p dialectic`, no network/credential, bounded retries.
* `synthetic/` — hand-written from the official documentation (event names from
  learn.chatgpt.com/docs/non-interactive-mode). **Not observed provider output.** To be replaced by
  sanitized live captures from gate P07 once the owner runs live tests.
