// Models and reasoning effort (F-005, owner decision 2026-12-05): the owner's choice is passed unchanged to the
// official CLI (`codex -m … -c model_reasoning_effort=…`, `claude --model … --effort …`); the CLI and provider decide
// whether it is supported and their error is shown. Dialectic never substitutes a model (no --fallback-model) and has
// no own verification system. An empty model means "the CLI's default model".
export type ProviderId = 'openai' | 'anthropic';
/** How a role signs in (owner decision 2026-12-05): the provider subscription through the official CLI login, or an
 *  official API key (billed separately by the provider). Chosen explicitly per role; never switched automatically. */
export type AuthMethod = 'subscription' | 'api';
export const AUTH_METHODS: AuthMethod[] = ['subscription', 'api'];
export const PROVIDERS: ProviderId[] = ['openai', 'anthropic'];
/** Credential path = provider + sign-in method; each path has its own credential volume. */
export type CredentialPath = `${ProviderId}:${AuthMethod}`;
export const CREDENTIAL_PATHS: CredentialPath[] = ['openai:subscription', 'openai:api', 'anthropic:subscription', 'anthropic:api'];

/** Effort values offered for the pinned CLIs (codex-cli 0.174.0 `model_reasoning_effort`, claude 2.1.337 `--effort`), checked
 *  against the official docs on 2026-12-05 (rc.3): Codex documents Low, Medium, High, Extra High, Max and Ultra
 *  (learn.chatgpt.com/docs/models; "supported levels vary by model"); "minimal" is no longer documented and was removed.
 *  "Ultra" is deliberately not offered: it runs Codex subagents, which the P09 sandbox evidence does not cover.
 *  Claude Code documents low, medium, high, xhigh, max (code.claude.com/docs/en/model-config). Per-model support is
 *  decided by the CLI (owner decision 2026-12-05); a rejected or downgraded value is the CLI's behaviour, never ours. */
export const CLI_EFFORTS: Record<ProviderId, string[]> = {
  openai: ['low', 'medium', 'high', 'xhigh', 'max'],
  anthropic: ['low', 'medium', 'high', 'xhigh', 'max'],
};
/** Preset labels → CLI value per provider. */
export const EFFORT_LABELS: Record<string, Record<ProviderId, string>> = {
  Low: { openai: 'low', anthropic: 'low' },
  Medium: { openai: 'medium', anthropic: 'medium' },
  High: { openai: 'high', anthropic: 'high' },
  'Extra High': { openai: 'xhigh', anthropic: 'xhigh' },
};
/** Suggestions only, from the official model pages (re-checked 2026-12-05 for rc.3; all six Codex ids, including
 *  gpt-6.2-sol, are listed with CLI support on learn.chatgpt.com/docs/models; Claude Code aliases opus/sonnet/haiku/fable
 *  and current model ids from code.claude.com/docs/en/model-config and platform.claude.com pricing).
 *  Any model id the CLI accepts may be entered; availability depends on the account (subscription or API project). */
export const MODEL_SUGGESTIONS: Record<ProviderId, string[]> = {
  openai: ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna'],
  anthropic: ['opus', 'sonnet', 'haiku', 'fable', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'],
};
export const PROVIDER_LABEL: Record<ProviderId, string> = { openai: 'OpenAI', anthropic: 'Anthropic' };
export const AUTH_LABEL: Record<CredentialPath, string> = { 'openai:subscription': 'ChatGPT subscription', 'openai:api': 'OpenAI API key',
  'anthropic:subscription': 'Claude subscription', 'anthropic:api': 'Anthropic API key' };

/** Argument safety only (passed as a single argv element, never through a shell). */
export const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:\-[\]]{0,99}$/;
