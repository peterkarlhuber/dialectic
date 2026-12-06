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
// Sources (checked 2026-12-05):
//   OpenAI: https://developers.openai.com/api/docs/pricing (standard, short context ≤272K input; long-context rates differ)
//   Anthropic: https://platform.claude.com/docs/en/about-claude/pricing (Model pricing table)

export interface ModelPrice {
  input: number;          // USD / MTok, uncached input
  cache_read: number;     // USD / MTok, cached input (OpenAI "cached input", Anthropic "cache hits and refreshes")
  cache_write_5m?: number; // USD / MTok, Anthropic 5-minute cache write (OpenAI: no separate write price)
  cache_write_1h?: number; // USD / MTok, Anthropic 1-hour cache write
  output: number;         // USD / MTok, output incl. reasoning tokens
  /** Above this many input tokens in ONE request a higher price applies. Dialectic only sees per-call totals (a call can
   *  contain several requests), so a call above the threshold is priced at the standard rate and flagged incomplete. */
  long_context_threshold?: number;
}

export interface PriceList { version: string; currency: 'USD'; web_search_per_1k: Record<'openai' | 'anthropic', number>; models: Record<'openai' | 'anthropic', Record<string, ModelPrice>> }

export const PRICE_LIST: PriceList = {
  version: '2026-12-05',
  currency: 'USD',
  web_search_per_1k: { openai: 10, anthropic: 10 },
  models: {
    openai: {
      'gpt-6.2-astra': { input: 8, cache_read: 0.4, output: 40, long_context_threshold: 272_000 },
      'gpt-6.2-sol': { input: 2, cache_read: 0.1, output: 10, long_context_threshold: 272_000 },
      'gpt-6-astra': { input: 10, cache_read: 1, output: 50, long_context_threshold: 272_000 },
      'gpt-6.1-sol': { input: 2, cache_read: 0.1, output: 10, long_context_threshold: 272_000 },
      'gpt-6.1-terra': { input: 1, cache_read: 0.05, output: 5, long_context_threshold: 272_000 },
      'gpt-6-luna': { input: 0.1, cache_read: 0.01, output: 0.5, long_context_threshold: 272_000 },
      'gpt-6-sol': { input: 2, cache_read: 0.2, output: 10, long_context_threshold: 272_000 },
    },
    anthropic: {
      'claude-fable-5-2': { input: 8, cache_write_5m: 10, cache_write_1h: 16, cache_read: 0.2, output: 40 },
      'claude-opus-5-5': { input: 4, cache_write_5m: 5, cache_write_1h: 8, cache_read: 0.2, output: 20 },
      'claude-sonnet-5-5': { input: 2, cache_write_5m: 2.5, cache_write_1h: 4, cache_read: 0.1, output: 10 },
      'claude-haiku-5-5': { input: 0.1, cache_write_5m: 0.125, cache_write_1h: 0.2, cache_read: 0.01, output: 0.5, long_context_threshold: 100_000 },
    },
  },
};

export function priceFor(provider: string, model: string | null | undefined, list: PriceList = PRICE_LIST): ModelPrice | undefined {
  if (!model || (provider !== 'openai' && provider !== 'anthropic')) return undefined;
  return list.models[provider][model];
}
