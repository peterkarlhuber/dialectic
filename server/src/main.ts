// Server entry point. Binds to loopback only (Tailscale Serve terminates TLS and proxies to it; DEPLOYMENT.md).
// Usage:
//   node server/src/main.ts                 start the server
//   node server/src/main.ts set-password    read a new owner passphrase from stdin (revokes all sessions)
//   node server/src/main.ts usage-check [since]  CLI-reported usage totals vs. stored usage records (read-only)
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from './db.ts';
import { usageCheck } from './usage.ts';
import { buildApp, type AppConfig } from './app.ts';
import { setOwnerPassword } from './auth.ts';
import { BlobStore } from './files.ts';
import type { RunnerEnv } from './setup.ts';
import { REPO } from '../../poc/src/live.ts';
import { Controller } from './controller.ts';
import { DockerRunner, syncRuntimeConfig } from './providers.ts';
import { Workspaces } from './workspace.ts';
import { observerHooks } from './observer.ts';
import { ensureIndexed } from './search.ts';
import { createBackup, restoreBackup } from './backup.ts';
import { recordRecovery } from './status.ts';
import { DockerClearanceGuard, grantFromEvidence, revoke, evaluate, clearanceHistory } from './clearance.ts';

export function runnerEnv(env: NodeJS.ProcessEnv, dataDir: string): RunnerEnv {
  return {
    image: env.DIALECTIC_RUNNER_IMAGE ?? 'dialectic-runner:poc',
    seccompProfile: env.DIALECTIC_SECCOMP_PROFILE ?? join(REPO, 'poc', 'docker', 'seccomp-bwrap.json'),
    network: env.DIALECTIC_RUNNER_NETWORK ?? 'dialectic-egress',
    proxyUrl: env.DIALECTIC_EGRESS_PROXY ?? 'http://dialectic-egress-proxy:3128',
    authVolume: { openai: env.DIALECTIC_CODEX_AUTH_VOLUME ?? 'dialectic-auth-codex', anthropic: env.DIALECTIC_CLAUDE_AUTH_VOLUME ?? 'dialectic-auth-claude' },
    apiAuthVolume: { openai: env.DIALECTIC_CODEX_API_AUTH_VOLUME ?? 'dialectic-auth-codex-api', anthropic: env.DIALECTIC_CLAUDE_API_AUTH_VOLUME ?? 'dialectic-auth-claude-api' },
    workRoot: env.DIALECTIC_WORK_ROOT ?? join(dataDir, 'work'),
  };
}

/** Fingerprint input of the production runner (must match the PoC harness defaults, see poc/src/live.ts). */
export function clearanceInput(r: RunnerEnv, dataDir?: string) {
  return { configDir: dataDir ? syncRuntimeConfig(dataDir) : undefined, image: r.image, network: r.network, proxyUrl: r.proxyUrl, seccompProfile: r.seccompProfile, authVolume: { codex: r.authVolume.openai, claude: r.authVolume.anthropic },
    apiAuthVolume: { codex: r.apiAuthVolume.openai, claude: r.apiAuthVolume.anthropic },
    memory: process.env.DIALECTIC_RUNNER_MEMORY ?? '2g', cpus: process.env.DIALECTIC_RUNNER_CPUS ?? '2', pids: Number(process.env.DIALECTIC_RUNNER_PIDS ?? 256) };
}

export interface ServerEnv extends AppConfig { dataDir: string; port: number; bind: string }

const list = (v: string | undefined) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);

export function loadEnv(env: NodeJS.ProcessEnv = process.env): ServerEnv {
  const port = Number(env.DLX_PORT ?? 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('DLX_PORT must be a TCP port');
  const bind = env.DLX_BIND ?? '127.0.0.1';
  // Public exposure is forbidden; only loopback or an explicitly given private/Tailscale address is accepted.
  if (!/^(127\.\d+\.\d+\.\d+|::1|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(bind))
    throw new Error(`DLX_BIND=${bind} is not a loopback/private address; public binding is not allowed`);
  const allowedHosts = list(env.DLX_ALLOWED_HOSTS);
  if (allowedHosts.length === 0) allowedHosts.push(`127.0.0.1:${port}`, `localhost:${port}`);
  const allowedOrigins = list(env.DLX_ALLOWED_ORIGINS);
  if (allowedOrigins.length === 0) allowedOrigins.push(`http://127.0.0.1:${port}`, `http://localhost:${port}`);
  return {
    dataDir: env.DLX_DATA_DIR ?? join(process.cwd(), 'data'),
    port, bind, allowedHosts, allowedOrigins,
    secureCookie: env.DLX_SECURE_COOKIE !== 'false',
    tailscaleLogin: env.DLX_TAILSCALE_LOGIN || undefined,
  };
}

async function readStdin(): Promise<string> {
  let s = '';
  process.stdin.setEncoding('utf8');
  for await (const c of process.stdin) s += c;
  return s.replace(/\r?\n$/, '');
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const env = loadEnv();
  if (argv[0] === 'restore') {
    // Offline: never touches the live data directory; writes only into an empty staging directory and verifies it.
    if (argv.length !== 3) throw new Error('usage: restore <backup-directory> <empty-staging-directory>');
    const r = restoreBackup(argv[1]!, argv[2]!);
    process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
    return;
  }
  mkdirSync(join(env.dataDir, 'backups'), { recursive: true, mode: 0o700 });
  const db = openDb(join(env.dataDir, 'dialectic.sqlite'), { backupDir: join(env.dataDir, 'backups') });
  if (argv[0] === 'set-password') {
    setOwnerPassword(db, await readStdin());
    db.close();
    process.stdout.write('owner passphrase set; all sessions revoked\n');
    return;
  }
  const backupRoot = process.env.DLX_BACKUP_DIR ?? join(env.dataDir, 'backups');
  if (argv[0] === 'usage-check') {
    // Owner acceptance aid (read-only): CLI-reported totals vs. stored usage records. usage-check [since-ISO-time]
    const rows = usageCheck(db, { since: argv[1] });
    const cols = ['ended_at', 'role', 'provider', 'auth', 'session', 'basis', 'cli_input', 'cli_output', 'stored_input', 'stored_output', 'span_input', 'span_output', 'check'] as const;
    process.stdout.write(`${cols.join('\t')}\n${rows.map((r) => cols.map((c) => r[c] ?? '-').join('\t')).join('\n')}\n`);
    const bad = rows.filter((r) => r.check === 'mismatch').length;
    process.stdout.write(`${rows.length} call(s); ${bad} mismatch(es)\n`);
    db.close(); process.exitCode = bad ? 1 : 0; return;
  }
  if (argv[0] === 'backup') {
    const b = await createBackup(db, new BlobStore(join(env.dataDir, 'blobs')), backupRoot, { held: false });
    db.close();
    process.stdout.write(`backup ${b.name}: ${b.manifest.counts.discussion} discussion(s), ${b.manifest.blobs.length} file(s), schema v${b.manifest.schema_version}\n`);
    return;
  }
  const rEnv = runnerEnv(process.env, env.dataDir);
  const guard = new DockerClearanceGuard(db, clearanceInput(rEnv, env.dataDir));
  if (argv[0] === 'clearance') {
    // Security clearance (A01): status | import <P09.live.json> | revoke <reason>
    const sub = argv[1] ?? 'status';
    if (sub === 'import' && argv[2]) {
      const fp = await guard.currentFingerprint();
      if (!fp) throw new Error('cannot determine the current runner environment (is Docker reachable?)');
      const r = grantFromEvidence(db, argv[2], fp);
      process.stdout.write(`security clearance granted from P09 live run ${r.evidence.run_id} (commit ${r.evidence.commit.slice(0, 12)})\n`);
    } else if (sub === 'revoke') { revoke(db, argv.slice(2).join(' ') || 'revoked by owner'); process.stdout.write('security clearance revoked\n'); }
    else if (sub === 'status') {
      const s = evaluate(db, await guard.currentFingerprint());
      process.stdout.write(`${JSON.stringify({ ...s, history: clearanceHistory(db).slice(0, 5) }, null, 2)}\n`);
      db.close(); process.exitCode = s.valid ? 0 : 3; return;
    } else throw new Error('usage: clearance status | clearance import <evidence/poc/live-*/P09.live.json> | clearance revoke [reason]');
    db.close();
    return;
  }
  if (argv.length) throw new Error(`unknown command: ${argv.join(' ')}`);
  const store = new BlobStore(join(env.dataDir, 'blobs'));
  const cs = await guard.check();
  process.stdout.write(`security clearance: ${cs.state} — ${cs.reason}\n`);
  const controller = new Controller({ db, store, runner: new DockerRunner(rEnv, env.dataDir), workspaces: new Workspaces(rEnv.workRoot), hooks: observerHooks, clearance: guard,
    perTurnCapMs: Number(process.env.DIALECTIC_TURN_CAP_MS ?? 20 * 60_000) });
  const n = ensureIndexed(db);
  if (n) process.stdout.write(`search index built for ${n} discussion(s)\n`);
  const rec = controller.recover();
  recordRecovery(db, rec);
  if (rec.unknownTurns || rec.reaped) process.stdout.write(`recovery: ${rec.unknownTurns} turn(s) marked UNKNOWN, ${rec.reaped} runner container(s) removed\n`);
  const app = buildApp(db, env, { store, runnerEnv: rEnv, controller, clearance: guard, webRoot: process.env.DLX_WEB_ROOT ?? join(REPO, 'dist', 'web'), backupRoot, gcLock: { held: false }, dataDir: env.dataDir, dbPath: join(env.dataDir, 'dialectic.sqlite') });
  await app.listen({ port: env.port, host: env.bind });
  process.stdout.write(`dialectic listening on ${env.bind}:${env.port}\n`);
  const stop = async () => { await app.close(); db.close(); process.exit(0); };
  process.once('SIGTERM', stop); process.once('SIGINT', stop);
}

if (import.meta.main) main().catch((e: Error) => { process.stderr.write(`error: ${e.message}\n`); process.exit(1); });
