// Models and reasoning effort (F-005, owner decision 2026-12-05): the owner's choice is passed unchanged to the
// official CLI (`codex -m … -c model_reasoning_effort=…`, `claude --model … --effort …`); the CLI and provider decide
// whether it is supported and their error is shown. Dialectic never substitutes a model (no --fallback-model) and has
// no own verification system. An empty model means "the CLI's default model".
export type ProviderId = 'openai' | 'anthropic';

/** Effort values accepted by the pinned CLIs (codex-cli 0.174.0 `model_reasoning_effort`, claude 2.1.337 `--effort`). */
export const CLI_EFFORTS: Record<ProviderId, string[]> = {
  openai: ['minimal', 'low', 'medium', 'high', 'xhigh'],
  anthropic: ['low', 'medium', 'high', 'xhigh', 'max'],
};
/** Preset labels → CLI value per provider. */
export const EFFORT_LABELS: Record<string, Record<ProviderId, string>> = {
  Low: { openai: 'low', anthropic: 'low' },
  Medium: { openai: 'medium', anthropic: 'medium' },
  High: { openai: 'high', anthropic: 'high' },
  'Extra High': { openai: 'xhigh', anthropic: 'xhigh' },
};
/** Convenience suggestions only (Claude Code documents these aliases); any model id the CLI accepts may be entered. */
export const MODEL_SUGGESTIONS: Record<ProviderId, string[]> = { openai: [], anthropic: ['opus', 'sonnet', 'haiku'] };

/** Argument safety only (passed as a single argv element, never through a shell). */
export const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:\-[\]]{0,99}$/;
