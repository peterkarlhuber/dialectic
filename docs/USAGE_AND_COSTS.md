# Usage & Costs — what is captured and how (1.0.0-rc.3, F-093–F-100)

Dialectic records **one usage record per provider call** (one agent, Observer, review or revision turn attempt) in the
SQLite table `usage_record` (migration v11). Records are written once when the call ends and never changed afterwards.
No extra provider call is made to obtain usage; only the machine-readable output of the official CLIs is used.
Nothing here has been checked against a real provider yet (live gates pending; see "Live check" below).

## Which calls are recorded
Every turn that reaches `Controller.finishTurn`: initial analysis, debate turns, Observer notebook updates, final
synthesis, reviews, revisions; completed, failed (incl. usage-limit and auth errors), cancelled/interrupted and
repeated calls. Turns that were running when the server stopped are recorded by the restart recovery with their final
status. Key = turn id (`INSERT OR IGNORE`): streaming events, browser reconnects, resume and restart cannot create a
second record. Turns that never started a CLI (refused before the call, e.g. missing clearance) are not provider calls
and are not recorded. PoC / live-gate calls are not in the ledger (they run outside the app; none has run yet).

## Fields per record
ids (turn, discussion, epoch, round), phase, role, provider, sign-in method (`subscription` / `api`), configured model,
model ids reported by the CLI (Claude only), effort, start/end, duration, status, reason, submitted flag, native
session reference, usage basis, tokens (input, cache read, cache write, output, reasoning), web-search requests,
cost kind, cost in USD, cost-complete flag, cost note, price-list version, recording time.

**Unknown is never 0.** A value the CLI did not report is stored as NULL and shown as "not available" (CSV: empty).

## Sources (documented CLI output, pinned versions)
| CLI | Event | Fields used |
|---|---|---|
| Codex `exec --json` | `turn.completed.usage` | `input_tokens` (includes cached), `cached_input_tokens`, `output_tokens` (includes reasoning), `reasoning_output_tokens`; web searches = recorded `web_search` source items of the call. No model, no cost. |
| Claude Code `-p --output-format stream-json` | final `result` event | `modelUsage[model]` (input, cache read, cache creation, output, web-search requests, `costUSD`), fallback `usage`; `total_cost_usd` |

Normalisation: **input = all input tokens including cache read and cache write** (Claude reports them separately and
they are added; Codex already includes cached input). **Output includes reasoning** (reasoning is shown separately
where reported; Claude does not report it).

**Cumulative values.** A resumed native session reports totals for the whole session, not for the call (Codex: thread
totals; Claude Code ≥ 2.1.277: session totals). For a resumed call Dialectic subtracts the last recorded total of the
same session (`usage_basis = delta`). If no earlier total exists (e.g. the session started before rc.3) or the
difference is negative, usage is "not available" for that call — never guessed. All-zero usage (crashed CLI) counts
as "not available". Fresh sessions use the reported values directly (`usage_basis = call`).

## Cost
| Kind | When | Meaning |
|---|---|---|
| `subscription` | sign-in = subscription | No cost shown; no API-equivalent cost is computed. Calls, time, tokens and usage-limit errors are shown. |
| `reported` | Claude Code with API key | `total_cost_usd` of the call (Claude Code's own client-side estimate; the invoice is authoritative). |
| `estimated` | OpenAI with API key (and Claude if no reported cost) | Tokens × the versioned price list `server/src/pricing.ts`. Marked **incomplete** if a model has no price, cached tokens or the cache-write duration are missing, or a call exceeded the long-context threshold. |
| `unavailable` | API key, but no usable usage or no price | Shown as "not available", never 0. |

USD only. The price list has a version (`2026-12-05`) stored with each record; cost is computed once at recording
time, so changing prices later never alters historical values. Model ids are matched exactly: a Codex call with the
CLI default model (empty model) cannot be priced. To update prices: edit `PRICE_LIST`, bump its version, note the date.

## Where it is shown
* **Usage & Costs** page (navigation): Today / Last 7 days / This month / All time / custom range; tiles (API cost,
  calls, tokens, discussions, active time = union of call intervals), daily chart, breakdowns by discussion, provider,
  model, role, effort, billing, phase; usage-limit errors; recent calls; **Export CSV** of the filtered ledger.
* **Workspace**: one quiet line per discussion (calls, tokens, API cost or "subscription").
* **Report**: "Usage for this version" — only calls up to that report version's creation time; also in Markdown/JSON
  exports. Discussions without records show "not recorded".

## CSV export
`GET /api/usage/export.csv` (same filters as the page). Columns = the fields above, no prompts, messages, file names,
credentials or other content. Cells starting with `= + - @` are prefixed against formula injection.

## Live check (owner, after the live gates)
Run one discussion per sign-in path in use, then compare the Usage page with the CLI output (`evidence/poc/live-*`)
and, for API keys, the provider console. In particular: a resumed call shows only its own tokens; Codex web searches
are counted; Claude `total_cost_usd` matches the provider console within its estimate.
