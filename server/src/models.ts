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

/** Effort values accepted by the pinned CLIs (codex-cli 0.174.0 `model_reasoning_effort`, claude 2.1.337 `--effort`).
 *  Codex "max" exists only on models that support it (learn.chatgpt.com/docs/models); the CLI reports otherwise. */
export const CLI_EFFORTS: Record<ProviderId, string[]> = {
  openai: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
  anthropic: ['low', 'medium', 'high', 'xhigh', 'max'],
};
/** Preset labels → CLI value per provider. */
export const EFFORT_LABELS: Record<string, Record<ProviderId, string>> = {
  Low: { openai: 'low', anthropic: 'low' },
  Medium: { openai: 'medium', anthropic: 'medium' },
  High: { openai: 'high', anthropic: 'high' },
  'Extra High': { openai: 'xhigh', anthropic: 'xhigh' },
};
/** Suggestions only, from the official model pages (checked 2026-12-05) and present in the pinned CLIs:
 *  learn.chatgpt.com/docs/models (Codex `-m`), code.claude.com model aliases + current Claude model IDs.
 *  Any model id the CLI accepts may be entered; availability depends on the account (subscription or API project). */
export const MODEL_SUGGESTIONS: Record<ProviderId, string[]> = {
  openai: ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-luna'],
  anthropic: ['opus', 'sonnet', 'haiku', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-fable-5-2'],
};
export const PROVIDER_LABEL: Record<ProviderId, string> = { openai: 'OpenAI', anthropic: 'Anthropic' };
export const AUTH_LABEL: Record<CredentialPath, string> = { 'openai:subscription': 'ChatGPT subscription', 'openai:api': 'OpenAI API key',
  'anthropic:subscription': 'Claude subscription', 'anthropic:api': 'Anthropic API key' };

/** Argument safety only (passed as a single argv element, never through a shell). */
export const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:\-[\]]{0,99}$/;
