// Provider connections (2026-12-05 owner decision): four credential paths — ChatGPT subscription, OpenAI API key,
// Claude subscription, Anthropic API key — each in its OWN Docker volume, used only by turns of roles that chose it.
// Subscriptions are signed in with the official CLI login (scripts/dialectic.sh login). API keys are entered once in
// Settings and handed to the official CLI inside a throw-away container through stdin:
//   OpenAI:    `codex login --with-api-key` writes CODEX_HOME/auth.json in the OpenAI-API volume;
//   Anthropic: the key file /auth/claude/api-key in the Anthropic-API volume, read by Claude Code's apiKeyHelper.
// The key never enters the database, a log, an environment variable, argv, a prompt or the browser again (only a
// 4-character hint is kept). Agent tools cannot read /auth (CLI sandbox deny rules, verified by P09).
import { type Db, now, AppError } from './db.ts';
import { execFileBounded, loadSetup, type Exec, type RunnerEnv } from './setup.ts';
import { getPreferences } from './preferences.ts';
import { AUTH_LABEL, CREDENTIAL_PATHS, type CredentialPath, type ProviderId } from './models.ts';

const KEY_RE: Record<ProviderId, RegExp> = { openai: /^sk-[A-Za-z0-9_-]{20,300}$/, anthropic: /^sk-ant-[A-Za-z0-9_-]{20,300}$/ };
const CHECK_ID: Record<CredentialPath, string> = { 'openai:subscription': 'codex_auth', 'openai:api': 'codex_api', 'anthropic:subscription': 'claude_auth', 'anthropic:api': 'claude_api' };

type Hints = Partial<Record<CredentialPath, { hint: string; configured_at: string }>>;
const hints = (db: Db): Hints => JSON.parse((db.prepare("SELECT json FROM preferences WHERE key = 'connections'").get() as { json: string } | undefined)?.json ?? '{}');
const saveHints = (db: Db, h: Hints) => db.prepare("INSERT INTO preferences (key, json) VALUES ('connections', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json").run(JSON.stringify(h));

export const apiVolume = (env: RunnerEnv, p: ProviderId) => env.apiAuthVolume[p];

/** Roles of the personal defaults that use each path (only these must be connected for "ready"). */
export function pathsInUse(db: Db): Map<CredentialPath, string[]> {
  const prefs = getPreferences(db); const m = new Map<CredentialPath, string[]>();
  for (const r of ['analyst', 'explorer', 'observer'] as const) { const k = `${prefs.roles[r].provider}:${prefs.roles[r].auth}` as CredentialPath; m.set(k, [...(m.get(k) ?? []), r]); }
  return m;
}

export function connections(db: Db) {
  const setup = loadSetup(db); const h = hints(db); const used = pathsInUse(db);
  return CREDENTIAL_PATHS.map((path) => {
    const [provider, method] = path.split(':') as [ProviderId, 'subscription' | 'api'];
    const c = setup.checks.find((x) => x.id === CHECK_ID[path]);
    const state = c?.status === 'verified' ? 'connected' : c ? 'not_connected' : 'unknown';
    return { path, provider, method, label: AUTH_LABEL[path], state, detail: c?.detail ?? 'not checked yet — run the setup checks', action: c?.action ?? null,
      checked_at: setup.checked_at, key_hint: method === 'api' ? h[path]?.hint ?? null : null, configured_at: method === 'api' ? h[path]?.configured_at ?? null : null,
      billing: method === 'api' ? 'Billed separately by the provider per API usage' : 'Included in your subscription (usage limits apply)', used_by: used.get(path) ?? [] };
  });
}

const run = (env: RunnerEnv, vol: string, user: string, args: string[]) => ['run', '--rm', '-i', '--user', user, '--network', 'none', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
  '--label', 'dialectic.infra=credential-setup', '--mount', `type=volume,src=${vol},dst=/auth`, ...args];

/** Store an API key in the provider's API credential volume (replaces an existing one). */
export async function setApiKey(db: Db, env: RunnerEnv, provider: ProviderId, key: string, exec: Exec = execFileBounded): Promise<{ hint: string }> {
  const k = key.trim();
  if (!KEY_RE[provider].test(k)) throw new AppError(400, 'invalid_key', provider === 'openai' ? 'an OpenAI API key starts with "sk-"' : 'an Anthropic API key starts with "sk-ant-"');
  const vol = apiVolume(env, provider);
  if ((await exec('docker', ['volume', 'inspect', vol], 20_000)).code !== 0) {
    const c = await exec('docker', ['volume', 'create', '--label', 'dialectic.infra=auth', vol], 20_000);
    if (c.code !== 0) throw new AppError(503, 'credential_store', 'could not create the credential volume');
  }
  const init = await exec('docker', [...run(env, vol, '0', ['--entrypoint', 'sh', env.image, '-c', 'mkdir -p /auth/codex /auth/claude && chown -R 10001:10001 /auth && chmod 700 /auth /auth/codex /auth/claude'])], 60_000);
  if (init.code !== 0) throw new AppError(503, 'credential_store', 'could not prepare the credential volume');
  const w = provider === 'openai'
    ? await exec('docker', run(env, vol, '10001:10001', ['-e', 'CODEX_HOME=/auth/codex', env.image, 'codex', '-c', 'forced_login_method="api"', 'login', '--with-api-key']), 60_000, `${k}\n`)
    : await exec('docker', run(env, vol, '10001:10001', ['--entrypoint', 'sh', env.image, '-c', 'umask 077 && cat > /auth/claude/api-key.tmp && mv /auth/claude/api-key.tmp /auth/claude/api-key']), 60_000, k);
  if (w.code !== 0) throw new AppError(503, 'credential_store', 'the CLI did not accept the key (nothing was sent to the provider)');
  const h = hints(db); const hint = `…${k.slice(-4)}`; h[`${provider}:api`] = { hint, configured_at: now() }; saveHints(db, h);
  return { hint };
}

/** Remove the stored API key (revocation at the provider is done in the provider's console). */
export async function removeApiKey(db: Db, env: RunnerEnv, provider: ProviderId, exec: Exec = execFileBounded): Promise<void> {
  const vol = apiVolume(env, provider);
  if ((await exec('docker', ['volume', 'inspect', vol], 20_000)).code === 0) {
    const r = await exec('docker', run(env, vol, '10001:10001', ['--entrypoint', 'sh', env.image, '-c', provider === 'openai' ? 'rm -f /auth/codex/auth.json' : 'rm -f /auth/claude/api-key']), 60_000);
    if (r.code !== 0) throw new AppError(503, 'credential_store', 'could not remove the stored key');
  }
  const h = hints(db); delete h[`${provider}:api`]; saveHints(db, h);
}

/** Paths a configuration needs; an API path must have a stored key before a discussion can start. */
export function missingApiKeys(db: Db, paths: CredentialPath[]): CredentialPath[] {
  const h = hints(db);
  return [...new Set(paths)].filter((p) => p.endsWith(':api') && !h[p]);
}
