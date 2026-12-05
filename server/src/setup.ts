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

export type CheckStatus = 'verified' | 'unknown' | 'fail';
export interface SetupCheck { id: string; label: string; status: CheckStatus; detail: string; action: string | null }
export interface RunnerEnv { image: string; seccompProfile: string; network: string; authVolume: { openai: string; anthropic: string }; workRoot: string; proxyUrl: string }
export type Exec = (cmd: string, args: string[], timeoutMs?: number) => Promise<{ code: number; out: string; err: string }>;

export const execFileBounded: Exec = (cmd, args, timeoutMs = 60_000) => new Promise((resolve) => {
  const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  p.stdout.setEncoding('utf8').on('data', (d: string) => { if (out.length < 65_536) out += d; });
  p.stderr.setEncoding('utf8').on('data', (d: string) => { if (err.length < 65_536) err += d; });
  const t = setTimeout(() => p.kill('SIGKILL'), timeoutMs);
  p.on('error', (e) => { clearTimeout(t); resolve({ code: -1, out, err: e.message }); });
  p.on('close', (code) => { clearTimeout(t); resolve({ code: code ?? -1, out, err }); });
});

const authRun = (env: RunnerEnv, provider: 'openai' | 'anthropic', cmd: string[]) => ['run', '--rm', '--network', env.network, '--user', '10001:10001',
  '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--read-only', '--tmpfs', '/tmp', '--tmpfs', '/home/agent:uid=10001,gid=10001',
  '--mount', `type=volume,src=${provider === 'openai' ? env.authVolume.openai : env.authVolume.anthropic},dst=/auth`,
  '-e', provider === 'openai' ? 'CODEX_HOME=/auth/codex' : 'CLAUDE_CONFIG_DIR=/auth/claude', env.image, ...cmd];

export async function runSetupChecks(env: RunnerEnv, exec: Exec = execFileBounded, clearance?: ClearanceGuard): Promise<SetupCheck[]> {
  const out: SetupCheck[] = [];
  const add = (id: string, label: string, status: CheckStatus, detail: string, action: string | null = null) => out.push({ id, label, status, detail: sanitize(detail, 1000), action });

  const leaked = forbiddenPresent(process.env);
  add('billing_env', 'No API-key billing variables', leaked.length ? 'fail' : 'verified', leaked.length ? `present: ${leaked.join(', ')}` : 'none present',
    leaked.length ? 'Remove these variables from the server environment; Dialectic only uses your subscription logins via the official CLIs.' : null);

  const dv = await exec('docker', ['version', '--format', '{{.Server.Version}} {{.Server.Arch}}'], 20_000);
  if (dv.code !== 0) {
    add('docker', 'Docker engine', 'fail', dv.err || 'docker not reachable', 'Install Docker and make it reachable by the Dialectic service.');
    for (const [id, label] of [['image', 'Runner image'], ['codex_cli', 'Codex CLI'], ['claude_cli', 'Claude Code CLI'], ['codex_auth', 'Codex login'], ['claude_auth', 'Claude login'], ['python', 'Python in sandbox'], ['network', 'Egress network']] as const)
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
      if (/chatgpt/i.test(caText) && ca.code === 0) add('codex_auth', 'Codex login (ChatGPT subscription)', 'verified', caText.trim().split('\n')[0] ?? '');
      else if (/api key/i.test(caText)) add('codex_auth', 'Codex login (ChatGPT subscription)', 'fail', 'logged in with an API key — API billing is not allowed', 'Run on the server: scripts/poc-owner-setup.sh and sign in with ChatGPT (not an API key).');
      else add('codex_auth', 'Codex login (ChatGPT subscription)', 'fail', caText.trim() || 'not logged in', 'Run on the server: scripts/poc-owner-setup.sh and complete the official Codex ChatGPT login.');
      const cl = await exec('docker', authRun(env, 'anthropic', ['claude', 'auth', 'status']), 60_000);
      let st: { loggedIn?: boolean; authMethod?: string } = {};
      try { st = JSON.parse(cl.out); } catch { /* not JSON */ }
      if (st.loggedIn && st.authMethod && !/api|key|console/i.test(st.authMethod)) add('claude_auth', 'Claude login (subscription)', 'verified', `authMethod=${st.authMethod}`);
      else if (st.loggedIn) add('claude_auth', 'Claude login (subscription)', 'fail', `authMethod=${st.authMethod ?? '?'} is not a subscription login`, 'Log out and sign in with your Claude subscription via scripts/poc-owner-setup.sh.');
      else add('claude_auth', 'Claude login (subscription)', 'fail', cl.out.trim() || cl.err.trim() || 'not logged in', 'Run on the server: scripts/poc-owner-setup.sh and complete the official Claude login.');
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

export function saveSetup(db: Db, checks: SetupCheck[]): { checked_at: string; checks: SetupCheck[]; ready: boolean } {
  // Ready means EVERY check is verified — including the security clearance; nothing is exempt.
  const r = { checked_at: now(), checks, ready: checks.length > 0 && checks.every((c) => c.status === 'verified') };
  db.prepare("INSERT INTO preferences (key, json) VALUES ('setup_status', ?) ON CONFLICT(key) DO UPDATE SET json = excluded.json").run(JSON.stringify(r));
  return r;
}

export function loadSetup(db: Db): { checked_at: string | null; checks: SetupCheck[]; ready: boolean } {
  const r = db.prepare("SELECT json FROM preferences WHERE key = 'setup_status'").get() as { json: string } | undefined;
  return r ? JSON.parse(r.json) : { checked_at: null, checks: [], ready: false };
}
