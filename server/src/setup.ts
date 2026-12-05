// Smart setup checks (F-070, F-071, F-072): environment, runner image, pinned CLIs, official login state,
// Python, workspace, network policy. Each check is verified / unknown / fail with an actionable message;
// nothing is reported ready unless it was actually checked. Login happens only via the official CLI flow
// on the server (never by pasting tokens into the UI).
import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync } from 'node:fs';
import { type Db, now } from './db.ts';
import { sanitize } from '../../poc/src/redact.ts';
import { forbiddenPresent } from '../../poc/src/runner.ts';
import type { ClearanceGuard } from './clearance.ts';
import { getPreferences } from './preferences.ts';

export type CheckStatus = 'verified' | 'unknown' | 'fail';
export interface SetupCheck { id: string; label: string; status: CheckStatus; detail: string; action: string | null; optional?: boolean }
export interface RunnerEnv { image: string; seccompProfile: string; network: string; authVolume: { openai: string; anthropic: string }; apiAuthVolume: { openai: string; anthropic: string }; workRoot: string; proxyUrl: string }
/** stdin: data written to the process (secrets go here, never into argv or the environment). */
export type Exec = (cmd: string, args: string[], timeoutMs?: number, stdin?: string) => Promise<{ code: number; out: string; err: string }>;

export const execFileBounded: Exec = (cmd, args, timeoutMs = 60_000, stdin) => new Promise((resolve) => {
  const p = spawn(cmd, args, { stdio: [stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
  if (stdin !== undefined) p.stdin!.end(stdin);
  let out = '', err = '';
  p.stdout!.setEncoding('utf8').on('data', (d: string) => { if (out.length < 65_536) out += d; });
  p.stderr!.setEncoding('utf8').on('data', (d: string) => { if (err.length < 65_536) err += d; });
  const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
  p.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out, err: e.message }); });
  p.on('close', (code) => { clearTimeout(t); resolve({ code: code ?? -1, out, err }); });
});

const authRun = (env: RunnerEnv, provider: 'openai' | 'anthropic', cmd: string[], api = false) => ['run', '--rm', '--network', api ? 'none' : env.network, '--user', '10001:10001',
  '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--read-only', '--tmpfs', '/tmp', '--tmpfs', '/home/agent:uid=10001,gid=10001',
  '--mount', `type=volume,src=${(api ? env.apiAuthVolume : env.authVolume)[provider]},dst=/auth`,
  '-e', provider === 'openai' ? 'CODEX_HOME=/auth/codex' : 'CLAUDE_CONFIG_DIR=/auth/claude', env.image, ...cmd];

export async function runSetupChecks(env: RunnerEnv, exec: Exec = execFileBounded, clearance?: ClearanceGuard): Promise<SetupCheck[]> {
  const out: SetupCheck[] = [];
  const add = (id: string, label: string, status: CheckStatus, detail: string, action: string | null = null) => out.push({ id, label, status, detail: sanitize(detail, 1000), action });

  const leaked = forbiddenPresent(process.env);
  add('billing_env', 'No provider keys in the server environment', leaked.length ? 'fail' : 'verified', leaked.length ? `present: ${leaked.join(', ')}` : 'none present',
    leaked.length ? 'Remove these variables from the server environment. API keys are entered in Settings → Provider connections and kept in their own credential volume, so no role can use one by accident.' : null);

  const dv = await exec('docker', ['version', '--format', '{{.Server.Version}} {{.Server.Arch}}'], 20_000);
  if (dv.code !== 0) {
    add('docker', 'Docker engine', 'fail', dv.err || 'docker not reachable', 'Install Docker and make it reachable by the Dialectic service.');
    for (const [id, label] of [['image', 'Runner image'], ['codex_cli', 'Codex CLI'], ['claude_cli', 'Claude Code CLI'], ['codex_auth', 'ChatGPT subscription'], ['claude_auth', 'Claude subscription'], ['codex_api', 'OpenAI API key'], ['claude_api', 'Anthropic API key'], ['python', 'Python in sandbox'], ['network', 'Egress network']] as const)
      add(id, label, 'unknown', 'not checked: Docker unavailable');
  } else {
    add('docker', 'Docker engine', 'verified', dv.out.trim());
    const img = await exec('docker', ['image', 'inspect', '--format', '{{.Id}}', env.image], 20_000);
    if (img.code !== 0) {
      add('image', 'Runner image', 'fail', `image ${env.image} not found`, 'Build it: docker build -f poc/docker/Dockerfile.runner -t dialectic-runner:poc poc/docker');
    } else {
      add('image', 'Runner image', 'verified', `${env.image} ${img.out.trim().slice(0, 19)}`);
      // --group-add 10002: Python is locked to group dlxpython in the runner image (A05); this checks the enabled path.
      const v = await exec('docker', ['run', '--rm', '--network', 'none', '--group-add', '10002', env.image, 'sh', '-c', 'codex --version; claude --version; python3 -c "print(2+3)"'], 60_000);
      const lines = v.out.trim().split('\n');
      const codexV = lines.find((l) => /codex/i.test(l)); const claudeV = lines.find((l) => /claude/i.test(l));
      add('codex_cli', 'Codex CLI', codexV ? 'verified' : 'fail', codexV ?? v.err, codexV ? null : 'Rebuild the runner image.');
      add('claude_cli', 'Claude Code CLI', claudeV ? 'verified' : 'fail', claudeV ?? v.err, claudeV ? null : 'Rebuild the runner image.');
      add('python', 'Python in sandbox', lines.includes('5') ? 'verified' : 'fail', lines.includes('5') ? 'python3 computes 2+3=5' : v.err, lines.includes('5') ? null : 'Rebuild the runner image.');
      const net = await exec('docker', ['network', 'inspect', '--format', '{{.Internal}}', env.network], 20_000);
      add('network', 'Egress network (internal + proxy)', net.code === 0 && net.out.trim() === 'true' ? 'verified' : 'fail',
        net.code === 0 ? `internal=${net.out.trim()}` : `network ${env.network} missing`, net.code === 0 && net.out.trim() === 'true' ? null : 'Run: npm run poc -- net-up (or docker compose up) to create the internal network and egress proxy.');
      const ca = await exec('docker', authRun(env, 'openai', ['codex', 'login', 'status']), 60_000);
      const caText = `${ca.out}\n${ca.err}`;
      if (/chatgpt/i.test(caText) && ca.code === 0) add('codex_auth', 'ChatGPT subscription', 'verified', caText.trim().split('\n')[0] ?? '');
      else if (/api key/i.test(caText)) add('codex_auth', 'ChatGPT subscription', 'fail', 'this credential volume holds an API key, not a ChatGPT login', 'Sign in again with ChatGPT: scripts/dialectic.sh login. API keys belong in Settings → Provider connections.');
      else add('codex_auth', 'ChatGPT subscription', 'fail', caText.trim() || 'not signed in', 'Sign in with ChatGPT on the server: scripts/dialectic.sh login');
      // API-key paths: presence only (no network, no paid call); the provider checks the key on the first request.
      const oa = await exec('docker', authRun(env, 'openai', ['codex', '-c', 'forced_login_method="api"', 'login', 'status'], true), 60_000);
      if (oa.code === 0 && /api key/i.test(`${oa.out}${oa.err}`)) add('codex_api', 'OpenAI API key', 'verified', 'key stored (checked by OpenAI on the first request)');
      else add('codex_api', 'OpenAI API key', 'fail', 'no key stored', 'Add an OpenAI API key in Settings → Provider connections (only needed if a role uses it).');
      const aa = await exec('docker', authRun(env, 'anthropic', ['test', '-s', '/auth/claude/api-key'], true), 30_000);
      if (aa.code === 0) add('claude_api', 'Anthropic API key', 'verified', 'key stored (checked by Anthropic on the first request)');
      else add('claude_api', 'Anthropic API key', 'fail', 'no key stored', 'Add an Anthropic API key in Settings → Provider connections (only needed if a role uses it).');
      const cl = await exec('docker', authRun(env, 'anthropic', ['claude', 'auth', 'status']), 60_000);
      let st: { loggedIn?: boolean; authMethod?: string } = {};
      try { st = JSON.parse(cl.out); } catch { /* not JSON */ }
      if (st.loggedIn && st.authMethod && !/api|key|console/i.test(st.authMethod)) add('claude_auth', 'Claude subscription', 'verified', `authMethod=${st.authMethod}`);
      else if (st.loggedIn) add('claude_auth', 'Claude subscription', 'fail', `authMethod=${st.authMethod ?? '?'} is not a subscription login`, 'Sign out and sign in with your Claude subscription: scripts/dialectic.sh login');
      else add('claude_auth', 'Claude subscription', 'fail', cl.out.trim() || cl.err.trim() || 'not signed in', 'Sign in with Claude on the server: scripts/dialectic.sh login');
    }
  }
  add('seccomp', 'Sandbox seccomp profile', existsSync(env.seccompProfile) ? 'verified' : 'fail', env.seccompProfile, existsSync(env.seccompProfile) ? null : 'Run: node scripts/make-seccomp-profile.mjs');
  try { mkdirSync(env.workRoot, { recursive: true }); accessSync(env.workRoot, constants.W_OK); add('workspace', 'Workspace storage', 'verified', 'writable'); }
  catch (e) { add('workspace', 'Workspace storage', 'fail', (e as Error).message, 'Make the data directory writable for the Dialectic service.'); }
  // A01: production readiness requires the persisted security clearance (live P09 PASS bound to this exact environment).
  const cs = clearance ? await clearance.check() : null;
  if (cs?.valid) add('isolation', 'Security clearance (credential isolation, live P09)', 'verified', cs.reason);
  else add('isolation', 'Security clearance (credential isolation, live P09)', cs?.state === 'stale' ? 'fail' : 'unknown', cs?.reason ?? 'no clearance guard configured',
    'Run the live PoC gate P09 on this server and import its evidence: scripts/dialectic.sh clearance (OWNER_ACCEPTANCE_GUIDE.md).');
  return out;
}

export const CREDENTIAL_CHECKS: Record<string, string> = { codex_auth: 'openai:subscription', codex_api: 'openai:api', claude_auth: 'anthropic:subscription', claude_api: 'anthropic:api' };

export function saveSetup(db: Db, checks: SetupCheck[]): { checked_at: string; checks: SetupCheck[]; ready: boolean } {
  // Ready means every check is verified — including the security clearance — except credential paths that no role of
  // the personal defaults uses (a pure OpenAI setup is not blocked by a missing Anthropic sign-in, and vice versa).
  const prefs = getPreferences(db);
  const used = new Set((['analyst', 'explorer', 'observer'] as const).map((r) => `${prefs.roles[r].provider}:${prefs.roles[r].auth}`));
  const needed = (c: SetupCheck) => !CREDENTIAL_CHECKS[c.id] || used.has(CREDENTIAL_CHECKS[c.id]!);
  const r = { checked_at: now(), checks: checks.map((c) => (CREDENTIAL_CHECKS[c.id] ? { ...c, optional: !needed(c) } : c)), ready: checks.length > 0 && checks.filter(needed).every((c) => c.status === 'verified') };
  db.prepare("INSERT INTO preferences (key, json) VALUES ('setup_status', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json").run(JSON.stringify(r));
  return r;
}

export function loadSetup(db: Db): { checked_at: string | null; checks: SetupCheck[]; ready: boolean } {
  const r = db.prepare("SELECT json FROM preferences WHERE key = 'setup_status'").get() as { json: string } | undefined;
  return r ? JSON.parse(r.json) : { checked_at: null, checks: [], ready: false };
}
