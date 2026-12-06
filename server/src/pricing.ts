// API price list for Usage & Costs (F-096). Small, versioned, edited by hand — no external pricing database, no automatic
// price fetching. Prices are USD per 1 million tokens (web search: USD per 1,000 requests), standard tier (no batch,
// priority, fast mode or data-residency surcharge — Dialectic never requests those through the CLIs).
//
// Every usage record stores the version it was priced with; the cost is computed ONCE when the call is recorded and never
// recomputed, so a later price change cannot silently alter historical estimates. To change prices: add the new values,
// bump PRICE_LIST.version, and note the source date. Old records keep their old version and amount.
//
// Model ids are matched EXACTLY. Aliases (e.g. Claude Code `opus`, `sonnet`) are not guessed: Claude Code reports the
// resolved model id per call (modelUsage), Codex reports none, so a Codex call with an empty model ("CLI default") cannot
// be priced and is shown as "cost unavailable".
//
// Sources (checked 2026-12-06):
//   OpenAI: https://developers.openai.com/api/docs/pricing (standard tier, short context ≤272K input per request; cache
//           writes 30 min / 12 h; long-context rates (>272K) are higher and are NOT applied — see long_context_threshold)
//   Anthropic: https://platform.claude.com/docs/en/about-claude/pricing (Model pricing table; Haiku 5.5 above 100K input
//           per request is priced higher; no data-residency multiplier, Dialectic never requests inference_geo)
// History: 2026-12-05 (rc.3) → 2026-12-06 (rc.4: OpenAI cache-write prices added; field names cache_write_short/long).

export interface ModelPrice {
  input: number;          // USD / MTok, uncached input
  cache_read: number;     // USD / MTok, cached input (OpenAI "cached input", Anthropic "cache hits and refreshes")
  cache_write_short?: number; // USD / MTok, shorter cache-write duration (Anthropic 5 minutes, OpenAI 30 minutes)
  cache_write_long?: number;  // USD / MTok, longer cache-write duration (Anthropic 1 hour, OpenAI 12 hours)
  output: number;         // USD / MTok, output incl. reasoning tokens
  /** Above this many input tokens in ONE request a higher price applies. Dialectic only sees per-call totals (a call can
   *  contain several requests), so a call above the threshold is priced at the standard rate and flagged incomplete. */
  long_context_threshold?: number;
}

export interface PriceList { version: string; currency: 'USD'; web_search_per_1k: Record<'openai' | 'anthropic', number>; models: Record<'openai' | 'anthropic', Record<string, ModelPrice>> }

export const PRICE_LIST: PriceList = {
  version: '2026-12-06',
  currency: 'USD',
  web_search_per_1k: { openai: 10, anthropic: 10 },
  models: {
    openai: {
      'gpt-6.2-astra': { input: 8, cache_read: 0.4, cache_write_short: 10, cache_write_long: 20, output: 40, long_context_threshold: 272_000 },
      'gpt-6.2-sol': { input: 2, cache_read: 0.1, cache_write_short: 2.5, cache_write_long: 5, output: 10, long_context_threshold: 272_000 },
      'gpt-6-astra': { input: 10, cache_read: 1, cache_write_short: 12.5, cache_write_long: 25, output: 50, long_context_threshold: 272_000 },
      'gpt-6.1-sol': { input: 2, cache_read: 0.1, cache_write_short: 2.5, cache_write_long: 5, output: 10, long_context_threshold: 272_000 },
      'gpt-6.1-terra': { input: 1, cache_read: 0.05, cache_write_short: 1.25, cache_write_long: 2.5, output: 5, long_context_threshold: 272_000 },
      'gpt-6-luna': { input: 0.1, cache_read: 0.01, cache_write_short: 0.125, cache_write_long: 0.25, output: 0.5, long_context_threshold: 272_000 },
      'gpt-6-sol': { input: 2, cache_read: 0.2, cache_write_short: 2.5, cache_write_long: 5, output: 10, long_context_threshold: 272_000 },
    },
    anthropic: {
      'claude-fable-5-2': { input: 8, cache_write_short: 10, cache_write_long: 16, cache_read: 0.2, output: 40 },
      'claude-opus-5-5': { input: 4, cache_write_short: 5, cache_write_long: 8, cache_read: 0.2, output: 20 },
      'claude-sonnet-5-5': { input: 2, cache_write_short: 2.5, cache_write_long: 4, cache_read: 0.1, output: 10 },
      'claude-haiku-5-5': { input: 0.1, cache_write_short: 0.125, cache_write_long: 0.2, cache_read: 0.01, output: 0.5, long_context_threshold: 100_000 },
    },
  },
};

export function priceFor(provider: string, model: string | null | undefined, list: PriceList = PRICE_LIST): ModelPrice | undefined {
  if (!model || (provider !== 'openai' && provider !== 'anthropic')) return undefined;
  return list.models[provider][model];
}
