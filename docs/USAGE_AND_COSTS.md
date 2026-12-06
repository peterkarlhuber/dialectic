# Usage & Costs — what is captured and how (1.0.0-rc.6, F-093–F-100)

Dialectic records **one usage record per provider call** (one agent, Observer, review or revision turn attempt) in the
SQLite table `usage_record` (migration v11, `span_json` added in v12). Records are written once, in the same
transaction that commits the turn, and never changed afterwards. No extra provider call is made to obtain usage; only
the machine-readable output of the official CLIs is used. **Nothing here has been checked against a real provider yet**
(live gates pending; see "Assumptions to verify live").

## Which calls are recorded
Every turn that reaches `Controller.finishTurn`: initial analysis, debate turns, Observer notebook updates, final
synthesis, reviews, revisions; completed, failed (incl. usage-limit and auth errors), cancelled/interrupted and
repeated calls. Turns that were running when the server stopped are recorded by the restart recovery as `unknown`
(counted as possibly sent; their duration is unknown and does not count as active time). If writing a record ever
failed (journalled as a controller error), the restart recovery and the next resumed call of the same session record
it — oldest first, so cumulative baselines line up. Key = turn id (`INSERT OR IGNORE`): streaming events, browser
reconnects, resume and restart cannot create a second record. Turns refused before the call (e.g. missing clearance)
are not provider calls. Turns from before the ledger existed (rc.3 upgrade) stay "not recorded" — nothing is
reconstructed. PoC / live-gate calls are not in the ledger.

Deleting a discussion keeps its usage records (migration v14, no delete cascade): they hold no prompt, output or title,
only attribution, tokens, costs and times. The Usage page shows them as "Deleted discussion" without a link, so totals
do not shrink. `usage-check` reports them as `not_derivable`, since the CLI output they were derived from is deleted.
Records removed by deletions before v14 are gone.

## Fields per record
ids (turn, discussion, epoch, round), phase, role, provider, sign-in method (`subscription` / `api`), configured model,
model ids reported by the CLI (Claude only), effort, start/end, duration, status, reason, submitted flag, native
session reference **used by this call** (stored on the turn since rc.4), usage basis, tokens (input, cache read, cache
write, output, reasoning), web-search requests, cost kind, cost in USD, cost-complete flag, cost note, price-list
version, recording time, and — only where applicable — a **session span** (see below).

**Unknown is never 0.** A value the CLI did not report is stored as NULL and shown as "not available" (CSV: empty).
A per-call total over several models is unknown if any model left that value unknown. A difference of two cumulative
values is unknown if either value is unknown.

## What the pinned CLIs report (checked 2026-12-06)
| | Codex 0.174.0 `exec --json` | Claude Code 2.1.337 `-p --output-format stream-json` |
|---|---|---|
| Event used | last `turn.completed.usage` | final `result` (success or error subtype) |
| Fields | `input_tokens` (incl. cached), `cached_input_tokens`, `cache_write_input_tokens`, `output_tokens` (incl. reasoning), `reasoning_output_tokens` | `modelUsage[model]` {input, output, cache read, cache creation, web searches, costUSD, costBasis}, `total_cost_usd`; `usage` (+ `cache_creation` 5m/1h split) |
| Scope | **thread total** (`usage_from_last_total`, source `codex-rs/exec/src/event_processor_with_jsonl_output.rs`) | `modelUsage`/`total_cost_usd`: whole call incl. subagents; `usage`: top-level loop only |
| Resumed session | seeded from the last persisted `TokenCount` of the rollout → earlier calls are included again | since 2.1.277 the session's earlier spend is restored from the transcript → included again; saved **only when the earlier process exited normally** |
| Failed / interrupted | `turn.failed` has no usage; killed process: none | error results carry usage; a crash result may be all zeros; killed process: none |
| Compaction | totals keep accumulating; on context-window overflow the total is **replaced** (`fill_to_context_window`) → counter reset | not documented to reset (unverified) |
| Model | not reported; a server-side reroute appears as an error item `model rerouted: a -> b` | resolved model ids per call in `modelUsage` |
| Cost | none | `total_cost_usd` = client-side estimate (`costBasis: unknown` when it has no price) |
| Web search | `web_search` items (counted per call from journalled events) | `webSearchRequests` per model |

Sources: Codex tag `rust-v0.174.0` (`codex-rs/exec`, `codex-rs/protocol/src/protocol.rs` `TokenUsageInfo`,
`codex-rs/core/src/session/mod.rs` resume seeding); code.claude.com/docs/en/agent-sdk/cost-tracking.

Normalisation: **input = all input tokens including cache read and cache write** (Claude reports them separately and
they are added; Codex already includes cached input — that it also includes cache writes is an assumption, see L-U5).
**Output includes reasoning** (reasoning is shown separately where reported; Claude does not report it).

## Cumulative values and missing intermediate measurements
Because both CLIs report **session totals**, a resumed call's own usage is its total minus the total of the
**immediately preceding call of the same native session**:

* Previous call has a recorded total → `usage_basis = delta` (normal case). A difference of exactly 0 is a known 0
  (e.g. a call rejected before the model ran).
* Fresh session → the reported value is the call's own (`usage_basis = call`).
* **Earlier calls of the same session reported no usage** (e.g. A = 1,000, B timed out without a result, C = 3,000):
  C is **not** given 2,000. C's own usage stays "not available"; the known difference (2,000) is kept once, on C's
  record, as a **span** covering B and C (`span_json`: calls, turn ids, tokens, cost). It is attributed to no single
  call, phase, model, effort or day. The next call D is measured normally against C's total again.
  Calls that provably never reached the provider (submitted = 0) are not gaps. If the session start itself reported no
  usage, the span starts at zero. If the session start or another session is involved, nothing is guessed (not available).
* **Claude Code**: totals of a call that did not exit normally are not saved, so a span after such a call may miss
  its spend → the span is marked **lower bound** (tokens and cost "≥"; an estimate that is itself approximate stays "≈").
* A total that **decreased** (Codex counter reset, inconsistent data), a model missing from a later total, or
  main-loop-only Claude usage (no `modelUsage`) is never differenced → "not available" with a note.

Aggregates never double count: per-call tokens and span tokens are disjoint (a span's own call has no per-call tokens).
A span is shown only when **all** its calls are in the selected period/filter; otherwise its calls count as "usage
missing".

## Cost
| Kind | When | Meaning |
|---|---|---|
| `subscription` | sign-in = subscription | No cost shown; no API-equivalent cost is computed. Calls, time, tokens and usage-limit errors are shown. |
| `reported` | Claude Code with API key | `total_cost_usd` difference of the call (Claude Code's own client-side estimate; the invoice is authoritative). |
| `estimated` | OpenAI with API key (and Claude if `costBasis` is `unknown`) | Tokens × the versioned price list `server/src/pricing.ts`. |
| `unavailable` | API key, but no usable own usage or no price | Shown as "not available", never 0. A span-covered call shows the span total instead. |

Every API amount also carries a **bound** (`cost_bound`): how it relates to the true cost.

| Shown | `cost_bound` | When |
|---|---|---|
| `$1.23` | `exact` | `reported` by Claude Code (its own client-side estimate, taken over in full), or `estimated` with every part known. **`exact` means a complete calculation basis, not a verified provider bill**: prices may differ from the price list, and only the provider invoice/console is authoritative. |
| `≥ $1.23` (lower bound) | `lower` | Incomplete, but every gap can only **add** cost: Codex did not report `cache_write_input_tokens` (writes are then either priced at the lower input rate or missing), a model without price (when other models of the call are priced), incomplete token data of one model, unreported web-search count, a call above the long-context threshold (OpenAI > 272K, Claude Haiku 5.5 > 100K input per request — surcharge possible), Claude cache writes priced at the 5-minute rate because the 1-hour split is not provable (the 1-hour rate is higher), main-loop-only Claude usage (subagents missing), a Claude span after a call that did not exit normally. |
| `≈ $1.23` (incomplete basis) | `approx` | The error can go **either way**: cached input not reported and priced as uncached (can overstate), Claude cache writes not reported, a model without a cache-write price (priced as uncached input), Codex cache writes priced at the 30-minute rate on the unverified assumption that they are part of `input_tokens` (L-U5). One approximate part makes the whole amount approximate. |
| not available | – | `unavailable`: no usable own usage, no price for any model, or a Codex model reroute (cost not priced with the configured model). Never 0. |
| subscription | – | `subscription`: no cost is computed. |

`cost_complete` stays 1 only for `exact`. Aggregates (period totals, breakdowns, Workspace, report, Markdown export):
the sum is shown without marker when every API call is exact, "≈" when **any** part is approximate, otherwise "≥"
when calls without cost, partial estimates or calls only priced together in a span are missing from it
(`api_cost_incomplete`, `api_cost_approx`, `api_cost_unavailable`, `api_in_span`). Records from before rc.5 have no
`cost_bound`; an incomplete one is read as `approx` (conservative, migration v13). Web search: USD 10 per 1,000 requests
(OpenAI search content tokens are part of the reported input tokens).

**Claude cost differences:** a resumed Claude call's cost is the difference of two cumulative `total_cost_usd` values.
It is used as `reported` only when **neither** measurement had `costBasis: "unknown"`; otherwise the call is estimated
from its token difference.

USD only. Price list version `2026-12-06` (rc.4 added OpenAI cache-write prices) is stored with each record; cost is
computed once at recording time, so later price changes never alter historical values (older records keep
`2026-12-05`). Model ids are matched exactly: aliases and the Codex CLI default (empty model) cannot be priced.

**Rounding:** amounts are stored to 1e-8 USD; totals are summed from these unrounded amounts and only displayed rounded
(cents; 4 decimals below $0.01), so displayed parts may differ from a displayed total by a cent. The page says so.

## Where it is shown
* **Usage & Costs** page: Today / Last 7 days / This month / All time / custom range (computed in the browser's local
  time; days grouped in its IANA time zone, DST-correct); tiles, daily chart (days without token data are hatched;
  with ≤ 3 days the values are written out), breakdowns, usage-limit errors, recent calls (compact entries on phones),
  **Export CSV**. Lower bounds carry "≥", amounts on an incomplete price basis "≈"; a notice lists calls without usage and
  the not-attributable span totals.
* **Workspace**: one quiet line per discussion. **Report**: "Usage for this version" — only calls finished **and
  recorded** before that version (later backfills never change an old version); also in Markdown/JSON exports.

## CSV export
`GET /api/usage/export.csv` (same filters). Columns = the record fields above plus `span_*` (calls, turn ids, tokens,
cost kind/USD/complete/bound/note, price version, start, lower-bound flag), `cost_bound` and `recorded_at`. No prompts, messages, titles,
file names, credentials or native session ids. Cells starting with `= + - @` are prefixed against formula injection.
At most 100,000 rows per export (header `x-dialectic-truncated`; the page shows a notice) — narrow the period.

## Assumptions to verify live (owner, after the live gates; no paid call was made)
Acceptance procedure, required vs. optional checks and the result states (PASS / FAIL / NOT RUN / NOT OBSERVABLE):
`OWNER_ACCEPTANCE_GUIDE.md` step 7. The main tool is `scripts/dialectic.sh usage-check`, which compares the totals the
CLIs actually reported with the stored records. It checks the **internal consistency** of the usage recording only; it is no independent proof of the cumulative CLI semantics or of the actual API billing (for that: plausibility checks and the provider console/invoice). Status of every item today: **NOT RUN**.

| ID | Assumption | How to check |
|---|---|---|
| L-U1 | Codex `turn.completed.usage` on a resumed thread includes earlier turns (thread total). | `usage-check`: `cli_output` never decreases within a session; resumed lines `ok`. |
| L-U2 | Claude Code 2.1.337 `-p --resume` result `modelUsage`/`total_cost_usd` include the session's earlier spend. | Same, on a Claude path; compare with the Console. |
| L-U3 | After a Claude call is killed (timeout/cancel), the next resumed result restores the totals of the last normal exit. | Cancel a call, resume; the span is marked lower bound. |
| L-U4 | Compaction does not reset Claude totals; Codex resets only on context-window overflow. | Long discussion with compaction; no "decreased" notes except after an overflow. |
| L-U5 | Codex `input_tokens` includes `cache_write_input_tokens`. | Compare a call with cache writes with the OpenAI usage dashboard. |
| L-U6 | Codex web searches = one journalled `web_search` item per billed search. | Web-enabled call vs. dashboard search count. |
| L-U7 | Claude `usage.cache_creation` 1h split equals modelUsage cache creation when no subagent ran. | API-key call; cost estimate complete vs. Console. |
| L-U8 | Codex reroute error item text starts with `model rerouted:`. | Only observable if the provider reroutes; otherwise not testable. |

Residual: a Codex counter reset that leaves every value **above** the previous total (early in a session) cannot be
detected from the totals alone; the difference would then be too small. This needs a context-window overflow and is
listed in KNOWN_LIMITATIONS.md.
